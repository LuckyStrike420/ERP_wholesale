-- =====================================================================
-- 0049: step actions and sync on save (block 2).
-- - Step actions (the only way to write order_steps; security definer, roles admin / operations / finance, or no
--   signed-in user at all, like can() in 0025):
--   step_done (check steps only), step_skip (a reason is needed), step_reopen, step_assign, step_due,
--   artwork_revision (reopens the proofs and the approval; only proof files uploaded after it count),
--   sync_order_steps.
-- - Sync on save: every save that touches what v_order_steps reads marks its order(s) in steps_dirty. At commit a
--   deferred trigger syncs each marked order once (the same pattern as figures_dirty in 0043):
--   - seen_done_at = app_today() the first time a step is seen done, cleared again when it is no longer done
--     (state follows the evidence; the first-seen date only supplies the date where the evidence has none);
--   - the order moves forward to the furthest done_by of the moves_status steps that became done in this sync
--     (seen_done_at newly set). Never backwards, never from draft, completed or cancelled. Steps that were already
--     done do not move it again, so a manual step back with the status picker sticks until a new step completes.
--     A validation rule that blocks the move leaves the status where it is; the save itself never fails because of it.
--   - app.no_step_sync = on (per session / transaction) switches the marking off, e.g. for imports.
--   - steps_dirty is keyed on (transaction, order), so two saves of one order never wait on each other's key.
--   - a pending figures refresh (figures_dirty, 0043) runs first, once, so each order's sync reads stored figures
--     instead of the full live line calculation.
-- - Access: internal helpers closed to public, anon and authenticated; step actions for authenticated only;
--   order_steps read-only and steps_dirty closed for anon / authenticated.
-- - trg_allocation_status (0002) moves to deposit_received the same safe way, and only for the allocation that
--   covers the deposit (not for later payments): a blocking rule no longer makes the payment fail, and a manual
--   step back sticks.
-- Roll back: drop the triggers steps_dirty on the 13 tables, table steps_dirty and the functions of this file;
--            re-apply trg_allocation_status from 0002.
-- =====================================================================

-- order_steps is written only by the functions below (table rights: see "access" at the end)

-- ---------- moving the status forward, safely ----------
-- true when the order moved. The validation rules (0030) are checked at commit by a deferred trigger, where an
-- exception would undo the whole save; so they are checked here first, the same way, and a blocked move is skipped.
create or replace function steps_move_status(p_order uuid, p_status text) returns boolean
language plpgsql security definer set search_path = public as $$
declare o record; from_rank int; to_rank int;
begin
  select so.status, so.order_type into o from sales_orders so where so.id = p_order;
  if o.status is null or o.status in ('draft','completed','cancelled') or p_status in ('draft','completed','cancelled') then
    return false;
  end if;
  select rank into from_rank from order_statuses where code = o.status;
  select rank into to_rank from order_statuses where code = p_status;
  if to_rank is null or to_rank <= from_rank then return false; end if;
  if coalesce(current_setting('app.no_automations', true), '') <> 'on' and exists (
       select from validation_rules r join order_statuses s on s.code = r.status
        where r.active and (r.order_type is null or r.order_type = o.order_type)
          and s.rank > from_rank and s.rank <= to_rank and not requirement_met(p_order, r.requirement)) then
    return false;
  end if;
  begin
    update sales_orders set status = p_status where id = p_order;
  exception when others then
    return false;
  end;
  return true;
end $$;

-- 0002's "deposit covered -> deposit received", now through the safe move, and only when this allocation is the one
-- that covers the deposit (it was not covered without it). A later payment does not undo a manual step back.
create or replace function trg_allocation_status() returns trigger
language plpgsql security definer set search_path = public as $$
declare v record; tol numeric := setting_num('payment_tolerance');
        delta numeric := new.amount - case when tg_op = 'UPDATE' then old.amount else 0 end;
begin
  if new.sales_order_id is null then return new; end if;
  select status, deposit_due, deposit_outstanding, paid into v from v_orders where id = new.sales_order_id;
  if v.status in ('pi_sent','po_received') and v.deposit_due > 0
     and v.deposit_outstanding <= tol
     and v.deposit_due - least(v.paid - delta, v.deposit_due) > tol then
    perform steps_move_status(new.sales_order_id, 'deposit_received');
  end if;
  return new;
end $$;

-- ---------- sync of one order ----------
create or replace function steps_sync(p_order uuid) returns void
language plpgsql security definer set search_path = public as $$
declare st text; tgt text; prev text;
begin
  select status into st from sales_orders where id = p_order;
  if st is null or st in ('draft','completed','cancelled') then return; end if;
  -- our own writes below need no second sync
  prev := current_setting('app.no_step_sync', true);
  perform set_config('app.no_step_sync', 'on', true);
  -- one read of the view; writes only what changed
  with v as materialized (select v.code, v.state, v.flow from v_order_steps v where v.sales_order_id = p_order),
  seen as (
    insert into order_steps (sales_order_id, code, seen_done_at)
    select p_order, v.code, app_today() from v where v.state = 'done'
    on conflict (sales_order_id, code) do update set seen_done_at = excluded.seen_done_at, updated_at = now()
      where order_steps.seen_done_at is null
    returning order_steps.code),
  gone as (
    update order_steps os set seen_done_at = null, updated_at = now()
      from v
     where os.sales_order_id = p_order and os.code = v.code and v.state <> 'done' and os.seen_done_at is not null
    returning 1)
  -- only steps that became done in this sync move the status (a manual step back sticks)
  select (select t.done_by
            from seen join v on v.code = seen.code
            join step_templates t on t.flow = v.flow and t.code = v.code
            join order_statuses r on r.code = t.done_by
           where t.moves_status
           order by r.rank desc limit 1)
    into tgt;
  if tgt is not null then
    perform steps_move_status(p_order, tgt);
  end if;
  perform set_config('app.no_step_sync', coalesce(prev, ''), true);
end $$;

-- ---------- which orders a saved row belongs to ----------
create or replace function steps_dirty_orders(p_table text, r jsonb) returns table (id uuid)
language sql stable security definer set search_path = public as $$
  select (r ->> 'id')::uuid where p_table = 'sales_orders'
  union all
  select (r ->> 'sales_order_id')::uuid
   where p_table in ('sales_order_lines','payment_allocations','generated_documents','invoices','order_steps',
                     'shipment_orders','purchase_order_lines')
  union all
  select l.sales_order_id from sales_order_lines l
   where p_table = 'payment_allocations' and l.purchase_order_id = (r ->> 'purchase_order_id')::uuid
  union all
  select l.sales_order_id from sales_order_lines l
   where p_table = 'purchase_orders' and l.purchase_order_id = (r ->> 'id')::uuid
  union all
  select x.sales_order_id from shipment_orders x
   where p_table = 'shipments' and x.shipment_id = (r ->> 'id')::uuid
  union all
  select (r ->> 'entity_id')::uuid where p_table = 'attachments' and r ->> 'entity_table' = 'sales_orders'
  union all
  select x.sales_order_id from shipment_orders x
   where p_table = 'attachments' and r ->> 'entity_table' = 'shipments' and x.shipment_id = (r ->> 'entity_id')::uuid
  union all
  select l.sales_order_id from sales_order_lines l
   where p_table = 'attachments' and r ->> 'entity_table' = 'purchase_orders' and l.purchase_order_id = (r ->> 'entity_id')::uuid
  union all
  select y.sales_order_id from purchase_order_lines y
   where p_table = 'batch_items' and y.id = (r ->> 'purchase_order_line_id')::uuid
  union all
  -- a payment voided: the orders of its allocations (customer side, and the orders on a paid PO)
  select a.sales_order_id from payment_allocations a
   where p_table = 'payments' and a.payment_id = (r ->> 'id')::uuid
  union all
  select l.sales_order_id from payment_allocations a join sales_order_lines l on l.purchase_order_id = a.purchase_order_id
   where p_table = 'payments' and a.payment_id = (r ->> 'id')::uuid
$$;

-- ---------- dirty orders, synced at commit ----------
-- one row per order to sync in the current transaction; other sessions never see it (rows are gone at commit).
-- Keyed on the transaction too: two saves of the same order at once never wait on each other's key.
create table steps_dirty (
  txid           bigint not null default txid_current(),
  sales_order_id uuid not null,
  primary key (txid, sales_order_id)
);
alter table steps_dirty enable row level security;

create or replace function trg_steps_dirty() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.no_step_sync', true), '') = 'on' then return null; end if;
  if tg_op in ('INSERT','UPDATE') then
    insert into steps_dirty (sales_order_id) select distinct d.id from steps_dirty_orders(tg_table_name, to_jsonb(new)) d where d.id is not null
      on conflict do nothing;
  end if;
  if tg_op in ('UPDATE','DELETE') then
    insert into steps_dirty (sales_order_id) select distinct d.id from steps_dirty_orders(tg_table_name, to_jsonb(old)) d where d.id is not null
      on conflict do nothing;
  end if;
  return null;
end $$;

-- A sync that fails (a bug, not a rule) is logged and never undoes the user's save.
-- A sync may mark the order again (e.g. its status update); that second sync finds nothing to change and stops.
-- Figures first: while figures are pending (figures_dirty, 0043) v_order_lines, and so v_order_steps, falls back to
-- the full live line calculation, once per order synced. So a pending figures refresh runs here, once, before the
-- syncs; the figures flush of 0043 then finds nothing left to do.
create or replace function trg_steps_flush() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select from figures_dirty where kind = 'figures') then
    delete from figures_dirty where kind = 'figures';
    perform refresh_order_figures();
  end if;
  delete from steps_dirty where txid = txid_current() and sales_order_id = new.sales_order_id;
  begin
    perform steps_sync(new.sales_order_id);
  exception when others then
    raise warning 'Step sync for order % failed: %', new.sales_order_id, sqlerrm;
  end;
  return null;
end $$;
create constraint trigger flush after insert on steps_dirty deferrable initially deferred
  for each row execute function trg_steps_flush();

do $$
declare t text;
begin
  foreach t in array array['sales_orders','sales_order_lines','payment_allocations','payments','generated_documents','invoices',
    'order_steps','attachments','shipments','shipment_orders','purchase_order_lines','batch_items','purchase_orders'] loop
    execute format('create trigger steps_dirty after insert or update or delete on %I for each row execute function trg_steps_dirty()', t);
  end loop;
end $$;

-- ---------- step actions ----------
-- the order may have steps changed by the current user; returns the order's transport side (us / customer)
-- no signed-in user (service role, local test database) is allowed, the same rule as can() in 0025
create or replace function step_order_check(p_order uuid) returns text
language plpgsql stable security definer set search_path = public as $$
declare o record;
begin
  if app_user_id() is not null and coalesce(app_role(), '') not in ('admin','operations','finance') then
    raise exception 'Not allowed';
  end if;
  select so.status, case when coalesce(so.incoterm, so.order_type) in ('DAP','DDP') then 'us' else 'customer' end as transport
    into o from sales_orders so where so.id = p_order;
  if not found then raise exception 'Order not found'; end if;
  if o.status = 'draft' then raise exception 'A draft order has no steps'; end if;
  if o.status in ('completed','cancelled') then raise exception 'The steps of a completed or cancelled order cannot change'; end if;
  return o.transport;
end $$;

create or replace function step_target(p_order uuid, p_code text) returns step_templates
language plpgsql stable security definer set search_path = public as $$
declare tr text; t step_templates;
begin
  tr := step_order_check(p_order);
  select * into t from step_templates
   where flow = order_flow(p_order) and code = p_code and active and transport in ('any', tr);
  if not found then raise exception 'This order has no step "%"', p_code; end if;
  return t;
end $$;

-- how a step that is not a check completes, in words
create or replace function step_how(t step_templates) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(case t.proof
    when 'made' then case t.proof_ref
      when 'pi' then 'when the PI has a number'
      when 'purchase_order' then 'when a line of the order is on a purchase order'
      when 'packing_list' then 'when the packing list is made in the app' end
    when 'document' then 'when a file is in ' || coalesce(
      (select ds.label from doc_slots ds where ds.code = case when t.proof_ref = 'artwork' then 'printing_proof' else t.proof_ref end),
      t.proof_ref)
    when 'payment' then case t.proof_ref
      when 'customer_deposit' then 'when the customer deposit is paid'
      when 'customer_balance' then 'when the customer has paid the balance'
      when 'customer_paid' then 'when the customer has paid the order'
      when 'factory_deposit' then 'when the factory deposit is paid'
      when 'factory_balance' then 'when the factory is paid in full' end
    when 'date' then case t.proof_ref
      when 'ready_date' then 'when the shipment has a ready date'
      when 'etd' then 'when the shipment has an ETD'
      when 'eta' then 'when the shipment has an ETA'
      when 'forwarder' then 'when the shipment has a forwarder' end
    when 'components' then case t.proof_ref
      when 'ordered' then 'when the components are on a purchase order for this order, or in stock'
      when 'received' then 'when the components for this order are received, or in stock' end
    end, 'from its evidence')
$$;

create or replace function step_done(p_order uuid, p_code text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare t step_templates;
begin
  t := step_target(p_order, p_code);
  if t.proof <> 'check' then raise exception 'This step completes by itself: %', step_how(t); end if;
  insert into order_steps (sales_order_id, code, done_at, done_by_user, note)
  values (p_order, p_code, app_today(), app_user_id(), nullif(trim(p_note), ''))
  on conflict (sales_order_id, code) do update set
    done_at = coalesce(order_steps.done_at, excluded.done_at),
    done_by_user = case when order_steps.done_at is null then excluded.done_by_user else order_steps.done_by_user end,
    skipped_reason = null,
    note = coalesce(excluded.note, order_steps.note),
    updated_at = now();
end $$;

create or replace function step_skip(p_order uuid, p_code text, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform step_target(p_order, p_code);
  if length(trim(coalesce(p_reason, ''))) = 0 then raise exception 'A reason is needed to skip a step'; end if;
  insert into order_steps (sales_order_id, code, skipped_reason) values (p_order, p_code, trim(p_reason))
  on conflict (sales_order_id, code) do update set
    skipped_reason = excluded.skipped_reason, done_at = null, done_by_user = null, updated_at = now();
end $$;

create or replace function step_reopen(p_order uuid, p_code text) returns void
language plpgsql security definer set search_path = public as $$
declare t step_templates;
begin
  t := step_target(p_order, p_code);
  update order_steps set done_at = null, done_by_user = null, skipped_reason = null,
         -- components stay done once seen; reopening them lets them follow the evidence again
         seen_done_at = case when t.proof = 'components' then null else seen_done_at end,
         updated_at = now()
   where sales_order_id = p_order and code = p_code;
end $$;

create or replace function step_assign(p_order uuid, p_code text, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform step_target(p_order, p_code);
  if p_user is not null and not exists (select from profiles where user_id = p_user) then
    raise exception 'Unknown user';
  end if;
  insert into order_steps (sales_order_id, code, assignee) values (p_order, p_code, p_user)
  on conflict (sales_order_id, code) do update set assignee = excluded.assignee, updated_at = now();
end $$;

create or replace function step_due(p_order uuid, p_code text, p_date date) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform step_target(p_order, p_code);
  insert into order_steps (sales_order_id, code, due_override) values (p_order, p_code, p_date)
  on conflict (sales_order_id, code) do update set due_override = excluded.due_override, updated_at = now();
end $$;

-- the customer wants changes: new proofs needed (only files uploaded from now on count), sent again, approved again
create or replace function artwork_revision(p_order uuid, p_note text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform step_order_check(p_order);
  if not exists (select from step_templates where flow = order_flow(p_order) and code = 'customer_approval' and active) then
    raise exception 'This order has no artwork steps';
  end if;
  insert into order_steps (sales_order_id, code)
  select p_order, c from unnest(array['proofs_in','proofs_to_customer','customer_approval']) c
  on conflict do nothing;
  update order_steps set
         done_at = null, done_by_user = null, seen_done_at = null, skipped_reason = null,
         evidence_after = case when code = 'proofs_in' then now() else evidence_after end,
         revisions = case when code = 'customer_approval' then revisions + 1 else revisions end,
         note = case when code = 'customer_approval' then nullif(trim(p_note), '') else note end,
         updated_at = now()
   where sales_order_id = p_order and code in ('proofs_in','proofs_to_customer','customer_approval');
end $$;

create or replace function sync_order_steps(p_order uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if app_user_id() is not null and coalesce(app_role(), '') not in ('admin','operations','finance') then
    raise exception 'Not allowed';
  end if;
  perform steps_sync(p_order);
end $$;

-- ---------- access ----------
-- Supabase's default privileges give anon and authenticated every new table and function directly (not via public),
-- so revoking from public alone is not enough. Internal helpers: nobody but their owner. Step actions: signed in only.
-- order_flow() (0048) stays callable by authenticated: v_order_steps (security invoker) and the order page use it.
do $$
declare r text; f text;
  internal text[] := array['steps_move_status(uuid, text)', 'steps_sync(uuid)', 'steps_dirty_orders(text, jsonb)',
    'trg_steps_dirty()', 'trg_steps_flush()', 'trg_allocation_status()', 'step_order_check(uuid)', 'step_target(uuid, text)',
    'step_how(step_templates)'];
  actions text[] := array['step_done(uuid, text, text)', 'step_skip(uuid, text, text)', 'step_reopen(uuid, text)',
    'step_assign(uuid, text, uuid)', 'step_due(uuid, text, date)', 'artwork_revision(uuid, text)', 'sync_order_steps(uuid)'];
begin
  foreach f in array internal || actions loop
    execute format('revoke execute on function %s from public', f);
  end loop;
  foreach r in array array['anon', 'authenticated'] loop
    continue when not exists (select from pg_roles where rolname = r);
    foreach f in array internal || actions || array['order_flow(uuid)'] loop
      continue when r = 'authenticated' and f = 'order_flow(uuid)';
      execute format('revoke execute on function %s from %I', f, r);
    end loop;
    execute format('revoke all on table order_steps, steps_dirty from %I', r);
    if r = 'anon' then
      execute 'revoke all on table step_templates, v_order_steps from anon';
    end if;
  end loop;
end $$;
grant execute on function step_done(uuid, text, text), step_skip(uuid, text, text), step_reopen(uuid, text),
  step_assign(uuid, text, uuid), step_due(uuid, text, date), artwork_revision(uuid, text), sync_order_steps(uuid) to authenticated;
-- people read order_steps (rows: the read_all policy of 0048); steps_dirty is only touched by the triggers above
grant select on order_steps to authenticated;
