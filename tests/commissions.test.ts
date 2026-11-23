import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, one, all } from './db.ts';
import { seed, mkOrder } from './fixtures.ts';

test('commission: % of the order value of an introduced customer, in the margin, to pay once the customer paid', async () => {
  const db = await freshDb(); const s = await seed(db);
  const ag = (await one<any>(db, `insert into agents (name) values ('Advisor DE') returning id`)).id;
  const o = await mkOrder(db, { pi: 'C1', type: 'EXW', customer: s.cust, lines: [{ product: s.fixed, qty: 100, price: 10 }] });
  const before = Number((await one<any>(db, `select margin from v_orders where id = $1`, [o])).margin);
  await db.query(`insert into commission_agreements (agent_id, customer_id, pct) values ($1, $2, 0.05)`, [ag, s.cust]);
  const after = Number((await one<any>(db, `select margin from v_orders where id = $1`, [o])).margin);
  assert.equal(Math.round((before - after) * 100) / 100, 50, '5% of 1000 comes off the margin');
  let c = await one<any>(db, `select amount, open, to_pay from v_order_commissions where sales_order_id = $1`, [o]);
  assert.deepEqual([Number(c.amount), Number(c.open), c.to_pay], [50, 50, false]);
  // other customers: none
  const o2 = await mkOrder(db, { pi: 'C2', type: 'EXW', customer: s.cust2, lines: [{ product: s.fixed, qty: 10, price: 10 }] });
  assert.equal((await all<any>(db, `select 1 from v_order_commissions where sales_order_id = $1`, [o2])).length, 0);
  // customer pays → to pay; payout → done
  await db.query(`update sales_orders set vat_applies = false where id = $1`, [o]);
  const tot = Number((await one<any>(db, `select total_receivable from v_orders where id = $1`, [o])).total_receivable);
  const p = (await one<any>(db, `insert into payments (direction, customer_id, payment_date, amount, currency) values ('in', $1, current_date, $2, 'EUR') returning id`, [s.cust, tot])).id;
  await db.query(`insert into payment_allocations (payment_id, sales_order_id, amount) values ($1, $2, $3)`, [p, o, tot]);
  c = await one<any>(db, `select to_pay from v_order_commissions where sales_order_id = $1`, [o]);
  assert.equal(c.to_pay, true);
  assert.equal((await all<any>(db, `select 1 from v_attention where code = 'commission_to_pay' and entity_id = $1`, [o])).length, 1);
  await db.query(`insert into commission_payouts (agent_id, sales_order_id, amount, reference) values ($1, $2, 50, 'Bank')`, [ag, o]);
  c = await one<any>(db, `select open, to_pay from v_order_commissions where sales_order_id = $1`, [o]);
  assert.deepEqual([Number(c.open), c.to_pay], [0, false]);
});
