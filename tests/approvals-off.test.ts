import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { freshDb, one } from './db.ts';
import { seed, mkOrder } from './fixtures.ts';

test('approvals off: migration 0045 deactivates policies so a low-margin order can leave Draft', async () => {
  const db = await freshDb(); const s = await seed(db);
  await db.query(`update approval_policies set active = true, margin_below = 0.10`);
  const draft = await mkOrder(db, { type: 'EXW', customer: s.cust, lines: [{ product: s.fixed, qty: 10, price: 1 }] });
  const o = await one<any>(db, `select margin_pct from v_orders where id = $1`, [draft]);
  const unitCost = 1 - Number(o.margin_pct);
  const low = Math.round(unitCost / 0.95 * 100) / 100;    // ~5% margin
  await db.query(`update sales_order_lines set unit_price = $1 where sales_order_id = $2`, [low, draft]);

  await db.exec(readFileSync(new URL('../supabase/migrations/0045_approvals_off.sql', import.meta.url), 'utf8'));

  await db.query(`update sales_orders set pi_number = 'AO1', status = 'pi_sent' where id = $1`, [draft]);
  assert.equal((await one<any>(db, `select status from sales_orders where id = $1`, [draft])).status, 'pi_sent');
  assert.equal(Number((await one<any>(db, `select count(*) as n from approval_policies where active`)).n), 0);
});
