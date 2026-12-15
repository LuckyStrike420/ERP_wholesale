-- 0054 Payments per order (block 3): the factory side of every open order, and the totals for the Payments page.
-- Roll back: drop view v_money_totals, v_money_pos;
--
-- v_money_pos: one row per (order, PO on its lines) for every order that is not draft or cancelled, plus one row
-- per open PO without such an order (stock, components, or its order was cancelled). "To pass on" follows the step rules in 0048:
-- the factory deposit after the customer deposit, the factory balance after the customer balance.
-- A PO shared by several orders waits for all of them, and is counted once in the totals.

create view v_money_pos with (security_invoker = true) as
with tol as (select setting_num('payment_tolerance') as tol),
-- every order that still counts (not draft, not cancelled), completed ones too: a completed order is paid by the
-- customer, but its factory balance can still be open, and that money is to pass on
open_o as (
  select id, pi_number, deposit_outstanding, outstanding from v_orders where status not in ('draft', 'cancelled')
),
-- an order's POs: those on its lines, and those whose own lines (components) are linked to it (0048)
link as (
  select l.sales_order_id, l.purchase_order_id
    from sales_order_lines l join open_o o on o.id = l.sales_order_id
   where l.purchase_order_id is not null
  union
  select x.sales_order_id, x.purchase_order_id
    from purchase_order_lines x join open_o o on o.id = x.sales_order_id
),
per_po as (
  select k.purchase_order_id,
         bool_and(o.deposit_outstanding <= t.tol) as deposits_in,
         bool_and(o.outstanding <= t.tol) as all_in,
         array_agg(o.pi_number order by o.pi_number) as pis
    from link k join open_o o on o.id = k.sales_order_id cross join tol t
   group by 1
),
r as (
  select k.sales_order_id, o.pi_number, k.purchase_order_id, pp.deposits_in, pp.all_in,
         nullif(array_to_string(array_remove(pp.pis, o.pi_number), ', '), '') as shared_with
    from link k join open_o o on o.id = k.sales_order_id join per_po pp on pp.purchase_order_id = k.purchase_order_id
  union all
  select null, null, p.id, false, false, null
    from v_purchase_orders p cross join tol t
   where p.outstanding > t.tol and not exists (select 1 from link k where k.purchase_order_id = p.id)
)
select
  r.sales_order_id, r.pi_number, p.id as purchase_order_id, p.po_number, p.supplier_name, p.currency,
  p.payable, p.paid, p.deposit_due, p.deposit_outstanding, p.outstanding, p.deposit_due_date, p.balance_due_date,
  case when p.deposit_due <= t.tol then 'none'
       when p.deposit_outstanding <= t.tol then 'paid'
       when p.deposit_due_date < app_today() then 'late'
       when r.sales_order_id is null then 'open'
       when r.deposits_in then 'to_pass_on'
       else 'after_customer' end as deposit_state,
  case when p.outstanding <= t.tol then 'paid'
       when p.balance_due_date < app_today() then 'late'
       when r.sales_order_id is null then 'open'
       when r.all_in then 'to_pass_on'
       else 'after_customer' end as balance_state,
  case when r.sales_order_id is null or p.outstanding <= t.tol then 0
       when r.all_in then p.outstanding
       when r.deposits_in then greatest(p.deposit_outstanding, 0)
       else 0 end as to_pass_on,
  r.shared_with,
  p.overdue_amount
from r join v_purchase_orders p on p.id = r.purchase_order_id cross join tol t;

-- per currency: to receive (open orders), to pay and to pass on (each PO once)
create view v_money_totals with (security_invoker = true) as
with tol as (select setting_num('payment_tolerance') as tol),
cin as (
  select o.currency,
         coalesce(sum(o.outstanding) filter (where o.outstanding > t.tol), 0) as to_receive,
         coalesce(sum(o.overdue_amount), 0) as overdue_in,
         count(*)::int as orders
    from v_orders o cross join tol t
   where o.status not in ('draft', 'cancelled') and (o.is_open or o.outstanding > t.tol)
   group by 1
),
po1 as (
  select distinct on (m.purchase_order_id) m.purchase_order_id, m.currency, m.outstanding, m.overdue_amount, m.to_pass_on
    from v_money_pos m cross join tol t
   where m.outstanding > t.tol
   order by m.purchase_order_id
),
cout as (
  select currency, sum(outstanding) as to_pay, sum(overdue_amount) as overdue_out, sum(to_pass_on) as to_pass_on, count(*)::int as pos
    from po1 group by 1
)
select coalesce(cin.currency, cout.currency) as currency,
       coalesce(cin.to_receive, 0) as to_receive, coalesce(cin.overdue_in, 0) as overdue_in,
       coalesce(cout.to_pay, 0) as to_pay, coalesce(cout.overdue_out, 0) as overdue_out,
       coalesce(cout.to_pass_on, 0) as to_pass_on,
       coalesce(cin.orders, 0) as orders, coalesce(cout.pos, 0) as pos
  from cin full join cout on cout.currency = cin.currency;

revoke all on v_money_pos, v_money_totals from public;
do $$ begin
  if exists (select from pg_roles where rolname = 'anon') then revoke all on v_money_pos, v_money_totals from anon; end if;
end $$;
grant select on v_money_pos, v_money_totals to authenticated;
