/**
 * The top of the order page: title and buttons, then one card with who / how (customer, flow, terms, POs), the key figures,
 * the next step of ours with a status picker, and one "What's missing" line (validation rules for the steps ahead,
 * missing cost prices, low margin, missing transport cost).
 * Reads: v_order_steps (same query as the step columns), sales_orders (the manual flow), v_order_rule_checks (this order),
 * doc_slots, automation_rules (margin threshold); order_flow() only for a draft (no steps yet).
 */
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { useApp, useRows } from "@/app/store";
import { Link } from "@/app/router";
import { customerPath, poPath } from "@/app/paths";
import { PageHeader, PaymentPill, StatusPill, selectClass } from "@/app/ui";
import { date, money, marginPct, pct, STATUS_LABEL, STATUS_ORDER, today } from "@/app/format";
import { cn } from "@/lib/utils";
import { reqText } from "@/modules/admin/ValidationRules";
import { FLOW_LABEL, FLOW_ORDER, TRACK_ORDER } from "@/modules/steps/data";
import { incotermText } from "./incoterms";

const dayDiff = (a: string, b: string) => Math.round((Date.parse(a.slice(0, 10)) - Date.parse(b.slice(0, 10))) / 86400000);
const short = (t: string) => { const s = t.replace(/^(a|an|the) /, ""); return s.charAt(0).toUpperCase() + s.slice(1); };

export function OrderHeader({ o, base, customer, term, delivery, pos, costs, children }: {
  o: any; base: string; customer: any; term: any; delivery: any; pos: any[]; costs: boolean;
  /** the header buttons */
  children: ReactNode;
}) {
  const { db, run, version } = useApp();
  const draft = o.status === "draft"; const locked = ["completed", "cancelled"].includes(o.status); const cur = o.currency;
  const steps = useRows(draft ? null : "v_order_steps", { eq: { sales_order_id: o.id }, order: [["track", "asc"], ["sort", "asc"]] }).rows;
  const own = useRows("sales_orders", { eq: { id: o.id } }).rows[0];
  const checks = useRows(locked ? null : "v_order_rule_checks", { eq: { sales_order_id: o.id } }).rows;
  const slots = useRows("doc_slots").rows;
  const marginRules = useRows(costs ? "automation_rules" : null, { eq: { trigger_type: "margin_below", active: true } }).rows;

  // the automatic flow: from the steps (flow = override or automatic), or asked for a draft, which has no steps
  const manual: string | null = own?.flow ?? null;
  const [asked, setAsked] = useState<string | null>(null);
  const needAsk = draft && !manual;
  useEffect(() => {
    if (!needAsk) return;
    let live = true;
    db.rpc<string>("order_flow", { p_order: o.id }).then(f => { if (live) setAsked(f ?? null); }).catch(() => undefined);
    return () => { live = false; };
  }, [db, o.id, needAsk, version]);
  const auto = manual ? null : steps[0]?.flow ?? asked;

  // our next step: open or late, earliest deadline first (no deadline last), then track and sort
  const next = useMemo(() => steps.filter(s => s.party === "us" && (s.state === "open" || s.state === "late"))
    .sort((a, b) => String(a.due_date ?? "9999").localeCompare(String(b.due_date ?? "9999"))
      || TRACK_ORDER.indexOf(a.track) - TRACK_ORDER.indexOf(b.track) || Number(a.sort) - Number(b.sort))[0], [steps]);

  // what's missing, in short
  const missing: ReactNode[] = [];
  if (o.status !== "cancelled") {
    const seen = new Set<string>();
    for (const r of [...checks].filter(r => !r.passed_already).sort((a, b) => a.status_rank - b.status_rank)) {
      const t = `${short(reqText(r.requirement, slots) ?? r.name)} (${STATUS_LABEL[r.status] ?? r.status})`;
      if (!seen.has(t)) { seen.add(t); missing.push(<span key={r.rule_id} title={r.name}>{t}</span>); }
    }
    const noCost = Number(o.cost_missing_lines);
    if (costs && noCost > 0) missing.push(`${noCost} line${noCost === 1 ? "" : "s"} without cost price`);
    const rules = marginRules.filter(r => !r.order_type || r.order_type === o.order_type).map(r => Number(r.margin_pct));
    const floor = rules.length ? Math.max(...rules) : null;
    if (costs && floor != null && noCost === 0 && o.margin_pct != null && Number(o.margin_pct) < floor) missing.push(`Low margin: ${pct(o.margin_pct, 1)}`);
    if (delivery?.transport_missing) missing.push(<Link key="transport" to={`/costs/new?order=${o.id}&kind=freight&back=${encodeURIComponent(base)}`} className="underline hover:text-amber-950">Transport cost missing</Link>);
  }

  const late = Number(o.overdue_amount) > 0; const open = Number(o.outstanding) > 0.01;
  // back to draft only while it is one; cancelled only shown when it is cancelled
  const statuses = [...STATUS_ORDER.filter(s => s !== "draft" || o.status === "draft"), ...(o.status === "cancelled" ? ["cancelled"] : [])];
  const nextDue = next ? next.state === "late"
    ? { text: next.due_date ? `${Math.max(1, dayDiff(today(), next.due_date))} day${Math.max(1, dayDiff(today(), next.due_date)) === 1 ? "" : "s"} late` : "late", cls: "text-red-600 font-semibold" }
    : { text: next.due_date ? `due ${date(next.due_date)}` : "no deadline yet", cls: "text-gray-500" } : null;

  const meta: ReactNode[] = [
    customer ? <Link key="c" to={customerPath(customer)} className="font-medium text-gray-900 hover:text-indigo-600">{o.customer_name}</Link> : <span key="c" className="font-medium text-gray-900">{o.customer_name}</span>,
    <label key="flow" className="inline-flex items-center gap-1.5"><span className="text-gray-500">Flow</span>
      <select aria-label="Flow" className={cn(selectClass, "h-7 py-0 text-xs")} disabled={locked} value={manual ?? ""}
        onChange={e => { const v = e.target.value || null; run(() => db.update("sales_orders", { id: o.id }, { flow: v }), v ? `Flow: ${FLOW_LABEL[v]}` : "Flow: automatic"); }}>
        <option value="">{auto ? `Automatic (${FLOW_LABEL[auto] ?? auto})` : "Automatic"}</option>
        {FLOW_ORDER.map(f => <option key={f} value={f}>{FLOW_LABEL[f]}</option>)}
      </select></label>,
    term ? term.name : <span key="term" className="text-gray-400">no payment term</span>,
    delivery ? incotermText(delivery.incoterm, delivery.delivery_place) : o.order_type,
    cur,
    ...(o.customer_po ? [`customer PO ${o.customer_po}`] : []),
    ...(pos.length ? [<span key="pos">PO {pos.map((p, i) => <Fragment key={p.id}>{i > 0 && ", "}<Link to={poPath(p)} className="text-indigo-600 hover:underline">{p.po_number}</Link></Fragment>)}</span>] : []),
  ];

  return <>
    <PageHeader back={{ to: "/orders", label: "Orders" }}
      title={<span className="flex flex-wrap items-center gap-3">{o.pi_number ? `PI ${o.pi_number}` : "Draft order"}<StatusPill status={o.status} /><PaymentPill status={o.payment_status} /></span>}>
      {children}
    </PageHeader>
    <section aria-label="Order summary" className="mb-6 overflow-hidden rounded-xl border border-gray-200/80 bg-white shadow-sm">
      <div className="flex flex-col gap-5 px-5 py-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-gray-600">
            {meta.map((m, i) => <Fragment key={i}>{i > 0 && <span className="text-gray-300">·</span>}{m}</Fragment>)}
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Figure label="Total" value={money(o.total_receivable, cur)}
              hint={[Number(o.vat_amount) ? `incl. VAT ${money(o.vat_amount, cur)}` : null, Number(o.adjustments) ? `incl. corrections ${money(o.adjustments, cur)}` : null].filter(Boolean).join(" · ") || `${o.line_count} line${o.line_count === 1 ? "" : "s"}`} />
            <Figure label="Received" value={money(o.paid, cur)} hint={Number(o.written_off) ? `written off ${money(o.written_off, cur)}` : o.last_payment_date ? `last on ${date(o.last_payment_date)}` : "nothing yet"} />
            <Figure label="Outstanding" value={money(o.outstanding, cur)} cls={late ? "text-red-600" : open ? "text-amber-600" : "text-green-600"}
              hint={late ? `${money(o.overdue_amount, cur)} overdue, ${o.days_late} days` : o.reminder_due ? "EXW reminder due" : open ? (o.balance_due_date || o.deposit_due_date ? `due ${date(Number(o.deposit_outstanding) > 0.01 && o.deposit_due_date ? o.deposit_due_date : o.balance_due_date)}` : "no due date set") : "fully paid"} />
            {costs && <Figure label="Margin" value={money(o.margin, cur)} cls={Number(o.cost_missing_lines) > 0 ? "text-amber-600" : undefined} hint={marginPct(o.margin_pct, o.cost_missing_lines)} />}
          </dl>
        </div>
        <div className="w-full shrink-0 rounded-lg bg-gray-50 px-4 py-3 lg:w-80">
          <div className="text-xs font-semibold uppercase tracking-wider text-gray-500">Next step</div>
          {draft ? <div className="mt-1 text-sm text-gray-700">Send the PI</div>
            : next ? <>
              <div className="mt-1 text-sm font-semibold text-gray-900">{next.label}</div>
              <div className="mt-0.5 text-xs"><span className={nextDue!.cls}>{nextDue!.text}</span><span className="text-gray-500"> · {next.assignee_name ?? "not assigned"}</span></div></>
            : <div className="mt-1 text-sm text-green-600">All our steps are done</div>}
          <label className="mt-3 flex items-center gap-2 text-xs text-gray-500">Status
            <select aria-label="Order status" className={cn(selectClass, "h-7 flex-1 py-0 text-xs")} value={o.status}
              onChange={e => { const s = e.target.value; run(() => db.update("sales_orders", { id: o.id }, { status: s }), `Status: ${STATUS_LABEL[s]}`); }}>
              {statuses.map(s => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
            </select></label>
        </div>
      </div>
      {missing.length > 0 && <div className="flex items-start gap-2 border-t border-amber-200 bg-amber-50 px-5 py-2.5 text-sm text-amber-900">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
        <div><span className="font-semibold">What's missing: </span>{missing.map((m, i) => <Fragment key={i}>{i > 0 && " · "}{m}</Fragment>)}</div>
      </div>}
    </section>
  </>;
}

function Figure({ label, value, hint, cls }: { label: string; value: ReactNode; hint?: ReactNode; cls?: string }) {
  return <div className="min-w-0">
    <dt className="text-xs text-gray-500">{label}</dt>
    <dd className={cn("text-lg font-semibold tabular-nums text-gray-900", cls)}>{value}</dd>
    {hint && <dd className="truncate text-xs text-gray-500">{hint}</dd>}
  </div>;
}
