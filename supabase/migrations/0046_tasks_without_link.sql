-- =====================================================================
-- 0046: a task may stand on its own, without an order, purchase order, customer, supplier or shipment.
-- The order-folder agent files questions it cannot link (a customer folder the system does not know, errors in its own run)
-- as tasks for Sander. The Tasks screen already lists such a task (v_tasks left-joins every link); its "Linked to" stays empty.
-- Tasks made by hand in the app still ask for a link (the form checks it).
-- Roll back (only when no task without a link exists):
--   alter table tasks add check (num_nonnulls(sales_order_id, purchase_order_id, customer_id, supplier_id, shipment_id) > 0);
-- =====================================================================
do $$
declare c text;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.tasks'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%num_nonnulls%'
  loop
    execute format('alter table public.tasks drop constraint %I', c);
  end loop;
end $$;
