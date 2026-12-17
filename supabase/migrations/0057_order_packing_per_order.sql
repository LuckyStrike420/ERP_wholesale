-- Packing on the order page, read per order and packed in one go.
-- - v_order_line_packing: the packing rows with their order, so the order page reads only its own rows
--   (before, it read every packing row of every order and filtered in the browser).
-- - v_order_packaging_units: the packaging units of the products on an order, per order.
-- - pack_master_cartons(line): "Pack in master cartons" as one statement: full cartons plus one opened carton,
--   all or nothing. Refused when the line already has packing or its product has no master carton.
-- Rollback: drop function pack_master_cartons(uuid); drop view v_order_packaging_units; drop view v_order_line_packing;

create view v_order_line_packing with (security_invoker = true) as
select k.*, l.sales_order_id
  from order_line_packing k join sales_order_lines l on l.id = k.sales_order_line_id;

create view v_order_packaging_units with (security_invoker = true) as
select o.sales_order_id, u.*
  from (select distinct sales_order_id, product_id from sales_order_lines) o
  join v_product_packaging u on u.product_id = o.product_id;

grant select on v_order_line_packing, v_order_packaging_units to authenticated;

create or replace function pack_master_cartons(p_line uuid) returns int
language plpgsql security invoker set search_path = public as $$
declare q int; upc int; full_n int; rest int; s int;
begin
  select l.quantity - l.quantity_cancelled, p.units_per_carton into q, upc
    from sales_order_lines l join products p on p.id = l.product_id where l.id = p_line;
  if q is null then raise exception 'Order line not found'; end if;
  if exists (select 1 from order_line_packing where sales_order_line_id = p_line) then raise exception 'This line is already packed'; end if;
  if coalesce(upc, 0) <= 0 then raise exception 'The product has no master carton yet: add pieces per carton on the product'; end if;
  if q <= 0 then return 0; end if;
  full_n := q / upc; rest := q - full_n * upc; s := 0;
  if full_n > 0 then
    s := s + 1;
    insert into order_line_packing (sales_order_line_id, name, units, pieces, sort) values (p_line, 'Master carton', full_n, upc, s);
  end if;
  if rest > 0 then
    s := s + 1;
    insert into order_line_packing (sales_order_line_id, name, units, pieces, sort) values (p_line, 'Master carton', 1, rest, s);
  end if;
  return s;
end $$;
revoke execute on function pack_master_cartons(uuid) from public;
grant execute on function pack_master_cartons(uuid) to authenticated;

do $$ begin
  if exists (select from pg_roles where rolname = 'anon') then
    revoke all on v_order_line_packing, v_order_packaging_units from anon;
    revoke execute on function pack_master_cartons(uuid) from anon;
  end if;
end $$;
