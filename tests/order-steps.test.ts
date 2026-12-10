import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, one, all } from './db.ts';
import { seed, mkOrder, mkPO } from './fixtures.ts';

// v_order_steps of one order as {[code]: row}; dates come back as 'YYYY-MM-DD' text in done_s / due_s
const steps = async (db: any, o: string) => Object.fromEntries((await all<any>(db,
  `select *, done_on::text as done_s, due_date::text as due_s from v_order_steps where sales_order_id = $1`, [o])).map(r => [r.code, r]));
const flow = async (db: any, o: string) => (await one<any>(db, `select order_flow($1) f`, [o])).f;
const product = async (db: any, name: string) => (await one<any>(db, `insert into products (name) values ($1) returning id`, [name])).id;
const attach = (db: any, table: string, id: string, slot: string, at: string) => db.query(
  `insert into attachments (entity_table, entity_id, slot, file_name, storage_path, created_at) values ($1, $2, $3, 'f.pdf', 'x/f.pdf', $4)`, [table, id, slot, at]);

test('flow: FOB terms → fob; recipe → exw_assembly; PO line → exw_factory; else exw_stock; manual flow wins', async () => {
  const db = await freshDb('2026-11-10'); const s = await seed(db);
  const fin = await product(db, 'Assembled jar'); const lid = await product(db, 'Lid');
  await db.query(`insert into product_recipes (product_id, component_id, qty_per_unit) values ($1, $2, 1)`, [fin, lid]);
  const p = await mkPO(db, 'P1', s.sup, 'EXW');
  const fob = await mkOrder(db, { pi: 'F1', type: 'FOB', customer: s.cust, lines: [{ product: fin, qty: 10, price: 12 }] });
  const asm = await mkOrder(db, { pi: 'A1', type: 'EXW', customer: s.cust, lines: [{ product: fin, qty: 10, price: 12, po: p }] });
  const fac = await mkOrder(db, { pi: 'X1', type: 'EXW', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12, po: p }] });
  const stk = await mkOrder(db, { pi: 'S1', type: 'EXW', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  assert.equal(await flow(db, fob), 'fob', 'FOB wins over a recipe');
  assert.equal(await flow(db, asm), 'exw_assembly', 'a recipe wins over a PO line');
  assert.equal(await flow(db, fac), 'exw_factory');
  assert.equal(await flow(db, stk), 'exw_stock');
  // incoterm FOB on an EXW-type order counts as FOB; incoterm EXW on a FOB-type order does not
  await db.query(`update sales_orders set incoterm = 'FOB' where id = $1`, [stk]);
  assert.equal(await flow(db, stk), 'fob');
  await db.query(`update sales_orders set flow = 'exw_stock' where id = $1`, [fob]);
  assert.equal(await flow(db, fob), 'exw_stock');
  assert.equal((await one<any>(db, `select distinct flow from v_order_steps where sales_order_id = $1`, [fob])).flow, 'exw_stock');
  await assert.rejects(db.query(`update sales_orders set flow = 'sea' where id = $1`, [fob]));
});

test('fob steps: 18 rows in three tracks, draft order has none', async () => {
  const db = await freshDb('2026-11-10'); const s = await seed(db);
  const o = await mkOrder(db, { pi: 'F1', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  await db.query(`update sales_orders set pi_date = '2026-10-02' where id = $1`, [o]);
  const draft = await mkOrder(db, { type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  const rows = await all<any>(db, `select * from v_order_steps where sales_order_id = $1`, [o]);
  assert.equal(rows.length, 18);
  assert.deepEqual([...new Set(rows.map(r => r.track))].sort(), ['artwork', 'logistics', 'money']);
  assert.equal((await all<any>(db, `select 1 from v_order_steps where sales_order_id = $1`, [draft])).length, 0);
  const x = await steps(db, o);
  assert.equal(x.pi_sent.state, 'done'); assert.equal(x.pi_sent.done_s, '2026-10-02');
  assert.equal(x.pi_sent.order_status, 'pi_sent'); assert.equal(x.pi_sent.order_open, true);
  assert.equal(x.pi_sent.pi_number, 'F1'); assert.equal(x.pi_sent.customer_name, 'Customer A');
  assert.equal(x.pi_sent.party, 'us'); assert.equal(x.customer_deposit.party, 'customer');
  assert.equal(x.telex_release.slot, 'telex_bl'); assert.equal(x.proofs_in.slot, 'printing_proof'); assert.equal(x.pi_sent.slot, null);
  assert.equal(x.customer_deposit.done_on, null, 'done_on only for done steps');
  // column order as promised
  const cols = (await all<any>(db, `select column_name from information_schema.columns where table_name = 'v_order_steps' order by ordinal_position`)).map(r => r.column_name);
  assert.deepEqual(cols, ['sales_order_id', 'pi_number', 'customer_id', 'customer_name', 'order_status', 'order_open', 'flow', 'track', 'sort', 'code', 'label',
    'party', 'proof', 'proof_ref', 'state', 'done_on', 'due_date', 'assignee', 'assignee_name', 'revisions', 'skipped_reason', 'note', 'slot']);
  // template counts per flow
  const n = Object.fromEntries((await all<any>(db, `select flow, count(*)::int n from step_templates group by 1`)).map(r => [r.flow, r.n]));
  assert.deepEqual(n, { fob: 18, exw_stock: 11, exw_factory: 19, exw_assembly: 14 });
});

test('evidence: proofs upload (art_* or printing_proof on the PO) → proofs_in done; packing list made → docs_to_customer done', async () => {
  const db = await freshDb('2026-11-10'); const s = await seed(db);
  const p1 = await mkPO(db, 'P1', s.sup, 'FOB'); const p2 = await mkPO(db, 'P2', s.sup, 'FOB');
  await db.query(`update purchase_orders set po_date = '2026-10-05' where id = $1`, [p1]);
  const a = await mkOrder(db, { pi: 'F1', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12, po: p1 }] });
  const b = await mkOrder(db, { pi: 'F2', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12, po: p2 }] });
  let x = await steps(db, a);
  assert.equal(x.po_to_factory.state, 'done'); assert.equal(x.po_to_factory.done_s, '2026-10-05', 'PO made on its po_date');
  assert.notEqual(x.proofs_in.state, 'done');
  assert.equal(x.proofs_in.due_s, '2026-10-12', 'po_to_factory done 5 Oct + 7 cd');
  await attach(db, 'purchase_orders', p1, 'art_master_carton', '2026-10-14 12:00:00+00');
  await attach(db, 'purchase_orders', p1, 'art_manual', '2026-10-16 12:00:00+00');
  await attach(db, 'purchase_orders', p2, 'printing_proof', '2026-10-20 12:00:00+00');
  x = await steps(db, a);
  assert.equal(x.proofs_in.state, 'done'); assert.equal(x.proofs_in.done_s, '2026-10-14', 'the first file');
  assert.equal(x.proofs_to_customer.due_s, '2026-10-15', 'anchored on proofs_in + 1 wd');
  const y = await steps(db, b);
  assert.equal(y.proofs_in.state, 'done'); assert.equal(y.proofs_in.done_s, '2026-10-20');
  // a file in another slot does not count
  assert.notEqual(y.telex_release.state, 'done');
  // evidence_after: only files after the revision count
  await db.query(`insert into order_steps (sales_order_id, code, evidence_after) values ($1, 'proofs_in', '2026-10-15 00:00:00+00') on conflict (sales_order_id, code) do update set evidence_after = excluded.evidence_after`, [a]);
  x = await steps(db, a);
  assert.equal(x.proofs_in.done_s, '2026-10-16', 'the file before the revision no longer counts');
  await db.query(`update order_steps set evidence_after = '2026-10-17 00:00:00+00' where sales_order_id = $1`, [a]);
  assert.notEqual((await steps(db, a)).proofs_in.state, 'done');
  // telex on the shipment
  const sh = (await one<any>(db, `insert into shipments (container_number) values ('C1') returning id`)).id;
  await db.query(`insert into shipment_orders (shipment_id, sales_order_id) values ($1, $2)`, [sh, b]);
  await attach(db, 'shipments', sh, 'telex_bl', '2026-11-01 12:00:00+00');
  assert.equal((await steps(db, b)).telex_release.state, 'done');
  // packing list made in the app
  assert.notEqual(x.docs_to_customer.state, 'done');
  await db.query(`insert into generated_documents (sales_order_id, doc_type, doc_number, created_at) values ($1, 'packing_list', 'PL-1', '2026-10-30 12:00:00+00')`, [a]);
  x = await steps(db, a);
  assert.equal(x.docs_to_customer.state, 'done'); assert.equal(x.docs_to_customer.done_s, '2026-10-30');
  // shipment dates
  await db.query(`update shipments set ready_date = '2026-11-20', forwarder = 'Fwd BV' where id = $1`, [sh]);
  const z = await steps(db, b);
  assert.equal(z.erd_known.state, 'done'); assert.equal(z.forwarder_from_customer.state, 'done');
  assert.notEqual(z.etd_eta_known.state, 'done');
  // the new slot exists
  const slot = await one<any>(db, `select * from doc_slots where code = 'printing_proof'`);
  assert.deepEqual([slot.label, slot.stored_on, slot.category, slot.sort, slot.po_rule, slot.terms],
    ['Printing proofs', 'purchase_order', 'artwork', 199, 'any', ['FOB', 'EXW', 'FCA', 'DAP', 'DDP']]);
});

test('payments: deposit covered → customer_deposit done on the date the running sum reached it; 0% deposit → not_needed; void → back to open', async () => {
  const db = await freshDb('2026-11-10'); const s = await seed(db);
  // 10 × 12 = 120, FOB customer terms 30% → deposit 36
  const o = await mkOrder(db, { pi: 'F1', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  await db.query(`update sales_orders set pi_date = '2026-10-02' where id = $1`, [o]);
  assert.equal(Number((await one<any>(db, `select deposit_due from v_orders where id = $1`, [o])).deposit_due), 36);
  let x = await steps(db, o);
  assert.equal(x.customer_deposit.state, 'late', 'due pi_date + 7 = 9 Oct');
  assert.equal(x.customer_deposit.due_s, '2026-10-09');
  await db.query(`select register_customer_payment($1, '2026-10-05', 20)`, [o]);
  assert.equal((await steps(db, o)).customer_deposit.state, 'late');
  const p2 = (await one<any>(db, `select register_customer_payment($1, '2026-10-08', 16) id`, [o])).id;
  await db.query(`select register_customer_payment($1, '2026-10-20', 50)`, [o]);
  x = await steps(db, o);
  assert.equal(x.customer_deposit.state, 'done'); assert.equal(x.customer_deposit.done_s, '2026-10-08');
  assert.equal(x.factory_deposit.due_s, '2026-10-12', 'customer deposit 8 Oct (Thu) + 2 wd');
  assert.notEqual(x.customer_balance.state, 'done');
  await db.query(`select register_customer_payment($1, '2026-10-25', 34)`, [o]);
  x = await steps(db, o);
  assert.equal(x.customer_balance.state, 'done'); assert.equal(x.customer_balance.done_s, '2026-10-25');
  // void: 20 + 50 + 34 = 104 still covers the deposit; done date moves to the day the sum reached it again
  await db.query(`select void_payment($1, 'wrong')`, [p2]);
  x = await steps(db, o);
  assert.equal(x.customer_deposit.state, 'done'); assert.equal(x.customer_deposit.done_s, '2026-10-20');
  assert.equal(x.customer_balance.state, 'waiting', '104 of 120 paid; no ETA, so no deadline');

  // 0% deposit
  const z = await mkOrder(db, { pi: 'F2', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  await db.query(`update sales_orders set deposit_pct = 0 where id = $1`, [z]);
  assert.equal((await steps(db, z)).customer_deposit.state, 'not_needed');

  // void the only deposit payment → back to open
  const v = await mkOrder(db, { pi: 'F3', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  await db.query(`update sales_orders set pi_date = '2026-11-09' where id = $1`, [v]);
  const pv = (await one<any>(db, `select register_customer_payment($1, '2026-11-09', 36) id`, [v])).id;
  assert.equal((await steps(db, v)).customer_deposit.state, 'done');
  await db.query(`select void_payment($1, 'bounced')`, [pv]);
  x = await steps(db, v);
  assert.equal(x.customer_deposit.state, 'open'); assert.equal(x.customer_deposit.due_s, '2026-11-16');

  // 100% deposit: no separate balance step needed
  const e = await mkOrder(db, { pi: 'F4', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  await db.query(`update sales_orders set deposit_pct = 1 where id = $1`, [e]);
  assert.equal((await steps(db, e)).customer_balance.state, 'not_needed');
  await db.query(`select register_customer_payment($1, '2026-10-05', 120)`, [e]);
  x = await steps(db, e);
  assert.equal(x.customer_balance.state, 'not_needed', 'not needed, also once paid'); assert.equal(x.customer_deposit.state, 'done');

  // factory payments: deposit 30% of the PO, then fully paid
  const p = await mkPO(db, 'P1', s.sup, 'FOB');
  await db.query(`update purchase_orders set deposit_pct = 0.3 where id = $1`, [p]);
  const f = await mkOrder(db, { pi: 'F5', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12, po: p }] });
  const payable = Number((await one<any>(db, `select payable from v_purchase_orders where id = $1`, [p])).payable);
  assert.ok(payable > 0);
  assert.notEqual((await steps(db, f)).factory_deposit.state, 'done');
  await db.query(`select register_supplier_payment($1, '2026-10-12', $2)`, [p, Math.round(payable * 30) / 100]);
  x = await steps(db, f);
  assert.equal(x.factory_deposit.state, 'done'); assert.equal(x.factory_deposit.done_s, '2026-10-12');
  assert.notEqual(x.factory_balance.state, 'done');
  assert.equal(x.erd_known.due_s, '2026-10-19', 'factory deposit 12 Oct + 7 cd');
  await db.query(`select register_supplier_payment($1, '2026-10-30', $2)`, [p, payable - Math.round(payable * 30) / 100]);
  x = await steps(db, f);
  assert.equal(x.factory_balance.state, 'done'); assert.equal(x.factory_balance.done_s, '2026-10-30');
  assert.equal(x.factory_deposit.done_s, '2026-10-12', 'the balance payment does not move the deposit date');
  assert.equal(x.erd_known.due_s, '2026-10-19', 'so the steps anchored on it keep their deadline');
  // a PO without deposit: factory deposit not needed
  const q = await mkPO(db, 'P2', s.sup, 'FOB');
  await db.query(`update purchase_orders set deposit_pct = 0 where id = $1`, [q]);
  const g = await mkOrder(db, { pi: 'F6', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12, po: q }] });
  assert.equal((await steps(db, g)).factory_deposit.state, 'not_needed');
});

test('deadlines: po_date 2026-10-01 → pi_sent due 2026-10-02 (wd); anchored on an undone step → waiting; eta −7 cd; due_override wins', async () => {
  const db = await freshDb('2026-11-10'); const s = await seed(db);
  const o = await mkOrder(db, { pi: 'F1', type: 'FOB', customer: s.cust, poDate: '2026-10-01', lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  let x = await steps(db, o);
  assert.equal(x.pi_sent.due_s, '2026-10-02');
  assert.equal(x.po_to_factory.due_s, '2026-10-05', 'Thu + 2 wd = Mon');
  assert.equal(x.proofs_in.state, 'waiting'); assert.equal(x.proofs_in.due_date, null);
  assert.equal(x.factory_balance.state, 'waiting');
  const sh = (await one<any>(db, `insert into shipments (eta) values ('2026-12-01') returning id`)).id;
  await db.query(`insert into shipment_orders (shipment_id, sales_order_id) values ($1, $2)`, [sh, o]);
  x = await steps(db, o);
  assert.equal(x.customer_balance.due_s, '2026-11-24'); assert.equal(x.customer_balance.state, 'open');
  assert.equal(x.telex_release.due_s, '2026-11-29');
  await db.query(`insert into order_steps (sales_order_id, code, due_override) values ($1, 'customer_balance', '2026-11-05'), ($1, 'proofs_in', '2026-11-20') on conflict (sales_order_id, code) do update set due_override = excluded.due_override`, [o]);
  x = await steps(db, o);
  assert.equal(x.customer_balance.due_s, '2026-11-05'); assert.equal(x.customer_balance.state, 'late');
  assert.equal(x.proofs_in.due_s, '2026-11-20', 'an override gives a waiting step a deadline'); assert.equal(x.proofs_in.state, 'open');
  // a check step done by hand anchors the next one
  await db.query(`insert into order_steps (sales_order_id, code, done_at) values ($1, 'proofs_to_customer', '2026-11-06') on conflict (sales_order_id, code) do update set done_at = excluded.done_at`, [o]);
  x = await steps(db, o);
  assert.equal(x.proofs_to_customer.state, 'done'); assert.equal(x.proofs_to_customer.done_s, '2026-11-06');
  assert.equal(x.customer_approval.due_s, '2026-11-11', 'Fri + 3 wd = Wed'); assert.equal(x.customer_approval.state, 'open');
});

test('late vs open: due before app_today and not done → late; no ETA → customer_balance waiting, not late', async () => {
  const db = await freshDb('2026-11-10'); const s = await seed(db);
  const old = await mkOrder(db, { pi: 'F1', type: 'FOB', customer: s.cust, poDate: '2026-10-01', lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  const fresh = await mkOrder(db, { pi: 'F2', type: 'FOB', customer: s.cust, poDate: '2026-11-09', lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  // no PO date, no payment term, no shipment: nothing errors, deadlines unknown
  const bare = await mkOrder(db, { pi: 'E1', type: 'EXW', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  await db.query(`update sales_orders set po_date = null where id = $1`, [bare]);
  let x = await steps(db, old);
  assert.equal(x.po_to_factory.state, 'late');
  assert.equal(x.customer_balance.state, 'waiting'); assert.equal(x.customer_balance.due_date, null);
  assert.equal(x.telex_release.state, 'waiting'); assert.equal(x.docs_to_customer.state, 'waiting');
  const y = await steps(db, fresh);
  assert.equal(y.po_to_factory.due_s, '2026-11-11'); assert.equal(y.po_to_factory.state, 'open');
  const b = await steps(db, bare);
  assert.deepEqual(Object.values(b).filter((r: any) => r.state === 'late'), []);
  assert.equal(b.customer_po.state, 'waiting'); assert.equal(b.customer_paid.state, 'waiting');
  // steps_since: an anchor before go-live counts from go-live (po_date 1 Oct → 10 Nov, + 2 wd); an unknown deadline stays unknown
  await db.query(`update sales_orders set steps_since = '2026-11-10' where id = $1`, [old]);
  x = await steps(db, old);
  assert.equal(x.po_to_factory.due_s, '2026-11-12'); assert.equal(x.po_to_factory.state, 'open');
  assert.equal(x.customer_balance.state, 'waiting');
});

test('transport: DDP order gets transport_booked/delivered_to_customer/transport_invoice, not pickup_planned', async () => {
  const db = await freshDb('2026-11-10'); const s = await seed(db);
  const ddp = await mkOrder(db, { pi: 'E1', type: 'EXW', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  await db.query(`update sales_orders set incoterm = 'DDP' where id = $1`, [ddp]);
  const exw = await mkOrder(db, { pi: 'E2', type: 'EXW', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  const d = await steps(db, ddp); const e = await steps(db, exw);
  assert.equal(Object.keys(d).length, 10); assert.equal(Object.keys(e).length, 8);
  assert.ok(d.transport_booked && d.delivered_to_customer && d.transport_invoice && !d.pickup_planned);
  assert.ok(e.pickup_planned && !e.transport_booked && !e.delivered_to_customer && !e.transport_invoice);
  assert.equal(d.transport_invoice.slot, 'transport_invoice'); assert.equal(d.signed_cmr.slot, 'cmr');
  // anchors: customer_paid → pallets_ready + 2 wd
  await db.query(`update sales_orders set pi_date = '2026-10-02' where id = $1`, [exw]);
  await db.query(`select register_customer_payment($1, '2026-11-05', 120)`, [exw]);
  const f = await steps(db, exw);
  assert.equal(f.customer_paid.state, 'done'); assert.equal(f.customer_paid.done_s, '2026-11-05');
  assert.equal(f.pallets_ready.due_s, '2026-11-09'); assert.equal(f.pallets_ready.state, 'late');
  assert.equal(f.packing_docs.state, 'waiting');
});

test('assembly: linked PO line → components_ordered done; batch received for that line → components_in done; unlinked but stock covers the recipe → both done with note "from stock"', async () => {
  const db = await freshDb('2026-11-10'); const s = await seed(db);
  const fin = await product(db, 'Cream jar'); const jar = await product(db, 'Jar'); const lid = await product(db, 'Lid');
  await db.query(`insert into product_recipes (product_id, component_id, qty_per_unit) values ($1, $2, 1), ($1, $3, 2)`, [fin, jar, lid]);
  const o = await mkOrder(db, { pi: 'A1', type: 'EXW', customer: s.cust, poDate: '2026-10-01', lines: [{ product: fin, qty: 10, price: 12 }] });
  let x = await steps(db, o);
  assert.equal(x.components_ordered.flow, 'exw_assembly');
  assert.equal(x.components_ordered.state, 'late'); assert.equal(x.components_ordered.due_s, '2026-10-05');
  assert.equal(x.components_in.state, 'waiting'); assert.equal(x.components_ordered.note, null);
  const p = await mkPO(db, 'P1', s.sup, 'EXW');
  await db.query(`update purchase_orders set po_date = '2026-10-03' where id = $1`, [p]);
  const lj = (await one<any>(db, `insert into purchase_order_lines (purchase_order_id, product_id, quantity, unit_price, sales_order_id) values ($1, $2, 10, 0.5, $3) returning id`, [p, jar, o])).id;
  const ll = (await one<any>(db, `insert into purchase_order_lines (purchase_order_id, product_id, quantity, unit_price, sales_order_id) values ($1, $2, 20, 0.1, $3) returning id`, [p, lid, o])).id;
  x = await steps(db, o);
  assert.equal(x.components_ordered.state, 'done'); assert.equal(x.components_ordered.done_s, '2026-10-03');
  assert.equal(x.components_in.due_s, '2026-10-17'); assert.equal(x.components_in.state, 'late');
  const b = (await one<any>(db, `insert into batches (batch_number, own_stock, received_date) values ('B1', true, '2026-10-20') returning id`)).id;
  await db.query(`insert into batch_items (batch_id, product_id, qty_received, purchase_order_line_id) values ($1, $2, 10, $3)`, [b, jar, lj]);
  assert.notEqual((await steps(db, o)).components_in.state, 'done', 'one of two lines received');
  const b2 = (await one<any>(db, `insert into batches (batch_number, own_stock, received_date) values ('B2', true, '2026-10-22') returning id`)).id;
  await db.query(`insert into batch_items (batch_id, product_id, qty_received, purchase_order_line_id) values ($1, $2, 20, $3)`, [b2, lid, ll]);
  x = await steps(db, o);
  assert.equal(x.components_in.state, 'done'); assert.equal(x.components_in.done_s, '2026-10-22');
  assert.equal(x.components_in.note, null);
  assert.equal(x.assembled.due_s, '2026-10-27');

  // a second order, not linked: stock must cover 5 jars and 10 lids
  const o2 = await mkOrder(db, { pi: 'A2', type: 'EXW', customer: s.cust, poDate: '2026-11-09', lines: [{ product: fin, qty: 5, price: 12 }] });
  // the stock from B1/B2 (10 jars, 20 lids) is free: it covers the recipe
  x = await steps(db, o2);
  assert.equal(x.components_ordered.state, 'done'); assert.equal(x.components_ordered.note, 'from stock');
  assert.equal(x.components_in.state, 'done'); assert.equal(x.components_in.note, 'from stock');
  // not enough lids
  await db.query(`insert into stock_adjustments (batch_item_id, kind, quantity) select id, 'Assembly', -15 from batch_items where batch_id = $1`, [b2]);
  // o2 was seen done from stock (sync, 0049): it stays done, also now the stock is short
  x = await steps(db, o2);
  assert.equal(x.components_ordered.state, 'done'); assert.equal(x.components_ordered.note, 'from stock');
  // a new order now finds too few lids
  const o3 = await mkOrder(db, { pi: 'A3', type: 'EXW', customer: s.cust, poDate: '2026-11-09', lines: [{ product: fin, qty: 5, price: 12 }] });
  x = await steps(db, o3);
  assert.equal(x.components_ordered.state, 'open'); assert.equal(x.components_ordered.note, null);
  assert.equal(x.components_in.state, 'waiting');
  // a note recorded by hand wins
  await db.query(`insert into order_steps (sales_order_id, code, note) values ($1, 'components_ordered', 'Asked supplier') on conflict (sales_order_id, code) do update set note = excluded.note`, [o3]);
  assert.equal((await steps(db, o3)).components_ordered.note, 'Asked supplier');
});

test('flow switch keeps recorded rows: done check on pi_sent survives fob → exw_stock; codes outside the flow vanish', async () => {
  const db = await freshDb('2026-11-10'); const s = await seed(db);
  const o = await mkOrder(db, { pi: 'F1', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  await db.query(`insert into order_steps (sales_order_id, code, done_at) values ($1, 'pi_sent', '2026-10-03'), ($1, 'proofs_to_customer', '2026-10-20') on conflict (sales_order_id, code) do update set done_at = excluded.done_at`, [o]);
  let x = await steps(db, o);
  assert.equal(x.pi_sent.done_s, '2026-10-03'); assert.equal(x.proofs_to_customer.state, 'done');
  await db.query(`update sales_orders set flow = 'exw_stock' where id = $1`, [o]);
  const rows = await all<any>(db, `select code from v_order_steps where sales_order_id = $1`, [o]);
  assert.equal(rows.length, 8); assert.equal(new Set(rows.map(r => r.code)).size, 8, 'no duplicates');
  x = await steps(db, o);
  assert.equal(x.pi_sent.state, 'done'); assert.equal(x.pi_sent.done_s, '2026-10-03');
  assert.equal(x.proofs_to_customer, undefined);
  assert.ok(x.customer_po && x.customer_paid && x.pallets_ready);
  // switching back brings the recorded data back
  await db.query(`update sales_orders set flow = null where id = $1`, [o]);
  x = await steps(db, o);
  assert.equal(Object.keys(x).length, 18); assert.equal(x.proofs_to_customer.done_s, '2026-10-20');
});

test('completed order → all done; cancelled → all skipped', async () => {
  const db = await freshDb('2026-11-10'); const s = await seed(db);
  const c = await mkOrder(db, { pi: 'F1', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  const k = await mkOrder(db, { pi: 'F2', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  await db.query(`update sales_orders set pi_date = '2026-10-02' where id = $1`, [c]);
  await db.query(`insert into invoices (sales_order_id, invoice_number, invoice_date) values ($1, 'CI-1', '2026-10-05')`, [c]);
  await db.query(`select register_customer_payment($1, '2026-10-06', 120)`, [c]);
  await db.query(`update sales_orders set status = 'completed' where id = $1`, [c]);
  await db.query(`update sales_orders set status = 'cancelled' where id = $1`, [k]);
  const cr = await all<any>(db, `select state, order_open, done_on::text d, code from v_order_steps where sales_order_id = $1`, [c]);
  assert.equal(cr.length, 18);
  assert.deepEqual([...new Set(cr.map(r => r.state))], ['done']);
  assert.ok(cr.every(r => r.order_open === false && r.d));
  assert.equal(cr.find(r => r.code === 'pi_sent').d, '2026-10-02');
  const kr = await all<any>(db, `select state, skipped_reason, done_on from v_order_steps where sales_order_id = $1`, [k]);
  assert.equal(kr.length, 18);
  assert.deepEqual([...new Set(kr.map(r => r.state))], ['skipped']);
  assert.ok(kr.every(r => r.skipped_reason === 'Order cancelled' && r.done_on === null));
});

test('deadlines past skipped or not-needed steps: count from that step\'s own deadline', async () => {
  const db = await freshDb('2026-11-10'); const s = await seed(db);
  // 100% deposit: customer_balance not needed; factory_balance counts from its deadline (ETA − 7) + 2 wd
  const e = await mkOrder(db, { pi: 'F1', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  await db.query(`update sales_orders set deposit_pct = 1 where id = $1`, [e]);
  let x = await steps(db, e);
  assert.equal(x.customer_balance.state, 'not_needed'); assert.equal(x.factory_balance.state, 'waiting', 'no ETA yet');
  const sh = (await one<any>(db, `insert into shipments (eta) values ('2026-12-01') returning id`)).id;
  await db.query(`insert into shipment_orders (shipment_id, sales_order_id) values ($1, $2)`, [sh, e]);
  x = await steps(db, e);
  assert.equal(x.customer_balance.state, 'not_needed'); assert.equal(x.customer_balance.due_s, '2026-11-24');
  assert.equal(x.factory_balance.due_s, '2026-11-26', 'Tue 24 Nov + 2 wd'); assert.equal(x.factory_balance.state, 'open');
  // skipped customer deposit: factory deposit counts from the customer deposit's deadline (pi_date + 7 = Fri 9 Oct) + 2 wd
  const k = await mkOrder(db, { pi: 'F2', type: 'FOB', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 12 }] });
  await db.query(`update sales_orders set pi_date = '2026-10-02' where id = $1`, [k]);
  assert.equal((await steps(db, k)).factory_deposit.state, 'waiting');
  await db.query(`insert into order_steps (sales_order_id, code, skipped_reason) values ($1, 'customer_deposit', 'Paid in cash') on conflict (sales_order_id, code) do update set skipped_reason = excluded.skipped_reason`, [k]);
  x = await steps(db, k);
  assert.equal(x.customer_deposit.state, 'skipped'); assert.equal(x.customer_deposit.due_s, '2026-10-09');
  assert.equal(x.factory_deposit.due_s, '2026-10-13'); assert.equal(x.factory_deposit.state, 'late');
  // the skipped step's override is its own deadline too
  await db.query(`update order_steps set due_override = '2026-11-20' where sales_order_id = $1 and code = 'customer_deposit'`, [k]);
  assert.equal((await steps(db, k)).factory_deposit.due_s, '2026-11-24');
});
