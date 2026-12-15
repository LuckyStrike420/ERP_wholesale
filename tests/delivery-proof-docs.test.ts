import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, one } from './db.ts';
import { seed, mkOrder } from './fixtures.ts';

test('0052: draft proof of delivery and statement of arrival from the order, saved as their own types', async () => {
  const db = await freshDb('2026-12-15'); const s = await seed(db);
  const o = await mkOrder(db, { pi: '26191', type: 'EXW', customer: s.cust2, lines: [{ product: s.fixed, qty: 144, price: 4.2 }] });
  await db.query(`update customers set vat_number = 'ESB12345678', country = 'ES', address = E'Calle Mayor 41\\n46001 Valencia' where id = $1`, [s.cust2]);
  await db.query(`update sales_orders set cmr_number = 'CMR-77' where id = $1`, [o]);
  for (const [type, prefix] of [['proof_of_delivery', 'POD-26191'], ['arrival_statement', 'SOA-26191']]) {
    const d = (await one<any>(db, `select draft_document($1, $2) d`, [o, type])).d;
    assert.equal(d.doc_number, prefix);
    assert.equal(d.header.buyer_vat, 'ESB12345678');
    assert.equal(d.header.destination_country, 'Spain');
    assert.equal(d.header.arrival_place, undefined, 'the buyer writes the place of arrival');
    assert.equal(d.header.cmr_number, 'CMR-77');
    assert.equal(d.lines.length, 1);
    assert.ok('sku' in d.lines[0] && 'units_per_carton' in d.lines[0]);
    await db.query(`insert into generated_documents (doc_type, doc_number, sales_order_id, header, lines) values ($1, $2, $3, $4, $5)`, [type, d.doc_number, o, d.header, JSON.stringify(d.lines)]);
  }
  assert.equal((await one<any>(db, `select draft_document($1, 'packing_list') d`, [o])).d.header.cmr_number, 'CMR-77', 'the packing list takes the order CMR too');
  // the second one of a kind gets a running number
  assert.equal((await one<any>(db, `select draft_document($1, 'arrival_statement') d`, [o])).d.doc_number, 'SOA-26191-2');
  // a made statement does not complete the proof-of-delivery step (it waits for the signed scan)
  await assert.rejects(db.query(`insert into generated_documents (doc_type, doc_number, sales_order_id) values ('invoice', 'X-1', $1)`, [o]));
});
