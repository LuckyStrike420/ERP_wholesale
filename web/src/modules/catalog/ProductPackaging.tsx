/**
 * The product's packaging units: the master carton (the carton fields of the product) plus units of its own, such as
 * a retail box or a low pallet of 144 pieces. Names come from a standard list that you can add to here.
 * Used by the packing of an order (Shipping tab), the packing list and the CMR.
 */
import { useState } from "react";
import { Plus, X } from "lucide-react";
import { useApp, useRows } from "@/app/store";
import { Combobox } from "@/app/Combobox";
import { Section, selectClass } from "@/app/ui";
import { toast } from "@/app/notify";
import { Button } from "@/components/ui/button";

const cell = "w-20 rounded-md border border-transparent bg-gray-50 px-2 py-1 text-right tabular-nums placeholder:text-gray-400 hover:border-gray-200 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-100";
const num = (v: any, dp = 2) => v == null ? "" : Number(v).toLocaleString("en-US", { maximumFractionDigits: dp, useGrouping: false });
const dims = (u: any) => [u.length_cm, u.width_cm, u.height_cm].every(x => x != null) ? `${num(u.length_cm, 1)}×${num(u.width_cm, 1)}×${num(u.height_cm, 1)}` : "";

/** saves on blur or Enter; a comma counts as a decimal point; a refused save shows the stored value again */
function Cell({ value, label, onSave, parse, width }: { value: string; label: string; onSave: (v: any) => unknown; parse: (s: string) => any; width?: string }) {
  return <input key={value} defaultValue={value} aria-label={label} placeholder="–" className={width ? cell.replace("w-20", width) : cell}
    onKeyDown={e => { const el = e.target as HTMLInputElement; if (e.key === "Enter") { e.preventDefault(); el.blur(); } if (e.key === "Escape") { el.value = value; el.blur(); } }}
    onBlur={e => {
      if (e.target.value.trim() === value) return;
      const v = parse(e.target.value);
      if (v === undefined) { toast.error(`"${e.target.value}" is not a number`); e.target.value = value; return; }
      const el = e.target;
      void Promise.resolve(onSave(v)).then(r => { if (r === false) el.value = value; });
    }} />;
}
const parseNum = (s: string) => { const t = s.trim().replace(/\s/g, "").replace(",", "."); return t === "" ? null : isNaN(Number(t)) || Number(t) < 0 ? undefined : Number(t); };
const parseInt_ = (s: string) => { const v = parseNum(s); return v === undefined || (v != null && (!Number.isInteger(v) || v <= 0)) ? undefined : v; };
const parseDims = (s: string) => {
  if (!s.trim()) return { length_cm: null, width_cm: null, height_cm: null };
  const m = s.replace(/,/g, ".").match(/\d+(\.\d+)?/g) ?? [];
  return m.length === 3 ? { length_cm: Number(m[0]), width_cm: Number(m[1]), height_cm: Number(m[2]) } : undefined;
};

export function ProductPackaging({ product }: { product: any }) {
  const { db, save, run } = useApp();
  const units = useRows("v_product_packaging", { eq: { product_id: product.id }, order: [["sort", "asc"]] }).rows;
  const names = useRows("packaging_unit_names", { order: [["sort", "asc"], ["name", "asc"]] }).rows;
  const [picking, setPicking] = useState(false);
  const [newName, setNewName] = useState<{ name: string; kind: "package" | "pallet" } | null>(null);
  const has = new Set(units.map(u => u.name));
  const upd = (id: string, patch: Record<string, any>) => save(() => db.update("product_packaging_units", { id }, patch));
  const add = (name: string) => run(() => db.insert("product_packaging_units", { product_id: product.id, name, pieces: 1 }), `${name} added: fill in the pieces`).then(() => setPicking(false));
  const addName = async () => {
    const name = newName!.name.trim(); if (!name) return;
    if (names.some(x => x.name.toLowerCase() === name.toLowerCase())) return toast.error(`"${name}" is already on the list`);
    const ok = await save(() => db.insert("packaging_unit_names", { name, kind: newName!.kind, sort: 100 }));
    if (ok !== false) { setNewName(null); await add(name); }
  };
  const master = units.find(u => u.unit_id == null);

  return <Section title="Packaging units" sub="How this product is packed. Used for the packing of orders, packing lists and the CMR.">
    <div className="overflow-x-auto"><table className="w-full text-sm">
      <thead><tr className="border-b border-gray-100 text-left text-xs text-gray-500">
        <th className="px-5 py-2 font-medium">Unit</th><th className="px-2 py-2 text-right font-medium">Pieces</th><th className="px-2 py-2 text-right font-medium">Net kg</th>
        <th className="px-2 py-2 text-right font-medium">Gross kg</th><th className="px-2 py-2 text-right font-medium">L×W×H cm</th><th className="w-10" /></tr></thead>
      <tbody className="divide-y divide-gray-50">
        <tr className="text-gray-600"><td className="px-5 py-2"><span className="font-medium text-gray-900">Master carton</span>
          <div className="text-xs text-gray-400">{master ? "Edit under Packing above" : "No master carton yet: fill in Pieces per carton above"}</div></td>
          {master ? <><td className="px-2 py-2 text-right tabular-nums">{master.pieces}</td><td className="px-2 py-2 text-right tabular-nums">{num(master.net_kg) || "–"}</td>
            <td className="px-2 py-2 text-right tabular-nums">{num(master.gross_kg) || "–"}</td><td className="px-2 py-2 text-right tabular-nums">{dims(master) || "–"}</td></>
            : <td colSpan={4} />}<td /></tr>
        {units.filter(u => u.unit_id != null).map(u => <tr key={u.unit_id}>
          <td className="px-5 py-2"><span className="font-medium text-gray-900">{u.name}</span>{u.kind === "pallet" && <span className="ml-1.5 text-xs text-gray-400">pallet</span>}</td>
          <td className="px-2 py-1.5 text-right"><Cell label={`${u.name} pieces`} value={String(u.pieces)} parse={parseInt_} onSave={v => v == null ? (toast.error("A unit needs its number of pieces"), false) : upd(u.unit_id, { pieces: v })} /></td>
          <td className="px-2 py-1.5 text-right"><Cell label={`${u.name} net kg`} value={num(u.net_kg)} parse={parseNum} onSave={v => upd(u.unit_id, { net_kg: v })} /></td>
          <td className="px-2 py-1.5 text-right"><Cell label={`${u.name} gross kg`} value={num(u.gross_kg)} parse={parseNum} onSave={v => upd(u.unit_id, { gross_kg: v })} /></td>
          <td className="px-2 py-1.5 text-right"><Cell label={`${u.name} size`} width="w-32" value={dims(u)} parse={parseDims} onSave={v => upd(u.unit_id, v)} /></td>
          <td className="px-2 py-1.5"><button type="button" aria-label={`Remove ${u.name}`} className="rounded p-1 text-gray-300 hover:text-rose-600"
            onClick={() => run(() => db.remove("product_packaging_units", { id: u.unit_id }), `${u.name} removed`)}><X className="h-3.5 w-3.5" /></button></td>
        </tr>)}
      </tbody></table></div>
    <div className="flex flex-wrap items-center gap-2 border-t border-gray-100 px-5 py-3">
      {/* no <form>: this block sits inside the product form, and Enter must not save the product */}
      {newName ? <div className="flex flex-wrap items-center gap-2" onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void addName(); } }}>
        <input autoFocus aria-label="Name of the new unit" placeholder="e.g. Display box" value={newName.name} onChange={e => setNewName({ ...newName, name: e.target.value })}
          className="h-8 w-48 rounded-md border border-gray-300 px-2 text-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500" />
        <select aria-label="Kind of unit" className={selectClass + " h-8 w-28"} value={newName.kind} onChange={e => setNewName({ ...newName, kind: e.target.value as "package" | "pallet" })}>
          <option value="package">Box</option><option value="pallet">Pallet</option></select>
        <Button size="sm" type="button" disabled={!newName.name.trim()} onClick={() => void addName()}>Add name</Button><Button size="sm" variant="ghost" type="button" onClick={() => setNewName(null)}>Cancel</Button>
      </div> : picking ? <>
        <div className="w-64"><Combobox value={null} placeholder="Choose a unit…" label="Unit"
          options={[...names.filter(x => !has.has(x.name) && x.name !== "Master carton").map(x => ({ value: x.name, label: x.kind === "pallet" ? `${x.name} (pallet)` : x.name })),
            { value: "__new", label: "Add a new name…" }]}
          onChange={v => { if (v === "__new") { setPicking(false); setNewName({ name: "", kind: "package" }); } else if (v) void add(v); }} /></div>
        <Button size="sm" variant="outline" type="button" onClick={() => setPicking(false)}>Cancel</Button>
      </> : <Button size="sm" variant="outline" type="button" onClick={() => setPicking(true)}><Plus className="h-3.5 w-3.5" />Add unit</Button>}
    </div>
  </Section>;
}
