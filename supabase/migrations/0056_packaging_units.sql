-- =====================================================================
-- 0056: packaging units, packing per order line, and the CMR document
-- =====================================================================
-- - packaging_unit_names: a standard list (retail box, inner carton, master carton, low / high / euro pallet) that
--   people add their own names to. "kind" says whether it is a package (a carton, a box) or a pallet.
--   "Master carton" is built in: it cannot be removed or renamed.
-- - product_packaging_units: a product's units with pieces, weights and size. The master carton is not a row here:
--   it stays the carton fields on products; v_product_packaging shows both together.
-- - pallet_tare_kg (app setting, default 20): what an empty pallet adds to a mixed pallet on the CMR.
--
-- Rollback: drop view v_product_packaging; drop table product_packaging_units, packaging_unit_names;
--           delete from app_settings where key = 'pallet_tare_kg';

create table packaging_unit_names (
  name    text primary key,
  kind    text not null check (kind in ('package','pallet')),
  sort    int not null default 100,
  builtin boolean not null default false
);
insert into packaging_unit_names (name, kind, sort, builtin) values
  ('Retail box',    'package', 10, false),
  ('Inner carton',  'package', 20, false),
  ('Master carton', 'package', 30, true),
  ('Low pallet',    'pallet',  40, false),
  ('High pallet',   'pallet',  50, false),
  ('Euro pallet',   'pallet',  60, false);

create or replace function trg_unit_name_builtin() returns trigger
language plpgsql set search_path = public as $$
begin
  if old.builtin and (tg_op = 'DELETE' or new.name <> old.name or not new.builtin) then
    raise exception '% is built in', old.name;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger builtin before update or delete on packaging_unit_names for each row execute function trg_unit_name_builtin();

create table product_packaging_units (
  id         uuid primary key default gen_random_uuid(),
  product_id uuid not null references products on delete cascade,
  name       text not null references packaging_unit_names(name) on update cascade on delete restrict,
  pieces     int not null check (pieces > 0),
  net_kg     numeric check (net_kg >= 0),
  gross_kg   numeric check (gross_kg >= 0),
  length_cm  numeric check (length_cm > 0),
  width_cm   numeric check (width_cm > 0),
  height_cm  numeric check (height_cm > 0),
  unique (product_id, name),
  check (name <> 'Master carton')
);
create index on product_packaging_units (name);

do $$
declare t text;
begin
  foreach t in array array['packaging_unit_names','product_packaging_units'] loop
    execute format('alter table %I enable row level security', t);
    execute format('grant select, insert, update, delete on %I to authenticated', t);
    execute format('create policy read_all on %I for select to authenticated using ((select app_role()) is not null)', t);
    execute format($f$create policy write_ops on %I for all to authenticated
      using ((select app_role()) in ('admin','operations')) with check ((select app_role()) in ('admin','operations'))$f$, t);
    execute format('create trigger audit after insert or update or delete on %I for each row execute function trg_audit()', t);
  end loop;
end $$;

create or replace view v_product_packaging with (security_invoker = true) as
select p.id as product_id, null::uuid as unit_id, n.name, n.kind, p.units_per_carton as pieces,
       p.carton_net_kg as net_kg, p.carton_weight_kg as gross_kg,
       p.carton_length_cm as length_cm, p.carton_width_cm as width_cm, p.carton_height_cm as height_cm, n.sort
  from products p join packaging_unit_names n on n.name = 'Master carton'
 where p.units_per_carton is not null
union all
select u.product_id, u.id, u.name, n.kind, u.pieces, u.net_kg, u.gross_kg, u.length_cm, u.width_cm, u.height_cm, n.sort
  from product_packaging_units u join packaging_unit_names n on n.name = u.name;

revoke all on v_product_packaging from public;
do $$ begin
  if exists (select from pg_roles where rolname = 'anon') then
    revoke all on packaging_unit_names, product_packaging_units, v_product_packaging from anon;
  end if;
end $$;
grant select on v_product_packaging to authenticated;

insert into app_settings (key, value) values ('pallet_tare_kg', '20') on conflict (key) do nothing;

-- ---------------------------------------------------------------------
-- Packing per order line, and the CMR in draft_document()
-- ---------------------------------------------------------------------
-- - order_line_packing: how an order line is packed, e.g. 1 × Master carton of 32 + 1 × Master carton of 8 (opened:
--   fewer pieces than the unit's standard), or 2 × Low pallet. pallet_no puts packages on a mixed pallet (numbered per
--   order: rows of different lines with the same number share the pallet). A pallet cannot be put on a pallet.
-- - place_line(address, country): "050875 Bucuresti, Romania" from an address; without a country the address's own last
--   line is the country.
-- - draft_document(): every line gets its "packing"; header.pallets counts the packing's pallets (otherwise the shipment's
--   as before); a new type 'cmr' with the CMR boxes it can fill (places, documents attached, carriage paid/forward).
--
-- Rollback (this part): draft_document() from 0053; drop function place_line(text, text); drop table order_line_packing;
--           delete from generated_documents where doc_type = 'cmr'; put back the doc_type check of 0052.

create table order_line_packing (
  id                  uuid primary key default gen_random_uuid(),
  sales_order_line_id uuid not null references sales_order_lines on delete cascade,
  name                text not null references packaging_unit_names(name) on update cascade on delete restrict,
  units               int not null check (units > 0),
  pieces              int not null check (pieces > 0),
  pallet_no           int check (pallet_no > 0),
  sort                int not null default 0
);
create index on order_line_packing (sales_order_line_id);
create index on order_line_packing (name);

create or replace function trg_packing_pallet() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.pallet_no is not null and (select kind from packaging_unit_names where name = new.name) = 'pallet' then
    raise exception 'A pallet cannot be put on a pallet';
  end if;
  return new;
end $$;
create trigger pallet_check before insert or update on order_line_packing for each row execute function trg_packing_pallet();

alter table order_line_packing enable row level security;
grant select, insert, update, delete on order_line_packing to authenticated;
create policy read_all on order_line_packing for select to authenticated using ((select app_role()) is not null);
create policy write_ops on order_line_packing for all to authenticated
  using ((select app_role()) in ('admin','operations')) with check ((select app_role()) in ('admin','operations'));
create trigger audit after insert or update or delete on order_line_packing for each row execute function trg_audit();

-- recycle bin: packing goes with its order line (or order) and comes back with it on restore.
-- Removing one packing row on its own (✕ on the order page) does not fill the bin.
create or replace function trg_recycle_packing() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.no_recycle', true), '') = 'on' then return old; end if;
  if exists (select 1 from recycle_bin where batch = recycle_batch() and table_name = 'sales_order_lines' and row_id = old.sales_order_line_id) then
    insert into recycle_bin (batch, table_name, row_id, row_data, label) values (recycle_batch(), 'order_line_packing', old.id, to_jsonb(old), 'Packing');
  end if;
  return old;
end $$;
create trigger recycle before delete on order_line_packing for each row execute function trg_recycle_packing();

-- the tables a deleted order takes with it, parents first (restore goes in this order); was 0031
create or replace function recycle_tables() returns text[] language sql immutable set search_path = public as $$
  select array['sales_orders','sales_order_lines','order_line_packing','order_cost_lines','order_adjustments','approvals','tasks','record_notes','generated_documents','attachments','landed_costs']
$$;
revoke execute on function recycle_tables() from public;
grant execute on function recycle_tables() to authenticated;
revoke execute on function trg_recycle_packing() from public, authenticated;
do $$ begin
  if exists (select from pg_roles where rolname = 'anon') then revoke execute on function recycle_tables(), trg_recycle_packing() from anon; end if;
end $$;
do $$ begin
  if exists (select from pg_roles where rolname = 'anon') then revoke all on order_line_packing from anon; end if;
end $$;

create or replace function place_line(p_address text, p_country text) returns text
language plpgsql immutable set search_path = public as $$
declare ls text[]; place text; country text := nullif(trim(p_country), '');
begin
  select array_agg(trim(x) order by ord) into ls
    from unnest(string_to_array(coalesce(p_address, ''), E'\n')) with ordinality as t(x, ord) where trim(x) <> '';
  ls := coalesce(ls, '{}');
  if country is null and cardinality(ls) > 0 then country := ls[cardinality(ls)]; ls := ls[1:cardinality(ls) - 1];
  elsif cardinality(ls) > 0 and lower(ls[cardinality(ls)]) = lower(country) then ls := ls[1:cardinality(ls) - 1];
  end if;
  if cardinality(ls) > 0 then place := ls[cardinality(ls)]; end if;
  return nullif(concat_ws(', ', place, country), '');
end $$;

alter table generated_documents drop constraint if exists generated_documents_doc_type_check;
alter table generated_documents add constraint generated_documents_doc_type_check
  check (doc_type in ('packing_list','delivery_note','proof_of_delivery','arrival_statement','cmr'));

create or replace function draft_document(p_order uuid, p_type text) returns jsonb
language plpgsql stable set search_path = public as $$
declare o record; c record; sh record; n int; base text; result jsonb; mode text; pallets int; taking text; terms text;
begin
  if p_type not in ('packing_list','delivery_note','proof_of_delivery','arrival_statement','cmr') then raise exception 'Unknown document type %', p_type; end if;
  select * into o from sales_orders where id = p_order;
  if not found then raise exception 'Order not found'; end if;
  select * into c from customers where id = o.customer_id;
  select s.* into sh from shipment_orders so join shipments s on s.id = so.shipment_id where so.sales_order_id = p_order limit 1;
  -- how it travels: the shipment's type, or, without a shipment, what the terms say (EXW/FCA: the customer collects)
  terms := coalesce(o.incoterm, o.order_type);
  mode := coalesce(sh.mode, case when terms in ('EXW','FCA') then 'pickup' when terms in ('DAP','DDP') then 'road' else 'sea_container' end);
  base := case p_type when 'packing_list' then 'PL-' when 'delivery_note' then 'DN-' when 'proof_of_delivery' then 'POD-' when 'cmr' then 'CMR-' else 'SOA-' end
          || coalesce(o.pi_number, 'draft-' || left(o.id::text, 8));
  select count(*) into n from generated_documents where doc_type = p_type and doc_number like base || '%';
  -- pallets from the packing: each mixed pallet once, plus every unit that is a pallet itself
  -- packed in cartons with no pallet numbers counts 0: then the shipment's number stands
  select nullif(count(distinct k.pallet_no) + coalesce(sum(k.units) filter (where u.kind = 'pallet'), 0), 0)
    into pallets
    from order_line_packing k join sales_order_lines l on l.id = k.sales_order_line_id join packaging_unit_names u on u.name = k.name
   where l.sales_order_id = p_order and l.quantity - l.quantity_cancelled > 0;
  taking := place_line((select value from app_settings where key = 'warehouse_address'), null);
  select jsonb_build_object(
    'doc_type', p_type,
    'doc_number', base || case when n > 0 then '-' || (n + 1) else '' end,
    'doc_date', app_today(),
    'shipment_id', sh.id,
    'header', jsonb_build_object(
      'shipper', concat_ws(E'\n', nullif((select value from app_settings where key = 'company_name'), ''), nullif((select value from app_settings where key = 'company_address'), '')),
      'consignee', concat_ws(E'\n', c.name, nullif(c.address, ''), c.country),
      -- collected from our warehouse: the buyer is not an address we deliver to
      'deliver_to', case when mode = 'pickup' then null else concat_ws(E'\n', c.name, nullif(c.address, ''), c.country) end,
      'pickup_address', case when mode = 'pickup' then concat_ws(E'\n', nullif((select value from app_settings where key = 'company_name'), ''), nullif((select value from app_settings where key = 'warehouse_address'), '')) end,
      'pi_number', o.pi_number, 'customer_po', o.customer_po,
      'terms', concat_ws(' ', terms, nullif(o.delivery_place, '')),
      'mode', mode,
      'forwarder', coalesce(sh.forwarder, sh.carrier), 'carrier', sh.carrier, 'tracking_number', sh.tracking_number,
      'cmr_number', coalesce(nullif(trim(o.cmr_number), ''), sh.cmr_number), 'pallets', coalesce(pallets, sh.pallets), 'collected_by', sh.collected_by, 'vehicle_plate', sh.vehicle_plate,
      'container_number', sh.container_number, 'seal_number', null, 'bl_number', sh.bl_number,
      'port_loading', nullif(concat_ws(', ', sh.port_loading, sh.port_loading_country), ''), 'port_discharge', nullif(concat_ws(', ', sh.port_discharge, sh.port_discharge_country), ''), 'etd', to_char(sh.etd, 'FMDD Mon YYYY'), 'eta', to_char(sh.eta, 'FMDD Mon YYYY'),
      'shipping_marks', null, 'notes', null)
      -- proof of delivery and statement of arrival: invoice, VAT numbers and where the goods go
      || jsonb_build_object(
      'invoice_number', (select i.invoice_number from invoices i where i.sales_order_id = o.id order by i.invoice_date desc nulls last limit 1),
      'company_vat', nullif((select value from app_settings where key = 'company_vat'), ''),
      'buyer_vat', nullif(trim(c.vat_number), ''),
      'destination_country', country_name(c.country))
      -- the CMR boxes that can be filled from the order
      || case when p_type = 'cmr' then jsonb_build_object(
      -- EXW/FCA name our own warehouse as the place: the goods still go to the customer
      'place_of_delivery', coalesce(case when terms in ('DAP','DDP') then nullif(trim(o.delivery_place), '') end, place_line(c.address, country_name(c.country))),
      'place_of_taking_over', taking,
      'established_in', split_part(taking, ', ', 1),
      'documents_attached', nullif(concat_ws(' · ',
          'Packing list ' || (select g.doc_number from generated_documents g where g.sales_order_id = o.id and g.doc_type = 'packing_list' order by g.created_at desc limit 1),
          'Invoice ' || (select i.invoice_number from invoices i where i.sales_order_id = o.id order by i.invoice_date desc nulls last limit 1)), ''),
      'sender_instructions', concat_ws(' ', terms, nullif(o.delivery_place, '')),
      'carriage', case when terms in ('DAP','DDP') then 'paid' else 'forward' end,
      'pallet_tare_kg', coalesce((select case when trim(value) ~ '^[0-9]+([.,][0-9]+)?$' then replace(trim(value), ',', '.')::numeric end from app_settings where key = 'pallet_tare_kg'), 20))
      else '{}'::jsonb end,
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
               'product_id', p.id, 'description', p.name, 'sku', p.sku, 'qty', l.quantity - l.quantity_cancelled,
               'units_per_carton', p.units_per_carton, 'net_kg_carton', p.carton_net_kg, 'gross_kg_carton', p.carton_weight_kg,
               'length_cm', p.carton_length_cm, 'width_cm', p.carton_width_cm, 'height_cm', p.carton_height_cm,
               'cartons', null, 'net_kg', null, 'gross_kg', null, 'cbm', null, 'remarks', null,
               'packing', coalesce((
                 select jsonb_agg(jsonb_build_object('name', k.name, 'kind', u.kind, 'units', k.units, 'pieces', k.pieces, 'pallet_no', k.pallet_no,
                          'unit_pieces', v.pieces, 'net_kg', v.net_kg, 'gross_kg', v.gross_kg, 'length_cm', v.length_cm, 'width_cm', v.width_cm, 'height_cm', v.height_cm)
                          order by k.sort, k.id)
                   from order_line_packing k join packaging_unit_names u on u.name = k.name
                   left join v_product_packaging v on v.product_id = p.id and v.name = k.name
                  where k.sales_order_line_id = l.id), '[]'::jsonb)) order by l.line_no)
        from sales_order_lines l join products p on p.id = l.product_id
       where l.sales_order_id = p_order and l.quantity - l.quantity_cancelled > 0), '[]'))
  into result;
  return result;
end $$;
