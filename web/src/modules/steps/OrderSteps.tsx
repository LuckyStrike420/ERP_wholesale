/**
 * The order's steps, one white card per track of its flow (Money · Artwork or Assembly · Logistics), side by side.
 * A document step shows its files as chips (click opens) and takes files dropped on it: they go into the step's slot,
 * on the order, its shipment or its PO (slotTarget), and the step turns done when the page reloads its rows.
 * Draft orders have no steps yet.
 */
import { useMemo, useRef } from "react";
import { Upload } from "lucide-react";
import { useRows } from "@/app/store";
import { cn } from "@/lib/utils";
import { DropBox, slotTarget, useFiles } from "@/modules/documents/Documents";
import { StepItem } from "./StepItem";
import { useStepActions } from "./actions";
import { TRACK_LABEL, trackProgress } from "./data";

const FINISHED = ["done", "skipped", "not_needed"];

export function OrderSteps({ o, shipment, lines }: { o: any; shipment: any; lines: any[] }) {
  const draft = o.status === "draft";
  // the same query (and options) as the order header, so it loads once
  const { rows: steps, loading } = useRows(draft ? null : "v_order_steps", { eq: { sales_order_id: o.id }, order: [["track", "asc"], ["sort", "asc"]] });
  const actions = useStepActions();
  const { upload, open, busy } = useFiles();
  const slots = useRows(draft ? null : "doc_slots").rows;
  // the files of the order, its shipment and its POs: the same queries as the Documents tab
  const onOrder = useRows(draft ? null : "attachments", { eq: { entity_table: "sales_orders", entity_id: o.id }, order: [["created_at", "desc"]] }).rows;
  const onShip = useRows(!draft && shipment ? "attachments" : null, { eq: { entity_table: "shipments", entity_id: shipment?.id } }).rows;
  const poIds = [...new Set(lines.map(l => l.purchase_order_id).filter(Boolean))] as string[];
  const onPos = useRows(!draft && poIds.length ? "attachments" : null, { eq: { entity_table: "purchase_orders" } }).rows.filter(a => poIds.includes(a.entity_id));
  const files = [...onOrder, ...onShip, ...onPos];

  const tracks = useMemo(() => trackProgress(steps).map(t => ({ ...t,
    steps: steps.filter(s => s.track === t.track).sort((a, b) => Number(a.sort) - Number(b.sort)) })), [steps]);

  if (draft) return <p className="rounded-xl border border-gray-200/80 bg-white px-5 py-4 text-sm text-gray-500 shadow-sm">Steps start once the PI is sent.</p>;
  if (!steps.length) return loading ? null : <p className="rounded-xl border border-gray-200/80 bg-white px-5 py-4 text-sm text-gray-500 shadow-sm">This order has no steps.</p>;

  const artwork = new Set(slots.filter(s => s.category === "artwork").map(s => s.code));
  const filesOf = (s: any) => s.proof !== "document" ? [] : s.proof_ref === "artwork" ? files.filter(f => artwork.has(f.slot)) : files.filter(f => f.slot && f.slot === s.slot);
  const drop = (s: any, list: FileList | null) => {
    const row = slots.find(x => x.code === s.slot);
    return upload(list, { ...slotTarget(s.slot, row?.stored_on ?? "order", o, shipment, lines), slot: s.slot, label: row?.label ?? s.label });
  };

  return <>
    <div className={cn("grid gap-4", tracks.length >= 3 ? "lg:grid-cols-3" : tracks.length === 2 ? "lg:grid-cols-2" : "")}>
      {tracks.map(t =>
        <section key={t.track} aria-label={TRACK_LABEL[t.track] ?? t.track} className="overflow-hidden rounded-xl border border-gray-200/80 bg-white shadow-sm">
          <header className="flex items-center justify-between border-b border-gray-100 px-4 py-2.5">
            <h2 className="text-xs font-bold uppercase tracking-wider text-gray-600">{TRACK_LABEL[t.track] ?? t.track}</h2>
            <span className={cn("text-xs tabular-nums", t.done === t.total ? "font-semibold text-green-600" : "text-gray-500")}>{t.done}/{t.total}</span>
          </header>
          <ul className="divide-y divide-gray-100 px-4">
            {t.steps.map((s, i) => {
              const prev = i > 0 ? t.steps[i - 1]?.label : undefined;
              if (s.proof !== "document" || !s.slot) return <li key={s.code}><StepItem s={s} prev={prev} actions={actions} /></li>;
              const mine = filesOf(s);
              return <li key={s.code}><DropBox onFiles={f => drop(s, f)} className="-mx-1 rounded-md px-1 pb-1.5">
                <StepItem s={s} prev={prev} actions={actions} />
                {(mine.length > 0 || !FINISHED.includes(s.state)) && <div className="ml-6 flex flex-wrap items-center gap-1">
                  {mine.map(f => <button key={f.id} type="button" onClick={() => open(f)} title={`Open ${f.file_name}`}
                    className="max-w-full truncate rounded border border-gray-200 bg-gray-50 px-1.5 py-0.5 text-[11px] text-gray-700 hover:border-indigo-300 hover:text-indigo-700">{f.file_name}</button>)}
                  {!FINISHED.includes(s.state) && <DropHint busy={busy} name={s.label} onFiles={f => drop(s, f)} />}
                </div>}
              </DropBox></li>;
            })}
          </ul>
        </section>)}
    </div>
    {actions.dialogs}
  </>;
}

/** the dashed "drop a file here" zone; a click opens the file chooser */
function DropHint({ busy, name, onFiles }: { busy: boolean; name: string; onFiles: (f: FileList | null) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <input ref={input} type="file" multiple className="hidden" aria-label={`Choose files for ${name}`} onChange={e => { onFiles(e.target.files); e.target.value = ""; }} />
    <button type="button" disabled={busy} onClick={() => input.current?.click()}
      className="inline-flex items-center gap-1 rounded border border-dashed border-gray-400 px-1.5 py-0.5 text-[11px] text-gray-500 hover:border-indigo-400 hover:text-indigo-700 disabled:opacity-60">
      <Upload className="h-3 w-3" />{busy ? "Uploading…" : "Drop file here"}</button>
  </>;
}
