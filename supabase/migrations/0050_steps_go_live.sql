-- =====================================================================
-- 0050: steps go-live for running orders; chase rules off (block 2). Data only, no schema.
-- - steps_since = app_today() for every open order that is not a draft: older deadlines count from go-live.
-- - Assumed done: per such order, every step whose template done_by ranks strictly below the order's current
--   status, and which is not already done by evidence (state read from v_order_steps; skipped / not_needed steps
--   are left as they are), gets done_at = app_today(), note 'Assumed done at introduction'. Except the customer
--   payment steps (proof 'payment', party 'customer': deposit, balance, paid): they keep following the payments.
-- - seen_done_at = app_today() for every step of those orders that is done now (by evidence or assumed). The sync
--   (0049) only moves a status for moves_status steps whose seen_done_at goes from null to set; without this the
--   first save after go-live would jump statuses forward.
-- - The chase rules (action 'task', only_if deposit_open / balance_open, whatever their name) are switched off;
--   their open tasks are closed with a note. The steps "Deposit from customer" / "Balance from customer" take over.
--   The margin flag rule and the reorder rule are untouched.
-- - app.no_step_sync and app.no_automations are on for this transaction only (set local), so nothing here moves a
--   status, creates a task or runs a check. Each migration file runs in its own transaction.
-- Roll back:
--   update tasks set status = 'open', done_at = null,
--          details = nullif(regexp_replace(details, '(\n\n)?Closed on introduction of order steps; .*$', ''), '')
--    where details like '%Closed on introduction of order steps; the step "Deposit from customer"%';
--   update automation_rules set active = true where action = 'task' and only_if in ('deposit_open','balance_open');
--     (this also switches on a chase rule that was already off before 0050; check the list first)
--   step rows can simply be deleted: delete from order_steps where true; update sales_orders set steps_since = null where true;
-- =====================================================================

set local app.no_step_sync = 'on';
set local app.no_automations = 'on';

-- ---------- deadlines from go-live ----------
update sales_orders set steps_since = app_today()
 where status not in ('draft','completed','cancelled');

-- ---------- steps assumed done ----------
insert into order_steps (sales_order_id, code, done_at, note)
select v.sales_order_id, v.code, app_today(), 'Assumed done at introduction'
  from v_order_steps v
  join step_templates t on t.flow = v.flow and t.code = v.code
  join order_statuses step_st on step_st.code = t.done_by
  join order_statuses ord_st on ord_st.code = v.order_status
 where v.order_open and v.order_status <> 'draft'
   and step_st.rank < ord_st.rank
   and v.state in ('open','late','waiting')
   -- money from the customer is never assumed: those steps follow the payments (an unpaid deposit stays open)
   and not (t.proof = 'payment' and t.party = 'customer')
on conflict (sales_order_id, code) do nothing;

-- ---------- first seen: everything done at go-live ----------
insert into order_steps (sales_order_id, code, seen_done_at)
select v.sales_order_id, v.code, app_today()
  from v_order_steps v
 where v.order_open and v.order_status <> 'draft' and v.state = 'done'
on conflict (sales_order_id, code) do update
  set seen_done_at = coalesce(order_steps.seen_done_at, excluded.seen_done_at), updated_at = now();

-- ---------- chase rules off, their open tasks closed ----------
update tasks set status = 'done', done_at = now(),
       details = coalesce(details || E'\n\n', '') || 'Closed on introduction of order steps; the step "Deposit from customer" or "Balance from customer" now follows this up.'
 where status = 'open'
   and id in (select ru.task_id from automation_runs ru join automation_rules r on r.id = ru.rule_id
               where r.action = 'task' and r.only_if in ('deposit_open','balance_open') and ru.task_id is not null);

update automation_rules set active = false
 where action = 'task' and only_if in ('deposit_open','balance_open');
