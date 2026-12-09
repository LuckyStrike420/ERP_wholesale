/**
 * The dashboard is a grid of independent widgets (see widgets.tsx), in a fixed order.
 * The filter (customer, order type, year) sits in the address (?customer=…&type=…&year=…) and reaches every widget.
 */
import { LowStockWidget } from "@/modules/stock/StockPages";
import { useMemo, type ReactNode } from "react";
import { Plus, X } from "lucide-react";
import { useRows } from "@/app/store";
import { useNav, useQuery } from "@/app/router";
import { LinkButton, selectClass } from "@/app/ui";
import { cn } from "@/lib/utils";
import { WIDGETS as BASE, type Widget } from "./widgets";
import { Combobox } from "@/app/Combobox";

const WIDGETS: Widget[] = [...BASE,
  { id: "lowstock", title: "Low stock (NL)", description: "Products under their minimum stock, with weeks left", span: "third", Component: () => <LowStockWidget /> },
];
const SPAN = { full: "lg:col-span-6", wide: "lg:col-span-4", half: "lg:col-span-3", third: "lg:col-span-2" };

export default function Dashboard() {
  const nav = useNav(); const q = useQuery();
  const monthly = useRows("v_revenue_monthly").rows;
  const thisYear = new Date().getFullYear();
  const years = useMemo(() => [...new Set([thisYear, ...monthly.map(m => m.year)])].sort((a, b) => b - a), [monthly, thisYear]);
  const year = Number(q.get("year") ?? thisYear);
  const customer = q.get("customer"), type = q.get("type");
  const customers = useRows("customers", { order: [["name", "asc"]] }).rows;
  const setQ = (k: string, v: string | null) => { const n = new URLSearchParams(q); if (v) n.set(k, v); else n.delete(k); const s = n.toString(); nav(s ? `/overview?${s}` : "/overview", { replace: true }); };
  const hour = new Date().getHours();

  return <>
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <p className="text-sm text-gray-500">{hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening"}</p>
        <h1 className="text-2xl font-semibold tracking-tight text-gray-900">Overview</h1>
      </div>
      <div className="flex items-center gap-2">
        <div className="w-56"><Combobox label="Filter on customer" value={customer ?? ""} onChange={v => setQ("customer", v || null)} placeholder="All customers"
          options={customers.map(c => ({ value: c.id, label: c.name, hint: c.country ?? undefined }))} /></div>
        <select aria-label="Order type" className={selectClass + " w-32"} value={type ?? ""} onChange={e => setQ("type", e.target.value || null)}>
          <option value="">EXW and FOB</option><option value="EXW">Only EXW</option><option value="FOB">Only FOB</option></select>
        <select aria-label="Year" className={selectClass + " w-24"} value={year} onChange={e => setQ("year", Number(e.target.value) === thisYear ? null : e.target.value)}>{years.map(y => <option key={y}>{y}</option>)}</select>
        <LinkButton to="/orders/new"><Plus />New order</LinkButton>
      </div>
    </div>

    {(customer || type) && <div className="mb-4 flex items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50/60 px-3 py-2 text-sm text-indigo-900">
      Filtered on {[customer && <b key="c">{customers.find(c => c.id === customer)?.name ?? "a customer"}</b>, type && <b key="t">{type}</b>].filter(Boolean).reduce<ReactNode[]>((a, x, i) => i ? [...a, " and ", x] : [x], [])}.
      <span className="text-indigo-700/80">Widgets that cannot be filtered say so.</span>
      <button type="button" onClick={() => { const n = new URLSearchParams(q); n.delete("customer"); n.delete("type"); const s = n.toString(); nav(s ? `/overview?${s}` : "/overview", { replace: true }); }}
        className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-indigo-700 hover:underline"><X className="h-3.5 w-3.5" />Clear filter</button></div>}
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-6">
      {WIDGETS.map(w => <div key={w.id} className={cn("min-w-0", SPAN[w.span])}><w.Component year={year} customer={customer} type={type} /></div>)}
    </div>
  </>;
}
