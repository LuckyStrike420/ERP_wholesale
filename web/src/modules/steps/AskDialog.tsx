/** The small dialog behind Skip, Revision, Move deadline and Assign. */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useRows } from "@/app/store";
import { selectClass } from "@/app/ui";
import { cn } from "@/lib/utils";
import { today } from "@/app/format";

export type Ask = { kind: "skip" | "revision" | "due" | "assign"; order: string; code?: string; current?: string | null };

const ASK_TEXT = {
  skip: { title: "Skip this step", ok: "Skip step", hint: "Why is it not needed?" },
  revision: { title: "Revision needed", ok: "Note revision", hint: "What did the customer ask to change? (optional)" },
  due: { title: "Move deadline", ok: "Move deadline", hint: "" },
  assign: { title: "Assign to", ok: "Assign", hint: "" },
};

export function AskDialog({ ask, onClose, onSubmit }: { ask: Ask; onClose: () => void; onSubmit: (v: string) => Promise<unknown> }) {
  const [v, setV] = useState(ask.current ?? ""); const [busy, setBusy] = useState(false);
  const profiles = useRows(ask.kind === "assign" ? "profiles" : null).rows;
  const t = ASK_TEXT[ask.kind];
  const ready = ask.kind === "skip" ? v.trim().length > 0 : true;
  return <Dialog open onOpenChange={o => !o && onClose()}>
    <DialogContent className="max-w-md">
      <DialogHeader><DialogTitle>{t.title}</DialogTitle></DialogHeader>
      {ask.kind === "skip" || ask.kind === "revision" ? <div className="space-y-1.5"><div className="text-sm text-gray-600">{t.hint}</div><Textarea autoFocus value={v} onChange={e => setV(e.target.value)} rows={3} /></div>
        : ask.kind === "due" ? <div className="space-y-1.5"><Input type="date" autoFocus value={v} min={today()} onChange={e => setV(e.target.value)} /><div className="text-xs text-gray-500">Leave empty to go back to the calculated deadline.</div></div>
        : <select className={cn(selectClass, "w-full")} value={v} onChange={e => setV(e.target.value)}>
            <option value="">Anyone (default)</option>{profiles.map(p => <option key={p.user_id} value={p.user_id}>{p.full_name}</option>)}</select>}
      <DialogFooter><Button variant="outline" onClick={onClose}>Back</Button>
        <Button disabled={!ready || busy} onClick={async () => { setBusy(true); try { await onSubmit(v.trim()); } finally { setBusy(false); } }}>{t.ok}</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}

