import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, all, one } from './db.ts';
import { seed, mkOrder } from './fixtures.ts';

// 0043: order-line figures are stored at commit and must always equal the calculation.

test('figures are stored after a change and match the calculation', async () => {
  const db = await freshDb(); const s = await seed(db);
  await mkOrder(db, { pi: 'S1', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 100, price: 10 }, { product: s.share, qty: 10, price: 60 }] });
  assert.equal(Number((await one(db, `select count(*) as n from order_line_figures`)).n), 2);
  assert.deepEqual(await all(db, `select * from figures_drift()`), []);
  assert.equal(Number((await one(db, `select count(*) as n from figures_dirty`)).n), 0);
});

test('inside an open transaction the change is already visible, and a rollback leaves the stored rows alone', async () => {
  const db = await freshDb(); const s = await seed(db);
  const o = await mkOrder(db, { pi: 'S2', type: 'EXW', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 9 }] });
  await db.exec('begin');
  await db.query(`insert into sales_order_lines (sales_order_id, line_no, product_id, quantity, unit_price) values ($1, 2, $2, 5, 9)`, [o, s.fixed]);
  assert.equal(Number((await one(db, `select count(*) as n from v_order_lines where sales_order_id = $1`, [o])).n), 2);
  assert.equal(Number((await one(db, `select order_value from v_orders where id = $1`, [o])).order_value), 135);
  await db.exec('rollback');
  assert.equal(Number((await one(db, `select count(*) as n from order_line_figures where sales_order_id = $1`, [o])).n), 1);
  assert.deepEqual(await all(db, `select * from figures_drift()`), []);
});

test('a cost-rule change refreshes existing lines', async () => {
  const db = await freshDb(); const s = await seed(db);
  const o = await mkOrder(db, { pi: 'S3', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 100, price: 10 }] });
  await db.query(`update product_cost_rules set cost_basis = 5.00 where product_id = $1 and order_type = 'FOB'`, [s.fixed]);
  const l = await one(db, `select unit_cost from v_order_lines where sales_order_id = $1`, [o]);
  assert.equal(Number(l.unit_cost), 5);
  assert.deepEqual(await all(db, `select * from figures_drift()`), []);
});

test('automation rules still run once after an order change', async () => {
  const db = await freshDb(); const s = await seed(db);
  // the chase rules are off since 0050 (order steps took over); switched on here to test the engine
  await db.query(`update automation_rules set active = true where action = 'task' and only_if in ('deposit_open','balance_open')`);
  await mkOrder(db, { pi: 'S4', type: 'FOB', customer: s.cust, status: 'pi_sent', lines: [{ product: s.fixed, qty: 100, price: 10 }] });
  const tasks = await all(db, `select title from tasks where title like 'Chase deposit PI S4%'`);
  assert.equal(tasks.length, 1);
});

test('a bulk load with automations switched off still stores the figures', async () => {
  const db = await freshDb(); const s = await seed(db);
  await db.exec(`set app.no_automations = 'on'`);
  await mkOrder(db, { pi: 'S5', type: 'FOB', customer: s.cust, status: 'pi_sent', lines: [{ product: s.fixed, qty: 1, price: 10 }] });
  await db.exec(`reset app.no_automations`);
  assert.equal(Number((await one(db, `select count(*) as n from order_line_figures`)).n), 1);
  assert.equal((await all(db, `select 1 from tasks where title like 'Chase deposit PI S5%'`)).length, 0);
});

test('a difference between stored and calculated figures is logged, never silent', async () => {
  const db = await freshDb(); const s = await seed(db);
  await mkOrder(db, { pi: 'S6', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 100, price: 10 }] });
  assert.equal(Number((await one(db, `select check_figures_drift() as n`)).n), 0);
  assert.equal(Number((await one(db, `select count(*) as n from figures_drift_log`)).n), 0);
  await db.exec(`update order_line_figures set revenue = revenue + 1`);   // simulate a missed refresh
  assert.equal(Number((await one(db, `select check_figures_drift() as n`)).n), 2);   // the stored row and the calculated one
  assert.equal(Number((await one(db, `select count(*) as n from figures_drift_log`)).n), 1);
  assert.equal(Number((await one(db, `select refresh_order_figures() as n`)).n), 1);
  assert.equal(Number((await one(db, `select check_figures_drift() as n`)).n), 0);
});
