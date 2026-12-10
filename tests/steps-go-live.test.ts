import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations } from '../src/db/migrate.ts';
import { one, all } from './db.ts';
import { seed, mkOrder, mkPO, type Seed } from './fixtures.ts';

// Go-live (0050) runs on a database that already has orders: apply up to 0048, seed the "live" data the way it was
// before the steps existed, then apply the rest (0049 step actions + 0050 go-live), each file in its own transaction.
const GO_LIVE = '2026-12-10';
const CLOSE_NOTE = 'Closed on introduction of order steps; the step "Deposit from customer" or "Balance from customer" now follows this up.';

const steps = async (db: PGlite, o: string) => Object.fromEntries((await all<any>(db,
  `select *, done_on::text as done_s, due_date::text as due_s from v_order_steps where sales_order_id = $1`, [o])).map(r => [r.code, r]));
const rec = async (db: PGlite, o: string, code: string) => one<any>(db,
  `select *, seen_done_at::text as seen_s, done_at::text as done_at_s from order_steps where sales_order_id = $1 and code = $2`, [o, code]);
const ord = (db: PGlite, o: string) => one<any>(db, `select status, steps_since::text as since from sales_orders where id = $1`, [o]);

interface Live { db: PGlite; s: Seed; prod: string; pi: string; draft: string; done: string; exw: string; delivered: string; statuses: Record<string, string>;
                 tDeposit: string; tBalance: string; tCustom: string; tDoneBefore: string; tReorder: string; tManual: string; }

async function liveDb(): Promise<Live> {
  const db = new PGlite();
  await applyMigrations(db, () => {}, '0048');
  assert.equal((await one<any>(db, `select count(*)::int n from app_migrations where name >= '0049'`)).n, 0, 'stopped after 0048');
  await db.exec(`set app.today = '${GO_LIVE}'`);
  await db.exec(`update validation_rules set active = false`);
  const s = await seed(db);
  // tasks below are made by hand, so the automations do not add their own
  await db.exec(`set app.no_automations = 'on'`);

  // FOB in production: PI made, lines on a PO dated 5 Oct, customer deposit never registered, ETA already known
  const p = await mkPO(db, 'P1', s.sup, 'FOB');
  await db.query(`update purchase_orders set po_date = '2026-10-05' where id = $1`, [p]);
  const prod = await mkOrder(db, { pi: 'A1', type: 'FOB', customer: s.cust, status: 'in_production', lines: [{ product: s.fixed, qty: 10, price: 12, po: p }] });
  const sh = (await one<any>(db, `insert into shipments (container_number, eta) values ('C1', '2026-12-20') returning id`)).id;
  await db.query(`insert into shipment_orders (shipment_id, sales_order_id) values ($1, $2)`, [sh, prod]);
  // FOB just sent, no PO yet
  const pi = await mkOrder(db, { pi: 'A2', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  const draft = await mkOrder(db, { type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  const done = await mkOrder(db, { pi: 'A3', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  await db.query(`update sales_orders set status = 'cancelled' where id = $1`, [done]);
  const exw = await mkOrder(db, { pi: 'E1', type: 'EXW', customer: s.cust2, status: 'ready_to_ship', lines: [{ product: s.fixed, qty: 5, price: 20 }] });
  // EXW delivered but not (fully) paid: 40 of 100
  const delivered = await mkOrder(db, { pi: 'E2', type: 'EXW', customer: s.cust2, status: 'delivered', lines: [{ product: s.fixed, qty: 5, price: 20 }] });
  await db.query(`select register_customer_payment($1, '2026-11-20', 40)`, [delivered]);

  // chase tasks: the two seeded rules, a chase rule with its own name, and the reorder rule that must stay
  const rule = async (where: string) => (await one<any>(db, `select id from automation_rules where ${where}`)).id;
  const custom = (await one<any>(db, `insert into automation_rules (name, trigger_type, status, only_if, action, task_title, task_due)
    values ('Our own deposit chaser', 'status_reached', 'po_received', 'deposit_open', 'task', 'Chase {pi}', 'deposit_due_date') returning id`)).id;
  const task = async (o: string, ruleId: string | null, details: string | null, status = 'open') => {
    const t = (await one<any>(db, `insert into tasks (title, details, sales_order_id, status, done_at) values ('Chase', $2, $1, $3,
       case when $3 = 'done' then '2026-11-01 10:00+00'::timestamptz end) returning id`, [o, details, status])).id;
    if (ruleId) await db.query(`insert into automation_runs (rule_id, sales_order_id, task_id) values ($1, $2, $3)`, [ruleId, o, t]);
    return t;
  };
  const dep = await rule(`only_if = 'deposit_open' and name = 'PI sent: chase the deposit'`);
  const bal = await rule(`only_if = 'balance_open'`);
  const reorder = await rule(`trigger_type = 'reorder_due'`);
  const tDeposit = await task(pi, dep, null);
  const tBalance = await task(prod, bal, 'Customer promised Friday');
  const tCustom = await task(prod, custom, null);
  const tDoneBefore = await task(exw, dep, 'old', 'done');
  const tReorder = await task(pi, reorder, null);
  const tManual = await task(prod, null, 'by hand');
  await db.exec(`reset app.no_automations`);

  const statuses = Object.fromEntries((await all<any>(db, `select id, status from sales_orders`)).map(r => [r.id, r.status]));
  const applied = await applyMigrations(db);
  assert.deepEqual(applied.slice(0, 2), ['0049_step_actions.sql', '0050_steps_go_live.sql']);
  return { db, s, prod, pi, draft, done, exw, delivered, statuses, tDeposit, tBalance, tCustom, tDoneBefore, tReorder, tManual };
}

test('an in_production FOB order at go-live: pi_sent done, unpaid customer_deposit NOT assumed; proofs steps (done_by in_production) stay open, due = go-live + days', async () => {
  const { db, prod, pi, draft, done, exw, delivered } = await liveDb();
  assert.equal((await ord(db, prod)).since, GO_LIVE);
  assert.equal((await ord(db, pi)).since, GO_LIVE);
  assert.equal((await ord(db, exw)).since, GO_LIVE);
  assert.equal((await ord(db, draft)).since, null, 'a draft has no steps');
  assert.equal((await ord(db, done)).since, null, 'a cancelled order is not open');

  const x = await steps(db, prod);
  // done by evidence: no assumed row, only the first-seen date
  assert.equal(x.pi_sent.state, 'done');
  let r = await rec(db, prod, 'pi_sent');
  assert.deepEqual([r.done_at, r.note, r.seen_s], [null, null, GO_LIVE]);
  assert.equal(x.po_to_factory.state, 'done', 'lines are on a PO');
  assert.equal((await rec(db, prod, 'po_to_factory')).note, null);
  // done_by deposit_received < in_production, but money from the customer is never assumed: no deposit registered
  // = the step stays open and keeps following the payments
  assert.notEqual(x.customer_deposit.state, 'done');
  assert.notEqual(x.customer_deposit.note, 'Assumed done at introduction');
  assert.equal(await rec(db, prod, 'customer_deposit'), undefined, 'customer_deposit: no row');
  // done_by in_production is not below in_production: stays open
  assert.notEqual(x.factory_deposit.state, 'done');
  // proofs_in: anchor po_to_factory done 5 Oct (PO date), before go-live → go-live + 7 calendar days
  assert.equal(x.proofs_in.state, 'open'); assert.equal(x.proofs_in.due_s, '2026-12-17');
  for (const c of ['proofs_to_customer', 'customer_approval', 'approval_to_factory']) {
    assert.notEqual(x[c].state, 'done', c);
    assert.ok(x[c].due_s === null || x[c].due_s >= GO_LIVE, c);
    assert.equal(await rec(db, prod, c), undefined, `${c}: no row`);
  }
  // later statuses: not assumed
  assert.notEqual(x.customer_balance.state, 'done');
  assert.equal(x.telex_release.state, 'open');
  assert.equal(x.etd_eta_known.state, 'done', 'ETA known by evidence');
  assert.equal((await rec(db, prod, 'etd_eta_known')).seen_s, GO_LIVE);

  // a pi_sent order: nothing is below pi_sent, so nothing assumed; po_to_factory's old deadline counts from go-live
  const y = await steps(db, pi);
  assert.equal(y.pi_sent.state, 'done');
  // po_date 1 Oct is before go-live (Thu 10 Dec): + 2 working days from go-live
  assert.equal(y.po_to_factory.state, 'open'); assert.equal(y.po_to_factory.due_s, '2026-12-14');
  assert.equal((await one<any>(db, `select count(*)::int n from order_steps where sales_order_id = $1 and done_at is not null`, [pi])).n, 0);

  // EXW at ready_to_ship: every step done by deposit_received / in_production assumed, the hand-over steps not
  const z = await steps(db, exw);
  for (const row of Object.values<any>(z)) {
    const rank = (await one<any>(db, `select st.rank from step_templates t join order_statuses st on st.code = t.done_by
                                       where t.flow = $1 and t.code = $2`, [row.flow, row.code])).rank;
    if (rank < 50 && !(row.proof === 'payment' && row.party === 'customer')) assert.equal(row.state, 'done', `${row.code} (rank ${rank}) done`);
    else assert.notEqual(row.note, 'Assumed done at introduction', row.code);
  }

  // EXW delivered with 60 outstanding: customer_paid (done_by ready_to_ship < delivered) is not assumed
  const w = await steps(db, delivered);
  assert.equal(w.customer_paid.flow, 'exw_stock');
  assert.notEqual(w.customer_paid.state, 'done');
  assert.equal(await rec(db, delivered, 'customer_paid'), undefined, 'customer_paid: no row');
  assert.equal(w.pi_sent.state, 'done');
  assert.equal(w.pallets_ready.state, 'done', 'a non-payment step below delivered is assumed');
  assert.equal(w.pallets_ready.note, 'Assumed done at introduction');

  // no step rows for draft or cancelled orders; the guards did not outlive the migration
  assert.equal((await one<any>(db, `select count(*)::int n from order_steps where sales_order_id in ($1, $2)`, [draft, done])).n, 0);
  const g = await one<any>(db, `select coalesce(current_setting('app.no_step_sync', true), '') a, coalesce(current_setting('app.no_automations', true), '') b`);
  assert.deepEqual([g.a, g.b], ['', '']);
});

test('a new order after go-live has steps_since null and real deadlines', async () => {
  const { db, s } = await liveDb();
  const o = await mkOrder(db, { pi: 'N1', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  assert.equal((await ord(db, o)).since, null);
  const x = await steps(db, o);
  assert.equal(x.po_to_factory.due_s, '2026-10-05', 'po_date 1 Oct + 2 wd');
  assert.equal(x.po_to_factory.state, 'late');
  assert.equal((await one<any>(db, `select count(*)::int n from order_steps where sales_order_id = $1 and note = 'Assumed done at introduction'`, [o])).n, 0);
});

test('chase rules switched off and their open tasks closed with the note; margin and reorder rules untouched', async () => {
  const { db, tDeposit, tBalance, tCustom, tDoneBefore, tReorder, tManual } = await liveDb();
  const rules = Object.fromEntries((await all<any>(db, `select name, active from automation_rules`)).map(r => [r.name, r.active]));
  assert.deepEqual(rules, {
    'PI sent: chase the deposit': false, 'ETA in 14 days: chase the balance': false, 'Our own deposit chaser': false,
    'Margin below 10%': true, 'Reorder overdue': true,
  });
  const t = async (id: string) => one<any>(db, `select status, done_at, details from tasks where id = $1`, [id]);
  for (const [id, details] of [[tDeposit, CLOSE_NOTE], [tBalance, 'Customer promised Friday\n\n' + CLOSE_NOTE], [tCustom, CLOSE_NOTE]]) {
    const r = await t(id);
    assert.equal(r.status, 'done'); assert.ok(r.done_at); assert.equal(r.details, details);
  }
  const old = await t(tDoneBefore);
  assert.equal(old.details, 'old', 'a task already done is left alone');
  assert.equal(new Date(old.done_at).toISOString(), '2026-11-01T10:00:00.000Z');
  for (const id of [tReorder, tManual]) assert.equal((await t(id)).status, 'open');
});

test('go-live does not change any order status', async () => {
  const { db, statuses, prod } = await liveDb();
  const now = async () => Object.fromEntries((await all<any>(db, `select id, status from sales_orders`)).map(r => [r.id, r.status]));
  assert.deepEqual(await now(), statuses);
  // Ruling 10: the first plain save after go-live moves nothing either. The in_production order has its ETA
  // (etd_eta_known moves to shipped), but that step was already seen done at go-live.
  for (const id of Object.keys(statuses)) await db.query(`update sales_orders set notes = 'saved after go-live' where id = $1`, [id]);
  assert.deepEqual(await now(), statuses);
  assert.equal(statuses[prod], 'in_production');
  // a moves_status step that newly completes after go-live still moves its order on
  const { pi } = await (async () => ({ pi: Object.keys(statuses).find(id => statuses[id] === 'pi_sent')! }))();
  const sh = (await one<any>(db, `insert into shipments (container_number) values ('C2') returning id`)).id;
  await db.query(`insert into shipment_orders (shipment_id, sales_order_id) values ($1, $2)`, [sh, pi]);
  await db.query(`update shipments set eta = '2027-01-15' where id = $1`, [sh]);
  assert.equal((await ord(db, pi)).status, 'shipped');
});
