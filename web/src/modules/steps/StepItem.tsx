/**
 * One step of an order: state icon, label, date text, assignee, party tag and a menu with the actions.
 * useStepActions() holds the actions (each runs through run() with a toast); render its `dialogs` once next to the list.
 */
import { useRef, useState } from "react";
import { AlertCircle, CheckCircle2, Circle, Clock, MinusCircle, MoreHorizontal, Paperclip } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Pill } from "@/app/ui";
import { cn } from "@/lib/utils";
import { date, today } from "@/app/format";
import { STATE_TONE } from "./data";

import { useStepActions, type StepActions } from "./actions";

const ICON: Record<string, typeof Circle> = { done: CheckCircle2, late: AlertCircle, open: Circle, waiting: Clock, skipped: MinusCircle, not_needed: MinusCircle };
const initials = (n?: string | null) => (n ?? "").split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join("");
const dayDiff = (a: string, b: string) => Math.round((Date.parse(a.slice(0, 10)) - Date.parse(b.slice(0, 10))) / 86400000);

function dateText(s: any, prev?: string): { text: string; cls: string } | null {
  switch (s.state) {
    case "done": return s.done_on ? { text: date(s.done_on), cls: "text-gray-500" } : null;
    case "open": return s.due_date ? { text: `due ${date(s.due_date).replace(/ \d{4}$/, "")}`, cls: "text-gray-500" } : null;
    case "late": { const n = s.due_date ? Math.max(1, dayDiff(today(), s.due_date)) : 0; return { text: n ? `${n} day${n === 1 ? "" : "s"} late` : "late", cls: "text-red-600" }; }
    case "waiting": return { text: prev ? `waiting for ${prev}` : "waiting", cls: "text-gray-500" };
    case "not_needed": return { text: "not needed", cls: "text-gray-500" };
    default: return null;
  }
}

/** s = a v_order_steps row; prev = label of the step before it (for "waiting for ..."); actions = share one useStepActions() per list */
export function StepItem({ s, compact, onUpload, files, onOpen, prev, actions }: {
  s: any; compact?: boolean; prev?: string; actions?: StepActions;
  /** document steps: add a file to the slot */
  onUpload?: (files: FileList) => void; files?: { file_name: string }[]; onOpen?: (file: any) => void;
}) {
  const own = useStepActions(); const act = actions ?? own;
  const [menu, setMenu] = useState(false); const input = useRef<HTMLInputElement>(null);
  const look = STATE_TONE[s.state] ?? STATE_TONE.open!; const Icon = ICON[s.state] ?? Circle;
  const d = dateText(s, prev); const closed = s.state === "skipped" || s.state === "not_needed";
  const party = s.party === "customer" ? "Customer" : s.party === "factory" ? "Factory" : null;
  const items: [string, () => void][] = [];
  if (s.proof === "check" && !["done", "skipped", "not_needed"].includes(s.state)) items.push(["Mark done", () => act.done(s.sales_order_id, s.code)]);
  if (!closed && s.state !== "done") items.push(["Skip…", () => act.skip(s.sales_order_id, s.code)]);
  // not_needed follows the evidence (e.g. a 0% deposit): there is nothing recorded to reopen
  if (s.state === "skipped" || (s.state === "done" && s.proof === "check")) items.push(["Reopen", () => act.reopen(s.sales_order_id, s.code)]);
  items.push(["Assign to…", () => act.assign(s.sales_order_id, s.code)], ["Move deadline…", () => act.due(s.sales_order_id, s.code)]);
  if (s.code === "customer_approval") items.push(["Revision needed", () => act.revision(s.sales_order_id)]);
  return <div className={cn("flex items-center gap-2", compact ? "py-1" : "py-1.5")}>
    <Icon className={cn("h-4 w-4 shrink-0", look.text)} aria-label={look.label} />
    <div className="min-w-0 flex-1">
      <span title={s.skipped_reason ?? undefined} className={cn("text-sm", look.strike ? "text-gray-400 line-through" : "text-gray-900")}>{s.label}</span>
      {s.revisions > 0 && <span className="ml-1.5 text-xs text-amber-600">{s.revisions} revision{s.revisions === 1 ? "" : "s"}</span>}
      {(files?.length ?? 0) > 0 && onOpen && <span className="ml-1.5 text-xs">{files!.map((f: any, i) => <button key={i} type="button" onClick={() => onOpen(f)} className="mr-1 text-indigo-600 hover:underline">{f.file_name}</button>)}</span>}
      {d && !compact && <span className={cn("ml-2 text-xs", d.cls)}>{d.text}</span>}
      {d && compact && <div className={cn("text-xs", d.cls)}>{d.text}</div>}
    </div>
    {party && <Pill tone="grey">{party}</Pill>}
    {s.assignee && initials(s.assignee_name) && <span title={s.assignee_name} className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-gray-100 text-[10px] font-semibold text-gray-600">{initials(s.assignee_name)}</span>}
    {onUpload && s.proof === "document" && <>
      <input ref={input} type="file" multiple className="hidden" onChange={e => { if (e.target.files?.length) onUpload(e.target.files); e.target.value = ""; }} />
      <Button size="icon" variant="ghost" className="h-7 w-7 text-gray-400 hover:text-gray-900" aria-label="Add file" onClick={() => input.current?.click()}><Paperclip className="h-3.5 w-3.5" /></Button></>}
    <div className="relative">
      <Button size="icon" variant="ghost" className="h-7 w-7 text-gray-400 hover:text-gray-900" aria-label={`Actions for ${s.label}`} onClick={() => setMenu(m => !m)}><MoreHorizontal className="h-4 w-4" /></Button>
      {menu && <>
        <div className="fixed inset-0 z-40" onClick={() => setMenu(false)} />
        <ul role="menu" className="absolute right-0 z-50 mt-1 min-w-44 rounded-md border border-gray-200 bg-white py-1 text-sm shadow-lg">
          {items.map(([label, fn]) => <li key={label}><button type="button" role="menuitem" className="block w-full px-3 py-1.5 text-left text-gray-700 hover:bg-gray-50" onClick={() => { setMenu(false); fn(); }}>{label}</button></li>)}
        </ul></>}
    </div>
    {!actions && own.dialogs}
  </div>;
}
