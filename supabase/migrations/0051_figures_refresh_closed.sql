-- =====================================================================
-- 0051: the full figures refresh is no longer callable by signed-in users
-- =====================================================================
-- 0043/0047 revoked refresh_order_figures() and its trigger functions from PUBLIC only. On Supabase every new function
-- in schema public is also granted to anon and authenticated directly, so any signed-in user could run the full
-- recalculation through /rpc (checked on live 10 Dec 2026: authenticated had EXECUTE). Nothing in the web app calls it;
-- the callers are trg_flush_dirty / trg_steps_flush (security definer, run as owner) and the nightly pg_cron job
-- (runs as postgres), so they keep working.
-- figures_drift() and check_figures_drift() stay granted to authenticated on purpose (0043, 0044).
--
-- Rollback: grant execute on function refresh_order_figures(), trg_mark_dirty(), trg_flush_dirty() to authenticated;

do $$
begin
  if exists (select from pg_roles where rolname = 'anon') then
    revoke execute on function refresh_order_figures(), trg_mark_dirty(), trg_flush_dirty() from anon;
  end if;
  if exists (select from pg_roles where rolname = 'authenticated') then
    revoke execute on function refresh_order_figures(), trg_mark_dirty(), trg_flush_dirty() from authenticated;
  end if;
end $$;
