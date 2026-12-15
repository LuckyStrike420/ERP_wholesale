/**
 * Payments module.
 *   /payments            per open order: customer left, factory right, the next money step (block 3)
 *   /payments/suppliers  the same page (old links)
 *   /payments/ledger     every payment in and out
 *   /payments/:id/void   void a payment (keeps it in the history)
 * Reads v_orders (all, filtered here), v_money_pos, v_money_totals and v_order_steps (money track); four light queries.
 */
import { useMemo } from "react";
import { Receipt, Search } from "lucide-react";
import { useApp, useRows } from "@/app/store";
import { Link, useNav, useParams, useQuery } from "@/app/router";
import { byShort, orderPath, poPath } from "@/app/paths";
import { DataTable, FormPage, Loading, NotFound, Notice, PageHeader, Pill, Section, StatusPill, TabLinks, selectClass } from "@/app/ui";
import { date, dateShort, days, money } from "@/app/format";
import { cn } from "@/lib/utils";

const TOL = 0.01;
const today = () => new Date().toISOString().slice(0, 10);

function PaymentTabs() {
  return <TabLinks tabs={[{ to: "/payments", label: "By order" }, { to: "/payments/ledger", label: "Ledger" }]} />;
}

/** amounts per currency, one per line: euro and dollar are never added together */
const PerCurrency = ({ rows, k, empty = "–" }: { rows: any[]; k: string; empty?: string }) => {
  const shown = rows.filter(r => Number(r[k]) > 0);
  return shown.length ? <div className="space-y-0.5">{shown.map(r => <div key={r.currency}>{money(r[k], r.currency, 0)}</div>)}</div> : <span className="text-gray-400">{empty}</span>;
};

type Part = "paid" | "open" | "late" | "none" | "to_pass_on" | "after_customer";
const PART: Record<Part, { tone: string; label: string }> = {
  paid: { tone: "green", label: "paid" }, open: { tone: "grey", label: "open" }, late: { tone: "red", label: "late" },
  none: { tone: "", label: "none" }, to_pass_on: { tone: "amber", label: "to pass on" }, after_customer: { tone: "grey", label: "after customer" },
};
const PartPill = ({ s, extra }: { s: Part; extra?: string }) => s === "none" ? <span className="text-xs text-gray-400">none</span>
  : <Pill tone={PART[s].tone}>{PART[s].label}{extra ? ` · ${extra}` : ""}</Pill>;

/** the customer side of one order, from v_orders */
function customerParts(o: any) {
  const t = today(), dep = Number(o.deposit_due), depOut = Number(o.deposit_outstanding), out = Number(o.outstanding);
  const balOut = out - depOut, bal = Number(o.total_receivable) - dep;
  const deposit: Part = dep <= TOL ? "none" : depOut <= TOL ? "paid" : o.deposit_due_date && o.deposit_due_date < t ? "late" : "open";
  const balance: Part = bal <= TOL ? "none" : out <= TOL ? "paid" : o.balance_due_date && o.balance_due_date < t ? "late" : "open";
  return { dep, depOut, bal, balOut, deposit, balance };
}

const FILTERS = [["open", "Open money"], ["overdue", "Overdue"], ["pass", "To pass on"], ["waiting", "Waiting for customer"], ["all", "All"]] as const;
const STATE_DONE = new Set(["done", "skipped"]);

export function ByOrder() {
  const nav = useNav(); const q = useQuery();
  // old links (notifications, dashboard) still say ?bucket=overdue
  const f = q.get("f") ?? (q.get("bucket") === "overdue" ? "overdue" : "open"); const term = (q.get("q") ?? "").trim().toLowerCase();
  const set = (k: string, v: string) => { const n = new URLSearchParams(q); if (v && !(k === "f" && v === "open")) n.set(k, v); else n.delete(k); nav(`/payments${n.toString() ? "?" + n : ""}`, { replace: true }); };
  const orders = useRows("v_orders");
  const pos = useRows("v_money_pos").rows;
  const totals = useRows("v_money_totals").rows;
  const steps = useRows("v_order_steps", { eq: { order_open: true, track: "money" }, order: [["sort", "asc"]] }).rows;

  const rows = useMemo(() => {
    const byOrder = new Map<string, any[]>();
    for (const p of pos) if (p.sales_order_id) byOrder.set(p.sales_order_id, [...(byOrder.get(p.sales_order_id) ?? []), p]);
    // open orders, plus completed ones the customer still owes (voided payment) or whose factory is not paid yet
    return orders.rows.filter(o => o.status !== "draft" && o.status !== "cancelled"
      && (o.is_open || Number(o.outstanding) > TOL || (byOrder.get(o.id) ?? []).some(p => Number(p.outstanding) > TOL))).map(o => {
      const c = customerParts(o), ps = byOrder.get(o.id) ?? [];
      const next = steps.find(s => s.sales_order_id === o.id && !STATE_DONE.has(s.state));
      const overdue = Number(o.overdue_amount) > TOL || ps.some(p => p.deposit_state === "late" || p.balance_state === "late");
      const pass = ps.some(p => Number(p.to_pass_on) > TOL);
      const openMoney = Number(o.outstanding) > TOL || ps.some(p => Number(p.outstanding) > TOL);
      return { o, c, ps, next, overdue, pass, openMoney };
    });
  }, [orders.rows, pos, steps]);

  const match = (r: any) => !term || [r.o.pi_number, r.o.customer_name, ...r.ps.flatMap((p: any) => [p.po_number, p.supplier_name])].some(x => String(x ?? "").toLowerCase().includes(term));
  const inFilter = (r: any, k: string) => k === "all" ? true : k === "open" ? r.openMoney : k === "overdue" ? r.overdue : k === "pass" ? r.pass
    : Number(r.o.outstanding) > TOL && !r.overdue;
  const shown = rows.filter(r => match(r) && inFilter(r, f))
    .sort((a, b) => Number(b.overdue) - Number(a.overdue) || Number(b.pass) - Number(a.pass)
      || String(a.next?.due_date ?? "9").localeCompare(String(b.next?.due_date ?? "9")) || String(a.o.pi_number).localeCompare(String(b.o.pi_number)));
  const loose = pos.filter(p => !p.sales_order_id && match({ o: {}, ps: [p] }));
  const t = (k: string) => totals.reduce((a, x) => a + Number(x[k] > 0 ? 1 : 0), 0);

  return <>
    <PageHeader title="Payments" sub="Per open order: what came in from the customer, what went out to the factory, and what still has to be passed on." />
    <PaymentTabs />

    <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
      <SummaryCard label="To receive" value={<PerCurrency rows={totals} k="to_receive" empty="nothing open" />}
        hint={t("overdue_in") ? <span className="text-rose-600">overdue: {totals.filter(x => Number(x.overdue_in) > 0).map(x => money(x.overdue_in, x.currency, 0)).join(" · ")}</span> : "nothing overdue"} />
      <SummaryCard label="To pay" value={<PerCurrency rows={totals} k="to_pay" empty="nothing open" />}
        hint={t("overdue_out") ? <span className="text-rose-600">overdue: {totals.filter(x => Number(x.overdue_out) > 0).map(x => money(x.overdue_out, x.currency, 0)).join(" · ")}</span> : "nothing overdue"} />
      <SummaryCard label="To pass on" tone={t("to_pass_on") ? "warn" : undefined} value={<PerCurrency rows={totals} k="to_pass_on" empty="nothing" />}
        hint="Received from the customer, not yet paid to the factory" onClick={() => set("f", "pass")} active={f === "pass"} />
    </div>

    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap gap-1">
        {FILTERS.map(([k, label]) => <button key={k} onClick={() => set("f", k)} className={cn("rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
          f === k ? "bg-gray-900 text-white" : "bg-gray-100 text-gray-700 hover:bg-gray-200")}>{label} <span className="tabular-nums opacity-70">{rows.filter(r => match(r) && inFilter(r, k)).length}</span></button>)}
      </div>
      <label className="relative"><Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-gray-400" />
        <input aria-label="Search" defaultValue={q.get("q") ?? ""} onChange={e => set("q", e.target.value)} placeholder="Search PI, customer, PO, supplier…"
          className={selectClass + " h-8 w-64 pl-8"} /></label>
    </div>

    {orders.loading && !rows.length ? <Loading /> : shown.length === 0 ? <Section><div className="py-10 text-center text-sm text-gray-500">Nothing here</div></Section>
      : <div className="space-y-3">{shown.map(r => <OrderMoney key={r.o.id} r={r} />)}</div>}

    {loose.length > 0 && <div className="mt-8">
      <h3 className="text-sm font-semibold text-gray-900">Purchases without an open order</h3>
      <p className="mb-3 text-xs text-gray-500">Stock, components and services, not tied to an open customer order.</p>
      <Section>
        <DataTable rows={loose} rowTo={p => poPath(p)} exportName="purchases-without-order" cols={[
          { key: "po_number", header: "PO#", render: p => <span className="font-semibold text-gray-900">{poLabel(p.po_number)}</span> },
          { key: "supplier_name", header: "Supplier" },
          { key: "outstanding", header: "Outstanding", align: "right", render: p => <span className={cn("font-medium", Number(p.overdue_amount) > 0 ? "text-rose-600" : "text-gray-900")}>{money(p.outstanding, p.currency)}</span> },
          { key: "due", header: "Due", render: p => p.deposit_outstanding > TOL && p.deposit_due_date ? dateShort(p.deposit_due_date) : p.balance_due_date ? dateShort(p.balance_due_date) : <span className="text-gray-400">not set</span> },
          { key: "act", header: "", render: p => <PayLink to={poPath(p, "/payment")} label="Payment" /> },
        ]} />
      </Section>
    </div>}
  </>;
}

const PayLink = ({ to, label }: { to: string; label: string }) =>
  <Link to={to} className="inline-flex items-center gap-1 rounded-md border border-gray-200 bg-white px-2 py-1 text-xs font-medium text-gray-700 hover:border-indigo-300 hover:text-indigo-600"><Receipt className="h-3.5 w-3.5" />{label}</Link>;

const MoneyRow = ({ k, amount, cur, state, note }: { k: string; amount: number; cur: string; state: Part; note?: React.ReactNode }) =>
  <div className="flex items-center gap-3 py-0.5 text-sm">
    <span className="w-16 text-gray-500">{k}</span>
    <span className="w-28 text-right font-medium tabular-nums text-gray-900">{state === "none" ? "–" : money(amount, cur)}</span>
    <PartPill s={state} />{note && <span className="text-xs text-gray-500">{note}</span>}
  </div>;

/** "PO 25031", but not "PO PO-26169" */
const poLabel = (n: string) => /^po/i.test(n) ? n : `PO ${n}`;

const lateBy = (d?: string | null) => d ? days(Math.round((Date.parse(today()) - Date.parse(d)) / 864e5)) : "";

function OrderMoney({ r }: { r: any }) {
  const { o, c, ps, next } = r; const cur = o.currency;
  const who = next ? next.party === "customer" ? "Customer" : next.party === "factory" ? "Factory" : (next.assignee_name ?? "Us") : null;
  return <div className={cn("overflow-hidden rounded-xl border border-gray-200/80 bg-white shadow-sm", r.overdue ? "border-l-[3px] border-l-rose-500" : r.pass && "border-l-[3px] border-l-amber-400")}>
    <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 px-4 py-2.5">
      <Link to={orderPath(o)} className="font-semibold text-indigo-600 hover:underline">PI {o.pi_number}</Link>
      <span className="text-gray-700">{o.customer_name}</span><StatusPill status={o.status} />
      <span className="ml-auto text-xs text-gray-500">{o.order_type} · {cur}</span>
    </div>
    <div className="grid md:grid-cols-2">
      <div className="px-4 py-3">
        <div className="mb-1.5 flex justify-between text-[11px] font-semibold uppercase tracking-wide text-gray-500">Customer<span className="font-medium normal-case tracking-normal text-gray-400">{money(o.total_receivable, cur, 0)} total</span></div>
        <MoneyRow k="Deposit" amount={c.dep} cur={cur} state={c.deposit}
          note={c.deposit === "late" ? `${lateBy(o.deposit_due_date)} late` : c.deposit === "open" ? (o.deposit_due_date ? `due ${dateShort(o.deposit_due_date)}` : "no due date") : undefined} />
        <MoneyRow k="Balance" amount={c.bal} cur={cur} state={c.balance}
          note={c.balance === "late" ? `${lateBy(o.balance_due_date)} late` : c.balance === "open" ? (o.balance_due_date ? `due ${dateShort(o.balance_due_date)}` : "no due date") : undefined} />
      </div>
      <div className="border-t border-gray-100 px-4 py-3 md:border-l md:border-t-0">
        <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-gray-500">Factory</div>
        {ps.length === 0 ? <div className="py-1 text-sm italic text-gray-400">No PO yet</div> : ps.map((p: any) => <div key={p.purchase_order_id} className="mb-1.5 last:mb-0">
          <div className="text-xs text-gray-700"><Link to={poPath(p)} className="font-semibold text-indigo-600 hover:underline">{poLabel(p.po_number)}</Link> · {p.supplier_name}
            {p.shared_with && <span className="ml-1.5 text-violet-600">shared with PI {p.shared_with}</span>}</div>
          <MoneyRow k="Deposit" amount={Number(p.deposit_due)} cur={p.currency} state={p.deposit_state}
            note={p.deposit_state === "late" ? `${lateBy(p.deposit_due_date)} late` : undefined} />
          <MoneyRow k="Balance" amount={Number(p.payable) - Number(p.deposit_due)} cur={p.currency} state={p.balance_state}
            note={p.balance_state === "late" ? `${lateBy(p.balance_due_date)} late` : undefined} />
        </div>)}
      </div>
    </div>
    <div className="flex flex-wrap items-center gap-2 border-t border-gray-100 bg-gray-50/70 px-4 py-2 text-sm">
      {next ? <>
        <span className="text-gray-600">Next: <span className="font-medium text-gray-900">{next.label}</span></span>
        <Pill tone={next.party === "customer" ? "red" : next.party === "factory" ? "sky" : "blue"}>{who}</Pill>
        {next.due_date && <span className={cn("text-xs", next.state === "late" ? "font-semibold text-rose-600" : "text-gray-500")}>{next.state === "late" ? `${lateBy(next.due_date)} late` : `due ${dateShort(next.due_date)}`}</span>}
      </> : <span className="text-xs text-gray-500">No money step open</span>}
      <div className="ml-auto flex gap-1.5">
        {Number(o.outstanding) > TOL && <PayLink to={orderPath(o, "/payment")} label="Payment" />}
        {ps.filter((p: any) => Number(p.outstanding) > TOL).map((p: any) => <PayLink key={p.purchase_order_id} to={poPath(p, "/payment")} label={`Pay ${poLabel(p.po_number)}`} />)}
      </div>
    </div>
  </div>;
}

function SummaryCard({ label, value, hint, tone, onClick, active }: { label: string; value: React.ReactNode; hint?: React.ReactNode; tone?: "bad" | "warn"; onClick?: () => void; active?: boolean }) {
  const Tag = onClick ? "button" : "div";
  return <Tag onClick={onClick} className={cn("rounded-xl border bg-white px-5 py-4 text-left shadow-sm transition-colors", onClick && "hover:border-gray-300", active ? "border-indigo-400 ring-1 ring-indigo-200" : "border-gray-200/80")}>
    <div className="text-xs font-medium text-gray-500">{label}</div>
    <div className={cn("mt-1.5 text-xl font-semibold tracking-tight tabular-nums text-gray-900", tone === "bad" && "text-rose-600", tone === "warn" && "text-amber-600")}>{value}</div>
    {hint && <div className="mt-1 text-xs text-gray-500">{hint}</div>}
  </Tag>;
}

export function Ledger() {
  const nav = useNav(); const q = useQuery(); const dir = q.get("direction") ?? "";
  const allocs = useRows("v_allocations", { order: [["payment_date", "desc"]] }).rows;
  const payments = useRows("v_payments", { order: [["payment_date", "desc"]] }).rows;
  const credit = useRows("v_customer_credit").rows; const customers = useRows("customers").rows;
  const cName = Object.fromEntries(customers.map(c => [c.id, c.name]));
  const rows = payments.filter(p => !dir || p.direction === dir).map(p => ({ ...p, links: allocs.filter(a => a.payment_id === p.id) }));
  const withCredit = credit.filter(c => Number(c.credit) > 0);
  return <>
    <PageHeader title="Payments" sub="Every payment received and made. Register a payment from the order or the PO it belongs to." />
    <PaymentTabs />
    {withCredit.length > 0 && <Notice tone="sky" className="mb-6"><b>Customer credit:</b> {withCredit.map(c => `${cName[c.customer_id] ?? "?"} ${money(c.credit, c.currency)}`).join(" · ")}</Notice>}
    <Section>
      <DataTable rows={rows} search exportName="payments" empty="No payments registered yet"
        toolbar={<select aria-label="Direction" className={selectClass + " h-8 w-40"} value={dir} onChange={e => nav(`/payments/ledger${e.target.value ? "?direction=" + e.target.value : ""}`, { replace: true })}>
          <option value="">In and out</option><option value="in">Received</option><option value="out">Paid</option></select>}
        cols={[{ key: "payment_date", header: "Date", render: p => date(p.payment_date) },
          { key: "direction", header: "", render: p => p.direction === "in" ? <Pill tone="green">Received</Pill> : <Pill>Paid</Pill> },
          { key: "party_name", header: "Party", render: p => <span className="text-gray-900">{p.party_name}</span> }, { key: "reference", header: "Reference" },
          { key: "for", header: "For", value: p => p.links.map((a: any) => a.pi_number ?? a.po_number).join(", "),
            render: p => p.links.length ? p.links.map((a: any) => <Link key={a.id} className="mr-2 text-indigo-600 hover:underline"
              to={a.sales_order_id ? orderPath({ pi_number: a.pi_number, id: a.sales_order_id }) : poPath({ po_number: a.po_number })}>{a.sales_order_id ? "PI " + a.pi_number : "PO " + a.po_number}</Link>) : "–" },
          { key: "amount", header: "Amount", align: "right", render: p => <span className={p.voided_at ? "text-gray-400 line-through" : "font-medium text-gray-900"}>{money(p.amount, p.currency)}</span> },
          { key: "unallocated", header: "Not allocated", align: "right", render: p => Number(p.unallocated) > 0 ? <span className="text-amber-600">{money(p.unallocated, p.currency)}</span> : "–" },
          { key: "voided_at", header: "", render: p => p.voided_at ? <Pill tone="red">Voided: {p.void_reason}</Pill>
              : <Link to={`/payments/${String(p.id).slice(0, 8)}/void`} className="text-xs text-rose-600 hover:underline">void</Link> }]} />
    </Section>
  </>;
}

export function VoidPayment() {
  const { id } = useParams(); const q = useQuery(); const { db } = useApp();
  const { rows, loading } = useRows("v_payments");
  const p = byShort(rows, id);
  const back = { to: q.get("back") ?? "/payments/ledger", label: q.get("back") ? "Back" : "Ledger" };
  if (!p) return loading ? <Loading /> : <NotFound what="Payment" back={back} />;
  return <FormPage title="Void payment" back={back} submitLabel="Void payment"
    sub={`${p.direction === "in" ? "Received from" : "Paid to"} ${p.party_name} on ${date(p.payment_date)}: ${money(p.amount, p.currency)}. The payment stays in the history, marked as voided, and no longer counts.`}
    fields={[{ name: "p_reason", label: "Reason", required: true }]} onSubmit={async v => { await db.rpc("void_payment", { p_payment: p.id, ...v }); }} />;
}
