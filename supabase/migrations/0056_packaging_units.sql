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
