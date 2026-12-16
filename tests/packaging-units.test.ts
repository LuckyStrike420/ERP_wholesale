import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, one, all } from './db.ts';
import { seed, num } from './fixtures.ts';

test('standard unit names; you can add one, rename it, not delete it while used', async () => {
  const db = await freshDb(); const s = await seed(db);
  const names = await all<any>(db, `select name from packaging_unit_names order by sort, name`);
  assert.deepEqual(names.map(r => r.name), ['Retail box', 'Inner carton', 'Master carton', 'Low pallet', 'High pallet', 'Euro pallet']);
  await db.query(`insert into packaging_unit_names (name, kind) values ('Display', 'package')`);
  await db.query(`insert into product_packaging_units (product_id, name, pieces) values ($1, 'Display', 12)`, [s.fixed]);
  await db.query(`update packaging_unit_names set name = 'Display box' where name = 'Display'`);
  assert.equal((await one<any>(db, `select name from product_packaging_units where product_id = $1`, [s.fixed])).name, 'Display box');
  await assert.rejects(db.query(`delete from packaging_unit_names where name = 'Display box'`), /foreign key|violates/);
  await assert.rejects(db.query(`delete from packaging_unit_names where name = 'Master carton'`), /built in/);
  await assert.rejects(db.query(`update packaging_unit_names set name = 'Big box' where name = 'Master carton'`), /built in/);
});

test('v_product_packaging: master carton from the product plus own units', async () => {
  const db = await freshDb(); const s = await seed(db);
  await db.query(`update products set units_per_carton = 6, carton_weight_kg = 7.5, carton_length_cm = 40, carton_width_cm = 30, carton_height_cm = 20 where id = $1`, [s.fixed]);
  await db.query(`insert into product_packaging_units (product_id, name, pieces, gross_kg) values ($1, 'Low pallet', 144, 115)`, [s.fixed]);
  const rows = await all<any>(db, `select name, kind, pieces, gross_kg, unit_id from v_product_packaging where product_id = $1 order by sort`, [s.fixed]);
  assert.deepEqual(rows.map(r => [r.name, r.kind, r.pieces, num(r.gross_kg), r.unit_id === null]), [['Master carton', 'package', 6, 7.5, true], ['Low pallet', 'pallet', 144, 115, false]]);
  assert.equal((await all<any>(db, `select 1 from v_product_packaging where product_id = $1`, [s.pct])).length, 0);
  await assert.rejects(db.query(`insert into product_packaging_units (product_id, name, pieces) values ($1, 'Master carton', 6)`, [s.fixed]), /check/);
  assert.equal((await one<any>(db, `select value from app_settings where key = 'pallet_tare_kg'`)).value, '20');
});

test('packaging tables: read for everyone, write for admin and operations only', async () => {
  const db = await freshDb();
  const r = await one<any>(db, `select has_table_privilege('authenticated','packaging_unit_names','insert') a,
    has_table_privilege('authenticated','product_packaging_units','insert') b,
    has_table_privilege('authenticated','v_product_packaging','select') c`);
  assert.deepEqual([r.a, r.b, r.c], [true, true, true]);
  const pol = await all<any>(db, `select tablename, policyname from pg_policies where tablename in ('packaging_unit_names','product_packaging_units') order by 1, 2`);
  assert.deepEqual(pol.map(p => `${p.tablename}.${p.policyname}`), ['packaging_unit_names.read_all', 'packaging_unit_names.write_ops', 'product_packaging_units.read_all', 'product_packaging_units.write_ops']);
  const rls = await all<any>(db, `select relname from pg_class where relname in ('packaging_unit_names','product_packaging_units') and relrowsecurity order by 1`);
  assert.equal(rls.length, 2);
});
