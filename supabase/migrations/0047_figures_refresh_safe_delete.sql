-- =====================================================================
-- 0047: saving orders, customers and products works again.
-- 0043's refresh_order_figures() empties order_line_figures with "delete from order_line_figures;". Supabase runs every
-- request from the app through pg_safeupdate, which refuses a DELETE without a WHERE clause. The refresh runs at commit of
-- every save that touches a figures table (sales_orders, sales_order_lines, customers, products, …), so each such save
-- failed with "DELETE requires a WHERE clause". The local test database has no pg_safeupdate, so the tests did not see it.
-- Same function, with "where true".
-- Roll back: the definition in 0043 (it brings the error back).
-- =====================================================================
create or replace function refresh_order_figures() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  lock table order_line_figures in share row exclusive mode;   -- two saves at once refresh one after the other
  delete from order_line_figures where true;                    -- pg_safeupdate needs a WHERE clause
  insert into order_line_figures select * from calc_order_lines;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function refresh_order_figures() from public;
