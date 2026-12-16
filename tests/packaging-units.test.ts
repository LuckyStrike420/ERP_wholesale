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

// ---------------- task 2: packing per order line, draft_document ----------------
import { mkOrder } from './fixtures.ts';

async function packed(db: any) {
  const s = await seed(db);
  await db.query(`update products set units_per_carton = 32, carton_weight_kg = 10 where id = $1`, [s.fixed]);
  await db.query(`insert into product_packaging_units (product_id, name, pieces, gross_kg) values ($1, 'Low pallet', 144, 115)`, [s.pct]);
  const o = await mkOrder(db, { pi: 'P1', type: 'EXW', customer: s.cust, lines: [{ product: s.fixed, qty: 40, price: 10 }, { product: s.pct, qty: 288, price: 2 }, { product: s.share, qty: 5, price: 20 }] });
  const ls = await all<any>(db, `select id from sales_order_lines where sales_order_id = $1 order by line_no`, [o]);
  await db.query(`insert into order_line_packing (sales_order_line_id, name, units, pieces, pallet_no, sort) values
    ($1, 'Master carton', 1, 32, 1, 1), ($1, 'Master carton', 1, 8, 1, 2), ($2, 'Low pallet', 2, 144, null, 1)`, [ls[0].id, ls[1].id]);
  return { s, o, ls };
}

test('packing rows: a pallet cannot go on a pallet; deleted with the order line', async () => {
  const db = await freshDb(); const { ls } = await packed(db);
  await assert.rejects(db.query(`insert into order_line_packing (sales_order_line_id, name, units, pieces, pallet_no) values ($1, 'Low pallet', 1, 144, 1)`, [ls[1].id]), /pallet cannot be put on a pallet/);
  await db.query(`delete from sales_order_lines where id = $1`, [ls[0].id]);
  assert.equal((await all<any>(db, `select 1 from order_line_packing where sales_order_line_id = $1`, [ls[0].id])).length, 0);
});

test('draft_document passes the packing and counts pallets', async () => {
  const db = await freshDb(); const { s, o } = await packed(db);
  const d = (await one<any>(db, `select draft_document($1, 'packing_list') as d`, [o])).d;
  assert.equal(num(d.header.pallets), 3);
  assert.deepEqual(d.lines[0].packing.map((p: any) => [p.name, p.kind, p.units, p.pieces, p.pallet_no, p.unit_pieces, num(p.gross_kg)]),
    [['Master carton', 'package', 1, 32, 1, 32, 10], ['Master carton', 'package', 1, 8, 1, 32, 10]]);
  assert.deepEqual(d.lines[1].packing.map((p: any) => [p.name, p.kind, p.units, p.pallet_no, p.unit_pieces, num(p.gross_kg)]), [['Low pallet', 'pallet', 2, null, 144, 115]]);
  assert.deepEqual(d.lines[2].packing, []);
  // without packing rows the pallets come from the shipment, as before
  const o2 = await mkOrder(db, { pi: 'P2', type: 'EXW', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 10 }] });
  const sh = (await one<any>(db, `insert into shipments (pallets) values (4) returning id`)).id;
  await db.query(`insert into shipment_orders (shipment_id, sales_order_id) values ($1, $2)`, [sh, o2]);
  assert.equal(num((await one<any>(db, `select draft_document($1, 'packing_list') as d`, [o2])).d.header.pallets), 4);
});

test('draft_document for a CMR', async () => {
  const db = await freshDb(); const { s, o } = await packed(db);
  await db.query(`update app_settings set value = 'De Langkamp 6' || chr(10) || '3961 MS Wijk bij Duurstede' || chr(10) || 'The Netherlands' where key = 'warehouse_address'`);
  await db.query(`insert into app_settings (key, value) select 'warehouse_address', 'De Langkamp 6' || chr(10) || '3961 MS Wijk bij Duurstede' || chr(10) || 'The Netherlands' on conflict (key) do nothing`);
  await db.query(`update customers set address = 'str. Gheorghieni 15-17' || chr(10) || '050875 Bucuresti', country = 'RO' where id = $1`, [s.cust]);
  let d = (await one<any>(db, `select draft_document($1, 'cmr') as d`, [o])).d;
  assert.equal(d.doc_number, 'CMR-P1');
  assert.deepEqual([d.header.place_of_delivery, d.header.place_of_taking_over, d.header.established_in, d.header.carriage, num(d.header.pallet_tare_kg)],
    ['050875 Bucuresti, Romania', '3961 MS Wijk bij Duurstede, The Netherlands', '3961 MS Wijk bij Duurstede', 'forward', 20]);
  const pl = (await one<any>(db, `select draft_document($1, 'packing_list') as d`, [o])).d;
  await db.query(`insert into generated_documents (doc_type, doc_number, sales_order_id, header, lines) values ('packing_list', $1, $2, $3, $4)`, [pl.doc_number, o, pl.header, JSON.stringify(pl.lines)]);
  d = (await one<any>(db, `select draft_document($1, 'cmr') as d`, [o])).d;
  assert.match(d.header.documents_attached, /^Packing list PL-P1/);
  await db.query(`update sales_orders set incoterm = 'DAP' where id = $1`, [o]);
  d = (await one<any>(db, `select draft_document($1, 'cmr') as d`, [o])).d;
  assert.equal(d.header.carriage, 'paid');
  await db.query(`insert into generated_documents (doc_type, doc_number, sales_order_id, header, lines) values ('cmr', $1, $2, $3, '[]')`, [d.doc_number, o, d.header]);
});

// ---------------- final review fixes ----------------
test('packed in cartons without pallet numbers: the shipment pallets stand', async () => {
  const db = await freshDb(); const s = await seed(db);
  const o = await mkOrder(db, { pi: 'P3', type: 'EXW', customer: s.cust, lines: [{ product: s.fixed, qty: 64, price: 10 }] });
  const l = (await one<any>(db, `select id from sales_order_lines where sales_order_id = $1`, [o])).id;
  await db.query(`update products set units_per_carton = 32 where id = $1`, [s.fixed]);
  await db.query(`insert into order_line_packing (sales_order_line_id, name, units, pieces) values ($1, 'Master carton', 2, 32)`, [l]);
  const sh = (await one<any>(db, `insert into shipments (pallets) values (4) returning id`)).id;
  await db.query(`insert into shipment_orders (shipment_id, sales_order_id) values ($1, $2)`, [sh, o]);
  assert.equal(num((await one<any>(db, `select draft_document($1, 'packing_list') as d`, [o])).d.header.pallets), 4);
});

test('a restored order line gets its packing back; removing one packing row does not fill the bin', async () => {
  const db = await freshDb(); const { ls } = await packed(db);
  await db.query(`delete from order_line_packing where id = (select id from order_line_packing where sales_order_line_id = $1 order by pieces limit 1)`, [ls[0].id]);
  assert.equal((await all<any>(db, `select 1 from recycle_bin where table_name = 'order_line_packing'`)).length, 0);
  const before = (await all<any>(db, `select id from order_line_packing where sales_order_line_id = $1`, [ls[0].id])).length;
  await db.query(`delete from sales_order_lines where id = $1`, [ls[0].id]);
  const b = (await one<any>(db, `select batch from recycle_bin where table_name = 'sales_order_lines' and row_id = $1`, [ls[0].id])).batch;
  await db.query(`select restore_deleted($1)`, [b]);
  assert.equal((await all<any>(db, `select 1 from order_line_packing where sales_order_line_id = $1`, [ls[0].id])).length, before);
});

test('CMR place of delivery: the customer address unless the terms deliver (DAP/DDP)', async () => {
  const db = await freshDb(); const { s, o } = await packed(db);
  await db.query(`update customers set address = 'str. Gheorghieni 15-17' || chr(10) || '050875 Bucuresti', country = 'RO' where id = $1`, [s.cust]);
  await db.query(`update sales_orders set delivery_place = 'Wijk bij Duurstede' where id = $1`, [o]);
  assert.equal((await one<any>(db, `select draft_document($1, 'cmr') as d`, [o])).d.header.place_of_delivery, '050875 Bucuresti, Romania');
  await db.query(`update sales_orders set incoterm = 'DAP', delivery_place = 'Cluj-Napoca, Romania' where id = $1`, [o]);
  assert.equal((await one<any>(db, `select draft_document($1, 'cmr') as d`, [o])).d.header.place_of_delivery, 'Cluj-Napoca, Romania');
});
