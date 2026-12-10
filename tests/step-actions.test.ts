import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations } from '../src/db/migrate.ts';
import { freshDb, one, all } from './db.ts';
import { seed, mkOrder, mkPO } from './fixtures.ts';

const ADMIN = '00000000-0000-0000-0000-0000000000a1', OPS = '00000000-0000-0000-0000-0000000000a2';
const as = (db: any, u: string | null) => db.query(`select set_config('request.jwt.claims', $1, false)`, [u ? JSON.stringify({ sub: u }) : '']);
const fails = (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: any) => re.test(e.message));
const users = async (db: any) => {
  await db.query(`insert into profiles (user_id, full_name, role) values ($1, 'Admin', 'admin'), ($2, 'Ops', 'operations')`, [ADMIN, OPS]);
  await as(db, OPS);
};
// v_order_steps of one order as {[code]: row}; dates as 'YYYY-MM-DD' text in done_s / due_s
const steps = async (db: any, o: string) => Object.fromEntries((await all<any>(db,
  `select *, done_on::text as done_s, due_date::text as due_s from v_order_steps where sales_order_id = $1`, [o])).map(r => [r.code, r]));
const rec = async (db: any, o: string, code: string) => one<any>(db,
  `select *, seen_done_at::text as seen_s, done_at::text as done_at_s from order_steps where sales_order_id = $1 and code = $2`, [o, code]);
const status = async (db: any, o: string) => (await one<any>(db, `select status from sales_orders where id = $1`, [o])).status;
const attach = async (db: any, table: string, id: string, slot: string, at?: string) => (await one<any>(db,
  `insert into attachments (entity_table, entity_id, slot, file_name, storage_path, created_at) values ($1, $2, $3, 'f.pdf', 'x/f.pdf', coalesce($4::timestamptz, now())) returning id`,
  [table, id, slot, at ?? null])).id;
const ship = async (db: any, o: string, cols: Record<string, string> = {}) => {
  const sh = (await one<any>(db, `insert into shipments (container_number) values ('C1') returning id`)).id;
  await db.query(`insert into shipment_orders (shipment_id, sales_order_id) values ($1, $2)`, [sh, o]);
  for (const [k, v] of Object.entries(cols)) await db.query(`update shipments set ${k} = $2 where id = $1`, [sh, v]);
  return sh;
};

test('step_done only for check steps; step_skip needs a reason; reopen undoes both', async () => {
  const db = await freshDb('2026-11-10'); const s = await seed(db); await users(db);
  const o = await mkOrder(db, { pi: 'F1', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });

  await fails(db.query(`select step_done($1, 'pi_sent')`, [o]), /^This step completes by itself: when the PI has a number$/);
  await fails(db.query(`select step_done($1, 'proofs_in')`, [o]), /^This step completes by itself: when a file is in Printing proofs$/);
  await fails(db.query(`select step_done($1, 'customer_deposit')`, [o]), /^This step completes by itself: when the customer deposit is paid$/);
  await fails(db.query(`select step_done($1, 'telex_release')`, [o]), /^This step completes by itself: when a file is in Telex bill of lading$/);
  await fails(db.query(`select step_done($1, 'no_such_step')`, [o]), /This order has no step "no_such_step"/);

  await db.query(`select step_done($1, 'proofs_to_customer', 'sent by mail')`, [o]);
  let x = await steps(db, o);
  assert.equal(x.proofs_to_customer.state, 'done'); assert.equal(x.proofs_to_customer.done_s, '2026-11-10');
  assert.equal(x.proofs_to_customer.note, 'sent by mail');
  assert.equal((await rec(db, o, 'proofs_to_customer')).done_by_user, OPS);

  await fails(db.query(`select step_skip($1, 'erd_to_customer', '  ')`, [o]), /A reason is needed to skip a step/);
  await fails(db.query(`select step_skip($1, 'erd_to_customer', null)`, [o]), /A reason is needed to skip a step/);
  await db.query(`select step_skip($1, 'erd_to_customer', 'Customer collects himself')`, [o]);
  // any step may be skipped, also one that completes by itself
  await db.query(`select step_skip($1, 'telex_release', 'Sea waybill')`, [o]);
  x = await steps(db, o);
  assert.equal(x.erd_to_customer.state, 'skipped'); assert.equal(x.erd_to_customer.skipped_reason, 'Customer collects himself');
  assert.equal(x.telex_release.state, 'skipped');

  await db.query(`select step_reopen($1, 'proofs_to_customer')`, [o]);
  await db.query(`select step_reopen($1, 'erd_to_customer')`, [o]);
  x = await steps(db, o);
  assert.notEqual(x.proofs_to_customer.state, 'done'); assert.equal(x.proofs_to_customer.done_on, null);
  assert.ok(['open', 'late', 'waiting'].includes(x.erd_to_customer.state)); assert.equal(x.erd_to_customer.skipped_reason, null);
  const r = await rec(db, o, 'proofs_to_customer');
  assert.deepEqual([r.done_at, r.done_by_user, r.skipped_reason], [null, null, null]);

  // a draft has no steps; a closed order's steps do not change
  const d = await mkOrder(db, { type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  await fails(db.query(`select step_done($1, 'proofs_to_customer')`, [d]), /A draft order has no steps/);
  await db.query(`update sales_orders set status = 'cancelled' where id = $1`, [o]);
  await fails(db.query(`select step_done($1, 'proofs_to_customer')`, [o]), /completed or cancelled/);

  // roles: only admin / operations / finance, or no signed-in user (service / local test db, like can());
  // nobody writes order_steps directly
  const o2 = await mkOrder(db, { pi: 'F2', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  await as(db, null);
  await db.query(`select step_done($1, 'proofs_to_customer')`, [o2]);
  assert.equal((await steps(db, o2)).proofs_to_customer.state, 'done', 'no jwt claim: allowed');
  assert.equal((await rec(db, o2, 'proofs_to_customer')).done_by_user, null);
  await as(db, '00000000-0000-0000-0000-0000000000ff');
  await fails(db.query(`select step_skip($1, 'proofs_to_customer', 'x')`, [o2]), /^Not allowed$/);
  for (const priv of ['insert', 'update', 'delete']) {
    assert.equal((await one<any>(db, `select has_table_privilege('authenticated', 'order_steps', $1) ok`, [priv])).ok, false, priv);
  }
  for (const fn of ['step_done(uuid,text,text)', 'step_skip(uuid,text,text)', 'step_reopen(uuid,text)', 'step_assign(uuid,text,uuid)',
                    'step_due(uuid,text,date)', 'artwork_revision(uuid,text)', 'sync_order_steps(uuid)']) {
    assert.equal((await one<any>(db, `select has_function_privilege('authenticated', $1, 'execute') ok`, [fn])).ok, true, fn);
    const p = await one<any>(db, `select prosecdef, proconfig from pg_proc where oid = $1::regprocedure`, [fn]);
    assert.equal(p.prosecdef, true, fn); assert.deepEqual(p.proconfig, ['search_path=public'], fn);
  }
});

test('assign and due override show in v_order_steps; null restores the default', async () => {
  const db = await freshDb('2026-11-10'); const s = await seed(db); await users(db);
  const o = await mkOrder(db, { pi: 'F1', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  await db.query(`update step_templates set assignee = $1 where flow = 'fob' and code = 'proofs_to_customer'`, [ADMIN]);
  let x = await steps(db, o);
  assert.equal(x.proofs_to_customer.assignee, ADMIN); assert.equal(x.proofs_to_customer.assignee_name, 'Admin');
  await db.query(`select step_assign($1, 'proofs_to_customer', $2)`, [o, OPS]);
  x = await steps(db, o);
  assert.equal(x.proofs_to_customer.assignee, OPS); assert.equal(x.proofs_to_customer.assignee_name, 'Ops');
  await db.query(`select step_assign($1, 'proofs_to_customer', null)`, [o]);
  assert.equal((await steps(db, o)).proofs_to_customer.assignee, ADMIN, 'back to the template default');
  await fails(db.query(`select step_assign($1, 'proofs_to_customer', '00000000-0000-0000-0000-0000000000ff')`, [o]), /Unknown user/);

  assert.equal(x.customer_balance.state, 'waiting', 'no ETA yet');
  await db.query(`select step_due($1, 'customer_balance', '2026-11-05')`, [o]);
  x = await steps(db, o);
  assert.equal(x.customer_balance.due_s, '2026-11-05'); assert.equal(x.customer_balance.state, 'late');
  await db.query(`select step_due($1, 'customer_balance', null)`, [o]);
  x = await steps(db, o);
  assert.equal(x.customer_balance.due_date, null); assert.equal(x.customer_balance.state, 'waiting');
});

test('artwork revision: approval reopened, revisions = 1, old proof file no longer counts, a new upload does', async () => {
  const db = await freshDb('2026-11-10'); const s = await seed(db); await users(db);
  const p = await mkPO(db, 'P1', s.sup, 'FOB');
  const o = await mkOrder(db, { pi: 'F1', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12, po: p }] });
  await attach(db, 'purchase_orders', p, 'printing_proof', '2026-10-14 12:00:00+00');
  await db.query(`select step_done($1, 'proofs_to_customer')`, [o]);
  await db.query(`select step_done($1, 'customer_approval')`, [o]);
  let x = await steps(db, o);
  assert.deepEqual([x.proofs_in.state, x.proofs_to_customer.state, x.customer_approval.state], ['done', 'done', 'done']);
  assert.equal((await rec(db, o, 'proofs_in')).seen_s, '2026-11-10', 'sync saw it done');

  await db.query(`select artwork_revision($1, 'Logo too small')`, [o]);
  x = await steps(db, o);
  assert.equal(x.customer_approval.revisions, 1); assert.equal(x.customer_approval.note, 'Logo too small');
  assert.notEqual(x.proofs_in.state, 'done', 'the old proof file no longer counts');
  assert.notEqual(x.proofs_to_customer.state, 'done'); assert.notEqual(x.customer_approval.state, 'done');
  for (const c of ['proofs_in', 'proofs_to_customer', 'customer_approval']) {
    const r = await rec(db, o, c);
    assert.deepEqual([r.done_at, r.seen_done_at], [null, null], c);
  }
  assert.ok((await rec(db, o, 'proofs_in')).evidence_after);

  await attach(db, 'purchase_orders', p, 'printing_proof');
  x = await steps(db, o);
  assert.equal(x.proofs_in.state, 'done', 'a new upload counts');
  await db.query(`select artwork_revision($1, 'Colour off')`, [o]);
  assert.equal((await steps(db, o)).customer_approval.revisions, 2);

  const st = await mkOrder(db, { pi: 'S1', type: 'EXW', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  await fails(db.query(`select artwork_revision($1, 'x')`, [st]), /This order has no artwork steps/);
});

test('sync: first time a document step is done records seen_done_at = app_today(); removing the file clears it and the step is open again', async () => {
  const db = await freshDb('2026-11-10'); const s = await seed(db);
  const o = await mkOrder(db, { pi: 'F1', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  const sh = await ship(db, o, { eta: '2026-12-01' });
  const a = await attach(db, 'shipments', sh, 'telex_bl', '2026-11-03 12:00:00+00');
  let x = await steps(db, o);
  assert.equal(x.telex_release.state, 'done'); assert.equal(x.telex_release.done_s, '2026-11-03', 'the file supplies its date');
  assert.equal((await rec(db, o, 'telex_release')).seen_s, '2026-11-10');
  // a date step: the first-seen date is its done date, also on later days
  assert.equal(x.etd_eta_known.state, 'done');
  await db.exec(`set app.today = '2026-11-12'`);
  await db.query(`update shipments set notes = 'n' where id = $1`, [sh]);
  x = await steps(db, o);
  assert.equal(x.etd_eta_known.done_s, '2026-11-10');
  assert.equal((await rec(db, o, 'telex_release')).seen_s, '2026-11-10', 'not overwritten');
  // the file is removed: state follows the evidence (Review Focus 2)
  await db.query(`delete from attachments where id = $1`, [a]);
  x = await steps(db, o);
  assert.ok(['open', 'late'].includes(x.telex_release.state)); assert.equal(x.telex_release.due_s, '2026-11-29');
  assert.equal((await rec(db, o, 'telex_release')).seen_done_at, null);
  // also a date step: ETA removed → open again
  await db.query(`update shipments set eta = null where id = $1`, [sh]);
  assert.equal((await rec(db, o, 'etd_eta_known')).seen_done_at, null);
  assert.notEqual((await steps(db, o)).etd_eta_known.state, 'done');

  // app.no_step_sync = on: nothing is recorded
  const o2 = await mkOrder(db, { pi: 'F2', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  await db.exec(`set app.no_step_sync = 'on'`);
  await attach(db, 'sales_orders', o2, 'telex_bl');
  assert.equal(await rec(db, o2, 'telex_release'), undefined);
  await db.exec(`set app.no_step_sync = 'off'`);
});

test('components done "from stock" stay done once seen, also when the stock later drops', async () => {
  const db = await freshDb('2026-11-10'); const s = await seed(db);
  const product = async (name: string) => (await one<any>(db, `insert into products (name) values ($1) returning id`, [name])).id;
  const fin = await product('Cream jar'); const jar = await product('Jar');
  await db.query(`insert into product_recipes (product_id, component_id, qty_per_unit) values ($1, $2, 1)`, [fin, jar]);
  const b = (await one<any>(db, `insert into batches (batch_number, own_stock, received_date) values ('B1', true, '2026-10-20') returning id`)).id;
  await db.query(`insert into batch_items (batch_id, product_id, qty_received) values ($1, $2, 10)`, [b, jar]);
  const o = await mkOrder(db, { pi: 'A1', type: 'EXW', customer: s.cust, poDate: '2026-11-09', lines: [{ product: fin, qty: 5, price: 12 }] });
  let x = await steps(db, o);
  assert.equal(x.components_in.state, 'done'); assert.equal(x.components_in.note, 'from stock');
  assert.equal((await rec(db, o, 'components_in')).seen_s, '2026-11-10');
  await db.query(`insert into stock_adjustments (batch_item_id, kind, quantity) select id, 'Assembly', -8 from batch_items where batch_id = $1`, [b]);
  await db.query(`update sales_orders set notes = 'touch' where id = $1`, [o]);
  x = await steps(db, o);
  assert.equal(x.components_ordered.state, 'done'); assert.equal(x.components_in.state, 'done');
  assert.equal(x.components_in.note, 'from stock'); assert.equal(x.components_in.done_s, '2026-11-10');
});

test('status moves forward: customer deposit paid on a pi_sent order → deposit_received; never moves back after a void', async () => {
  const db = await freshDb('2026-11-10'); const s = await seed(db);
  const p = await mkPO(db, 'P1', s.sup, 'FOB');
  await db.query(`update purchase_orders set deposit_pct = 0.3 where id = $1`, [p]);
  const o = await mkOrder(db, { pi: 'F1', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12, po: p }] });
  assert.equal(await status(db, o), 'pi_sent');
  const pay = (await one<any>(db, `select register_customer_payment($1, '2026-10-08', 36) id`, [o])).id;
  assert.equal(await status(db, o), 'deposit_received');
  await db.query(`select void_payment($1, 'bounced')`, [pay]);
  assert.equal(await status(db, o), 'deposit_received', 'never back');
  assert.notEqual((await steps(db, o)).customer_deposit.state, 'done');
  // the factory deposit is a moves_status step → in_production
  const payable = Number((await one<any>(db, `select payable from v_purchase_orders where id = $1`, [p])).payable);
  await db.query(`select register_supplier_payment($1, '2026-10-12', $2)`, [p, Math.round(payable * 30) / 100]);
  assert.equal(await status(db, o), 'in_production');
  // ETA known → shipped (etd_eta_known moves)
  await ship(db, o, { eta: '2026-12-01' });
  assert.equal(await status(db, o), 'shipped');
  // a check step that moves: exw_stock pallets_ready → ready_to_ship
  const e = await mkOrder(db, { pi: 'S1', type: 'EXW', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  await db.query(`insert into profiles (user_id, full_name, role) values ($1, 'Ops', 'operations')`, [OPS]); await as(db, OPS);
  await db.query(`select step_done($1, 'pallets_ready')`, [e]);
  assert.equal(await status(db, e), 'ready_to_ship');
  await as(db, null);
  // an order already further along stays where it is
  const f = await mkOrder(db, { pi: 'F2', type: 'FOB', customer: s.cust, status: 'ready_to_ship', lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  await db.query(`select register_customer_payment($1, '2026-10-08', 36)`, [f]);
  assert.equal(await status(db, f), 'ready_to_ship');
  // a draft never moves
  const d = await mkOrder(db, { type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  await ship(db, d, { eta: '2026-12-01' });
  assert.equal(await status(db, d), 'draft');
  // sync_order_steps can be called directly (role needed when signed in)
  await as(db, '00000000-0000-0000-0000-0000000000ff');
  await fails(db.query(`select sync_order_steps($1)`, [o]), /^Not allowed$/);
  await as(db, OPS);
  await db.query(`select sync_order_steps($1)`, [o]);
  assert.equal(await status(db, o), 'shipped');
});

test('a manual status step back sticks on later saves; a newly completed moves_status step moves it on again', async () => {
  const db = await freshDb('2026-11-10'); const s = await seed(db);
  const p = await mkPO(db, 'P1', s.sup, 'FOB');
  await db.query(`update purchase_orders set deposit_pct = 0.3 where id = $1`, [p]);
  const o = await mkOrder(db, { pi: 'F1', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12, po: p }] });
  await db.query(`select register_customer_payment($1, '2026-10-08', 36)`, [o]);
  assert.equal(await status(db, o), 'deposit_received');
  // (a) back by hand, one step at a time, to pi_sent; later saves leave it there
  await db.query(`update sales_orders set status = 'po_received' where id = $1`, [o]);
  assert.equal(await status(db, o), 'po_received');
  await db.query(`update sales_orders set status = 'pi_sent' where id = $1`, [o]);
  assert.equal(await status(db, o), 'pi_sent');
  await db.query(`update sales_orders set notes = 'checked' where id = $1`, [o]);
  assert.equal(await status(db, o), 'pi_sent', 'another save on the order');
  await db.query(`select register_customer_payment($1, '2026-10-20', 20)`, [o]);
  assert.equal(await status(db, o), 'pi_sent', 'a later payment on an already covered deposit');
  assert.equal((await steps(db, o)).customer_deposit.state, 'done');
  // (b) a later moves_status step completes: factory deposit paid → in_production
  const payable = Number((await one<any>(db, `select payable from v_purchase_orders where id = $1`, [p])).payable);
  await db.query(`select register_supplier_payment($1, '2026-10-12', $2)`, [p, Math.round(payable * 30) / 100]);
  assert.equal(await status(db, o), 'in_production');
  // the same for an EXW order moved back after its deposit (allocation trigger, no customer_deposit step)
  const e = await mkOrder(db, { pi: 'S1', type: 'EXW', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  await db.query(`select register_customer_payment($1, '2026-10-08', 60)`, [e]);
  assert.equal(await status(db, e), 'pi_sent', 'EXW deposit 100%: not covered yet');
  await db.query(`select register_customer_payment($1, '2026-10-09', 60)`, [e]);
  assert.equal(await status(db, e), 'deposit_received', 'the payment that covers it moves it');
  await db.query(`update sales_orders set status = 'po_received' where id = $1`, [e]);
  await db.query(`update sales_order_lines set notes = 'x' where sales_order_id = $1`, [e]);
  assert.equal(await status(db, e), 'po_received');
});

test('a validation rule that blocks deposit_received does not make register_customer_payment fail; status stays pi_sent', async () => {
  const db = await freshDb('2026-11-10'); const s = await seed(db);
  const o = await mkOrder(db, { pi: 'F1', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  await db.query(`insert into validation_rules (name, status, requirement, message) values ('Deposit needs invoice', 'deposit_received', 'invoice', 'no invoice yet')`);
  await db.query(`select register_customer_payment($1, '2026-10-08', 36)`, [o]);
  assert.equal(await status(db, o), 'pi_sent');
  assert.equal((await steps(db, o)).customer_deposit.state, 'done');
  assert.equal(Number((await one<any>(db, `select count(*) n from payments`)).n), 1, 'the payment is saved');
  // an upload that would move the order on: also saved, status unchanged
  await db.query(`insert into validation_rules (name, status, order_type, requirement, message) values ('B/L', 'shipped', 'FOB', 'bl_number', 'no B/L')`);
  await db.query(`update validation_rules set active = false where name = 'Deposit needs invoice'`);
  const sh = await ship(db, o);
  await db.query(`update sales_orders set status = 'in_production' where id = $1`, [o]);
  await db.query(`update shipments set eta = '2026-12-01' where id = $1`, [sh]);
  assert.equal(await status(db, o), 'in_production');
  assert.equal((await steps(db, o)).etd_eta_known.state, 'done');
  // the blocked move is not retried on later saves (only a step that newly completes moves the status);
  // once the rule is met, the user moves it with the status picker
  await db.query(`update shipments set bl_number = 'BL1' where id = $1`, [sh]);
  assert.equal(await status(db, o), 'in_production');
  await db.query(`update sales_orders set status = 'shipped' where id = $1`, [o]);
  assert.equal(await status(db, o), 'shipped');
  // a manual status change that breaks a rule still fails as before
  const o2 = await mkOrder(db, { pi: 'F2', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  await db.query(`update validation_rules set active = true where name = 'Deposit needs invoice'`);
  await fails(db.query(`update sales_orders set status = 'deposit_received' where id = $1`, [o2]), /cannot move on yet/);
});

test('speed: 150 open FOB orders, select from v_order_steps where order_open < 3000 ms; one payment syncs only its order', async () => {
  const db = await freshDb('2026-11-10'); const s = await seed(db);
  await db.exec(`set app.no_step_sync = 'on'`);
  await db.query(`insert into sales_orders (pi_number, order_type, customer_id, customer_po, po_date, status)
                  select 'S' || g, 'FOB', $1, 'PO', date '2026-09-01' + g, 'pi_sent' from generate_series(1, 150) g`, [s.cust]);
  await db.query(`insert into sales_order_lines (sales_order_id, line_no, product_id, quantity, unit_price)
                  select id, 1, $1, 10, 12 from sales_orders`, [s.fixed]);
  await db.query(`insert into shipments (container_number, eta) select 'C' || g, date '2026-11-01' + g from generate_series(1, 50) g`);
  await db.query(`insert into shipment_orders (shipment_id, sales_order_id)
                  select sh.id, o.id from (select id, row_number() over (order by id) n from shipments) sh
                    join (select id, row_number() over (order by id) n from sales_orders) o on o.n = sh.n`);
  await db.exec(`set app.no_step_sync = 'off'`);
  assert.equal(Number((await one<any>(db, `select count(*) n from order_steps`)).n), 0);

  await db.query(`select count(*) from v_order_steps where order_open`);   // warm-up
  const t0 = performance.now();
  const rows = await all(db, `select * from v_order_steps where order_open`);
  const ms = performance.now() - t0;
  assert.equal(rows.length, 150 * 18);
  assert.ok(ms < 3000, `v_order_steps took ${Math.round(ms)} ms`);
  console.log(`v_order_steps where order_open, 150 orders: ${Math.round(ms)} ms`);

  const o = (await one<any>(db, `select id from sales_orders o where not exists (select from shipment_orders x where x.sales_order_id = o.id) limit 1`)).id;
  await db.query(`select register_customer_payment($1, '2026-10-08', 36)`, [o]);
  assert.deepEqual((await all<any>(db, `select distinct sales_order_id from order_steps`)).map(r => r.sales_order_id), [o]);
  assert.equal(Number((await one<any>(db, `select count(*) n from sales_orders where status <> 'pi_sent'`)).n), 1);
  assert.equal(await status(db, o), 'deposit_received');
});

test('one save that marks figures and steps: at commit the figures are refreshed first, once; steps and figures both right', async () => {
  const db = await freshDb('2026-11-10'); const s = await seed(db);
  const o = await mkOrder(db, { pi: 'F1', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  assert.equal(await status(db, o), 'pi_sent');
  await db.exec('begin');
  // figures: a new price (deposit 30% of 150 = 45); steps: the deposit paid in the same transaction
  await db.query(`update sales_order_lines set unit_price = 15 where sales_order_id = $1`, [o]);
  await db.query(`select register_customer_payment($1, '2026-11-09', 45)`, [o]);
  assert.equal((await one<any>(db, `select count(*)::int n from figures_dirty where kind = 'figures'`)).n, 1);
  assert.ok((await one<any>(db, `select count(*)::int n from steps_dirty where txid = txid_current()`)).n >= 1);
  await db.exec('commit');
  assert.equal((await one<any>(db, `select count(*)::int n from figures_dirty`)).n, 0);
  assert.equal((await one<any>(db, `select count(*)::int n from steps_dirty`)).n, 0);
  assert.deepEqual(await all(db, `select * from figures_drift()`), [], 'stored figures match the calculation');
  const f = await one<any>(db, `select deposit_due, deposit_outstanding from v_orders where id = $1`, [o]);
  assert.deepEqual([Number(f.deposit_due), Number(f.deposit_outstanding)], [45, 0], 'deposit from the new price');
  const x = await steps(db, o);
  assert.equal(x.customer_deposit.state, 'done'); assert.equal(x.customer_deposit.done_s, '2026-11-09');
  assert.equal(await status(db, o), 'deposit_received');
});

test('access with Supabase-style default privileges: internal step helpers and steps_dirty closed to anon / authenticated', async () => {
  // Supabase grants every new table and function to anon and authenticated directly; mimic that before the migrations
  const db = new PGlite();
  await db.exec(`create role anon nologin; create role authenticated nologin;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;`);
  await applyMigrations(db);
  const fn = async (role: string, f: string) => (await one<any>(db, `select has_function_privilege($1, $2, 'execute') ok`, [role, f])).ok;
  const internal = ['steps_move_status(uuid,text)', 'steps_sync(uuid)', 'steps_dirty_orders(text,jsonb)', 'trg_steps_dirty()',
    'trg_steps_flush()', 'trg_allocation_status()', 'step_order_check(uuid)', 'step_target(uuid,text)', 'step_how(step_templates)'];
  const actions = ['step_done(uuid,text,text)', 'step_skip(uuid,text,text)', 'step_reopen(uuid,text)', 'step_assign(uuid,text,uuid)',
    'step_due(uuid,text,date)', 'artwork_revision(uuid,text)', 'sync_order_steps(uuid)'];
  for (const f of internal) {
    assert.equal(await fn('authenticated', f), false, `authenticated: ${f}`);
    assert.equal(await fn('anon', f), false, `anon: ${f}`);
  }
  for (const f of actions) {
    assert.equal(await fn('authenticated', f), true, `authenticated: ${f}`);
    assert.equal(await fn('anon', f), false, `anon: ${f}`);
  }
  assert.equal(await fn('authenticated', 'order_flow(uuid)'), true, 'the web and v_order_steps call order_flow');
  const tbl = async (role: string, t: string, p: string) => (await one<any>(db, `select has_table_privilege($1, $2, $3) ok`, [role, t, p])).ok;
  assert.equal(await tbl('authenticated', 'order_steps', 'select'), true);
  for (const p of ['insert', 'update', 'delete', 'truncate']) assert.equal(await tbl('authenticated', 'order_steps', p), false, p);
  for (const p of ['select', 'insert', 'update', 'delete']) {
    assert.equal(await tbl('authenticated', 'steps_dirty', p), false, `steps_dirty ${p}`);
    assert.equal(await tbl('anon', 'steps_dirty', p), false, `anon steps_dirty ${p}`);
    assert.equal(await tbl('anon', 'order_steps', p), false, `anon order_steps ${p}`);
  }
});

test('0051: full figures refresh closed to anon / authenticated with Supabase-style default privileges; saves still refresh', async () => {
  const db = new PGlite();
  await db.exec(`create role anon nologin; create role authenticated nologin;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;`);
  await applyMigrations(db);
  const fn = async (role: string, f: string) => (await one<any>(db, `select has_function_privilege($1, $2, 'execute') ok`, [role, f])).ok;
  for (const f of ['refresh_order_figures()', 'trg_mark_dirty()', 'trg_flush_dirty()']) {
    assert.equal(await fn('authenticated', f), false, `authenticated: ${f}`);
    assert.equal(await fn('anon', f), false, `anon: ${f}`);
  }
  for (const f of ['figures_drift()', 'check_figures_drift()']) assert.equal(await fn('authenticated', f), true, f);
});
