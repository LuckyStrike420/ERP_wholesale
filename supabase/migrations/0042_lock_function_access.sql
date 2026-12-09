-- =====================================================================
-- 0042: close function access again, and keep it closed.
-- 0005 and 0006 locked down the functions that existed then. Postgres gives every NEW function
-- execute rights to PUBLIC (which includes the not-signed-in "anon" role), and not every later
-- migration revoked that. On 9 Dec 2026, 45 functions were callable by PUBLIC, three of them
-- SECURITY DEFINER (they skip row-level security): run_automations(), requirement_met(), can().
--
-- What this does, for every function in schema public:
-- - revoke execute from PUBLIC and from anon;
-- - a function that was open to PUBLIC keeps working for signed-in users (grant to authenticated),
--   except trigger functions, which are never called directly;
-- - a function that was already closed keeps its current grants (some are deliberately internal);
-- - every function runs with search_path = public (as 0006 promised, later functions missed it).
-- And from now on, new functions start closed: each migration grants to authenticated itself (see 0005).
-- Nothing changes for the app or its data.
-- =====================================================================
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig,
                  (p.prorettype = 'trigger'::regtype) as is_trigger,
                  (p.proacl is null or p.proacl::text ~ '[{,]=X') as was_public
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname <> 'rls_auto_enable' loop
    execute format('alter function %s set search_path = public', f.sig);
    if f.was_public and not f.is_trigger then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
    execute format('revoke execute on function %s from public', f.sig);
    if f.is_trigger then execute format('revoke execute on function %s from authenticated', f.sig); end if;
    if exists (select from pg_roles where rolname = 'anon') then
      execute format('revoke execute on function %s from anon', f.sig);
    end if;
  end loop;
end $$;

-- Not "in schema public": a per-schema default can only add rights, never take away the global PUBLIC one.
-- Applies to functions created by the role that runs the migrations (postgres on Supabase).
alter default privileges revoke execute on functions from public;
