-- =====================================================================
-- 0044: a stored figure that differs from the calculation is never silent.
-- Every night at 02:55 (after the 02:50 refresh of 0043) check_figures_drift() counts the differences and, when
-- there are any, writes a row to figures_drift_log. The redesign will show this on the dashboard.
-- Roll back: unschedule the job, drop the function and the table.
-- =====================================================================
create table figures_drift_log (
  id          bigint generated always as identity primary key,
  checked_at  timestamptz not null default now(),
  differences int not null check (differences > 0),
  sample      jsonb
);
alter table figures_drift_log enable row level security;
create policy read_all on figures_drift_log for select to authenticated using ((select app_role()) is not null);
grant select on figures_drift_log to authenticated;

create or replace function check_figures_drift() returns int
language plpgsql security definer set search_path = public as $$
declare n int; s jsonb;
begin
  select count(*), jsonb_agg(d) filter (where d is not null) into n, s from (select * from figures_drift() limit 1000) d;
  if n > 0 then
    insert into figures_drift_log (differences, sample) values (n, (select jsonb_agg(x) from (select * from jsonb_array_elements(s) limit 10) x));
  end if;
  return n;
end $$;
revoke execute on function check_figures_drift() from public;
grant execute on function check_figures_drift() to authenticated;

do $$
begin
  if exists (select from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('check-figures-drift', '55 2 * * *', 'select public.check_figures_drift()');
  end if;
end $$;
