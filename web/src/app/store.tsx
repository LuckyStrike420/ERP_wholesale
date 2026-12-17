import { createContext, useCallback, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { toast } from "./notify";
import type { DataClient, Row, SelectOpts, Session } from "@/data/client";

interface Ctx { db: DataClient; session: Session | null; version: number; refresh: () => void; run: <T>(fn: () => Promise<T>, done?: string) => Promise<T | undefined>;
  /** for forms: undefined when saved, false when the database refused (keeps the form open) */
  save: (fn: () => Promise<any>, done?: string) => Promise<void | false>; }
const C = createContext<Ctx>(null as any);
export const useApp = () => useContext(C);

/** readable message from a database rule that refused something */
const isTimeout = (e: any) => /statement timeout|57014/i.test(String(e?.message ?? e) + String(e?.code ?? ""));
export const errorText = (e: any) => isTimeout(e)
  ? "The database was too busy to answer in time, so this was not done. Try again in a moment."
  : String(e?.message ?? e).replace(/^error:\s*/i, "")
  .replace(/duplicate key value violates unique constraint "payments_no_duplicates"/, "This payment is already booked (same party, date, amount and reference)")
  .replace(/duplicate key value violates unique constraint "purchase_orders_po_number_key"/, "This PO number is already used by another PO")
  .replace(/duplicate key value violates unique constraint "(\w+)"/, "Already exists: this value must be unique ($1)")
  .replace(/new row for relation "(\w+)" violates check constraint "(\w+)"/, "Not allowed for $1 ($2)")
  .replace(/new row violates row-level security policy for table "(\w+)"/, "Your role may not change $1");

export function AppProvider({ db, session = null, children }: { db: DataClient; session?: Session | null; children: ReactNode }) {
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion(v => v + 1), []);
  const run = useCallback(async <T,>(fn: () => Promise<T>, done?: string) => {
    try { const r = await fn(); if (done) toast.success(done); return r; }
    catch (e) { toast.error(errorText(e), { duration: 9000 }); return undefined; }
    finally { refresh(); }
  }, [refresh]);
  const save = useCallback(async (fn: () => Promise<any>, done?: string): Promise<void | false> => {
    try { await fn(); if (done) toast.success(done); return undefined; }
    catch (e) { toast.error(errorText(e), { duration: 9000 }); return false; }
    finally { refresh(); }
  }, [refresh]);
  return <C.Provider value={{ db, session, version, refresh, run, save }}>{children}</C.Provider>;
}

// number of queries in flight, so a table can say "Loading…" instead of claiming it is empty (OMS-029)
let pending = 0; const listeners = new Set<() => void>();
const setPending = (d: number) => { pending += d; listeners.forEach(l => l()); };
export const useLoading = () => useSyncExternalStore(cb => { listeners.add(cb); return () => { listeners.delete(cb); }; }, () => pending > 0);

// queries that failed in this data version: a screen must never say "nothing" when it simply could not load
const failed = new Set<string>();
const markFailed = (key: string, on: boolean) => {
  if (on === failed.has(key)) return;
  if (on) failed.add(key); else failed.delete(key);
  listeners.forEach(l => l());
};
export const useLoadFailed = () => useSyncExternalStore(cb => { listeners.add(cb); return () => { listeners.delete(cb); }; }, () => failed.size > 0);

/**
 * Shared cache: every table/view query is fetched once per data version, however many components ask for it,
 * and the last known rows are shown at once (also when you come back to a page) while fresh rows load.
 */
const cache = new Map<string, { version: number; rows: any[]; promise?: Promise<any[]> }>();
// at most 2 queries at the same time. Measured on live (9 Dec 2026): a heavy view answers in 0.2-1 s on its own,
// but 12 at once took 5-9 s each and some hit the statement timeout. The small database server has little CPU, and it
// slows down further after a burst of work, so fewer queries at once means each one finishes within the time limit.
const MAX_PARALLEL = 2; let running = 0; const waiting: (() => void)[] = [];
async function limited<T>(job: () => Promise<T>): Promise<T> {
  if (running >= MAX_PARALLEL) await new Promise<void>(r => waiting.push(r));
  running++;
  try { return await job(); } finally { running--; waiting.shift()?.(); }
}
function fetchShared<T>(db: DataClient, key: string, from: string, opts: SelectOpts, version: number): Promise<T[]> {
  const hit = cache.get(key);
  if (hit && hit.version === version) return hit.promise ?? Promise.resolve(hit.rows);
  const entry = { version, rows: hit?.rows ?? [], promise: undefined as Promise<any[]> | undefined };
  setPending(1);
  // a busy database (statement timeout) gets one quiet second try before we bother the user
  const load = () => limited(() => db.select<T>(from, opts));
  entry.promise = load().catch(e => isTimeout(e) ? new Promise(r => setTimeout(r, 3000)).then(load) : Promise.reject(e))
    .then(rows => { entry.rows = rows; entry.promise = undefined; markFailed(key, false); return rows; })
    .catch(e => { entry.promise = undefined; entry.version = -1; markFailed(key, true); throw e; })   // keep the old rows; fetch again next time
    .finally(() => setPending(-1));
  cache.set(key, entry);
  return entry.promise as Promise<T[]>;
}

/** rows of a table or view; reloads after every change made through run() or a form */
export function useRows<T = any>(from: string | null, opts: SelectOpts = {}): { rows: T[]; loading: boolean } {
  const { db, version } = useApp();
  const key = JSON.stringify([from, opts]);
  const [state, setState] = useState<{ key: string; rows: T[]; loading: boolean }>(() => {
    const hit = from ? cache.get(key) : undefined;
    return { key, rows: (hit?.rows ?? []) as T[], loading: !!from && !hit };
  });
  useEffect(() => {
    if (!from) { setState({ key, rows: [], loading: false }); return; }
    let live = true;
    const hit = cache.get(key);
    if (hit && state.key !== key) setState({ key, rows: hit.rows as T[], loading: false });   // show what we already know
    fetchShared<T>(db, key, from, opts, version)
      .then(rows => { if (live) setState({ key, rows, loading: false }); })
      // keep showing what was loaded before rather than an empty page
      .catch(e => { if (live) { toast.error(errorText(e)); setState({ key, rows: (cache.get(key)?.rows ?? (state.key === key ? state.rows : [])) as T[], loading: false }); } });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, key, version]);
  // a changed query (other order, other filter) never shows the rows of the previous one
  return state.key === key ? state : { rows: ((from && cache.get(key)?.rows) ?? []) as T[], loading: !!from && !cache.get(key) };
}
export function useRow<T = any>(from: string, eq: Row): T | undefined { return useRows<T>(from, { eq }).rows[0]; }

export { useNav } from "./router";
