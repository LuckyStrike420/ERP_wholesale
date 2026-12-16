/**
 * Customer page → Prices tab: only products with a price agreed for this customer, $ (FOB) and € (EXW) side by side,
 * with the purchase price that follows from each price and the margin. Writes go through set_customer_price /
 * remove_customer_price, which keep old orders' agreed purchase price when a used price changes.
 */
import { useState, type ReactNode } from "react";
import { Plus, X } from "lucide-react";
import { useApp, useRows } from "@/app/store";
import { Combobox } from "@/app/Combobox";
import { Section } from "@/app/ui";
import { money, pct } from "@/app/format";
import { toast } from "@/app/notify";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type T = "FOB" | "EXW";
const TYPES: T[] = ["FOB", "EXW"];
const CUR: Record<T, { code: string; sym: string; group: string }> = {
  FOB: { code: "USD", sym: "$", group: "$ Dollar · FOB" }, EXW: { code: "EUR", sym: "€", group: "€ Euro · EXW" },
};

/** "8,50" → 8.5; "" → null; anything else → undefined (not a number) */
function parsePrice(s: string): number | null | undefined {
  const t = s.trim().replace(/\s/g, "").replace(",", ".");
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** red below 0, amber below 10%, green otherwise */
export function MarginCell({ margin, marginPct, cur }: { margin: any; marginPct: any; cur: string }) {
  if (margin == null) return <span className="text-xs text-amber-700">no purchase price</span>;
  const m = Number(margin), p = Number(marginPct);
  return <span className="inline-flex flex-col items-end leading-tight">
    <span className={cn("font-semibold", m < 0 ? "text-rose-600" : p < 0.1 ? "text-amber-700" : "text-emerald-700")}>{pct(marginPct)}</span>
    <span className="text-[11px] text-gray-500">{money(margin, cur)}</span>
  </span>;
}

/** an input that saves on blur or Enter, only when the value changed */
function PriceInput({ value, placeholder, onSave, label }: { value: any; placeholder: string; onSave: (v: number | null) => unknown; label: string }) {
  const shown = value == null ? "" : Number(value).toFixed(2);
  return <input key={shown} defaultValue={shown} placeholder={placeholder} aria-label={label} inputMode="decimal"
    className="w-24 rounded-md border border-transparent bg-gray-50 px-2 py-1 text-right tabular-nums placeholder:text-gray-400 hover:border-gray-200 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-100 placeholder-shown:border-dashed placeholder-shown:border-gray-300 placeholder-shown:bg-white"
    onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") { (e.target as HTMLInputElement).value = shown; (e.target as HTMLInputElement).blur(); } }}
    onBlur={e => {
      const v = parsePrice(e.target.value);
      if (v === undefined) { toast.error(`"${e.target.value}" is not a price`); e.target.value = shown; return; }
      if ((v == null ? "" : v.toFixed(2)) === shown) return;
      const el = e.target;
      void Promise.resolve(onSave(v)).then(r => { if (r === false) el.value = shown; });   // not saved: show what is stored
    }} />;
}

export function CustomerPrices({ customer }: { customer: any }) {
  const { db, save } = useApp();
  const rows = useRows("v_customer_prices", { eq: { customer_id: customer.id } }).rows;
  const products = useRows("products", { order: [["name", "asc"]] }).rows;
  const [added, setAdded] = useState<string[]>([]);       // products added on screen, no price typed yet
  const [picking, setPicking] = useState(false);
  const [tierFor, setTierFor] = useState<string | null>(null);

  const set = (product: string, t: T, moq: number | null, price: number | null, agreed: number | null) =>
    save(() => db.rpc("set_customer_price", { p_customer: customer.id, p_product: product, p_order_type: t, p_moq: moq, p_sale_price: price, p_agreed_cost: agreed }));
  const remove = (id: string) => save(() => db.rpc("remove_customer_price", { p_id: id }));

  const productIds = [...new Set([...rows.map(r => r.product_id), ...added])];
  const prods = products.filter(p => productIds.includes(p.id));
  const main = (p: string, t: T) => rows.find(r => r.product_id === p && r.order_type === t && r.moq == null);
  const tiers = (p: string) => rows.filter(r => r.product_id === p && r.moq != null).sort((a, b) => a.order_type.localeCompare(b.order_type) || a.moq - b.moq);

  const customerCell = (p: any, t: T, r: any) => {
    const std = r?.standard_price ?? (t === "EXW" ? p.sale_price_exw : p.sale_price_fob);
    return <div className="flex flex-col items-end">
      <PriceInput value={r?.sale_price} placeholder={`add ${CUR[t].sym}`} label={`${p.name} customer price ${CUR[t].code}`}
        onSave={v => v == null ? (r ? remove(r.id) : undefined) : set(p.id, t, null, v, r?.agreed_cost ?? null)} />
      {r && std != null && Number(std) > 0 && <span className="mt-0.5 text-[11px] text-gray-500">
        {Number(r.sale_price) < Number(std) ? "−" : "+"}{Math.abs((Number(r.sale_price) - Number(std)) / Number(std) * 100).toFixed(1)}% vs std</span>}
    </div>;
  };
  const purchaseCell = (p: any, t: T, r: any, moq: number | null) => {
    if (!r) return <span className="text-gray-400">—</span>;
    if (r.cost_source === "batch") return <span className="inline-flex flex-col items-end leading-tight tabular-nums">{money(r.unit_cost, CUR[t].code)}<span className="text-[11px] text-gray-500">batch {r.batch_number}</span></span>;
    return <div className="flex flex-col items-end">
      <PriceInput value={r.agreed_cost} placeholder={r.unit_cost != null ? Number(r.unit_cost).toFixed(2) : "add cost"} label={`${p.name} agreed purchase price ${CUR[t].code}`}
        onSave={v => set(p.id, t, moq, Number(r.sale_price), v)} />
      <span className="mt-0.5 text-[11px] text-gray-500">{r.agreed_cost != null ? "agreed" : r.unit_cost != null ? "rule" : <span className="text-amber-700">no purchase price</span>}</span>
    </div>;
  };
  const sideCells = (p: any, t: T, r: any) => <>
    <td className="border-l border-gray-100 px-3 py-2 text-right tabular-nums">{(() => { const std = t === "EXW" ? p.sale_price_exw : p.sale_price_fob; return std != null ? money(std, CUR[t].code) : <span className="text-gray-400">—</span>; })()}</td>
    <td className="px-3 py-2 text-right">{customerCell(p, t, r)}</td>
    <td className="px-3 py-2 text-right">{purchaseCell(p, t, r, null)}</td>
    <td className="px-3 py-2 text-right">{r ? <MarginCell margin={r.margin} marginPct={r.margin_pct} cur={CUR[t].code} /> : <span className="text-gray-400">—</span>}</td>
  </>;
  const tierCells = (p: any, t: T, r: any) => <>
    <td className="border-l border-gray-100" />
    <td className="px-3 py-1.5 text-right"><div className="flex flex-col items-end">
      <PriceInput value={r.sale_price} placeholder={`add ${CUR[t].sym}`} label={`${p.name} price from ${r.moq} pcs`}
        onSave={v => v == null ? remove(r.id) : set(p.id, t, r.moq, v, r.agreed_cost)} />
      <span className="mt-0.5 text-[11px] text-gray-500">from {r.moq} pcs</span></div></td>
    <td className="px-3 py-1.5 text-right">{purchaseCell(p, t, r, r.moq)}</td>
    <td className="px-3 py-1.5 text-right"><MarginCell margin={r.margin} marginPct={r.margin_pct} cur={CUR[t].code} /></td>
  </>;
  const blank = <><td className="border-l border-gray-100" /><td /><td /><td /></>;

  const removeProduct = async (p: any) => {
    const mine = rows.filter(r => r.product_id === p.id);
    if (mine.length && !window.confirm(`Remove all agreed prices for ${p.name}? Orders then use the standard price.`)) return;
    for (const r of mine) await remove(r.id);
    setAdded(a => a.filter(x => x !== p.id));
  };

  return <Section title="Agreed prices" sub="Only products with a price agreed for this customer. Everything else uses the standard price."
    action={<Button size="sm" onClick={() => setPicking(true)}><Plus />Add product</Button>}>
    <div className="overflow-x-auto"><table className="w-full text-sm tabular-nums">
      <thead>
        <tr className="text-xs text-gray-900">
          <th />{TYPES.map(t => <th key={t} colSpan={4} className={cn("border-b-2 border-l border-l-gray-100 px-3 pb-1.5 pt-3 text-center font-semibold", t === "FOB" ? "border-b-sky-300" : "border-b-emerald-300")}>{CUR[t].group}</th>)}<th />
        </tr>
        <tr className="text-[11px] uppercase tracking-wide text-gray-500">
          <th className="px-3 py-2 text-left font-semibold">Product</th>
          {TYPES.map(t => <Cols key={t} />)}<th />
        </tr>
      </thead>
      <tbody>
        {prods.map(p => <ProductRows key={p.id}>
          <tr className="border-t border-gray-100 align-middle">
            <td className="min-w-[13rem] px-3 py-2"><div className="font-semibold text-gray-900">{p.name}</div>
              <div className="text-xs text-gray-500">{p.sku ? `SKU ${p.sku} · ` : ""}<button type="button" className="text-indigo-600 hover:underline" onClick={() => setTierFor(p.id)}>+ quantity price</button></div></td>
            {TYPES.map(t => <SideCells key={t}>{sideCells(p, t, main(p.id, t))}</SideCells>)}
            <td className="px-2"><button type="button" aria-label={`Remove ${p.name}`} className="text-gray-400 hover:text-rose-600" onClick={() => removeProduct(p)}><X className="h-4 w-4" /></button></td>
          </tr>
          {tiers(p.id).map(r => <tr key={r.id} className="align-middle">
            <td className="px-3 py-1.5 pl-6 text-xs text-gray-500">↳ from {r.moq} pcs</td>
            {r.order_type === "FOB" ? <>{tierCells(p, "FOB", r)}{blank}</> : <>{blank}{tierCells(p, "EXW", r)}</>}
            <td className="px-2"><button type="button" aria-label={`Remove price from ${r.moq} pcs`} className="text-gray-400 hover:text-rose-600" onClick={() => remove(r.id)}><X className="h-4 w-4" /></button></td>
          </tr>)}
          {tierFor === p.id && <TierForm onCancel={() => setTierFor(null)} onSave={async (t, moq, price) => { if (await set(p.id, t, moq, price, null) !== false) setTierFor(null); }} />}
        </ProductRows>)}
        {!prods.length && !picking && <tr><td colSpan={10} className="px-3 py-8 text-center text-gray-500">No agreed prices yet. Orders for this customer use the standard prices.</td></tr>}
        {picking && <tr className="bg-gray-50"><td colSpan={10} className="px-3 py-2"><div className="flex items-center gap-2">
          <div className="w-80"><Combobox value={null} placeholder="Choose a product…" label="Product"
            options={products.filter(p => !productIds.includes(p.id)).map(p => ({ value: p.id, label: p.sku ? `${p.name} · ${p.sku}` : p.name }))}
            onChange={v => { if (v) { setAdded(a => [...a, v]); setPicking(false); } }} /></div>
          <Button size="sm" variant="outline" onClick={() => setPicking(false)}>Cancel</Button>
          <span className="text-xs text-gray-500">then type the $ and/or € price in the row</span></div></td></tr>}
      </tbody>
    </table></div>
    <p className="border-t border-gray-100 px-4 py-2.5 text-xs text-gray-500">Purchase price follows from the customer price: agreed purchase price, else the product's cost rule; in € from the batch that ships next. An empty customer price means orders use the standard price.</p>
  </Section>;
}

const Cols = () => <>{["Standard", "Customer", "Purchase", "Margin"].map((h, i) => <th key={h} className={cn("px-3 py-2 text-right font-semibold", i === 0 && "border-l border-gray-100")}>{h}</th>)}</>;
const ProductRows = ({ children }: { children: ReactNode }) => <>{children}</>;
const SideCells = ({ children }: { children: ReactNode }) => <>{children}</>;

function TierForm({ onSave, onCancel }: { onSave: (t: T, moq: number, price: number) => void; onCancel: () => void }) {
  const [t, setT] = useState<T>("EXW"); const [moq, setMoq] = useState(""); const [price, setPrice] = useState("");
  const go = () => {
    const q = Number(moq), p = parsePrice(price);
    if (!Number.isInteger(q) || q < 2) { toast.error("Quantity: a whole number of 2 or more"); return; }
    if (p == null) { toast.error("Type a price"); return; }
    onSave(t, q, p);
  };
  const cls = "rounded-md border border-gray-200 px-2 py-1 text-sm";
  return <tr className="bg-gray-50"><td colSpan={10} className="px-3 py-2 pl-6"><div className="flex flex-wrap items-center gap-2 text-sm">
    <span className="text-gray-600">Quantity price:</span>
    <select aria-label="Currency" className={cls} value={t} onChange={e => setT(e.target.value as T)}><option value="EXW">€ EXW</option><option value="FOB">$ FOB</option></select>
    <span>from</span><input aria-label="From quantity" className={cn(cls, "w-20 text-right")} value={moq} onChange={e => setMoq(e.target.value)} inputMode="numeric" /><span>pcs</span>
    <input aria-label="Price" className={cn(cls, "w-24 text-right")} value={price} onChange={e => setPrice(e.target.value)} inputMode="decimal" placeholder="price" />
    <Button size="sm" onClick={go}>Save</Button><Button size="sm" variant="outline" onClick={onCancel}>Cancel</Button>
  </div></td></tr>;
}
