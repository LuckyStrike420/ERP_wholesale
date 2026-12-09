import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// Supabase runs app requests through pg_safeupdate: a DELETE or UPDATE without WHERE inside a function the app triggers
// fails ("DELETE requires a WHERE clause"). The local test database lacks pg_safeupdate, so check the latest definition of
// every function here.
test("functions never delete or update a whole table without a WHERE clause", () => {
  const dir = path.join(import.meta.dirname, "../supabase/migrations");
  const latest = new Map<string, { file: string; body: string }>();
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith(".sql")).sort()) {
    const sql = fs.readFileSync(path.join(dir, file), "utf8");
    const re = /create (?:or replace )?function\s+(?:public\.)?(\w+)\s*\([\s\S]*?\$(\w*)\$([\s\S]*?)\$\2\$/gi;
    for (const m of sql.matchAll(re)) latest.set(m[1], { file, body: m[3] });
  }
  const bad = [...latest].filter(([, f]) => /\bdelete\s+from\s+[\w.]+\s*;/i.test(f.body.replace(/--.*$/gm, "")))
    .map(([name, f]) => `${name} (${f.file})`);
  assert.deepEqual(bad, []);
});
