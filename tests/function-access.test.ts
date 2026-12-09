import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, all, one } from './db.ts';

// 0042: no function in the app's schema may be callable by everyone (PUBLIC includes not-signed-in visitors).
test('no function is executable by PUBLIC, and every function has a fixed search path', async () => {
  const db = await freshDb();
  const open = await all(db, `select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname <> 'rls_auto_enable' and (p.proacl is null or p.proacl::text ~ '[{,]=X')`);
  assert.deepEqual(open.map(r => r.sig), []);
  const noPath = await all(db, `select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname <> 'rls_auto_enable'
      and not exists (select from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')`);
  assert.deepEqual(noPath.map(r => r.sig), []);
});

test('signed-in users keep the functions the app calls; trigger functions stay uncallable', async () => {
  const db = await freshDb();
  for (const fn of ['run_automations()', 'requirement_met(uuid,text)', 'can(text)', 'fx_convert(numeric,text,text,date)']) {
    const r = await one(db, `select has_function_privilege('authenticated', $1, 'execute') as ok`, [fn]);
    assert.equal(r.ok, true, fn);
  }
  const trg = await one(db, `select has_function_privilege('authenticated', 'trg_recycle()', 'execute') as ok`);
  assert.equal(trg.ok, false);
});

test('a function added later starts closed to PUBLIC', async () => {
  const db = await freshDb();
  await db.exec(`create function later_fn() returns int language sql as 'select 1'`);
  const r = await one(db, `select has_function_privilege('public', 'later_fn()', 'execute') as ok`);
  assert.equal(r.ok, false);
});
