-- =====================================================================
-- 0040: commissions for introducers / advisors.
-- An advisor who brought us a customer gets a percentage of what that customer orders (order value excl. VAT).
-- - agents: who gets commission (a person or company)
-- - commission_agreements: agent + customer + percentage, valid from / to (by the order's PO date, else PI date)
-- - commission_payouts: what we paid the agent, per order
-- - v_order_commissions: per order: commission due, paid, open, and whether the customer has paid (then it is to pay)
-- - the commission counts as a cost in the order's margin: line_landed() adds each line's share
--   (so it lands in extra_costs of v_order_lines, like the landed costs)
-- - Attention item "Commission to pay" once the customer has paid and the agent not yet
-- Roll back: re-create line_landed (0032) and v_attention (0039); drop the view and the three tables.
-- =====================================================================
create table agents (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(trim(name)) > 0),
  email      text,
  country    text,
  notes      text,
  created_at timestamptz not null default now()
);
create table commission_agreements (
  id          uuid primary key default gen_random_uuid(),
  agent_id    uuid not null references agents (id) on delete cascade,
  customer_id uuid not null references customers (id) on delete cascade,
  pct         numeric(6,4) not null check (pct > 0 and pct < 0.5),
  valid_from  date,
  valid_to    date,
  notes       text,
  created_at  timestamptz not null default now(),
  check (valid_to is null or valid_from is null or valid_to >= valid_from)
);
create index on commission_agreements (customer_id);
create table commission_payouts (
  id             uuid primary key default gen_random_uuid(),
  agent_id       uuid not null references agents (id) on delete cascade,
  sales_order_id uuid not null references sales_orders (id) on delete cascade,
  amount         numeric(14,2) not null check (amount <> 0),
  paid_on        date not null default app_today(),
  reference      text,
  created_at     timestamptz not null default now()
);
create index on commission_payouts (sales_order_id);

do $$ declare t text; begin
  foreach t in array array['agents','commission_agreements','commission_payouts'] loop
    execute format('alter table %I enable row level security', t);
    execute format('grant select, insert, update, delete on %I to authenticated', t);
    execute format('create policy read_all on %I for select to authenticated using ((select app_role()) is not null)', t);
    execute format('create policy write_insert on %I for insert to authenticated with check ((select app_role()) in (''admin'',''finance'',''operations''))', t);
    execute format('create policy write_update on %I for update to authenticated using ((select app_role()) in (''admin'',''finance'',''operations'')) with check ((select app_role()) in (''admin'',''finance'',''operations''))', t);
    execute format('create policy write_delete on %I for delete to authenticated using ((select app_role()) in (''admin'',''finance'',''operations''))', t);
    execute format('create trigger audit after insert or update or delete on %I for each row execute function trg_audit()', t);
  end loop;
end $$;

-- commission per order line (order currency): the line's sales value × the agreement's %
create view v_line_commission with (security_invoker = true) as
select l.id as line_id, l.sales_order_id, a.id as agreement_id, a.agent_id, a.pct,
       round(case when o.status = 'cancelled' then 0 else l.quantity - l.quantity_cancelled end * l.unit_price * a.pct, 2) as amount
  from sales_order_lines l
  join sales_orders o on o.id = l.sales_order_id
  join commission_agreements a on a.customer_id = o.customer_id
   and (a.valid_from is null or coalesce(o.po_date, o.pi_date, app_today()) >= a.valid_from)
   and (a.valid_to   is null or coalesce(o.po_date, o.pi_date, app_today()) <= a.valid_to)
 where o.status not in ('draft','cancelled');
grant select on v_line_commission to authenticated;

-- landed costs plus commission per line, planned on its own (see 0032)
create or replace function line_landed()
returns table (line_id uuid, amount numeric, fx_missing boolean)
language plpgsql stable security invoker set search_path = public
rows 50
as $$
begin
  return query
    select x.line_id, sum(x.amount), bool_or(x.fx_missing)
      from (select v.line_id, v.amount, v.fx_missing from v_line_landed v
            union all
            select c.line_id, c.amount, false from v_line_commission c) x
     group by x.line_id;
end $$;

create view v_order_commissions with (security_invoker = true) as
with c as (
  select sales_order_id, agent_id, max(pct) as pct, sum(amount) as amount
    from v_line_commission group by 1, 2
),
p as (select sales_order_id, agent_id, sum(amount) as paid, max(paid_on) as last_paid_on from commission_payouts group by 1, 2)
select coalesce(c.sales_order_id, p.sales_order_id) as sales_order_id, coalesce(c.agent_id, p.agent_id) as agent_id, ag.name as agent_name,
       o.pi_number, o.customer_id, o.customer_name, o.currency, o.status, o.po_date, o.order_value,
       c.pct, coalesce(c.amount, 0) as amount, coalesce(p.paid, 0) as paid, coalesce(c.amount, 0) - coalesce(p.paid, 0) as open,
       p.last_paid_on, (o.outstanding <= 0.01) as customer_paid,
       (coalesce(c.amount, 0) - coalesce(p.paid, 0) > 0.004 and o.outstanding <= 0.01) as to_pay
  from c full join p on p.sales_order_id = c.sales_order_id and p.agent_id = c.agent_id
  join agents ag on ag.id = coalesce(c.agent_id, p.agent_id)
  join v_orders o on o.id = coalesce(c.sales_order_id, p.sales_order_id);
grant select on v_order_commissions to authenticated;

create or replace view v_attention with (security_invoker = true) as
with ol as materialized (select * from v_order_lines),
     so as materialized (select * from v_orders),
     pos as materialized (select * from v_purchase_orders)
-- order lines (the Excel "Check" column, minus the checks foreign keys make impossible)
select 'error' as severity, 'cost_missing' as code, 'sales_order_lines' as entity, l.id as entity_id,
       coalesce(l.pi_number, 'draft') as reference, 'Purchase price missing for ' || p.name as message
  from ol l join products p on p.id = l.product_id
 where l.unit_cost is null and l.status <> 'cancelled'
union all
select 'warning', 'below_basis', 'sales_order_lines', l.id, coalesce(l.pi_number, 'draft'),
       'Sale price ' || l.unit_price || ' is below the cost basis ' || l.cost_basis || ' for ' || p.name
  from ol l join products p on p.id = l.product_id
 where l.below_basis and l.status <> 'cancelled'
union all
select 'warning', 'price_differs_from_agreement', 'sales_order_lines', l.id, coalesce(l.pi_number, 'draft'),
       'Price differs from the customer''s price agreement for ' || p.name
  from ol l join products p on p.id = l.product_id
 where l.status <> 'cancelled'
   and exists (select 1 from price_agreements a
                where a.product_id = l.product_id and a.customer_id = l.customer_id and a.order_type = l.order_type
                  and (a.valid_from is null or l.revenue_date is null or a.valid_from <= l.revenue_date)
                  and (a.valid_to   is null or l.revenue_date is null or a.valid_to   >= l.revenue_date))
   and not exists (select 1 from price_agreements a
                where a.product_id = l.product_id and a.customer_id = l.customer_id and a.order_type = l.order_type
                  and round(a.sale_price, 4) = round(l.unit_price, 4)
                  and (a.valid_from is null or l.revenue_date is null or a.valid_from <= l.revenue_date)
                  and (a.valid_to   is null or l.revenue_date is null or a.valid_to   >= l.revenue_date))
union all
select 'warning', 'fob_from_stock', 'sales_order_lines', l.id, coalesce(l.pi_number, 'draft'), 'FOB line sold from NL stock?'
  from ol l where l.order_type = 'FOB' and l.batch_item_id is not null and l.status <> 'cancelled'
union all
select 'warning', 'stock_sale_without_po', 'sales_order_lines', l.id, coalesce(l.pi_number, 'draft'), 'Sold from NL stock, no PO to the supplier yet'
  from ol l where l.batch_item_id is not null and l.purchase_order_id is null and l.qty > 0 and not l.own_stock
union all
select 'error', 'negative_stock', 'batch_items', s.batch_item_id, s.batch_number, 'Negative stock for ' || s.product_name
  from v_batch_item_stock s where s.stock < 0
union all
select 'warning', 'batch_empty', 'batches', b.batch_id, b.batch_number, 'Batch has no products yet'
  from v_batch_stock b where b.product_count = 0
-- orders
union all
select 'warning', 'draft_order', 'sales_orders', o.id, o.customer_name, 'Order has no PI# yet'
  from so o where o.status = 'draft'
union all
select 'warning', 'order_incomplete', 'sales_orders', o.id, coalesce(o.pi_number, o.customer_name),
       'Missing: ' || concat_ws(', ', case when o.line_count = 0 then 'order lines' end,
                                      case when o.po_date is null then 'PO date' end,
                                      case when o.customer_po is null then 'customer PO#' end)
  from so o where o.status <> 'cancelled' and (o.line_count = 0 or o.po_date is null or o.customer_po is null)
union all
select 'error', 'receivable_overdue', 'sales_orders', o.id, o.pi_number,
       o.currency || ' ' || o.overdue_amount || ' overdue by ' || o.days_late || ' days'
  from so o where o.overdue_amount > 0
union all
select 'warning', 'exw_payment_reminder', 'sales_orders', o.id, o.pi_number,
       'EXW order unpaid since ' || o.reminder_date || ': ' || o.currency || ' ' || o.outstanding
  from so o where o.reminder_due
union all
select 'warning', 'deposit_missing', 'sales_orders', o.id, o.pi_number,
       'Status is "' || o.status || '" but the deposit is not fully received'
  from so o where o.status_rank >= 40 and o.status not in ('cancelled') and o.deposit_outstanding > 0.01
   -- 0039: only a deposit that is paid before the goods go (counted from the order, PI or PO date); a payment after
   --        invoice, delivery, ETD or ETA is credit, not a missing deposit
   and (o.payment_term_id is null or exists (select 1 from payment_terms pt where pt.id = o.payment_term_id
                                              and coalesce(pt.deposit_anchor, 'order_date') in ('order_date','pi_date','po_date')))
union all
select 'info', 'waiting_for_eta', 'sales_orders', o.id, o.pi_number, 'FOB balance has no due date: ETA unknown'
  from so o where o.order_type = 'FOB' and o.status in ('shipped','delivered') and o.balance_due_date is null and o.outstanding > 0.01
union all
select 'info', 'ready_to_complete', 'sales_orders', o.id, o.pi_number, 'Paid and invoiced: can be set to completed'
  from so o where o.paid_and_invoiced and o.is_open and o.status <> 'draft' and o.total_receivable > 0
union all
select 'warning', 'customer_overpaid', 'sales_orders', o.id, o.pi_number, 'Overpaid by ' || o.currency || ' ' || (-o.outstanding)
  from so o where o.payment_status = 'overpaid'
-- purchase orders
union all
select 'warning', 'supplier_invoice_differs', 'purchase_orders', po.id, po.po_number,
       'Supplier invoice differs from expected by ' || po.currency || ' ' || po.invoice_difference
  from pos po where abs(coalesce(po.invoice_difference, 0)) > 0.01
union all
select 'error', 'payable_overdue', 'purchase_orders', po.id, po.po_number,
       po.currency || ' ' || po.overdue_amount || ' overdue by ' || po.days_late || ' days'
  from pos po where po.overdue_amount > 0
union all
select 'info', 'po_without_due_dates', 'purchase_orders', po.id, po.po_number, 'No payment due dates set on this PO'
  from pos po where po.outstanding > 0.01 and po.deposit_due_date is null and po.balance_due_date is null
union all
select 'warning', 'po_without_lines', 'purchase_orders', po.id, po.po_number, 'No order lines linked to this PO'
  from pos po where po.line_count = 0
-- shipments
union all
select 'warning', 'shipment_awaiting_info', 'shipments', s.id, coalesce(s.pi_numbers, s.po_numbers), 'Shipment has no ETD/ETA'
  from v_shipments s where s.status = 'awaiting_info'
union all
select 'warning', 'below_moq', 'sales_order_lines', l.id, coalesce(l.pi_number, 'draft'),
       'Quantity ' || l.qty || ' is below the MOQ of ' || m.moq || ' in the price agreement for ' || p.name
  from ol l join products p on p.id = l.product_id
 cross join lateral (select a.moq from price_agreements a
                      where a.product_id = l.product_id and a.order_type = l.order_type and a.moq is not null
                        and round(a.sale_price, 4) = round(l.unit_price, 4)
                        and (a.customer_id = l.customer_id or a.customer_id is null)
                        and (a.valid_from is null or l.revenue_date is null or a.valid_from <= l.revenue_date)
                        and (a.valid_to   is null or l.revenue_date is null or a.valid_to   >= l.revenue_date)
                      order by (a.customer_id is null), a.valid_from desc nulls last limit 1) m
 where l.status not in ('completed','cancelled') and l.qty > 0 and l.qty < m.moq
union all
select 'warning', 'shipped_without_shipment', 'sales_orders', o.id, o.pi_number,
       'Status is "' || o.status || '" but no shipment is linked to this order'
  from so o
 where o.status in ('shipped','delivered')
   and not exists (select 1 from shipment_orders x where x.sales_order_id = o.id)
-- 0033: DAP / DDP: we arrange the transport, so its cost belongs in the margin
union all
select 'warning', 'transport_cost_missing', 'sales_orders', d.sales_order_id, coalesce(d.pi_number, 'draft'),
       d.incoterm || ': we arrange the transport, but no transport cost is entered yet'
  from v_order_delivery d where d.transport_missing
-- 0036: a document that is needed by now and not uploaded (and not marked "not needed")
union all
select 'warning', 'document_missing', 'sales_orders', d.sales_order_id, coalesce(d.pi_number, 'draft'), d.label || ' missing'
  from v_order_doc_slots d where d.due_now and d.state = 'missing' and d.status not in ('completed','cancelled')
union all
select 'info', 'early_discount_to_book', 'sales_orders', o.id, o.pi_number,
       'Paid within the discount term: book the ' || round(o.discount_pct * 100, 1) || '% discount (' || o.currency || ' ' || o.outstanding || ')'
  from so o where o.discount_to_book
union all
select 'info', 'commission_to_pay', 'sales_orders', c.sales_order_id, c.pi_number,
       'Customer has paid: commission ' || c.currency || ' ' || c.open || ' to pay to ' || c.agent_name
  from v_order_commissions c where c.to_pay;

