/**
 * Favourites (pinned records, saved per user in the database) and recently viewed records (kept in this browser).
 * Record pages call useRecord(...); the side menu lists recent records and Cmd+K lists both.
 */
import { useEffect, useSyncExternalStore } from "react";
import { useRows } from "./store";
import { Link, usePath } from "./router";
import { cn } from "@/lib/utils";

export type RecordType = "order" | "po" | "customer" | "supplier" | "product";
export interface RecordRef { type: RecordType; id: string; label: string; path: string; sub?: string }
export const TYPE_LABEL: Record<RecordType, string> = { order: "Order", po: "Purchase order", customer: "Customer", supplier: "Supplier", product: "Product" };

// ---------------- recently viewed ----------------
const KEY = "yp.recent.v1"; const MAX = 12;
const listeners = new Set<() => void>();
let cache: (RecordRef & { at: number })[] | null = null;
const read = () => { if (cache) return cache; try { cache = JSON.parse(localStorage.getItem(KEY) ?? "[]"); } catch { cache = []; } return cache!; };
const write = (rows: (RecordRef & { at: number })[]) => { cache = rows; try { localStorage.setItem(KEY, JSON.stringify(rows)); } catch { /* private mode */ } listeners.forEach(l => l()); };
export const useRecent = () => useSyncExternalStore(cb => { listeners.add(cb); return () => { listeners.delete(cb); }; }, read);

/** call on a record page: remembers it as recently viewed */
export function useRecord(r: RecordRef | null) {
  useEffect(() => {
    if (!r) return;
    write([{ ...r, at: Date.now() }, ...read().filter(x => !(x.type === r.type && x.id === r.id))].slice(0, MAX));
  }, [r?.type, r?.id, r?.label, r?.path]);   // eslint-disable-line react-hooks/exhaustive-deps
}

// ---------------- favourites ----------------
export function useFavorites() { return useRows("favorites", { order: [["created_at", "asc"]] }).rows as (RecordRef & { entity_type: RecordType; entity_id: string })[]; }

// ---------------- side menu ----------------
const TYPE_ICON: Record<RecordType, string> = { order: "PI", po: "PO", customer: "C", supplier: "S", product: "P" };
function RecordLink({ r, active }: { r: RecordRef; active: boolean }) {
  return <Link to={r.path} title={r.sub ? `${r.label} · ${r.sub}` : r.label}
    className={cn("flex items-center gap-2 rounded-md px-2 py-1 text-[13px] transition-colors", active ? "bg-[#1e3a5f] font-medium text-white" : "text-slate-300 hover:bg-white/5 hover:text-white")}>
    <span className="flex h-4 w-5 shrink-0 items-center justify-center rounded bg-white/10 text-[9px] font-semibold text-slate-300">{TYPE_ICON[r.type]}</span>
    <span className="min-w-0 flex-1 truncate">{r.label}{r.sub && <span className="text-slate-400"> · {r.sub}</span>}</span></Link>;
}
/** the last few records you opened, under the main menu */
export function SidebarRecords() {
  const path = usePath();
  const recent = useRecent().slice(0, 5);
  if (!recent.length) return null;
  return <div className="mb-5"><div className="px-2 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Recent</div>{recent.map(r => <RecordLink key={r.type + r.id} r={r} active={path === r.path} />)}</div>;
}
