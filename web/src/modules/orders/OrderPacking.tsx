/**
 * Shipping tab: how each order line is packed. For example 1 × Master carton (32 pcs) + 1 × Master carton (8 pcs,
 * opened) on pallet 1, or 2 × Low pallet. Rows of different lines with the same pallet number share a mixed pallet.
 * A line without packing rows is worked out from the product's carton data, as before.
 * The packing list and the CMR take their numbers from here (draft_document passes the packing on).
 */
import { Plus, X } from "lucide-react";
import { useApp, useRows } from "@/app/store";
import { Section, selectClass } from "@/app/ui";
import { qty as fmtQty } from "@/app/format";
import { toast } from "@/app/notify";
import { calc, packLine, packingMismatch, type Pack } from "@/modules/documents/packing";

const cell = "w-14 rounded-md border border-transparent bg-gray-50 px-1.5 py-0.5 text-right tabular-nums placeholder:text-gray-400 hover:border-gray-200 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-100";
const fmt = (v: number | null, dp: number) => v == null ? <span className="text-gray-400">?</span> : v.toLocaleString("en-US", { maximumFractionDigits: dp });

/** a whole number saved on blur or Enter; empty is allowed only where `empty` says so */
function IntCell({ value, label, onSave, empty, list }: { value: number | null; label: string; onSave: (v: number | null) => unknown; empty?: boolean; list?: string }) {
  const shown = value == null ? "" : String(value);
  return <input key={shown} defaultValue={shown} aria-label={label} inputMode="numeric" list={list} placeholder={empty ? "–" : ""} className={cell}
    onKeyDown={e => { const el = e.target as HTMLInputElement; if (e.key === "Enter") { e.preventDefault(); el.blur(); } if (e.key === "Escape") { el.value = shown; el.blur(); } }}
    onBlur={e => {
      const t = e.target.value.trim(); if (t === shown) return;
      const v = t === "" ? null : Number(t);
      if ((v == null && !empty) || (v != null && (!Number.isInteger(v) || v <= 0))) { toast.error(`"${t}" is not a whole number above 0`); e.target.value = shown; return; }
      const el = e.target;
      void Promise.resolve(onSave(v)).then(r => { if (r === false) el.value = shown; });
    }} />;
}

/** `locked` (completed or cancelled order): the packing is shown, not changed */
export function OrderPacking({ o, lines, products, shipment, locked }: { o: any; lines: any[]; products: any[]; shipment: any; locked?: boolean }) {
  const { db, save, run } = useApp();
  const live = lines.filter(l => Number(l.qty) > 0);
  const ids = new Set(live.map(l => l.id));
  // only this order's rows and units (cancelled lines left out here)
  const rows = useRows(live.length ? "v_order_line_packing" : null, { eq: { sales_order_id: o.id }, order: [["sort", "asc"]] }).rows.filter(r => ids.has(r.sales_order_line_id));
  const units = useRows("v_order_packaging_units", { eq: { sales_order_id: o.id }, order: [["sort", "asc"]] }).rows;
  const names = useRows("packaging_unit_names").rows;
  const kindOf = (name: string) => names.find(x => x.name === name)?.kind ?? "package";
  const unitOf = (productId: string, name: string) => units.find(u => u.product_id === productId && u.name === name);
  const pallets = [...new Set(rows.map(r => r.pallet_no).filter((x: any) => x != null))].sort((a: number, b: number) => a - b) as number[];
  const listId = `pallets-${o.id}`;

  // each line as packing.ts sees it: the product's carton data plus its packing rows
  const view = live.map(l => {
    const p = products.find(x => x.id === l.product_id) ?? {};
    const mine = rows.filter(r => r.sales_order_line_id === l.id);
    const packing: Pack[] = mine.map(r => { const u = unitOf(l.product_id, r.name);
      return { name: r.name, kind: kindOf(r.name), units: r.units, pieces: r.pieces, pallet_no: r.pallet_no, unit_pieces: u?.pieces ?? null,
        net_kg: u?.net_kg ?? null, gross_kg: u?.gross_kg ?? null, length_cm: u?.length_cm ?? null, width_cm: u?.width_cm ?? null, height_cm: u?.height_cm ?? null }; });
    const line = { qty: Number(l.qty), units_per_carton: p.units_per_carton, net_kg_carton: p.carton_net_kg, gross_kg_carton: p.carton_weight_kg,
      length_cm: p.carton_length_cm, width_cm: p.carton_width_cm, height_cm: p.carton_height_cm, packing };
    return { l, p, mine, line, c: calc(line), packed: packLine(line) };
  });
  const sum = (k: "cartons" | "gross_kg" | "cbm") => view.every(v => v.c[k] != null) ? view.reduce((a, v) => a + (v.c[k] ?? 0), 0) : null;
  // packed in cartons without pallet numbers counts 0: then the shipment's number stands, as on the documents
  const palletCount = (pallets.length + view.reduce((a, v) => a + v.packed.pallets, 0)) || (shipment?.pallets ?? null);

  const upd = (id: string, patch: Record<string, any>) => save(() => db.update("order_line_packing", { id }, patch));
  const nextSort = (lineId: string) => Math.max(0, ...rows.filter(r => r.sales_order_line_id === lineId).map(r => r.sort)) + 1;
  const add = (l: any, name: string) => { const u = unitOf(l.product_id, name);
    return run(() => db.insert("order_line_packing", { sales_order_line_id: l.id, name, units: 1, pieces: u?.pieces ?? 1, sort: nextSort(l.id) }), `${name} added`); };
  // one database call: all rows or none
  const packMaster = (l: any) => run(() => db.rpc("pack_master_cartons", { p_line: l.id }), "Packed in master cartons");

  return <Section title="Packing" sub="How each line is packed: cartons, opened cartons, mixed or whole pallets. The packing list and the CMR take their numbers from here.">
    {!view.length ? <p className="px-5 py-6 text-sm text-gray-500">No order lines yet.</p> : <>
      <datalist id={listId}>{pallets.map(n => <option key={n} value={n} />)}<option value={(pallets.at(-1) ?? 0) + 1} /></datalist>
      <div className="divide-y divide-gray-100">{view.map(({ l, p, mine, line, c, packed }) => {
        const own = units.filter(u => u.product_id === l.product_id);
        const short = packingMismatch(line);
        return <div key={l.id} className="px-5 py-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="min-w-0 text-sm"><span className="font-medium text-gray-900">{p.name ?? "?"}</span>{p.sku && <span className="ml-1.5 text-xs text-gray-400">{p.sku}</span>}
              <span className="ml-2 tabular-nums text-gray-500">{fmtQty(Number(l.qty))} pcs</span></div>
            <div className="text-xs tabular-nums text-gray-500">{fmt(c.cartons, 0)} ctns · {fmt(c.gross_kg, 1)} kg · {fmt(c.cbm, 3)} m³</div>
          </div>
          {mine.length > 0 && <ul className="mt-2 space-y-1">{mine.map(r => { const u = unitOf(l.product_id, r.name); const pallet = kindOf(r.name) === "pallet";
            return <li key={r.id} className="flex flex-wrap items-center gap-1.5 text-sm text-gray-700">
              {locked ? <span className="tabular-nums">{r.units}</span> : <IntCell label={`${r.name} count`} value={r.units} onSave={v => upd(r.id, { units: v })} />}<span>×</span>
              <span className="font-medium text-gray-900">{r.name}</span><span className="text-gray-400">(</span>
              {locked ? <span className="tabular-nums">{r.pieces}</span> : <IntCell label={`${r.name} pieces each`} value={r.pieces} onSave={v => upd(r.id, { pieces: v })} />}<span className="text-gray-400">pcs)</span>
              {u?.pieces != null && r.pieces < u.pieces && <span className="rounded bg-amber-50 px-1.5 text-xs font-medium text-amber-700">opened</span>}
              {!pallet && (locked ? r.pallet_no != null && <span className="ml-2 text-xs text-gray-500">on pallet {r.pallet_no}</span>
                : <><span className="ml-2 text-xs text-gray-500">on pallet</span>
                <IntCell empty list={listId} label={`${r.name} on pallet`} value={r.pallet_no} onSave={v => upd(r.id, { pallet_no: v })} /></>)}
              {!locked && <button type="button" aria-label={`Remove ${r.name}`} className="ml-1 rounded p-0.5 text-gray-300 hover:text-rose-600"
                onClick={() => run(() => db.remove("order_line_packing", { id: r.id }), "Removed")}><X className="h-3.5 w-3.5" /></button>}
            </li>; })}</ul>}
          <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
            {!locked && !mine.length && p.units_per_carton && <button type="button" className="font-medium text-indigo-600 hover:underline" onClick={() => packMaster(l)}>Pack in master cartons</button>}
            {locked ? null : own.length > 0 ? <label className="inline-flex items-center gap-1 text-gray-500"><Plus className="h-3 w-3" />
              <select aria-label={`Add packing to ${p.name}`} className={selectClass + " h-7 w-40 py-0 text-xs"} value="" onChange={e => { if (e.target.value) void add(l, e.target.value); }}>
                <option value="">Add…</option>{own.map(u => <option key={u.name} value={u.name}>{u.name} ({u.pieces} pcs)</option>)}</select></label>
              : <span className="text-gray-400">No packaging units on this product yet</span>}
            {mine.length > 0 && <span className={short ? "font-medium text-amber-700" : "text-gray-400"}>Packed {fmtQty(packed.packed_pieces)} of {fmtQty(Number(l.qty))} pcs</span>}
          </div>
        </div>; })}</div>
      <div className="flex flex-wrap justify-between gap-2 border-t border-gray-200 px-5 py-2.5 text-sm font-semibold text-gray-900">
        <span>Total{palletCount != null && <span className="ml-2 font-normal text-gray-500">· {palletCount} pallet{palletCount === 1 ? "" : "s"}</span>}</span>
        <span className="tabular-nums">{fmt(sum("cartons"), 0)} ctns · {fmt(sum("gross_kg"), 1)} kg · {fmt(sum("cbm"), 3)} m³</span>
      </div>
      {view.some(v => v.c.cartons == null || v.c.cbm == null) && <p className="border-t border-gray-100 px-5 py-2.5 text-xs text-gray-500">"?" = not known yet: add carton data or packaging units on the product.</p>}
    </>}
  </Section>;
}
