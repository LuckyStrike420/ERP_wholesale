-- =====================================================================
-- 0043: order-line figures are calculated once per change and stored.
-- Why: every screen builds on v_order_lines (orders, attention, purchase orders, open items, reports, health).
-- It recalculated every line through ~7 layers of views on every request; a page asked for 12-14 such views
-- at once and the small Supabase server ran out of CPU (5-9 s per view, statement timeouts; measured 9 Dec 2026).
--
-- How:
-- - calc_order_lines: the calculation itself, a verbatim copy of v_order_lines from 0037. Nothing about the
--   formulas changes; this stays the single source of truth.
-- - order_line_figures: its stored output. v_order_lines keeps its name and columns and reads these rows.
-- - Any change to a table the calculation reads marks the transaction dirty (figures_dirty). At commit one
--   deferred trigger recalculates all lines (one pass over the whole calculation, then cheap to read).
-- - Inside that same transaction, before commit, v_order_lines falls back to the live calculation, so functions
--   that write and then read (create_order, preview_order, deposit triggers) see their own changes.
--   Other sessions never see uncommitted dirty rows (normal Postgres isolation), so they read the stored rows.
-- - The automation rules (0019) used to run after every statement on orders/lines/shipments. They now run once,
--   at commit, after the figures are refreshed. Same never-block rule.
-- - Every night at 02:50 everything is refreshed (landed costs without an invoice date use today's FX rate).
-- - figures_drift() lists any difference between stored and calculated lines; it must always be empty.
-- Roll back: re-apply v_order_lines from 0037, recreate the five 0019 automation triggers, drop this file's objects.
-- =====================================================================

create view calc_order_lines with (security_invoker = true) as
with base as (
  select
    l.id, l.sales_order_id, l.line_no, l.product_id, l.purchase_order_id, l.batch_item_id,
    o.pi_number, o.order_type, t.currency, o.customer_id, o.status,
    coalesce(l.line_date, o.po_date) as revenue_date, l.line_date,
    l.quantity, l.quantity_cancelled,
    case when o.status = 'cancelled' then 0 else l.quantity - l.quantity_cancelled end as qty,
    l.unit_price, l.cost_override, l.notes,
    (l.frozen_unit_cost is not null) as cost_is_final,
    coalesce(l.frozen_unit_cost, c.unit_cost)     as unit_cost,
    coalesce(l.frozen_cost_source, c.cost_source) as cost_source,
    c.cost_basis,
    coalesce(l.frozen_royalty, calc_royalty(l.product_id, o.order_type, coalesce(l.line_date, o.po_date))) as royalty_per_unit,
    coalesce((select sum(x.amount) from order_cost_lines x where x.sales_order_line_id = l.id), 0) + round(coalesce(ll.amount, 0), 2) as extra_costs,
    round(coalesce(ll.amount, 0), 2) as landed_costs, coalesce(ll.fx_missing, false) as landed_fx_missing,
    coalesce(ob.own_stock, false) as own_stock,
    po.currency as po_currency,
    si.amount   as po_invoice_amount
  from sales_order_lines l
  join sales_orders o on o.id = l.sales_order_id
  join order_types  t on t.code = o.order_type
  left join purchase_orders   po on po.id = l.purchase_order_id
  left join supplier_invoices si on si.purchase_order_id = po.id
  left join line_landed() ll on ll.line_id = l.id
  left join batch_items obi on obi.id = l.batch_item_id
  left join batches ob on ob.id = obi.batch_id
  cross join lateral calc_unit_cost(l.product_id, o.customer_id, o.order_type, l.unit_price,
                                    l.batch_item_id, l.cost_override, coalesce(l.line_date, o.po_date)) c
),
amounts as (
  select b.*,
    round(b.qty * b.unit_price, 2)               as revenue,
    round(b.qty * coalesce(b.unit_cost, 0), 2)   as purchase_value,
    round(b.qty * b.royalty_per_unit, 2)         as royalty_total,
    (b.purchase_order_id is not null and b.currency = b.po_currency) as counts_for_po
  from base b
),
variance as (
  -- the supplier invoice stands: its difference with the expected amount is spread over the PO's lines
  select a.*,
    case when a.counts_for_po and a.po_invoice_amount is not null then
      a.po_invoice_amount - sum(a.purchase_value) filter (where a.counts_for_po) over (partition by a.purchase_order_id)
    end as po_variance,
    sum(a.purchase_value) filter (where a.counts_for_po) over (partition by a.purchase_order_id) as po_expected,
    row_number() over (partition by a.purchase_order_id, a.counts_for_po order by a.purchase_value desc, a.id) as po_rank
  from amounts a
),
shared as (
  select v.*,
    case when v.po_variance is null or v.po_expected = 0 then 0
         else round(v.po_variance * v.purchase_value / v.po_expected, 2) end as share_raw
  from variance v
),
fixed as (
  select s.*,
    s.share_raw
      + case when s.po_variance is not null and s.po_expected <> 0 and s.po_rank = 1
             then s.po_variance - sum(s.share_raw) over (partition by s.purchase_order_id, s.counts_for_po)
             else 0 end as invoice_variance
  from shared s
)
select
  f.id, f.sales_order_id, f.line_no, f.product_id, f.purchase_order_id, f.batch_item_id,
  f.pi_number, f.order_type, f.currency, f.customer_id, f.status, f.revenue_date, f.line_date,
  f.quantity, f.quantity_cancelled, f.qty, f.unit_price, f.cost_override,
  f.unit_cost, f.cost_source, f.cost_is_final, f.cost_basis,
  (f.cost_basis is not null and f.unit_price < f.cost_basis) as below_basis,
  f.royalty_per_unit, f.extra_costs,
  f.revenue, f.purchase_value, f.royalty_total, f.invoice_variance,
  f.purchase_value + f.invoice_variance + f.royalty_total + f.extra_costs                 as total_cost,
  f.revenue - (f.purchase_value + f.invoice_variance + f.royalty_total + f.extra_costs)   as margin,
  case when f.revenue <> 0 and f.unit_cost is not null
       then round((f.revenue - (f.purchase_value + f.invoice_variance + f.royalty_total + f.extra_costs)) / f.revenue, 4)
  end as margin_pct,
  f.counts_for_po, f.notes,
  (f.unit_cost is not null) as cost_known,
  f.landed_costs, f.landed_fx_missing, f.own_stock
from fixed f;

grant select on calc_order_lines to authenticated;

create table order_line_figures as select * from calc_order_lines;
alter table order_line_figures add primary key (id);
create index on order_line_figures (sales_order_id);
create index on order_line_figures (purchase_order_id);
alter table order_line_figures enable row level security;
create policy read_all on order_line_figures for select to authenticated using ((select app_role()) is not null);
grant select on order_line_figures to authenticated;

-- one row per kind of pending work in the current transaction ('figures', 'automations')
create table figures_dirty (kind text primary key check (kind in ('figures', 'automations')));
alter table figures_dirty enable row level security;
-- everyone may see the table; Postgres isolation shows each session only its own uncommitted rows
create policy see_own on figures_dirty for select to authenticated using (true);
grant select on figures_dirty to authenticated;

create or replace function refresh_order_figures() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  lock table order_line_figures in share row exclusive mode;   -- two saves at once refresh one after the other
  delete from order_line_figures;
  insert into order_line_figures select * from calc_order_lines;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function trg_mark_dirty() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into figures_dirty values (tg_argv[0]) on conflict do nothing;
  return null;
end $$;

create or replace function trg_flush_dirty() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select from figures_dirty where kind = 'figures') then
    delete from figures_dirty where kind = 'figures';
    perform refresh_order_figures();
  end if;
  if exists (select from figures_dirty where kind = 'automations') then
    delete from figures_dirty where kind = 'automations';
    if coalesce(current_setting('app.no_automations', true), '') <> 'on' then
      begin perform run_automations(); exception when others then null; end;
    end if;
  end if;
  return null;
end $$;
create constraint trigger flush after insert on figures_dirty deferrable initially deferred
  for each row execute function trg_flush_dirty();

-- every table the calculation reads (found by walking calc_order_lines and the functions it calls), plus a few
-- neighbours that are cheap to include
do $$
declare t text;
begin
  foreach t in array array['app_settings','batch_items','batches','commission_agreements','fx_rates','landed_costs',
    'order_cost_lines','order_types','price_agreements','product_cost_rules','products','purchase_orders',
    'sales_order_lines','sales_orders','shipment_orders','supplier_invoices',
    'purchase_order_lines','shipments','customers','assemblies'] loop
    execute format('create trigger figures_dirty after insert or update or delete on %I for each statement execute function trg_mark_dirty(''figures'')', t);
    execute format('create trigger figures_dirty_truncate after truncate on %I for each statement execute function trg_mark_dirty(''figures'')', t);
  end loop;
end $$;

-- automation rules: once per transaction, at commit (replaces the per-statement triggers of 0019)
drop trigger automations on sales_orders;
drop trigger automations on sales_order_lines;
drop trigger automations on shipments;
drop trigger automations on shipment_orders;
drop trigger automations on automation_rules;
create trigger automations after insert or update on sales_orders for each statement execute function trg_mark_dirty('automations');
create trigger automations after insert or update on sales_order_lines for each statement execute function trg_mark_dirty('automations');
create trigger automations after insert or update on shipments for each statement execute function trg_mark_dirty('automations');
create trigger automations after insert on shipment_orders for each statement execute function trg_mark_dirty('automations');
create trigger automations after insert or update on automation_rules for each statement execute function trg_mark_dirty('automations');

create or replace view v_order_lines with (security_invoker = true) as
select * from order_line_figures where not exists (select from figures_dirty where kind = 'figures')
union all
select * from calc_order_lines where exists (select from figures_dirty where kind = 'figures');

create or replace function figures_drift() returns table (id uuid, problem text)
language sql stable security definer set search_path = public as $$
  select s.id, 'stored differs from the calculation' from (select * from order_line_figures except select * from calc_order_lines) s
  union all
  select c.id, 'calculation has a line that is not stored' from (select * from calc_order_lines except select * from order_line_figures) c;
$$;

revoke execute on function refresh_order_figures(), trg_mark_dirty(), trg_flush_dirty(), figures_drift() from public;
grant execute on function figures_drift() to authenticated;

do $$
begin
  if exists (select from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('refresh-order-figures', '50 2 * * *', 'select public.refresh_order_figures()');
  end if;
end $$;

select refresh_order_figures();
