/**
 * Today: the start screen. Four figures, then the orders where something of ours is late or due within 3 days,
 * what we wait for from customers and factories, and the loose tasks. Four queries: v_order_steps, v_orders, v_tasks,
 * v_attention_counts (one row, for the "Signals (N)" link to /overview; hidden at 0) (the step dialogs fetch profiles
 * only when "Assign to…" is opened).
 * The filter (?who=mine|colleague|all) applies to Late, Due today, the order cards and "Waiting on others".
 */
import { useMemo } from "react";
import { Check, Plus } from "lucide-react";
import { Link, useNav, useQuery } from "@/app/router";
import { useApp, useRows } from "@/app/store";
import { LinkButton, PageHeader, Pill, Section, Stat } from "@/app/ui";
import { orderPath } from "@/app/paths";
import { date, money } from "@/app/format";
import { cn } from "@/lib/utils";
import { newTaskPath, TaskItems } from "@/modules/tasks/Tasks";
import { StepItem } from "./StepItem";
import { useStepActions } from "./actions";
import { TRACK_LABEL, trackProgress } from "./data";

type Who = "mine" | "colleague" | "all";
const WHO: [Who, string][] = [["mine", "Mine"], ["colleague", "Colleague"], ["all", "All"]];
/** local yyyy-mm-dd, n days from today (built from local date parts, not toISOString) */
const dayKey = (add = 0) => { const d = new Date(); d.setDate(d.getDate() + add); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const dayDiff = (a: string, b: string) => Math.round((Date.parse(a.slice(0, 10)) - Date.parse(b.slice(0, 10))) / 86400000);
const byDue = (a: any, b: any) => String(a.due_date ?? "9999").localeCompare(String(b.due_date ?? "9999"));
const isOpen = (s: any) => s.state === "open" || s.state === "late";

export default function Today() {
  const q = useQuery(); const nav = useNav(); const me = useApp().session?.id;
  const who: Who = q.get("who") === "colleague" ? "colleague" : q.get("who") === "all" ? "all" : "mine";
  const steps = useRows("v_order_steps", { eq: { order_open: true } }).rows;
  const orders = useRows("v_orders", { eq: { is_open: true } }).rows;
  const tasks = useRows("v_tasks", { eq: { status: "open" } }).rows;
  const counts = useRows("v_attention_counts").rows[0];
  const signals = Number(counts?.actionable ?? 0) + Number(counts?.info_count ?? 0);
  const actions = useStepActions();

  const t0 = dayKey(), t3 = dayKey(3), t7 = dayKey(7);
  const mine = (s: any) => who === "all" ? true : who === "mine" ? s.assignee == null || s.assignee === me : s.assignee != null && s.assignee !== me;

  const { late, dueToday, cards, waiting, toFactory } = useMemo(() => {
    const us = steps.filter(s => s.party === "us" && mine(s));
    const late = us.filter(s => s.state === "late");
    const dueToday = us.filter(s => s.state === "open" && s.due_date?.slice(0, 10) === t0);
    const hot = us.filter(s => s.state === "late" || (s.state === "open" && s.due_date && s.due_date.slice(0, 10) <= t3));
    const byOrder = new Map<string, any[]>();
    for (const s of steps) { const l = byOrder.get(s.sales_order_id); if (l) l.push(s); else byOrder.set(s.sales_order_id, [s]); }
    const cards = [...new Set(hot.map(s => s.sales_order_id))].map(id => {
      const all = byOrder.get(id)!; const mineHot = hot.filter(s => s.sales_order_id === id).sort(byDue);
      return { id, head: all[0], all, next: mineHot[0], late: mineHot.some(s => s.state === "late"), due: mineHot[0]!.due_date as string | null };
    }).sort((a, b) => Number(b.late) - Number(a.late) || String(a.due ?? "9999").localeCompare(String(b.due ?? "9999")));
    const waiting = steps.filter(s => (s.party === "customer" || s.party === "factory") && isOpen(s) && mine(s)
      && (s.state === "late" || (s.due_date && s.due_date.slice(0, 10) <= t7))).sort((a, b) => Number(b.state === "late") - Number(a.state === "late") || byDue(a, b));
    const toFactory = steps.filter(s => (s.code === "factory_deposit" || s.code === "factory_balance") && isOpen(s)).length;
    return { late, dueToday, cards, waiting, toFactory };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [steps, who, me, t0, t3, t7]);

  const receive = useMemo(() => {
    const m = new Map<string, number>();
    for (const o of orders) { const v = Number(o.outstanding ?? 0); if (o.currency && v) m.set(o.currency, (m.get(o.currency) ?? 0) + v); }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [orders]);

  const setWho = (w: Who) => { const n = new URLSearchParams(q); if (w === "mine") n.delete("who"); else n.set("who", w); const s = n.toString(); nav(s ? `/?${s}` : "/", { replace: true }); };
  const now = new Date();
  const sub = now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });

  const badge = (c: { late: boolean; due: string | null }) => {
    if (c.late) { const n = c.due ? Math.max(1, dayDiff(t0, c.due)) : 0; return <Pill tone="red">{n ? `${n} day${n === 1 ? "" : "s"} late` : "Late"}</Pill>; }
    const n = c.due ? dayDiff(c.due, t0) : 0;
    return <Pill tone="amber">{n <= 0 ? "Today" : `In ${n} day${n === 1 ? "" : "s"}`}</Pill>;
  };

  return <>
    <PageHeader title="Today" sub={sub}>
      {signals > 0 && <Link to="/overview" className="text-sm text-gray-600 hover:text-gray-900 hover:underline">Signals ({signals})</Link>}
      <div role="group" aria-label="Show" className="inline-flex overflow-hidden rounded-md border border-gray-300 text-sm">
        {WHO.map(([w, label]) => <button key={w} type="button" aria-pressed={who === w} onClick={() => setWho(w)}
          className={cn("px-3 py-1.5 transition-colors", who === w ? "bg-[#0f2742] font-medium text-white" : "bg-white text-gray-600 hover:bg-gray-50")}>{label}</button>)}
      </div>
      <LinkButton to="/orders/new"><Plus />New order</LinkButton>
    </PageHeader>

    <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <Stat label="Late" value={late.length} tone={late.length ? "bad" : undefined} />
      <Stat label="Due today" value={dueToday.length} tone={dueToday.length ? "warn" : undefined} />
      <Stat label="To receive" value={receive.length ? <div className="space-y-0.5 text-xl">{receive.map(([c, v]) => <div key={c}>{money(v, c, 0)}</div>)}</div> : money(0, "USD", 0)} to="/payments" />
      <Stat label="To pass on to factory" value={toFactory} hint="deposit or balance steps" />
    </div>

    <div className="grid items-start gap-6 lg:grid-cols-3">
      <div className="space-y-3 lg:col-span-2">
        <h2 className="text-sm font-semibold text-gray-900">Needs doing</h2>
        {cards.length === 0 && <p className="rounded-xl border border-gray-200/80 bg-white px-5 py-8 text-center text-sm text-gray-500 shadow-sm">Nothing late or due in the next 3 days.</p>}
        {cards.map(c => {
          const prog = trackProgress(c.all), lateTracks = new Set(c.all.filter(s => s.state === "late").map(s => s.track));
          return <div key={c.id} className="rounded-xl border border-gray-200/80 bg-white px-5 py-4 shadow-sm">
            <div className="flex items-center justify-between gap-3">
              <Link to={orderPath({ pi_number: c.head.pi_number, id: c.id })} className="min-w-0 truncate text-sm font-semibold text-gray-900 hover:underline">
                PI {c.head.pi_number ?? "–"} <span className="font-normal text-gray-500">· {c.head.customer_name}</span></Link>
              {badge(c)}
            </div>
            <div className="mt-3 flex gap-4">
              {prog.map(p => <div key={p.track} className="flex-1">
                <div className="text-xs text-gray-500">{TRACK_LABEL[p.track] ?? p.track} {p.done}/{p.total}</div>
                <div className={cn("mt-1 h-1.5 rounded-full bg-gray-200", lateTracks.has(p.track) && "ring-1 ring-[#dc2626]")} title={lateTracks.has(p.track) ? "Has a late step" : undefined}>
                  <div className="h-1.5 rounded-full bg-[#16a34a]" style={{ width: `${p.total ? Math.round(100 * p.done / p.total) : 0}%` }} />
                </div>
              </div>)}
            </div>
            <div className="mt-2 flex items-center gap-2 border-t border-gray-100 pt-1">
              <span className="text-gray-400">→</span>
              <div className="min-w-0 flex-1"><StepItem s={c.next} actions={actions} /></div>
              {c.next.proof === "check" && <button type="button" onClick={() => actions.done(c.id, c.next.code)}
                className="inline-flex items-center gap-1 rounded-md border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"><Check className="h-3.5 w-3.5" />Done</button>}
            </div>
          </div>;
        })}
      </div>

      <div className="space-y-6">
        <Section title="Waiting on others">
          {waiting.length === 0 ? <p className="px-5 py-6 text-center text-sm text-gray-500">Nothing to chase this week</p>
            : <ul className="divide-y divide-gray-100">{waiting.map(s => <li key={`${s.sales_order_id}-${s.code}`}>
              <Link to={orderPath({ pi_number: s.pi_number, id: s.sales_order_id })} className="block px-5 py-2.5 hover:bg-gray-50">
                <div className="text-sm text-gray-900"><span className="text-gray-500">{s.party === "factory" ? "Factory" : "Customer"} · </span><span className="font-medium">{s.label}</span></div>
                <div className="mt-0.5 text-xs text-gray-500">{s.pi_number} {s.customer_name}</div>
                {s.state === "late" ? <div className="text-xs font-medium text-red-600">chase{s.due_date ? ` · was due ${date(s.due_date).replace(/ \d{4}$/, "")}` : ""}</div>
                  : <div className="text-xs text-gray-500">due {date(s.due_date).replace(/ \d{4}$/, "")}</div>}
              </Link></li>)}</ul>}
        </Section>
        <Section title="Loose tasks" action={<LinkButton size="sm" variant="outline" to={newTaskPath({ back: "/" })}><Plus />Task</LinkButton>}>
          <TaskItems rows={tasks} />
        </Section>
      </div>
    </div>
    {actions.dialogs}
  </>;
}
