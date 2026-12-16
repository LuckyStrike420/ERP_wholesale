/**
 * The order page below its fixed top (header with the next step, step columns, order lines) is split into tabs:
 * Shipping · Money · Documents · Tasks & notes · History.
 * The tab is in the address (?tab=documents), so a link can open the right one; the last one used is remembered.
 * Each tab keeps its own block layout (Customize layout), saved per user.
 */
import type { ReactNode } from "react";
import { BlockGrid, CustomizeButton, useLayout, type Block } from "@/app/Layout";
import { BASE, useNav, useQuery } from "@/app/router";
import { useRows } from "@/app/store";
import { KV, Section } from "@/app/ui";
import { date, money } from "@/app/format";
import { cn } from "@/lib/utils";

export type Tab = "shipping" | "money" | "documents" | "notes" | "history";
const LABEL: Record<Tab, string> = { shipping: "Shipping", money: "Money", documents: "Documents", notes: "Tasks & notes", history: "History" };
/** which blocks each tab shows */
export const TABS: Record<Tab, string[]> = {
  shipping: ["details", "shipment", "packing", "shipping_docs"],
  money: ["schedule", "payments", "supplier_payments", "costs", "money"],
  documents: ["slots"],
  notes: ["tasks", "notes"],
  history: ["history"],
};
const KEY = "yp.orderTab";
const isTab = (t: any): t is Tab => typeof t === "string" && t in TABS;

export function useOrderTab(): [Tab, (t: Tab) => void] {
  const q = useQuery(); const nav = useNav();
  let saved: string | null = null; try { saved = localStorage.getItem(KEY); } catch { /* private mode */ }
  const tab: Tab = isTab(q.get("tab")) ? q.get("tab") as Tab : isTab(saved) ? saved : "shipping";
  const set = (t: Tab) => {
    try { localStorage.setItem(KEY, t); } catch { /* private mode */ }
    const p = new URLSearchParams(window.location.search); if (t === "shipping") p.delete("tab"); else p.set("tab", t);
    const path = window.location.pathname.slice(BASE.length) || "/";
    nav(`${path}${p.toString() ? `?${p}` : ""}`, { replace: true });
  };
  return [tab, set];
}

export function OrderTabs({ tab, setTab, counts, dots }: { tab: Tab; setTab: (t: Tab) => void; counts: Partial<Record<Tab, string>>; dots: Partial<Record<Tab, boolean>> }) {
  return <nav role="tablist" aria-label="Order sections" className="mb-5 mt-8 flex gap-1 overflow-x-auto border-b border-gray-200">
    {(Object.keys(TABS) as Tab[]).map(t => <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
      className={cn("relative -mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-sm font-medium transition-colors",
        tab === t ? "border-indigo-600 text-indigo-700" : "border-transparent text-gray-500 hover:border-gray-300 hover:text-gray-900")}>
      {LABEL[t]}
      {counts[t] && <span className={cn("rounded-full px-1.5 text-[11px] tabular-nums", tab === t ? "bg-indigo-100 text-indigo-700" : "bg-gray-100 text-gray-600")}>{counts[t]}</span>}
      {dots[t] && <span className="h-1.5 w-1.5 rounded-full bg-rose-500" aria-label="needs attention" />}
    </button>)}
  </nav>;
}

/** one tab's blocks, with its own saved layout */
export function TabBlocks({ page, blocks }: { page: string; blocks: Block[] }) {
  const lay = useLayout(page);
  const shown = blocks.filter(b => b.node);
  return <>
    {shown.length > 1 && <div className="-mt-3 mb-3 flex justify-end"><CustomizeButton lay={lay} /></div>}
    <BlockGrid lay={lay} blocks={blocks} />
  </>;
}

/** Money tab: what we receive and what we pay, in short */
export function MoneySummary({ o, lines, costs, onDetails }: { o: any; lines: any[]; costs: boolean; onDetails?: () => void }) {
  const all = useRows(costs ? "v_purchase_orders" : null).rows;
  const ids = [...new Set(lines.map(l => l.purchase_order_id).filter(Boolean))];
  const pos = all.filter(p => ids.includes(p.id));
  const cur = o.currency; const next = Number(o.deposit_outstanding) > 0.01 ? o.deposit_due_date : o.balance_due_date;
  const purchase = lines.reduce((a, l) => a + Number(l.purchase_value ?? 0), 0);
  const items: [ReactNode, ReactNode][] = [
    ["To receive", money(o.total_receivable, cur)],
    ["Received", money(o.paid, cur)],
    ["Outstanding", <span className={Number(o.overdue_amount) > 0 ? "font-semibold text-rose-600" : Number(o.outstanding) > 0.01 ? "font-semibold text-gray-900" : "text-emerald-700"}>
      {money(o.outstanding, cur)}{Number(o.outstanding) > 0.01 && <span className="ml-1.5 text-xs font-normal text-gray-500">{next ? `due ${date(next)}` : "no due date yet"}</span>}</span>],
  ];
  if (costs) {
    items.push(["Purchase cost", money(purchase, cur)]);
    for (const p of pos) items.push([`PO ${p.po_number}`, Number(p.outstanding) > 0.01
      ? <span className={Number(p.overdue_amount) > 0.01 ? "text-rose-600" : ""}>{money(p.outstanding, p.currency)} to pay{p.balance_due_date ? ` · due ${date(p.balance_due_date)}` : ""}</span>
      : <span className="text-emerald-700">paid</span>]);
  }
  return <Section title="Money" action={onDetails && <button type="button" onClick={onDetails} className="text-xs font-medium text-indigo-600 hover:underline">All payments →</button>}>
    <KV items={items} />
  </Section>;
}

