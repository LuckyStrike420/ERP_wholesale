/**
 * The CMR consignment note, in the layout of the official CMR / AVC 2002 form, on plain A4.
 * On screen: copy 1, every value can be changed. Printed: 4 copies, each on its own page:
 * 1 red (sender), 2 blue (consignee), 3 green and 4 black (carrier). An empty value prints as a dotted line.
 * The goods rows (boxes 6–12) are made once from the order's packing (cmrGoods) and are then the document's own text.
 */
import type { CSSProperties, ReactNode } from "react";
import { Plus, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { cmrTotals, n, type GoodsRow } from "./packing";


const COPIES = [
  { color: "#d7261e", for: ["expéditeur", "afzender", "Absender"] },
  { color: "#1f4fb4", for: ["destinataire", "geadresseerde", "Empfänger"] },
  { color: "#3f9a2b", for: ["transporteur", "vervoerder", "Frachtführer"] },
  { color: "#3a3a3a", for: ["transporteur", "vervoerder", "Frachtführer"] },
];
const C = "text-[color:var(--c)]", B = "border-[color:var(--c)]";
const input = "[field-sizing:content] w-full min-w-0 bg-transparent outline-none rounded-sm hover:bg-amber-50 focus:bg-amber-50 focus:ring-1 focus:ring-amber-300 print:hover:bg-transparent";
const fmt = (v: any, dp: number) => n(v) == null ? "" : Number(v).toLocaleString("en-US", { maximumFractionDigits: dp });

interface Props { d: { header: any; lines: GoodsRow[] }; h: (k: string) => any; setH: (k: string) => (v: any) => void; setL: (i: number, k: string, v: any) => void; addLine: () => void; removeLine: (i: number) => void }

export function CmrBody(p: Props) {
  return <div className="mx-auto w-[210mm] space-y-6 print:space-y-0">
    {COPIES.map((c, i) => <CmrPage key={i} no={i + 1} copy={c} edit={i === 0} {...p} />)}
  </div>;
}

/** one box: number, Dutch / English label, then its content */
function Box({ no, nl, en, heavy, className, style, children }: { no?: string; nl?: ReactNode; en?: ReactNode; heavy?: boolean; className?: string; style?: CSSProperties; children?: ReactNode }) {
  return <div style={style} className={cn("relative overflow-hidden px-[1.5mm] py-[1mm]", B, heavy ? "-m-px border-[1.8px]" : "border-b border-r", className)}>
    {(no || nl) && <div className={cn("grid grid-cols-[4.5mm_1fr] text-[6.3px] leading-[1.25]", C)}><span className="text-[11px] font-bold leading-none">{no}</span><span>{nl}{en && <><br />{en}</>}</span></div>}
    {children}
  </div>;
}

function CmrPage({ no, copy, edit, d, h, setH, setL, addLine, removeLine }: Props & { no: number; copy: typeof COPIES[number]; edit: boolean }) {
  /** a value: an input on copy 1, text on the other copies; empty prints as a dotted line */
  const V = (k: string, opts: { area?: boolean; className?: string; label: string; lines?: number } = { label: k }) => {
    const v = String(h(k) ?? ""), empty = v.trim() === "";
    const dots = empty && "print:border-b print:border-dotted print:border-gray-400";
    if (!edit) return <div className={cn("min-h-[4.4mm] whitespace-pre-line pl-[4.5mm]", empty && "border-b border-dotted border-gray-400", opts.className)}>{v}</div>;
    return opts.area
      ? <textarea aria-label={opts.label} value={v} rows={Math.max(opts.lines ?? 1, v.split("\n").length)} onChange={e => setH(k)(e.target.value)} className={cn(input, "ml-[4.5mm] block w-[calc(100%-4.5mm)] resize-none overflow-hidden", dots, opts.className)} />
      : <input aria-label={opts.label} value={v} onChange={e => setH(k)(e.target.value)} className={cn(input, "ml-[4.5mm] block w-[calc(100%-4.5mm)]", dots, opts.className)} />;
  };
  /** a goods cell */
  const G = (i: number, k: keyof GoodsRow, opts: { right?: boolean; num?: number; area?: boolean } = {}) => {
    const raw = d.lines[i]?.[k]; const v = opts.num != null ? fmt(raw, opts.num) : String(raw ?? "");
    const cls = cn(opts.right && "text-right tabular-nums", v === "" && (opts.num != null || k === "packages") && "border-b border-dotted border-gray-400");
    if (!edit) return <div className={cn("whitespace-pre-line", cls)}>{v}</div>;
    const set = (t: string) => setL(i, k, opts.num != null || k === "packages" ? (t.trim() === "" ? null : n(t.replace(",", ".")) ?? raw) : t);
    return opts.area ? <textarea aria-label={`${k} row ${i + 1}`} value={v} rows={Math.max(1, v.split("\n").length)} onChange={e => set(e.target.value)} className={cn(input, "block resize-none overflow-hidden", cls)} />
      : <input aria-label={`${k} row ${i + 1}`} value={v} onChange={e => set(e.target.value)} className={cn(input, cls)} />;
  };
  const tot = cmrTotals(d.lines);
  const carriage = h("carriage");
  const tick = (val: "paid" | "forward", nl: string, en: string) =>
    <button type="button" disabled={!edit} onClick={() => setH("carriage")(carriage === val ? null : val)} className={cn("mr-[6mm] inline-flex items-center gap-[1.5mm] text-left text-[7.5px] leading-[1.15]", C)}>
      <span className={cn("inline-flex h-[3mm] w-[3mm] items-center justify-center border text-[9px] font-bold text-gray-900", B)}>{carriage === val ? "✕" : ""}</span><span>{nl}<br />{en}</span></button>;
  const cols = "grid grid-cols-[27mm_15mm_23mm_1fr_17mm_18mm_16mm]";

  return <section style={{ "--c": copy.color } as CSSProperties}
    className={cn("cmr-page relative h-[297mm] w-[210mm] overflow-hidden bg-white pb-[6mm] pl-[15mm] pr-[8mm] pt-[7mm] font-[Arial,Helvetica,sans-serif] text-gray-900 shadow-sm ring-1 ring-gray-200 [print-color-adjust:exact] [-webkit-print-color-adjust:exact] print:shadow-none print:ring-0", !edit && "hidden print:block")}>
    <div className={cn("absolute bottom-[20mm] left-[5mm] rotate-180 text-[7px] leading-[1.3] [writing-mode:vertical-rl]", C)}>
      Boxes 1–15, 19, 21 and 22 are completed by the sender · Vakken 1–15, 19, 21 en 22 worden door de afzender ingevuld &nbsp;|&nbsp; Boxes with heavy lines are completed by the carrier · De dik omlijnde vakken worden door de vervoerder ingevuld</div>

    {/* header */}
    <div className={cn("grid h-[19mm] grid-cols-[11mm_42mm_1fr_auto] items-center border-b", B)}>
      <div className={cn("text-[44px] font-bold leading-none", C)}>{no}</div>
      <div className={cn("grid h-full grid-cols-[auto_auto] content-center gap-x-[4mm] border-r pr-[3mm] text-[8.5px] leading-[1.35]", B, C)}>
        <span>Exemplaire pour<br />Exemplaar voor<br />Exemplar für</span><b>{copy.for.map((x, i) => <span key={i}>{x}<br /></span>)}</b></div>
      <div className={cn("flex items-center gap-[3mm] whitespace-nowrap pl-[3mm] text-[8px] font-bold leading-[1.35]", C)}>
        <span>LETTRE DE VOITURE - DOCUMENT DE TRANSPORT<br />VRACHTBRIEF - VERVOERDOCUMENT<br />FRACHTBRIEF - TRANSPORTDOKUMENT</span>
        <span className="ml-auto flex gap-[1.5mm]">{["CMR", "AVC-2002"].map(x => <span key={x} className={cn("rounded-[50%] border-[1.4px] px-[7px] py-[2px] text-[12px]", B)}>{x}</span>)}</span></div>
      <div className={cn("ml-[3mm] grid h-[13mm] grid-cols-[auto_16mm] border-[1.8px]", B)}>
        <div className={cn("flex items-center gap-[3mm] border-r-[1.8px] px-[1.5mm] py-[1mm] text-[6.5px] leading-[1.3]", B, C)}><span>Code transporteur<br />Vervoerderscode<br />Code Frachtführer</span><span>No<br />Nr</span></div><div /></div>
    </div>

    {/* boxes 1–5 and 16–18 */}
    <div className={cn("grid grid-cols-2 grid-rows-[24mm_25mm_14mm_14mm_11mm] border-l text-[9.5px] leading-[1.35]", B)}>
      <Box no="1" nl="Afzender (naam, adres, land)" en="Sender (name, address, country)">{V("shipper", { area: true, label: "Sender", lines: 3, className: "font-semibold" })}</Box>
      <Box><div className={cn("text-[6.5px] leading-[1.3]", C)}>Indien de overeengekomen plaats van inontvangstneming en van aflevering van de zaken zijn gelegen in twee verschillende landen, is het CMR-Verdrag alsmede in aanvulling daarop de Algemene Vervoercondities 2002, laatste versie, van toepassing.<br />If the agreed places of taking over and delivery are in two different countries, the CMR Convention applies, supplemented by the AVC 2002, latest version.</div>
        <div className={cn("mt-[2mm] flex items-baseline justify-end gap-[3mm] text-[11px] font-bold", C)}>Nr.
          {edit ? <input aria-label="CMR number" value={h("cmr_number") ?? ""} placeholder="CMR number" onChange={e => setH("cmr_number")(e.target.value)} className={cn(input, "w-[45mm] text-right text-[24px] tracking-[0.06em] placeholder:text-[12px] placeholder:font-normal placeholder:tracking-normal placeholder:text-gray-300", C)} />
            : <span className="min-w-[30mm] text-[24px] tracking-[0.06em]">{h("cmr_number")}</span>}</div></Box>

      <Box no="2" nl="Geadresseerde (naam, adres, land)" en="Consignee (name, address, country)">{V("consignee", { area: true, label: "Consignee", lines: 3 })}</Box>
      <Box no="16" nl="Vervoerder (naam, adres, land)" en="Carrier (name, address, country)" heavy>{V("carrier", { area: true, label: "Carrier", lines: 2 })}
        <div className={cn("mt-[1mm] flex items-center gap-1 pl-[4.5mm] text-[6.3px]", C)}><span className="whitespace-nowrap">Kenteken trekker / oplegger · Registration truck / trailer:</span>
          <div className="flex-1 text-[9.5px] text-gray-900">{edit ? <input aria-label="Registration" value={h("vehicle_plate") ?? ""} onChange={e => setH("vehicle_plate")(e.target.value)} className={cn(input, !h("vehicle_plate") && "print:border-b print:border-dotted print:border-gray-400")} />
            : <div className={cn("min-h-[4mm]", !h("vehicle_plate") && "border-b border-dotted border-gray-400")}>{h("vehicle_plate")}</div>}</div></div></Box>

      <Box no="3" nl="Plaats bestemd voor de aflevering der goederen (plaats, land)" en="Place of delivery of the goods (place, country)">{V("place_of_delivery", { label: "Place of delivery" })}</Box>
      <Box no="17" nl="Opvolgende vervoerders (naam, adres, land)" en="Successive carriers (name, address, country)" heavy>{V("successive_carriers", { label: "Successive carriers" })}</Box>

      <Box no="4" nl="Plaats en datum van inontvangstneming der goederen (plaats, land, datum)" en="Place and date of taking over the goods (place, country, date)">
        <div className="grid grid-cols-[1fr_28mm] gap-2">{V("place_of_taking_over", { label: "Place of taking over" })}{V("taking_over_date", { label: "Date of taking over" })}</div></Box>
      <Box no="18" nl="Voorbehoud en opmerkingen van de vervoerder" en="Carrier's reservations and observations" heavy style={{ gridRow: "span 2" }}>{V("reservations", { area: true, label: "Carrier's reservations", lines: 3 })}</Box>

      <Box no="5" nl="Bijgevoegde documenten" en="Documents attached">{V("documents_attached", { label: "Documents attached" })}</Box>
    </div>

    {/* goods: boxes 6–12 */}
    <div className={cn(cols, "h-[10mm] border border-t-0", B)}>{[["6", "Merken en nummers", "Marks and numbers"], ["7", "Aantal colli", "Number of packages"], ["8", "Wijze van verpakking", "Method of packing"], ["9", "Aard der goederen", "Nature of the goods"],
      ["10", "Statistisch nummer", "Statistical number"], ["11", "Bruto gewicht, kg", "Gross weight, kg"], ["12", "Volume m³", "Volume m³"]].map(([k, nl, en], i) =>
      <div key={k} className={cn("px-[1.2mm] py-[0.8mm]", i < 6 && "border-r", B)}><div className={cn("grid grid-cols-[4mm_1fr] text-[6px] leading-[1.25]", C)}><span className="text-[10px] font-bold leading-none">{k}</span><span>{nl}<br />{en}</span></div></div>)}</div>
    <div className={cn("relative h-[58mm] border border-t-0 py-[1.5mm] text-[9.5px] leading-[1.4]", B)}>
      <div className="space-y-[1.2mm]">{d.lines.map((_, i) => <div key={i} className={cn(cols, "group [&>div]:px-[1.2mm]")}>
        <div>{G(i, "marks", { area: true })}</div><div>{G(i, "packages", { right: true })}</div><div>{G(i, "packing")}</div><div>{G(i, "nature", { area: true })}</div>
        <div>{G(i, "statistical")}</div><div>{G(i, "gross_kg", { right: true, num: 2 })}</div>
        <div className="relative">{G(i, "cbm", { right: true, num: 3 })}
          {edit && <button type="button" aria-label={`Remove goods row ${i + 1}`} onClick={() => removeLine(i)} className="absolute -right-[7mm] top-0 rounded p-0.5 text-gray-300 opacity-0 hover:text-rose-600 group-hover:opacity-100 focus:opacity-100 print:hidden"><X className="h-3.5 w-3.5" /></button>}</div>
      </div>)}</div>
      {edit && <button type="button" onClick={addLine} className="ml-[1.2mm] mt-1 inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline print:hidden"><Plus className="h-3 w-3" />Add goods row</button>}
      <div className={cn(cols, "absolute inset-x-0 bottom-[1.5mm] border-t border-dotted pt-[1mm] font-bold [&>div]:px-[1.2mm]", B)}>
        <div>Total</div><div className="text-right tabular-nums">{fmt(tot.packages, 0) || <span className="inline-block w-[10mm] border-b border-dotted border-gray-400" />}</div><div /><div /><div />
        <div className="text-right tabular-nums">{fmt(tot.gross_kg, 2) || <span className="inline-block w-[12mm] border-b border-dotted border-gray-400" />}</div>
        <div className="text-right tabular-nums">{fmt(tot.cbm, 3) || <span className="inline-block w-[10mm] border-b border-dotted border-gray-400" />}</div></div>
    </div>
    <div className={cn("grid h-[5mm] grid-cols-4 items-center border border-t-0 px-[1.5mm] text-[6.3px]", B, C)}><span>Klasse / Class</span><span>Cijfer / Number</span><span>Letter / Letter</span><span>(ADR)</span></div>

    {/* boxes 13–15, 19–21 */}
    <div className={cn("grid grid-cols-2 grid-rows-[19mm_15mm_15mm_11mm] border-l text-[9.5px] leading-[1.35]", B)}>
      <Box no="13" nl="Instructies van de afzender (douane- en andere formaliteiten)" en="Sender's instructions (customs and other formalities)" style={{ gridColumn: 1, gridRow: "1 / 3" }}>{V("sender_instructions", { area: true, label: "Sender's instructions", lines: 3 })}</Box>
      <Box no="19" nl="Speciale overeenkomsten" en="Special agreements" heavy style={{ gridColumn: 2, gridRow: 1 }}>{V("special_agreements", { area: true, label: "Special agreements", lines: 2 })}</Box>
      <Box no="20" nl="Te betalen door / To be paid by" heavy style={{ gridColumn: 2, gridRow: "2 / 4" }}>
        <table className={cn("mt-[0.6mm] w-full border-collapse text-[6px]", C)}><tbody>
          <tr>{["", "Afzender / Sender", "Valuta / Currency", "Geadresseerde / Consignee"].map((x, i) => <th key={i} className={cn("h-[2.9mm] border px-[1mm] text-left font-bold leading-[1.1]", B)}>{x}</th>)}</tr>
          {["Vrachtprijs / Carriage charges", "Kortingen / Deductions", "Saldo / Balance", "Toeslagen / Supplements", "Bijkomende kosten / Other charges", "Totaal / Total"].map(r =>
            <tr key={r}><td className={cn("h-[2.9mm] border px-[1mm] leading-[1.1]", B, r.startsWith("Totaal") && "font-bold")}>{r}</td>{[1, 2, 3].map(x => <td key={x} className={cn("border", B)} />)}</tr>)}
        </tbody></table></Box>
      <Box no="14" nl="Frankeringsvoorschriften" en="Instructions as to payment for carriage" style={{ gridColumn: 1, gridRow: 3 }}>
        <div className="mt-[1mm] pl-[4.5mm]">{tick("paid", "Franco", "Carriage paid")}{tick("forward", "Niet franco", "Carriage forward")}</div></Box>
      <Box no="21" nl="Opgemaakt te / Established in · op / on" style={{ gridColumn: 1, gridRow: 4 }}>
        <div className="grid grid-cols-[1fr_28mm] gap-2">{V("established_in", { label: "Established in" })}{V("established_on", { label: "Established on" })}</div></Box>
      <Box no="15" nl="Rembours" en="Cash on delivery" style={{ gridColumn: 2, gridRow: 4 }}>{V("cod", { label: "Cash on delivery" })}</Box>
    </div>

    {/* signatures 22–24 */}
    <div className={cn("grid h-[32mm] grid-cols-3 border-l", B)}>
      <Box no="22" />
      <Box no="23" heavy />
      <Box no="24" nl="Goederen ontvangen / Goods received">
        <div className={cn("mt-[2mm] pl-[4.5mm] text-[6.3px]", C)}>Plaats / Place <span className="inline-block w-[20mm] border-b border-dotted border-gray-400" /> op / on <span className="inline-block w-[14mm] border-b border-dotted border-gray-400" /></div></Box>
    </div>
    <div className={cn("grid grid-cols-3 pt-[1mm] text-[6.3px] leading-[1.25] [&>div]:px-[1.5mm]", C)}>
      <div>Handtekening en stempel van de afzender<br />Signature and stamp of the sender</div>
      <div>Handtekening en stempel van de vervoerder<br />Signature and stamp of the carrier</div>
      <div>Handtekening en stempel van de geadresseerde<br />Signature and stamp of the consignee</div>
    </div>
    <div className="absolute bottom-[3.5mm] left-[15mm] right-[8mm] flex justify-between text-[6.5px] text-gray-500"><span>{String(h("shipper") ?? "").split("\n").filter(Boolean).join(" · ")}</span><span>Copy {no} of 4</span></div>
  </section>;
}
