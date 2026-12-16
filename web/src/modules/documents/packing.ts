/**
 * How the goods are packed, worked out the same way on the order page, the packing list and the CMR.
 * A line's "packing" comes from draft_document(): rows like 1 × Master carton of 32 + 1 × Master carton of 8 (opened:
 * fewer pieces than the unit's standard) on mixed pallet 1, or 2 × Low pallet. An opened carton weighs its share of
 * the carton and keeps the full carton volume. A value that is not known stays empty (null), never 0.
 * No React here: the tests import this file directly.
 */
export type Line = Record<string, any>;
export interface Pack { name: string; kind: "package" | "pallet"; units: number; pieces: number; pallet_no: number | null; unit_pieces: number | null;
  net_kg: number | null; gross_kg: number | null; length_cm: number | null; width_cm: number | null; height_cm: number | null }

export const n = (v: any): number | null => (v === null || v === undefined || v === "" || isNaN(Number(v)) ? null : Number(v));
const r2 = (v: number) => Math.round(v * 100) / 100, r3 = (v: number) => Math.round(v * 1000) / 1000;
/** the sum, or null as soon as one part is not known */
const sum = (xs: (number | null)[]) => xs.some(x => x == null) ? null : xs.reduce<number>((a, x) => a + (x as number), 0);
const packs = (l: Line): Pack[] => Array.isArray(l.packing) ? l.packing : [];

/** one packing row: weight (opened cartons pro rata), volume and cartons */
function row(p: Pack, upc: number | null) {
  const share = n(p.unit_pieces) ? p.pieces / n(p.unit_pieces)! : null;
  const kg = (v: number | null) => n(v) != null && share != null ? p.units * n(v)! * share : null;
  const vol = n(p.length_cm) && n(p.width_cm) && n(p.height_cm) ? n(p.length_cm)! * n(p.width_cm)! * n(p.height_cm)! / 1e6 : null;
  return { net: kg(p.net_kg), gross: kg(p.gross_kg), cbm: vol != null ? p.units * vol : null,
    cartons: p.kind === "pallet" ? (upc ? Math.ceil(p.units * p.pieces / upc) : null) : p.units, pieces: p.units * p.pieces };
}

export function packLine(l: Line): { cartons: number | null; pallets: number; net_kg: number | null; gross_kg: number | null; cbm: number | null; packed_pieces: number } {
  const rs = packs(l).map(p => row(p, n(l.units_per_carton)));
  const round = (v: number | null, f: (x: number) => number) => v == null ? null : f(v);
  return { cartons: sum(rs.map(r => r.cartons)), pallets: packs(l).filter(p => p.kind === "pallet").reduce((a, p) => a + p.units, 0),
    net_kg: round(sum(rs.map(r => r.net)), r2), gross_kg: round(sum(rs.map(r => r.gross)), r2), cbm: round(sum(rs.map(r => r.cbm)), r3),
    packed_pieces: rs.reduce((a, r) => a + r.pieces, 0) };
}

/** the packing does not add up to the line's quantity (e.g. the quantity changed after packing) */
export const packingMismatch = (l: Line) => packs(l).length > 0 && packLine(l).packed_pieces !== n(l.qty);

/** full master cartons, plus one opened carton for the rest */
export function autoPack(qty: number, upc: number | null): { units: number; pieces: number }[] {
  if (!upc || !(qty > 0)) return [];
  const full = Math.floor(qty / upc), rest = qty - full * upc;
  return [...(full ? [{ units: full, pieces: upc }] : []), ...(rest ? [{ units: 1, pieces: rest }] : [])];
}

/** worked-out values of a line (from its packing when it has one, else from the carton data); a typed value (not null) wins */
export function calc(l: Line) {
  let auto: { cartons: number | null; net_kg: number | null; gross_kg: number | null; cbm: number | null };
  if (packs(l).length) { const p = packLine(l); auto = { cartons: p.cartons, net_kg: p.net_kg, gross_kg: p.gross_kg, cbm: p.cbm }; }
  else {
    const qty = n(l.qty), upc = n(l.units_per_carton);
    const autoCartons = qty != null && upc ? Math.ceil(qty / upc) : null;
    const cartons = n(l.cartons) ?? autoCartons;
    const vol = n(l.length_cm) && n(l.width_cm) && n(l.height_cm) ? n(l.length_cm)! * n(l.width_cm)! * n(l.height_cm)! / 1e6 : null;
    auto = {
      cartons: autoCartons,
      net_kg: cartons != null && n(l.net_kg_carton) != null ? r2(cartons * n(l.net_kg_carton)!) : null,
      gross_kg: cartons != null && n(l.gross_kg_carton) != null ? r2(cartons * n(l.gross_kg_carton)!) : null,
      cbm: cartons != null && vol != null ? r3(cartons * vol) : null,
    };
  }
  return { auto, cartons: n(l.cartons) ?? auto.cartons, net_kg: n(l.net_kg) ?? auto.net_kg, gross_kg: n(l.gross_kg) ?? auto.gross_kg, cbm: n(l.cbm) ?? auto.cbm };
}

// ---------------- CMR goods rows (boxes 6–12) ----------------
export interface GoodsRow { marks: string; packages: number | null; packing: string; nature: string; statistical: string; gross_kg: number | null; cbm: number | null }

const product = (l: Line) => `${l.description ?? ""}${l.sku ? ` (SKU ${l.sku})` : ""}`;
const part = (p: Pack) => `${p.units} × ${p.name} (${p.pieces} pcs${n(p.unit_pieces) != null && p.pieces < n(p.unit_pieces)! ? ", opened" : ""})`;
const pcs = (ps: Pack[]) => ps.reduce((a, p) => a + p.units * p.pieces, 0);

/**
 * The goods rows of a CMR, in this order: mixed pallets (by pallet number), whole pallets, loose packages, lines
 * without packing. Pallets are numbered 1..N in that order ("Pallet 1 of 3", "Pallets 2–3 of 3").
 */
export function cmrGoods(lines: Line[], o: { pi: string | null; tareKg: number }): GoodsRow[] {
  const pi = o.pi ? `PI ${o.pi}` : "";
  const mark = (rest: string) => [pi, rest].filter(Boolean).join("\n");
  const all = lines.flatMap(l => packs(l).map(p => ({ l, p })));
  const mixedNos = [...new Set(all.filter(x => x.p.kind === "package" && x.p.pallet_no != null).map(x => x.p.pallet_no as number))].sort((a, b) => a - b);
  const whole = all.filter(x => x.p.kind === "pallet");
  const total = mixedNos.length + whole.reduce((a, x) => a + x.p.units, 0);
  const rows: GoodsRow[] = [];
  const kg = (xs: { l: Line; p: Pack }[]) => sum(xs.map(x => row(x.p, n(x.l.units_per_carton)).gross));
  const m3 = (xs: { l: Line; p: Pack }[]) => { const v = sum(xs.map(x => row(x.p, n(x.l.units_per_carton)).cbm)); return v == null ? null : r3(v); };
  // a mixed pallet keeps the number typed on the order page (it is on the label and the packing list); whole pallets follow the highest
  let no = mixedNos.length ? mixedNos[mixedNos.length - 1] : 0;
  for (const pn of mixedNos) {
    const on = all.filter(x => x.p.kind === "package" && x.p.pallet_no === pn);
    const byLine = lines.filter(l => on.some(x => x.l === l));
    const goods = kg(on);
    rows.push({ marks: mark(`Pallet ${pn} of ${total}`), packages: 1, packing: "Pallet (mixed)", statistical: "",
      nature: [`Mixed pallet, ${pcs(on.map(x => x.p))} pcs`, ...byLine.map(l => { const ps = on.filter(x => x.l === l).map(x => x.p);
        return `· ${product(l)}: ${pcs(ps)} pcs, ${ps.map(part).join(" + ")}`; })].join("\n"),
      gross_kg: goods == null ? null : r2(goods + o.tareKg), cbm: m3(on) });
  }
  for (const x of whole) {
    const from = no + 1; no += x.p.units;
    const g = kg([x]);
    rows.push({ marks: mark(x.p.units === 1 ? `Pallet ${from} of ${total}` : `Pallets ${from}–${no} of ${total}`), packages: x.p.units, packing: x.p.name,
      nature: `${product(x.l)}: ${x.p.units * x.p.pieces} pcs`, statistical: "", gross_kg: g == null ? null : r2(g), cbm: m3([x]) });
  }
  for (const l of lines) {
    const loose = packs(l).filter(p => p.kind === "package" && p.pallet_no == null);
    for (const name of [...new Set(loose.map(p => p.name))]) {
      const ps = loose.filter(p => p.name === name), xs = ps.map(p => ({ l, p })), g = kg(xs);
      rows.push({ marks: pi, packages: ps.reduce((a, p) => a + p.units, 0), packing: name, nature: `${product(l)}: ${pcs(ps)} pcs, ${ps.map(part).join(" + ")}`,
        statistical: "", gross_kg: g == null ? null : r2(g), cbm: m3(xs) });
    }
  }
  for (const l of lines.filter(l => !packs(l).length)) {
    const c = calc(l);
    rows.push({ marks: pi, packages: c.cartons, packing: c.cartons != null ? "Carton" : "", nature: `${product(l)}: ${n(l.qty) ?? 0} pcs`, statistical: "", gross_kg: c.gross_kg, cbm: c.cbm });
  }
  return rows;
}

export function cmrTotals(rows: GoodsRow[]): { packages: number | null; gross_kg: number | null; cbm: number | null } {
  const t = (k: "packages" | "gross_kg" | "cbm") => sum(rows.map(r => n(r[k])));
  const g = t("gross_kg"), c = t("cbm");
  return { packages: t("packages"), gross_kg: g == null ? null : r2(g), cbm: c == null ? null : r3(c) };
}

// ---------------- typed carton data → the product's default ----------------
/** what a "Save as product default" would write on the product, or null when the line matches the product */
export function defaultsFromLine(l: Line, p: Record<string, any>): Record<string, number> | null {
  const patch: Record<string, number> = {};
  const put = (k: string, v: number | null) => { if (v != null && v !== n(p[k])) patch[k] = v; };
  put("units_per_carton", n(l.units_per_carton));
  put("carton_length_cm", n(l.length_cm)); put("carton_width_cm", n(l.width_cm)); put("carton_height_cm", n(l.height_cm));
  if (!packs(l).length) {
    const cartons = calc(l).cartons;
    if (cartons) {
      if (n(l.net_kg) != null) put("carton_net_kg", r2(n(l.net_kg)! / cartons));
      if (n(l.gross_kg) != null) put("carton_weight_kg", r2(n(l.gross_kg)! / cartons));
    }
  }
  return Object.keys(patch).length ? patch : null;
}

/** one grey line under a packing list row: what the numbers come from */
export function packingSummary(l: Line): string {
  const ps = packs(l); if (!ps.length) return "";
  const nos = [...new Set(ps.map(p => p.pallet_no).filter((x): x is number => x != null))].sort((a, b) => a - b);
  return ps.map(part).join(" + ") + (nos.length ? ` · pallet ${nos.join(", ")}` : "");
}

/** a new CMR: the draft's header as is, its lines turned into goods rows */
export function cmrFromDraft(draft: { header: any; lines: Line[] }, pi: string | null): { header: any; lines: GoodsRow[] } {
  return { header: draft.header, lines: cmrGoods(draft.lines, { pi, tareKg: Number(draft.header?.pallet_tare_kg ?? 20) }) };
}
