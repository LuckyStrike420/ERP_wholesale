// Block 3: payments per order. v_money_pos = the factory side per (open order, PO), plus open POs without an
// open order; v_money_totals = to receive / to pay / to pass on, per currency. Today = 2026-11-10.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, one, all } from './db.ts';
import { seed, mkOrder, mkPO, order, po, num } from './fixtures.ts';

/** an FOB order (30% deposit, 1000 EUR) with one line on an FOB PO (30% deposit, 456) */
async function setup(opts: { poCurrency?: (cur: string) => string; custDeposit?: number } = {}) {
  const db = await freshDb(); const s = await seed(db);
  const p = await mkPO(db, '9001', s.sup, 'FOB');
  const o = await mkOrder(db, { pi: '26001', type: 'FOB', customer: s.cust, status: 'po_received', lines: [{ product: s.fixed, qty: 100, price: 10, po: p }] });
  const cur: string = (await order(db, o)).currency;   // the order's currency comes from its order type
  await db.query(`update purchase_orders set deposit_pct = 0.3, currency = $2 where id = $1`, [p, opts.poCurrency ? opts.poCurrency(cur) : cur]);
  if (opts.custDeposit != null) await db.query(`update sales_orders set deposit_pct = $2 where id = $1`, [o, opts.custDeposit]);
  return { db, s, p, o, cur };
}
const row = (db: any, p: string) => one<any>(db, `select * from v_money_pos where purchase_order_id = $1`, [p]);
const totals = async (db: any, cur: string) => (await all<any>(db, `select * from v_money_totals where currency = $1`, [cur]))[0];

test('before the customer pays: factory deposit after_customer, nothing to pass on', async () => {
  const { db, p, o } = await setup();
  const rows = await all<any>(db, `select * from v_money_pos where purchase_order_id = $1`, [p]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].sales_order_id, o);
  assert.equal(rows[0].pi_number, '26001');
  assert.equal(rows[0].deposit_state, 'after_customer');
  assert.equal(rows[0].balance_state, 'after_customer');
  assert.equal(num(rows[0].to_pass_on), 0);
});

test('customer deposit in: PO deposit to pass on', async () => {
  const { db, p, o, cur } = await setup();
  await db.query(`select register_customer_payment($1, '2026-11-02', $2)`, [o, num((await order(db, o)).deposit_due)]);
  const r = await row(db, p); const v = await po(db, p);
  assert.equal(r.deposit_state, 'to_pass_on');
  assert.equal(r.balance_state, 'after_customer');
  assert.equal(num(r.to_pass_on), num(v.deposit_outstanding));
  assert.equal(num((await totals(db, cur)).to_pass_on), num(v.deposit_outstanding));
});

test('factory deposit paid, customer fully paid: balance to pass on', async () => {
  const { db, p, o } = await setup();
  await db.query(`select register_supplier_payment($1, '2026-11-03', $2)`, [p, num((await po(db, p)).deposit_due)]);
  await db.query(`select register_customer_payment($1, '2026-11-04', $2)`, [o, num((await order(db, o)).outstanding)]);
  const r = await row(db, p); const v = await po(db, p);
  assert.equal(r.deposit_state, 'paid');
  assert.equal(r.balance_state, 'to_pass_on');
  assert.equal(num(r.to_pass_on), num(v.outstanding));
});

test('late beats waiting', async () => {
  const { db, p, cur } = await setup();
  await db.query(`update purchase_orders set deposit_due_date = '2026-11-01' where id = $1`, [p]);
  const r = await row(db, p); const v = await po(db, p);
  assert.equal(r.deposit_state, 'late');
  assert.equal(num(r.to_pass_on), 0);
  assert.equal(num((await totals(db, cur)).overdue_out), num(v.deposit_outstanding));
});

test('0% customer deposit: factory deposit to pass on at once', async () => {
  const { db, p } = await setup({ custDeposit: 0 });
  const r = await row(db, p);
  assert.equal(r.deposit_state, 'to_pass_on');
  assert.equal(num(r.to_pass_on), num((await po(db, p)).deposit_outstanding));
});

test('euro and dollar are never added together', async () => {
  const { db, s, p, o, cur } = await setup();
  const other = cur === 'USD' ? 'EXW' : 'FOB';      // an order type in the other currency, without a PO
  const o2 = await mkOrder(db, { pi: '26004', type: other as any, customer: s.cust2, status: 'pi_sent', lines: [{ product: s.fixed, qty: 10, price: 10 }] });
  const cur2: string = (await order(db, o2)).currency;
  assert.notEqual(cur2, cur);
  const a = await totals(db, cur), b = await totals(db, cur2);
  assert.equal(num(a.to_receive), num((await order(db, o)).outstanding));
  assert.equal(num(a.to_pay), num((await po(db, p)).outstanding));
  assert.equal(num(b.to_receive), num((await order(db, o2)).outstanding));
  assert.equal(num(b.to_pay), 0);
  assert.equal((await row(db, p)).currency, cur);
});

test('component PO linked to the order through its own line shows at that order', async () => {
  const db = await freshDb(); const s = await seed(db);
  const o = await mkOrder(db, { pi: '26005', type: 'EXW', customer: s.cust, status: 'deposit_received', lines: [{ product: s.fixed, qty: 10, price: 10 }] });
  const p = await mkPO(db, '9005', s.sup, 'EXW');
  await db.query(`insert into purchase_order_lines (purchase_order_id, product_id, quantity, unit_price, sales_order_id) values ($1, $2, 10, 0.5, $3)`, [p, s.pct, o]);
  const r = await row(db, p);
  assert.equal(r.sales_order_id, o);
  assert.equal(r.pi_number, '26005');
});

test('completed order with the factory still unpaid keeps its money to pass on', async () => {
  const { db, p, o, cur } = await setup();
  await db.query(`insert into invoices (sales_order_id, invoice_number, invoice_date) values ($1, 'CI-9', '2026-11-05')`, [o]);
  await db.query(`select register_customer_payment($1, '2026-11-06', $2)`, [o, num((await order(db, o)).outstanding)]);
  await db.query(`update sales_orders set status = 'completed' where id = $1`, [o]);
  const r = await row(db, p);
  assert.equal(r.sales_order_id, o);
  assert.equal(r.balance_state, 'to_pass_on');
  assert.equal(num(r.to_pass_on), num((await po(db, p)).outstanding));
  assert.equal(num((await totals(db, cur)).to_pass_on), num((await po(db, p)).outstanding));
});

test('voided payment does not count', async () => {
  const { db, p, o } = await setup();
  const pay = (await one<any>(db, `select register_customer_payment($1, '2026-11-02', $2) id`, [o, num((await order(db, o)).deposit_due)])).id;
  assert.equal((await row(db, p)).deposit_state, 'to_pass_on');
  await db.query(`select void_payment($1, 'wrong order')`, [pay]);
  assert.equal((await row(db, p)).deposit_state, 'after_customer');
});

test('cancelled order: its open PO moves to the no-order rows', async () => {
  const { db, s, p, o } = await setup();
  // the PO also buys something for stock, so it still has money open once the order's lines stop counting
  await db.query(`insert into purchase_order_lines (purchase_order_id, product_id, quantity, unit_price) values ($1, $2, 100, 1)`, [p, s.pct]);
  await db.query(`update sales_orders set status = 'cancelled' where id = $1`, [o]);
  const rows = await all<any>(db, `select * from v_money_pos where purchase_order_id = $1`, [p]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].sales_order_id, null);
  assert.equal(rows[0].deposit_state, 'open');
  assert.equal(num(rows[0].to_pass_on), 0);
});

test('orders without PO still listed via v_orders; no v_money_pos row', async () => {
  const db = await freshDb(); const s = await seed(db);
  const o = await mkOrder(db, { pi: '26002', type: 'EXW', customer: s.cust, status: 'pi_sent', lines: [{ product: s.fixed, qty: 10, price: 10 }] });
  assert.equal((await all<any>(db, `select * from v_money_pos where sales_order_id = $1`, [o])).length, 0);
  const t = await totals(db, (await order(db, o)).currency);
  assert.equal(t.orders, 1);
  assert.equal(num(t.to_receive), num((await order(db, o)).outstanding));
});

test('shared PO: one row per order, counted once', async () => {
  const { db, s, p, cur } = await setup();
  const o2 = await mkOrder(db, { pi: '26003', type: 'FOB', customer: s.cust2, status: 'po_received', lines: [{ product: s.fixed, qty: 50, price: 10, po: p }] });
  const rows = await all<any>(db, `select pi_number, shared_with from v_money_pos where purchase_order_id = $1 order by pi_number`, [p]);
  assert.deepEqual(rows.map(r => [r.pi_number, r.shared_with]), [['26001', '26003'], ['26003', '26001']]);
  const t = await totals(db, cur);
  assert.equal(t.pos, 1);
  assert.equal(num(t.to_pay), num((await po(db, p)).outstanding));
});

test('authenticated can read, anon cannot', async () => {
  const db = await freshDb();
  for (const v of ['v_money_pos', 'v_money_totals']) {
    assert.equal((await one<any>(db, `select has_table_privilege('authenticated', $1, 'select') ok`, [v])).ok, true, v);
    // no anon role in the test database; on Supabase the migration revokes it explicitly
    assert.equal((await one<any>(db, `select not exists (select from pg_roles where rolname = 'anon') or not has_table_privilege('anon', $1, 'select') ok`, [v])).ok, true, v);
    assert.equal((await one<any>(db, `select bool_or(privilege_type = 'SELECT') ok from information_schema.role_table_grants where table_name = $1 and grantee = 'PUBLIC'`, [v])).ok ?? false, false, v);
  }
});
