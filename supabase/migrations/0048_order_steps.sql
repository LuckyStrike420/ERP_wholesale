-- =====================================================================
-- 0048: fixed follow-up steps per order (block 2).
-- - step_templates: the steps of each flow (fob, exw_factory, exw_stock, exw_assembly), per track (money, artwork,
--   assembly, logistics), with who acts (us / customer / factory), how the step completes (proof + proof_ref),
--   and its deadline (anchor + days, working or calendar days). Editable by admins.
-- - order_steps: per order only what a person (or the sync of 0049) recorded: done / skipped, assignee,
--   moved deadline, artwork revisions, the date a step was first seen done, and evidence_after (document
--   evidence only counts files uploaded after it, used by an artwork revision).
-- - sales_orders.flow (null = automatic, see order_flow()), sales_orders.steps_since (an anchor before it counts
--   from it, so the step gets its full days from go-live, and no deadline falls before it; set at go-live),
--   purchase_order_lines.sales_order_id (a component PO line bought for one order).
-- - doc slot printing_proof (artwork, on the PO, all terms).
-- - v_order_steps: per non-draft order and active template of its flow, the state of the step
--   (done / skipped / not_needed / late / open / waiting), its done date and deadline. Live from templates,
--   order_steps and the evidence that already exists (files, payments, shipment dates, PI / PO / packing list).
--   State follows the evidence, except components: once seen done (seen_done_at) they stay done.
-- Roll back: drop view v_order_steps, function order_flow, tables order_steps and step_templates, the three columns,
--            and delete doc slot printing_proof (after moving its files to another slot).
-- =====================================================================

-- ---------- columns ----------
alter table sales_orders add column flow text check (flow in ('fob','exw_factory','exw_stock','exw_assembly'));
alter table sales_orders add column steps_since date;
alter table purchase_order_lines add column sales_order_id uuid references sales_orders (id) on delete set null;
create index on purchase_order_lines (sales_order_id) where sales_order_id is not null;

-- ---------- templates ----------
create table step_templates (
  flow         text not null check (flow in ('fob','exw_factory','exw_stock','exw_assembly')),
  code         text not null,
  label        text not null check (length(trim(label)) > 0),
  track        text not null check (track in ('money','artwork','assembly','logistics')),
  sort         int  not null default 0,
  party        text not null check (party in ('us','customer','factory')),
  proof        text not null check (proof in ('made','document','payment','date','components','check')),
  proof_ref    text,
  anchor       text not null check (anchor in ('po_date','step','eta','etd','deposit_due','balance_due','payment_due')),
  anchor_step  text,
  days         int  not null default 0,
  working_days boolean not null default false,
  transport    text not null default 'any' check (transport in ('any','customer','us')),
  done_by      text references order_statuses (code),
  moves_status boolean not null default false,
  assignee     uuid references profiles (user_id) on delete set null,
  active       boolean not null default true,
  primary key (flow, code),
  check ((anchor = 'step') = (anchor_step is not null)),
  check (anchor_step is distinct from code),
  check (proof = 'check' or proof_ref is not null),
  -- add_working_days only counts forward; count back in calendar days
  check (not working_days or days >= 0)
);
alter table step_templates enable row level security;
grant select, insert, update, delete on step_templates to authenticated;
create policy read_all on step_templates for select to authenticated using ((select app_role()) is not null);
create policy write_admin_insert on step_templates for insert to authenticated with check ((select app_role()) = 'admin');
create policy write_admin_update on step_templates for update to authenticated using ((select app_role()) = 'admin') with check ((select app_role()) = 'admin');
create policy write_admin_delete on step_templates for delete to authenticated using ((select app_role()) = 'admin');
create trigger audit after insert or update or delete on step_templates for each row execute function trg_audit();

-- ---------- what was recorded per order ----------
create table order_steps (
  sales_order_id uuid not null references sales_orders (id) on delete cascade,
  code           text not null,
  done_at        date,
  done_by_user   uuid,
  seen_done_at   date,
  skipped_reason text,
  assignee       uuid references profiles (user_id) on delete set null,
  due_override   date,
  revisions      int not null default 0 check (revisions >= 0),
  evidence_after timestamptz,
  note           text,
  updated_at     timestamptz default now(),
  primary key (sales_order_id, code)
);
alter table order_steps enable row level security;
-- written only through the step functions (0049, security definer); people read
grant select on order_steps to authenticated;
create policy read_all on order_steps for select to authenticated using ((select app_role()) is not null);
create trigger audit after insert or update or delete on order_steps for each row execute function trg_audit();

-- ---------- printing proofs slot ----------
insert into doc_slots (code, label, terms, required_from, stored_on, made_in_app, po_rule, category, sort, hint) values
  ('printing_proof', 'Printing proofs', '{FOB,EXW,FCA,DAP,DDP}', null, 'purchase_order', null, 'any', 'artwork', 199,
   'Print proofs from the factory; completes the step "Printing proofs received"')
on conflict (code) do update set label = excluded.label, terms = excluded.terms, stored_on = excluded.stored_on,
  po_rule = excluded.po_rule, category = excluded.category, sort = excluded.sort, hint = excluded.hint, active = true;

-- ---------- template seed ----------
-- days: + working days when working_days, else calendar days (negative = before the anchor)
-- FOB money + artwork; exw_factory uses the same steps, its customer balance counts from the balance due date
with t (code, label, track, sort, party, proof, proof_ref, anchor, anchor_step, days, wd, transport, done_by, moves) as (values
  ('pi_sent',             'PI sent to customer',          'money',   10, 'us',       'made',     'pi',               'po_date',     null,                 1, true,  'any', 'pi_sent',          false),
  ('customer_deposit',    'Deposit from customer',        'money',   20, 'customer', 'payment',  'customer_deposit', 'deposit_due', null,                 0, false, 'any', 'deposit_received', true),
  ('factory_deposit',     'Deposit paid to factory',      'money',   30, 'us',       'payment',  'factory_deposit',  'step',        'customer_deposit',   2, true,  'any', 'in_production',    true),
  ('customer_balance',    'Balance from customer',        'money',   40, 'customer', 'payment',  'customer_balance', 'eta',         null,                -7, false, 'any', 'delivered',        false),
  ('factory_balance',     'Balance paid to factory',      'money',   50, 'us',       'payment',  'factory_balance',  'step',        'customer_balance',   2, true,  'any', 'delivered',        false),
  ('po_to_factory',       'PO sent to factory',           'artwork', 10, 'us',       'made',     'purchase_order',   'po_date',     null,                 2, true,  'any', 'in_production',    false),
  ('proofs_in',           'Printing proofs received',     'artwork', 20, 'factory',  'document', 'artwork',          'step',        'po_to_factory',      7, false, 'any', 'in_production',    false),
  ('proofs_to_customer',  'Proofs sent to customer',      'artwork', 30, 'us',       'check',    null,               'step',        'proofs_in',          1, true,  'any', 'in_production',    false),
  ('customer_approval',   'Customer approved artwork',    'artwork', 40, 'customer', 'check',    null,               'step',        'proofs_to_customer', 3, true,  'any', 'in_production',    false),
  ('approval_to_factory', 'Approval sent to factory',     'artwork', 50, 'us',       'check',    null,               'step',        'customer_approval',  1, true,  'any', 'in_production',    false)
)
insert into step_templates (flow, code, label, track, sort, party, proof, proof_ref, anchor, anchor_step, days, working_days, transport, done_by, moves_status)
select f.flow, t.code, t.label, t.track, t.sort, t.party, t.proof, t.proof_ref,
       case when f.flow = 'exw_factory' and t.code = 'customer_balance' then 'balance_due' else t.anchor end,
       t.anchor_step,
       case when f.flow = 'exw_factory' and t.code = 'customer_balance' then 0 else t.days end,
       t.wd, t.transport, t.done_by, t.moves
  from (values ('fob'), ('exw_factory')) f(flow) cross join t;

-- FOB logistics
insert into step_templates (flow, code, label, track, sort, party, proof, proof_ref, anchor, anchor_step, days, working_days, transport, done_by, moves_status) values
  ('fob', 'erd_known',               'ERD received from factory',            'logistics', 10, 'factory',  'date',     'ready_date',   'step', 'factory_deposit',          7, false, 'any', 'ready_to_ship', false),
  ('fob', 'erd_to_customer',         'ERD passed to customer',               'logistics', 20, 'us',       'check',    null,           'step', 'erd_known',                1, true,  'any', 'ready_to_ship', false),
  ('fob', 'forwarder_from_customer', 'Forwarder details from customer',      'logistics', 30, 'customer', 'date',     'forwarder',    'step', 'erd_to_customer',          3, true,  'any', 'ready_to_ship', false),
  ('fob', 'forwarder_to_factory',    'Forwarder details sent to factory',    'logistics', 40, 'us',       'check',    null,           'step', 'forwarder_from_customer',  1, true,  'any', 'ready_to_ship', false),
  ('fob', 'docs_to_customer',        'Packing list and CI sent to customer', 'logistics', 50, 'us',       'made',     'packing_list', 'etd',  null,                      -3, false, 'any', 'shipped',       false),
  ('fob', 'draft_bl_checked',        'Draft B/L checked against packing list','logistics', 60, 'us',      'check',    null,           'etd',  null,                      -1, false, 'any', 'shipped',       false),
  ('fob', 'etd_eta_known',           'ETD and ETA known',                    'logistics', 70, 'factory',  'date',     'eta',          'step', 'erd_known',                3, true,  'any', 'shipped',       true),
  ('fob', 'telex_release',           'Telex release',                        'logistics', 80, 'factory',  'document', 'telex_bl',     'eta',  null,                      -2, false, 'any', 'delivered',     false);

-- exw_stock and exw_assembly money track
insert into step_templates (flow, code, label, track, sort, party, proof, proof_ref, anchor, anchor_step, days, working_days, transport, done_by, moves_status)
select f, x.* from unnest(array['exw_stock','exw_assembly']) f cross join (values
  ('customer_po',   'Customer PO on file',   'money', 10, 'customer', 'document', 'customer_po',   'po_date',     null::text, 0, false, 'any', 'pi_sent',       false),
  ('pi_sent',       'PI sent to customer',   'money', 20, 'us',       'made',     'pi',            'po_date',     null,       1, true,  'any', 'pi_sent',       false),
  ('customer_paid', 'Payment from customer', 'money', 30, 'customer', 'payment',  'customer_paid', 'payment_due', null,       0, false, 'any', 'ready_to_ship', false)
) x;

-- exw_factory: goods into NL first
insert into step_templates (flow, code, label, track, sort, party, proof, proof_ref, anchor, anchor_step, days, working_days, transport, done_by, moves_status) values
  ('exw_factory', 'goods_in_nl', 'Goods received in NL', 'logistics', 5, 'factory', 'check', null, 'step', 'factory_deposit', 30, false, 'any', 'ready_to_ship', false);

-- exw_assembly: components and assembly
insert into step_templates (flow, code, label, track, sort, party, proof, proof_ref, anchor, anchor_step, days, working_days, transport, done_by, moves_status) values
  ('exw_assembly', 'components_ordered', 'Components ordered',  'assembly', 10, 'us',      'components', 'ordered',  'po_date', null,                  2, true,  'any', 'in_production', false),
  ('exw_assembly', 'components_in',      'Components received', 'assembly', 20, 'factory', 'components', 'received', 'step',    'components_ordered', 14, false, 'any', 'in_production', false),
  ('exw_assembly', 'assembled',          'Assembly done',       'assembly', 30, 'us',      'check',      null,       'step',    'components_in',       3, true,  'any', 'ready_to_ship', false);

-- the shared EXW hand-over steps; pallets_ready is anchored per flow
insert into step_templates (flow, code, label, track, sort, party, proof, proof_ref, anchor, anchor_step, days, working_days, transport, done_by, moves_status)
select f.flow, x.code, x.label, 'logistics', x.sort, x.party, x.proof, x.proof_ref, 'step',
       coalesce(x.anchor_step, f.first_anchor), coalesce(x.days, f.first_days), x.wd, x.transport, x.done_by, x.moves
  from (values ('exw_stock', 'customer_paid', 2), ('exw_factory', 'goods_in_nl', 2), ('exw_assembly', 'assembled', 1)) f(flow, first_anchor, first_days)
  cross join (values
  ('pallets_ready',         'Pallets ready',                             10, 'us',       'check',    null::text,          null::text,     null::int, true,  'any',      'ready_to_ship', true),
  ('packing_docs',          'Packing list and CI made',                  20, 'us',       'made',     'packing_list',      'pallets_ready', 0,        true,  'any',      'ready_to_ship', false),
  ('pickup_planned',        'Pick-up planned with customer''s forwarder', 30, 'us',      'check',    null,                'pallets_ready', 2,        true,  'customer', 'shipped',       false),
  ('transport_booked',      'Transport booked',                          30, 'us',       'check',    null,                'pallets_ready', 2,        true,  'us',       'shipped',       false),
  ('signed_cmr',            'Signed CMR',                                40, 'us',       'document', 'cmr',               'pallets_ready', 3,        true,  'any',      'shipped',       true),
  ('delivered_to_customer', 'Delivered to customer',                     50, 'us',       'check',    null,                'signed_cmr',    3,        true,  'us',       'delivered',     false),
  ('proof_of_delivery',     'Proof of delivery',                         60, 'customer', 'document', 'pol',               'signed_cmr',    5,        false, 'any',      'delivered',     true),
  ('transport_invoice',     'Transport invoice received',                70, 'factory',  'document', 'transport_invoice', 'signed_cmr',   14,        false, 'us',       'delivered',     false)
) x(code, label, sort, party, proof, proof_ref, anchor_step, days, wd, transport, done_by, moves);

-- ---------- which flow an order follows ----------
create or replace function order_flow(p_order uuid) returns text
language sql stable security invoker set search_path = public as $$
  select coalesce(o.flow,
    case when coalesce(o.incoterm, o.order_type) = 'FOB' then 'fob'
         when exists (select 1 from sales_order_lines l join product_recipes r on r.product_id = l.product_id where l.sales_order_id = o.id) then 'exw_assembly'
         when exists (select 1 from sales_order_lines l where l.sales_order_id = o.id and l.purchase_order_id is not null) then 'exw_factory'
         else 'exw_stock' end)
    from sales_orders o where o.id = p_order
$$;
revoke execute on function order_flow(uuid) from public;
grant execute on function order_flow(uuid) to authenticated;

-- ---------- the steps of each order ----------
-- Speed: v_orders and the PO figures are read once per order (lateral, filtered on the order), evidence that
-- belongs to one kind of step is only looked up for steps of that kind. No v_attention / v_order_flags / v_open_items.
create or replace view v_order_steps with (security_invoker = true) as
with ord as (
  select o.id, o.pi_number, o.customer_id, c.name as customer_name, o.status, o.steps_since, o.po_date, o.pi_date,
         coalesce(o.payment_days, 0) as payment_days,   -- as in v_orders (which does not show it)
         (o.status not in ('completed','cancelled')) as order_open,
         order_flow(o.id) as flow,
         -- the same rule as v_order_delivery.we_arrange_transport
         case when coalesce(o.incoterm, o.order_type) in ('DAP','DDP') then 'us' else 'customer' end as transport
    from sales_orders o
    join customers c on c.id = o.customer_id
   where o.status <> 'draft'
),
ofig as (
  select d.*, v.deposit_due, v.deposit_outstanding, v.outstanding, v.deposit_pct, v.last_payment_date,
         v.deposit_due_date, v.balance_due_date, tol.tol,
         sh.ready_date, sh.etd, sh.eta, sh.has_forwarder,
         po.po_count, po.first_po_date, po.deposits_paid, po.deposits_none, po.all_paid, po.last_po_payment, po.po_deposit_on,
         pl.packing_list_on, dep.deposit_on, comp.*
    from ord d
    cross join (select setting_num('payment_tolerance') as tol) tol
    cross join lateral (select v.deposit_due, v.deposit_outstanding, v.outstanding, v.deposit_pct, v.last_payment_date,
                               v.deposit_due_date, v.balance_due_date
                          from v_orders v where v.id = d.id) v
    cross join lateral (select max(s.ready_date) as ready_date, max(s.etd) as etd, max(s.eta) as eta,
                               bool_or(length(trim(coalesce(s.forwarder, ''))) > 0) as has_forwarder
                          from shipment_orders x join shipments s on s.id = x.shipment_id where x.sales_order_id = d.id) sh
    cross join lateral (select count(*) as po_count, min(p.po_date) as first_po_date,
                               bool_and(p.deposit_outstanding <= tol.tol) as deposits_paid, bool_and(p.deposit_due = 0) as deposits_none,
                               bool_and(p.fully_paid) as all_paid, max(p.last_payment_date) as last_po_payment,
                               max(pd.deposit_on) as po_deposit_on
                          from v_purchase_orders p
                          -- per PO, the day the running sum of its payments reached its deposit (like the customer deposit);
                          -- the order's factory deposit is done on the latest of those days, so a later balance payment does not move it
                          left join lateral (select min(r.payment_date) as deposit_on from (
                                 select y.payment_date, sum(a.amount) over (order by y.payment_date, y.created_at, a.id) as running
                                   from payment_allocations a join payments y on y.id = a.payment_id
                                  where a.purchase_order_id = p.id and y.voided_at is null and p.deposit_due > 0) r
                                where r.running >= p.deposit_due - tol.tol) pd on true
                         where p.id in (select l.purchase_order_id from sales_order_lines l where l.sales_order_id = d.id and l.purchase_order_id is not null)) po
    cross join lateral (select min(g.created_at)::date as packing_list_on
                          from generated_documents g where g.sales_order_id = d.id and g.doc_type = 'packing_list') pl
    -- the day the running sum of the order's payments reached the deposit
    cross join lateral (select min(r.payment_date) as deposit_on from (
                          select p.payment_date, sum(a.amount) over (order by p.payment_date, p.created_at, a.id) as running
                            from payment_allocations a join payments p on p.id = a.payment_id
                           where a.sales_order_id = d.id and p.voided_at is null and v.deposit_due > 0) r
                         where r.running >= v.deposit_due - tol.tol) dep
    -- components (assembly flows only): PO lines bought for this order, and whether stock covers the recipe
    cross join lateral (select
           count(*) as comp_lines,
           count(*) filter (where not exists (select 1 from batch_items bi where bi.purchase_order_line_id = x.id)) as comp_unreceived,
           min(cp.po_date) as comp_ordered_on,
           (select max(b.received_date) from batch_items bi join batches b on b.id = bi.batch_id
             where bi.purchase_order_line_id in (select y.id from purchase_order_lines y where y.sales_order_id = d.id)) as comp_received_on
          from purchase_order_lines x join purchase_orders cp on cp.id = x.purchase_order_id
         where x.sales_order_id = d.id and d.flow = 'exw_assembly') cl
    cross join lateral (select count(*) > 0 and bool_and(coalesce(st.stock, 0) >= n.needed) as comp_from_stock
          from (select r.component_id, sum(r.qty_per_unit * (l.quantity - l.quantity_cancelled)) as needed
                  from sales_order_lines l join product_recipes r on r.product_id = l.product_id
                 where l.sales_order_id = d.id and d.flow = 'exw_assembly' group by 1) n
          left join lateral (select sum(s.stock) as stock from v_batch_item_stock s where s.product_id = n.component_id) st on true) cs
    cross join lateral (select cl.comp_lines, cl.comp_unreceived, cl.comp_ordered_on, cl.comp_received_on, cs.comp_from_stock) comp
),
step as (
  select f.*, t.track, t.sort, t.code, t.label, t.party, t.proof, t.proof_ref, t.anchor, t.anchor_step, t.days, t.working_days,
         t.assignee as default_assignee,
         os.done_at, os.seen_done_at, os.skipped_reason as os_skipped_reason, os.assignee as os_assignee, os.due_override,
         os.revisions as os_revisions, os.note as os_note, os.evidence_after
    from ofig f
    join step_templates t on t.flow = f.flow and t.active and t.transport in ('any', f.transport)
    left join order_steps os on os.sales_order_id = f.id and os.code = t.code
),
ev as (
  -- evidence: done? on which date? not needed? a note?
  select s.*, e.*
    from step s
    -- a file in the slot on the order, its shipment or its PO; 'artwork' = any artwork slot
    left join lateral (select min(a.created_at)::date as first_on from (
             select a.slot, a.created_at from attachments a where a.entity_table = 'sales_orders' and a.entity_id = s.id
             union all
             select a.slot, a.created_at from shipment_orders x join attachments a on a.entity_table = 'shipments' and a.entity_id = x.shipment_id
              where x.sales_order_id = s.id
             union all
             select a.slot, a.created_at from (select distinct l.purchase_order_id from sales_order_lines l
                                                where l.sales_order_id = s.id and l.purchase_order_id is not null) l
               join attachments a on a.entity_table = 'purchase_orders' and a.entity_id = l.purchase_order_id) a
           where s.proof = 'document'
             and (a.slot = s.proof_ref or (s.proof_ref = 'artwork' and a.slot in (select ds.code from doc_slots ds where ds.category = 'artwork')))
             and (s.evidence_after is null or a.created_at > s.evidence_after)) doc on true
    cross join lateral (select
        case s.proof
          when 'made' then case s.proof_ref
                             when 'pi' then s.pi_number is not null and s.status <> 'draft'
                             when 'purchase_order' then s.po_count > 0
                             when 'packing_list' then s.packing_list_on is not null
                             else false end
          when 'document' then doc.first_on is not null
          when 'payment' then case s.proof_ref
                                when 'customer_deposit' then s.deposit_due > 0 and s.deposit_outstanding <= s.tol
                                when 'customer_balance' then s.outstanding <= s.tol
                                when 'customer_paid' then s.outstanding <= s.tol
                                when 'factory_deposit' then s.po_count > 0 and s.deposits_paid
                                when 'factory_balance' then s.po_count > 0 and s.all_paid
                                else false end
          when 'date' then case s.proof_ref
                             when 'ready_date' then s.ready_date is not null
                             when 'etd' then s.etd is not null
                             when 'eta' then s.eta is not null
                             when 'forwarder' then coalesce(s.has_forwarder, false)
                             else false end
          when 'components' then case s.proof_ref
                                   when 'ordered' then s.comp_lines > 0 or coalesce(s.comp_from_stock, false)
                                   when 'received' then (s.comp_lines > 0 and s.comp_unreceived = 0) or coalesce(s.comp_from_stock, false)
                                   else false end
          else false end as ev_done,
        case s.proof
          when 'made' then case s.proof_ref when 'pi' then s.pi_date when 'purchase_order' then s.first_po_date when 'packing_list' then s.packing_list_on end
          when 'document' then doc.first_on
          when 'payment' then case s.proof_ref
                                when 'customer_deposit' then s.deposit_on
                                when 'customer_balance' then s.last_payment_date
                                when 'customer_paid' then s.last_payment_date
                                when 'factory_deposit' then s.po_deposit_on
                                when 'factory_balance' then s.last_po_payment end
          when 'components' then case
                                   when s.proof_ref = 'ordered' and s.comp_lines > 0 then s.comp_ordered_on
                                   when s.proof_ref = 'received' and s.comp_lines > 0 and s.comp_unreceived = 0 then s.comp_received_on end
          end as ev_on,
        case s.proof || ':' || coalesce(s.proof_ref, '')
          when 'payment:customer_deposit' then s.deposit_due = 0
          when 'payment:customer_balance' then s.deposit_pct >= 1
          when 'payment:factory_deposit' then s.po_count > 0 and s.deposits_none
          else false end as ev_not_needed,
        case when s.proof = 'components'
              and not (s.comp_lines > 0 and (s.proof_ref = 'ordered' or s.comp_unreceived = 0))
              and (coalesce(s.comp_from_stock, false) or s.seen_done_at is not null) then 'from stock' end as ev_note
      ) e

),
base as (
  select e.*,
    case when e.status = 'completed' then 'done'
         when e.status = 'cancelled' then 'skipped'
         when e.done_at is not null then 'done'                -- marked by hand (or assumed at go-live)
         when e.os_skipped_reason is not null then 'skipped'
         when coalesce(e.ev_not_needed, false) then 'not_needed'  -- before the evidence: a 0 deposit is also "paid"
         when coalesce(e.ev_done, false) then 'done'
         -- components once seen done (from stock or PO lines) stay done: the assembly later uses that stock
         when e.proof = 'components' and e.seen_done_at is not null then 'done'
    end as settled,
    -- the start date of every anchor except 'step' (that one needs the other step, see final)
    case e.anchor
      when 'po_date' then e.po_date
      when 'eta' then e.eta
      when 'etd' then e.etd
      when 'deposit_due' then coalesce(e.deposit_due_date, e.pi_date + 7)
      when 'balance_due' then e.balance_due_date
      when 'payment_due' then coalesce(e.deposit_due_date, e.balance_due_date, e.pi_date + e.payment_days)
    end as own_anchor_on
    from ev e
),
dated as (
  select b.*,
    case when b.settled = 'done' then coalesce(b.done_at, b.ev_on, b.seen_done_at, app_today()) end as done_on
    from base b
),
-- A step anchor counts from the day that step was done. When that step is skipped or not needed, it counts from that
-- step's own deadline (own_due); not done and still needed, or no deadline either = no deadline yet (waiting).
-- Windows (not self-joins) keep a filter on the order (or on order_open / customer) pushed down to the base tables.
mapped as (
  select d.*, jsonb_object_agg(d.code, d.done_on) over (partition by d.id, d.order_open, d.customer_id) as done_map
    from dated d
),
own_due as (
  select m.*,
    coalesce(m.due_override,
      case when an.anchor_on is not null then
        greatest(case when m.working_days then add_working_days(an.anchor_on, m.days) else an.anchor_on + m.days end, m.steps_since) end) as own_due
    from mapped m
    -- an anchor before steps_since counts from steps_since (go-live): the step gets its full days from there
    -- (greatest ignores nulls, so a missing anchor stays missing: case on the raw anchor first)
    cross join lateral (select case when m.anchor = 'step' then (m.done_map ->> m.anchor_step)::date else m.own_anchor_on end as raw_on) an0
    cross join lateral (select case when an0.raw_on is not null then greatest(an0.raw_on, m.steps_since) end as anchor_on) an
),
passed as (
  select o.*, jsonb_object_agg(o.code, case when o.settled in ('skipped','not_needed') then o.own_due end)
                over (partition by o.id, o.order_open, o.customer_id) as passed_map
    from own_due o
),
final as (
  select p.*,
    case when p.anchor = 'step' and p.due_override is null and (p.done_map ->> p.anchor_step) is null and (p.passed_map ->> p.anchor_step) is not null
         then greatest(case when p.working_days then add_working_days(greatest((p.passed_map ->> p.anchor_step)::date, p.steps_since), p.days)
                            else greatest((p.passed_map ->> p.anchor_step)::date, p.steps_since) + p.days end, p.steps_since)
         else p.own_due end as due_date
    from passed p
)
select
  f.id as sales_order_id, f.pi_number, f.customer_id, f.customer_name, f.status as order_status, f.order_open, f.flow,
  f.track, f.sort, f.code, f.label, f.party, f.proof, f.proof_ref,
  coalesce(f.settled, case when f.due_date is null then 'waiting' when f.due_date < app_today() then 'late' else 'open' end) as state,
  f.done_on, f.due_date,
  coalesce(f.os_assignee, f.default_assignee) as assignee, pr.full_name as assignee_name,
  coalesce(f.os_revisions, 0) as revisions,
  case when f.settled = 'skipped' then coalesce(f.os_skipped_reason, case when f.status = 'cancelled' then 'Order cancelled' end) end as skipped_reason,
  coalesce(f.os_note, f.ev_note) as note,
  case when f.proof = 'document' then case when f.proof_ref = 'artwork' then 'printing_proof' else f.proof_ref end end as slot
from final f
left join profiles pr on pr.user_id = coalesce(f.os_assignee, f.default_assignee);
grant select on v_order_steps to authenticated;
