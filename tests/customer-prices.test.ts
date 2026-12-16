import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, one, all } from './db.ts';
import { seed, mkOrder, num } from './fixtures.ts';

const setPrice = (db: any, c: string, p: string, t: string, moq: number | null, price: number | null, agreed: number | null = null) =>
  one<any>(db, `select set_customer_price($1,$2,$3,$4,$5,$6) as id`, [c, p, t, moq, price, agreed]).then(r => r.id as string);
const prices = (db: any, c: string) => all<any>(db, `select * from v_customer_prices where customer_id = $1 order by order_type, coalesce(moq,0)`, [c]);

test('standard agreements fold into the product', async () => {
  const db = await freshDb(); const s = await seed(db);
  await db.query(`update products set sale_price_exw = 9.31 where id = $1`, [s.fixed]);
  await db.query(`alter table price_agreements alter column customer_id drop not null`);
  await db.query(`insert into price_agreements (product_id, customer_id, order_type, sale_price) values ($1,null,'EXW',9.30), ($2,null,'FOB',17.25)`, [s.fixed, s.share]);
  await db.query(`select fold_standard_agreements()`);
  const p1 = await one<any>(db, `select sale_price_exw from products where id = $1`, [s.fixed]);
  const p2 = await one<any>(db, `select sale_price_fob from products where id = $1`, [s.share]);
  assert.deepEqual([num(p1.sale_price_exw), num(p2.sale_price_fob)], [9.31, 17.25]);
  assert.equal(num((await one<any>(db, `select count(*) n from price_agreements where customer_id is null`)).n), 0);
  await db.query(`alter table price_agreements alter column customer_id set not null`);
  await assert.rejects(db.query(`insert into price_agreements (product_id, customer_id, order_type, sale_price) values ($1,null,'EXW',1)`, [s.fixed]));
});

test('FOB price with agreed cost', async () => {
  const db = await freshDb(); const s = await seed(db);
  await setPrice(db, s.cust, s.fixed, 'FOB', null, 8.34, 7.49);
  const [r] = await prices(db, s.cust);
  assert.deepEqual([num(r.sale_price), num(r.unit_cost), r.cost_source, num(r.margin), r.currency], [8.34, 7.49, 'agreement', 0.85, 'USD']);
  assert.ok(Math.abs(num(r.margin_pct) - 0.1019) < 0.0001);
});

test('FOB price without agreed cost uses the rule', async () => {
  const db = await freshDb(); const s = await seed(db);
  await db.query(`update products set sale_price_fob = 6.5 where id = $1`, [s.fixed]);
  await setPrice(db, s.cust, s.fixed, 'FOB', null, 6);
  const [r] = await prices(db, s.cust);
  assert.deepEqual([num(r.unit_cost), r.cost_source, num(r.standard_price), num(r.margin)], [4.56, 'product_rule', 6.5, 1.44]);
});

test('EXW uses the batch that ships next', async () => {
  const db = await freshDb(); const s = await seed(db);
  const b1 = (await one<any>(db, `insert into batches (batch_number, supplier_id, received_date) values ('B-OLD',$1,'2026-10-01') returning id`, [s.sup])).id;
  const b2 = (await one<any>(db, `insert into batches (batch_number, supplier_id, received_date) values ('B-NEW',$1,'2026-11-01') returning id`, [s.sup])).id;
  const bi1 = (await one<any>(db, `insert into batch_items (batch_id, product_id, qty_received, cost_basis, share_above_basis) values ($1,$2,100,4,0) returning id`, [b1, s.share])).id;
  await db.query(`insert into batch_items (batch_id, product_id, qty_received, cost_basis, share_above_basis) values ($1,$2,50,5,0)`, [b2, s.share]);
  await db.query(`insert into stock_adjustments (batch_item_id, kind, quantity) values ($1,'Overig',-100)`, [bi1]);
  await db.query(`insert into landed_costs (batch_id, kind, amount, currency, allocate_by) values ($1,'freight',100,'EUR','quantity')`, [b2]);
  await setPrice(db, s.cust, s.share, 'EXW', null, 13);
  const [r] = await prices(db, s.cust);
  assert.deepEqual([num(r.unit_cost), r.cost_source, r.batch_number, num(r.margin)], [7, 'batch', 'B-NEW', 6]);
  const st = await all<any>(db, `select batch_number, ships_next, landed_per_unit l from v_batches_in_stock where product_id = $1`, [s.share]);
  assert.deepEqual(st.map(x => [x.batch_number, x.ships_next, num(x.l)]), [['B-NEW', true, 2]]);
});

test('no batch in stock and no rule → cost null', async () => {
  const db = await freshDb(); const s = await seed(db);
  const p = (await one<any>(db, `insert into products (name) values ('Batch only') returning id`)).id;
  await setPrice(db, s.cust, p, 'EXW', null, 10);
  const [r] = await prices(db, s.cust);
  assert.deepEqual([r.unit_cost, r.margin, r.margin_pct, r.cost_source], [null, null, null, null]);
});

test('quantity step rows, and suggest_sale_price uses the quantity step', async () => {
  const db = await freshDb(); const s = await seed(db);
  await setPrice(db, s.cust, s.fixed, 'EXW', null, 13);
  await setPrice(db, s.cust, s.fixed, 'EXW', 576, 12);
  assert.deepEqual((await prices(db, s.cust)).map(r => [r.moq, num(r.sale_price)]), [[null, 13], [576, 12]]);
  const q = async (n: number) => num((await one<any>(db, `select sale_price from suggest_sale_price($1,$2,'EXW','2026-11-10',$3)`, [s.fixed, s.cust, n])).sale_price);
  assert.deepEqual([await q(600), await q(100)], [12, 13]);
});

test('suggest_sale_price falls back to the product price', async () => {
  const db = await freshDb(); const s = await seed(db);
  await db.query(`update products set sale_price_exw = 9.31 where id = $1`, [s.fixed]);
  await setPrice(db, s.cust, s.fixed, 'EXW', null, 9);
  const r = await one<any>(db, `select * from suggest_sale_price($1,$2,'EXW','2026-11-10',10)`, [s.fixed, s.cust2]);
  assert.deepEqual([num(r.sale_price), r.source], [9.31, 'product_price']);
});

test('price change on an unused agreement updates in place', async () => {
  const db = await freshDb(); const s = await seed(db);
  const a = await setPrice(db, s.cust, s.fixed, 'FOB', null, 8.34, 7.49);
  const b = await setPrice(db, s.cust, s.fixed, 'FOB', null, 8.5, 7.49);
  assert.equal(a, b);
  const rows = await all<any>(db, `select sale_price from price_agreements where customer_id = $1`, [s.cust]);
  assert.deepEqual(rows.map(r => num(r.sale_price)), [8.5]);
});

test('price change on a used agreement keeps the old row for its orders', async () => {
  const db = await freshDb(); const s = await seed(db);
  const a = await setPrice(db, s.cust, s.fixed, 'FOB', null, 8.34, 7.49);
  const o = await mkOrder(db, { pi: 'F1', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 8.34 }] });
  const b = await setPrice(db, s.cust, s.fixed, 'FOB', null, 8.5, 7.49);
  assert.notEqual(a, b);
  const old = await one<any>(db, `select superseded_at is not null s, valid_to from price_agreements where id = $1`, [a]);
  assert.deepEqual([old.s, old.valid_to], [true, null]);
  const sug = await one<any>(db, `select sale_price from suggest_sale_price($1,$2,'FOB','2026-11-10',10)`, [s.fixed, s.cust]);
  assert.equal(num(sug.sale_price), 8.5);
  const l = await one<any>(db, `select unit_cost, cost_source from v_order_lines where sales_order_id = $1`, [o]);
  assert.deepEqual([num(l.unit_cost), l.cost_source], [7.49, 'agreement']);
  assert.deepEqual((await prices(db, s.cust)).map(r => num(r.sale_price)), [8.5]);
});

test('remove_customer_price deletes an unused row and closes a used one', async () => {
  const db = await freshDb(); const s = await seed(db);
  const a = await setPrice(db, s.cust, s.fixed, 'EXW', null, 9);
  await db.query(`select remove_customer_price($1)`, [a]);
  assert.equal(num((await one<any>(db, `select count(*) n from price_agreements where id = $1`, [a])).n), 0);
  const b = await setPrice(db, s.cust, s.fixed, 'FOB', null, 8.34, 7.49);
  const o = await mkOrder(db, { pi: 'F2', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 8.34 }] });
  await db.query(`select remove_customer_price($1)`, [b]);
  assert.equal((await prices(db, s.cust)).length, 0);
  const l = await one<any>(db, `select unit_cost from v_order_lines where sales_order_id = $1`, [o]);
  assert.equal(num(l.unit_cost), 7.49);
});

test('a used row of a cancelled order does not count as used', async () => {
  const db = await freshDb(); const s = await seed(db);
  const a = await setPrice(db, s.cust, s.fixed, 'FOB', null, 8.34, 7.49);
  const o = await mkOrder(db, { pi: 'F3', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 8.34 }] });
  await db.query(`update sales_orders set status = 'cancelled' where id = $1`, [o]);
  assert.equal(await setPrice(db, s.cust, s.fixed, 'FOB', null, 8.5, 7.49), a);
});

test('second current agreement for the same key is refused', async () => {
  const db = await freshDb(); const s = await seed(db);
  await setPrice(db, s.cust, s.fixed, 'FOB', null, 8.34);
  await assert.rejects(db.query(`insert into price_agreements (product_id, customer_id, order_type, sale_price) values ($1,$2,'FOB',9)`, [s.fixed, s.cust]));
  await assert.rejects(setPrice(db, s.cust, s.fixed, 'FOB', null, null));
});

test('access', async () => {
  const db = await freshDb();
  const r = await one<any>(db, `select has_table_privilege('authenticated','v_customer_prices','select') a,
    has_table_privilege('authenticated','v_batches_in_stock','select') b,
    has_function_privilege('authenticated','set_customer_price(uuid,uuid,text,int,numeric,numeric)','execute') c,
    has_function_privilege('authenticated','remove_customer_price(uuid)','execute') d,
    has_function_privilege('authenticated','fold_standard_agreements()','execute') e`);
  assert.deepEqual([r.a, r.b, r.c, r.d, r.e], [true, true, true, true, false]);
});

test('an order dated today keeps its agreed cost when the price changes', async () => {
  const db = await freshDb(); const s = await seed(db);
  await setPrice(db, s.cust, s.fixed, 'FOB', null, 8.34, 7.49);
  const o = await mkOrder(db, { pi: 'T1', type: 'FOB', customer: s.cust, poDate: '2026-11-10', lines: [{ product: s.fixed, qty: 10, price: 8.34 }] });
  await setPrice(db, s.cust, s.fixed, 'FOB', null, 8.5, 7.49);
  const l = await one<any>(db, `select unit_cost, cost_source from v_order_lines where sales_order_id = $1`, [o]);
  assert.deepEqual([num(l.unit_cost), l.cost_source], [7.49, 'agreement']);
  // an order dated before the change, at the new price, finds the agreed cost too
  const o2 = await mkOrder(db, { pi: 'T2', type: 'FOB', customer: s.cust, poDate: '2026-11-01', lines: [{ product: s.fixed, qty: 10, price: 8.5 }] });
  const l2 = await one<any>(db, `select unit_cost, cost_source from v_order_lines where sales_order_id = $1`, [o2]);
  assert.deepEqual([num(l2.unit_cost), l2.cost_source], [7.49, 'agreement']);
});

test('a second change on the same day, after the new price was used, works', async () => {
  const db = await freshDb(); const s = await seed(db);
  await setPrice(db, s.cust, s.fixed, 'FOB', null, 8.34, 7.49);
  await mkOrder(db, { pi: 'S1', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 8.34 }] });
  await setPrice(db, s.cust, s.fixed, 'FOB', null, 8.5, 7.49);
  const o = await mkOrder(db, { pi: 'S2', type: 'FOB', customer: s.cust, poDate: '2026-11-10', lines: [{ product: s.fixed, qty: 10, price: 8.5 }] });
  const c = await setPrice(db, s.cust, s.fixed, 'FOB', null, 8.55, 7.49);
  assert.deepEqual((await prices(db, s.cust)).map(r => num(r.sale_price)), [8.55]);
  await db.query(`select remove_customer_price($1)`, [c]);
  assert.equal((await prices(db, s.cust)).length, 0);
  const l = await one<any>(db, `select unit_cost from v_order_lines where sales_order_id = $1`, [o]);
  assert.equal(num(l.unit_cost), 7.49);
});

test('changing back to an earlier price reuses its old row', async () => {
  const db = await freshDb(); const s = await seed(db);
  const a = await setPrice(db, s.cust, s.fixed, 'FOB', null, 8.34, 7.49);
  await mkOrder(db, { pi: 'R1', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 8.34 }] });
  const b = await setPrice(db, s.cust, s.fixed, 'FOB', null, 8.5, 7.49);
  await mkOrder(db, { pi: 'R2', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 8.5 }] });
  assert.equal(await setPrice(db, s.cust, s.fixed, 'FOB', null, 8.34, 7.49), a);
  const rows = await all<any>(db, `select id, superseded_at is null cur from price_agreements where customer_id = $1 order by sale_price`, [s.cust]);
  assert.deepEqual(rows.map(r => [r.id, r.cur]), [[a, true], [b, false]]);
  // a removed, unused price that comes back while an old row exists for it
  await db.query(`select remove_customer_price($1)`, [a]);
  assert.equal((await prices(db, s.cust)).length, 0);
  assert.equal(await setPrice(db, s.cust, s.fixed, 'FOB', null, 8.5, 7.49), b);
});
