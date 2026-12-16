-- 0055: prices on the customer (block 4).
-- - The standard price lives only on the product (products.sale_price_fob / sale_price_exw). Agreements without a
--   customer are folded in: a product price that is already set stays, an empty one takes the agreement's price.
--   Those agreements are then deleted (the audit log keeps them) and customer_id becomes required.
-- - price_agreements.superseded_at: set when a price that order lines use is replaced or removed. Such a row stays
--   (no dates change) so calc_unit_cost still finds its agreed purchase price for those lines, whatever their date;
--   suggest_sale_price, the Prices tab and the unique key skip it.
-- - One current agreement per customer, product, type and quantity step (unique index on rows not superseded and
--   without valid_to).
-- - v_batches_in_stock: batch items with stock, their purchase price parts, landed costs per piece and which one ships next
--   (oldest received first).
-- - v_customer_prices: current agreements with the standard price, the purchase price that follows (calc_unit_cost, in €
--   with the batch that ships next plus its landed costs per piece) and the margin.
-- - set_customer_price / remove_customer_price: write an agreement. A row that order lines already use (same customer,
--   product, type and price on a non-cancelled order) is never overwritten: it is superseded and the new price gets its
--   own row, so those lines keep their agreed purchase price (calc_unit_cost matches on the exact sale price). Going
--   back to a price that has a superseded row brings that row back instead of adding a second one.
-- Roll back: drop functions set_customer_price, remove_customer_price, fold_standard_agreements, price_agreement_used;
--            drop views v_customer_prices, v_batches_in_stock; drop index price_agreements_current_key;
--            restore suggest_sale_price from 0014; alter table price_agreements drop column superseded_at;
--            alter table price_agreements alter column customer_id drop not null.
--            The folded standard agreements can be restored from the audit log.

create or replace function fold_standard_agreements() returns void
language plpgsql set search_path = public as $$
begin
  update products p set sale_price_exw = a.sale_price
    from (select distinct on (product_id) product_id, sale_price from price_agreements
           where customer_id is null and order_type = 'EXW' order by product_id, coalesce(moq, 0), valid_from desc nulls last) a
   where p.id = a.product_id and p.sale_price_exw is null;
  update products p set sale_price_fob = a.sale_price
    from (select distinct on (product_id) product_id, sale_price from price_agreements
           where customer_id is null and order_type = 'FOB' order by product_id, coalesce(moq, 0), valid_from desc nulls last) a
   where p.id = a.product_id and p.sale_price_fob is null;
  delete from price_agreements where customer_id is null;
end $$;
revoke execute on function fold_standard_agreements() from public;
do $$ begin
  if exists (select from pg_roles where rolname = 'authenticated') then revoke execute on function fold_standard_agreements() from authenticated; end if;
end $$;

select fold_standard_agreements();

alter table price_agreements alter column customer_id set not null;
alter table price_agreements add column superseded_at timestamptz;
create unique index price_agreements_current_key on price_agreements (customer_id, product_id, order_type, coalesce(moq, 0))
  where valid_to is null and superseded_at is null;

-- the same as 0014, but a superseded price is never suggested again
create or replace function suggest_sale_price(p_product uuid, p_customer uuid, p_order_type text, p_date date, p_qty numeric)
returns table (sale_price numeric, source text, moq int)
language plpgsql stable set search_path = public as $$
begin
  return query
    select a.sale_price, case when a.customer_id is null then 'standard_agreement' else 'customer_agreement' end, a.moq
      from price_agreements a
     where a.product_id = p_product and a.order_type = p_order_type and a.superseded_at is null
       and (a.customer_id = p_customer or a.customer_id is null)
       and (a.valid_from is null or p_date is null or a.valid_from <= p_date)
       and (a.valid_to   is null or p_date is null or a.valid_to   >= p_date)
       and (a.moq is null or p_qty is null or p_qty >= a.moq)
     order by (a.customer_id is null), coalesce(a.moq, 0) desc, a.valid_from desc nulls last
     limit 1;
  if found then return; end if;
  return query
    select case p_order_type when 'EXW' then p.sale_price_exw else p.sale_price_fob end, 'product_price'::text, null::int
      from products p where p.id = p_product
       and case p_order_type when 'EXW' then p.sale_price_exw else p.sale_price_fob end is not null;
end $$;

-- ---------- batches in stock ----------
create view v_batches_in_stock with (security_invoker = true) as
select s.batch_item_id, s.product_id, s.batch_number, s.received_date, s.stock,
       bi.cost_basis, bi.share_above_basis, coalesce(bl.per_unit_eur, 0) as landed_per_unit,
       row_number() over (partition by s.product_id order by s.received_date nulls last, s.batch_number) = 1 as ships_next
  from v_batch_item_stock s
  join batch_items bi on bi.id = s.batch_item_id
  left join v_batch_landed bl on bl.batch_item_id = s.batch_item_id
 where s.stock > 0;

-- ---------- customer prices ----------
create view v_customer_prices with (security_invoker = true) as
select a.id, a.customer_id, c.name as customer_name, a.product_id, p.name as product_name, p.sku,
       a.order_type, t.currency, a.sale_price, a.moq, a.agreed_cost,
       case a.order_type when 'EXW' then p.sale_price_exw else p.sale_price_fob end as standard_price,
       k.unit_cost + case when k.cost_source = 'batch' then b.landed_per_unit else 0 end as unit_cost,
       k.cost_source,
       case when k.cost_source = 'batch' then b.batch_number end as batch_number,
       a.sale_price - (k.unit_cost + case when k.cost_source = 'batch' then b.landed_per_unit else 0 end) as margin,
       round((a.sale_price - (k.unit_cost + case when k.cost_source = 'batch' then b.landed_per_unit else 0 end)) / nullif(a.sale_price, 0), 4) as margin_pct
  from price_agreements a
  join customers c   on c.id = a.customer_id
  join products p    on p.id = a.product_id
  join order_types t on t.code = a.order_type
  left join v_batches_in_stock b on a.order_type = 'EXW' and b.product_id = a.product_id and b.ships_next
  left join lateral calc_unit_cost(a.product_id, a.customer_id, a.order_type, a.sale_price,
                                   b.batch_item_id, null, app_today()) k on true
 where a.superseded_at is null
   and (a.valid_from is null or a.valid_from <= app_today())
   and (a.valid_to   is null or a.valid_to   >= app_today());

-- ---------- writing ----------
-- true when an order line of a non-cancelled order uses this agreement (same customer, product, type and price)
create or replace function price_agreement_used(p_id uuid) returns boolean
language sql stable set search_path = public as $$
  select exists (select from price_agreements a
                   join sales_orders o on o.customer_id = a.customer_id and o.order_type = a.order_type and o.status <> 'cancelled'
                   join sales_order_lines l on l.sales_order_id = o.id and l.product_id = a.product_id
                                           and round(l.unit_price, 4) = round(a.sale_price, 4)
                  where a.id = p_id);
$$;

create or replace function set_customer_price(p_customer uuid, p_product uuid, p_order_type text, p_moq int,
                                              p_sale_price numeric, p_agreed_cost numeric) returns uuid
language plpgsql set search_path = public as $$
declare cur price_agreements; old_id uuid; new_id uuid;
begin
  if p_sale_price is null then raise exception 'A price is needed. To remove a price, use remove_customer_price.'; end if;
  select * into cur from price_agreements
   where customer_id = p_customer and product_id = p_product and order_type = p_order_type
     and coalesce(moq, 0) = coalesce(p_moq, 0) and valid_to is null and superseded_at is null;
  if found and round(cur.sale_price, 4) = round(p_sale_price, 4) then
    update price_agreements set agreed_cost = p_agreed_cost where id = cur.id;
    return cur.id;
  end if;
  -- an earlier row with this very price (superseded): bring it back rather than add a second one
  select id into old_id from price_agreements
   where customer_id = p_customer and product_id = p_product and order_type = p_order_type
     and coalesce(moq, 0) = coalesce(p_moq, 0) and valid_to is null and superseded_at is not null
     and round(sale_price, 4) = round(p_sale_price, 4)
   order by superseded_at desc limit 1;
  if cur.id is not null then
    if old_id is null and not price_agreement_used(cur.id) then
      update price_agreements set sale_price = p_sale_price, agreed_cost = p_agreed_cost where id = cur.id;
      return cur.id;
    end if;
    if price_agreement_used(cur.id) then update price_agreements set superseded_at = now() where id = cur.id;
    else delete from price_agreements where id = cur.id; end if;
  end if;
  if old_id is not null then
    update price_agreements set superseded_at = null, agreed_cost = p_agreed_cost where id = old_id;
    return old_id;
  end if;
  insert into price_agreements (customer_id, product_id, order_type, moq, sale_price, agreed_cost, notes)
  values (p_customer, p_product, p_order_type, p_moq, p_sale_price, p_agreed_cost, cur.notes) returning id into new_id;
  return new_id;
end $$;

create or replace function remove_customer_price(p_id uuid) returns void
language plpgsql set search_path = public as $$
begin
  if price_agreement_used(p_id) then
    update price_agreements set superseded_at = now() where id = p_id and superseded_at is null;
  else
    delete from price_agreements where id = p_id;
  end if;
end $$;

revoke execute on function price_agreement_used(uuid), set_customer_price(uuid, uuid, text, int, numeric, numeric), remove_customer_price(uuid) from public;
revoke all on v_batches_in_stock, v_customer_prices from public;
do $$ begin
  if exists (select from pg_roles where rolname = 'anon') then
    revoke all on v_batches_in_stock, v_customer_prices from anon;
    revoke execute on function price_agreement_used(uuid), set_customer_price(uuid, uuid, text, int, numeric, numeric), remove_customer_price(uuid) from anon;
  end if;
end $$;
grant select on v_batches_in_stock, v_customer_prices to authenticated;
grant execute on function price_agreement_used(uuid), set_customer_price(uuid, uuid, text, int, numeric, numeric), remove_customer_price(uuid) to authenticated;
