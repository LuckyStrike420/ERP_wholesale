/**
 * Admin → Steps (/admin/steps): the step templates per flow. Label, days, default person and on/off can be edited
 * in the table (admins only); track, party and how a step completes are fixed.
 */
import { useApp, useRows } from "@/app/store";
import { DataTable, Pill, Section } from "@/app/ui";
import { AdminHead } from "../admin/Admin";
import { FLOW_LABEL, FLOW_ORDER, TRACK_LABEL, TRACK_ORDER, stepHow } from "./data";

const PARTY: Record<string, string> = { us: "Us", customer: "Customer", factory: "Factory" };

export function AdminSteps() {
  const { db, session, run } = useApp(); const admin = session?.role === "admin";
  const templates = useRows("step_templates", { order: [["sort", "asc"]] }).rows;
  const profiles = useRows("profiles").rows; const slots = useRows("doc_slots").rows;
  const save = (t: any, patch: Record<string, unknown>) => run(() => db.update("step_templates", { flow: t.flow, code: t.code }, patch), "Saved");
  const edit = admin ? undefined : () => false;
  const cols = [
    { key: "track", header: "Track", render: (t: any) => TRACK_LABEL[t.track] ?? t.track, value: (t: any) => TRACK_ORDER.indexOf(t.track) },
    { key: "label", header: "Step", wrap: true, edit: { kind: "text" as const, can: edit, save: (t: any, v: any) => save(t, { label: String(v).trim() }) }, render: (t: any) => <span className="font-medium text-gray-900">{t.label}</span> },
    { key: "party", header: "Who", render: (t: any) => PARTY[t.party] ?? t.party },
    { key: "how", header: "Completes by", wrap: true, render: (t: any) => <span className="text-gray-600">{stepHow(t, slots)}</span> },
    { key: "days", header: "Days", align: "right" as const, edit: { kind: "number" as const, can: edit, save: (t: any, v: any) => save(t, { days: v === "" || v == null ? 0 : Number(v) }) },
      render: (t: any) => t.anchor ? `${t.days > 0 ? "+" : ""}${t.days} ${t.working_days ? "wd" : "cd"}` : "–" },
    { key: "assignee", header: "Default person",
      edit: { kind: "select" as const, can: edit, options: [{ value: "", label: "Anyone" }, ...profiles.map(p => ({ value: p.user_id, label: p.full_name }))], get: (t: any) => t.assignee ?? "", save: (t: any, v: any) => save(t, { assignee: v || null }) },
      render: (t: any) => t.assignee ? profiles.find(p => p.user_id === t.assignee)?.full_name ?? "–" : <span className="text-gray-400">Anyone</span> },
    { key: "active", header: "On", render: (t: any) => <input type="checkbox" aria-label={`${t.label} is on`} className="h-4 w-4 rounded border-gray-300 accent-indigo-600" checked={!!t.active} disabled={!admin} onChange={e => save(t, { active: e.target.checked })} /> },
  ];
  return <><AdminHead />
    {!admin && <p className="mb-3 text-sm text-gray-500"><Pill>Read only</Pill> Only admins can change the steps.</p>}
    <div className="space-y-5">
      {FLOW_ORDER.map(flow => {
        const rows = templates.filter(t => t.flow === flow).map(t => ({ ...t, id: `${t.flow}:${t.code}` }))
          .sort((a, b) => TRACK_ORDER.indexOf(a.track) - TRACK_ORDER.indexOf(b.track) || a.sort - b.sort);
        return <Section key={flow} title={FLOW_LABEL[flow]} sub={`Steps of ${FLOW_LABEL[flow]} orders. Double-click a cell to change it.`}>
          <DataTable rows={rows} cols={cols} dense empty="No steps" />
        </Section>;
      })}
    </div></>;
}
