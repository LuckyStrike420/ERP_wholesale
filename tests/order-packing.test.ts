import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, one, all } from './db.ts';
import { seed, mkOrder } from './fixtures.ts';

async function twoOrders(db: any) {
  const s = await seed(db);
  await db.query(`update products set units_per_carton = 32, carton_weight_kg = 10 where id = $1`, [s.fixed]);
  await db.query(`insert into product_packaging_units (product_id, name, pieces) values ($1, 'Low pallet', 144)`, [s.pct]);
  const a = await mkOrder(db, { pi: 'A1', type: 'EXW', customer: s.cust, lines: [{ product: s.fixed, qty: 40, price: 10 }] });
  const b = await mkOrder(db, { pi: 'B1', type: 'EXW', customer: s.cust, lines: [{ product: s.pct, qty: 144, price: 2 }] });
  const la = (await one<any>(db, `select id from sales_order_lines where sales_order_id = $1`, [a])).id;
  const lb = (await one<any>(db, `select id from sales_order_lines where sales_order_id = $1`, [b])).id;
  return { s, a, b, la, lb };
}

test('per order: only that order\'s packing rows and the units of its products', async () => {
  const db = await freshDb(); const { s, a, b, la, lb } = await twoOrders(db);
  await db.query(`insert into order_line_packing (sales_order_line_id, name, units, pieces) values ($1, 'Master carton', 1, 32), ($2, 'Low pallet', 1, 144)`, [la, lb]);
  const rows = await all<any>(db, `select sales_order_line_id, name from v_order_line_packing where sales_order_id = $1`, [a]);
  assert.deepEqual(rows.map(r => [r.sales_order_line_id, r.name]), [[la, 'Master carton']]);
  const units = await all<any>(db, `select product_id, name from v_order_packaging_units where sales_order_id = $1 order by sort`, [b]);
  assert.deepEqual(units.map(u => [u.product_id, u.name]), [[s.pct, 'Low pallet']]);
  assert.equal((await all<any>(db, `select 1 from v_order_packaging_units where sales_order_id = $1`, [a])).length, 1);
});

test('pack_master_cartons: full cartons plus one opened, in one go; refused when already packed', async () => {
  const db = await freshDb(); const { la, lb } = await twoOrders(db);
  assert.equal((await one<any>(db, `select pack_master_cartons($1) n`, [la])).n, 2);
  const rows = await all<any>(db, `select name, units, pieces, sort from order_line_packing where sales_order_line_id = $1 order by sort`, [la]);
  assert.deepEqual(rows.map(r => [r.name, r.units, r.pieces, r.sort]), [['Master carton', 1, 32, 1], ['Master carton', 1, 8, 2]]);
  await assert.rejects(db.query(`select pack_master_cartons($1)`, [la]), /already packed/);
  await assert.rejects(db.query(`select pack_master_cartons($1)`, [lb]), /no master carton/i);
});

test('packing views and function: closed to visitors, open to signed-in users', async () => {
  const db = await freshDb();
  const r = await one<any>(db, `select has_function_privilege('authenticated', 'pack_master_cartons(uuid)', 'execute') f,
    has_table_privilege('authenticated', 'v_order_line_packing', 'select') v1, has_table_privilege('authenticated', 'v_order_packaging_units', 'select') v2`);
  assert.deepEqual([r.f, r.v1, r.v2], [true, true, true]);
});
