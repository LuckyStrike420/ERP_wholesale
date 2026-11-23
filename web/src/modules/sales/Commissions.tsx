/**
 * Commissions (/commissions): an advisor or introducer who brought us a customer gets a percentage of what that
 * customer orders (order value excl. VAT). It counts as a cost in the order's margin, and becomes "to pay"
 * once the customer has paid. Payouts are recorded per order.
 */
import { useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useApp, useRows } from "@/app/store";
import { Link, useNav, useParams } from "@/app/router";
import { byShort, customerPath, orderPath } from "@/app/paths";
import { ConfirmDialog, DataTable, FormPage, LinkButton, Loading, NotFound, PageHeader, Pill, Section, Stat, selectClass, type Field } from "@/app/ui";
import { date, money, pct, today } from "@/app/format";
import { toast } from "@/app/notify";

const agreementPath = (a: any) => `/commissions/${String(a.id).slice(0, 8)}`;
const inputClass = "h-8 rounded-md border border-gray-300 px-2 text-sm tabular-nums focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500";
const pctText = (v: any) => pct(v, Number(v) * 100 % 1 ? 1 : 0);

export function Commissions() {
  const { db, run } = useApp();
  const agreements = useRows("commission_agreements", { order: [["created_at", "asc"]] }).rows;
  const agents = useRows("agents", { order: [["name", "asc"]] }).rows; const customers = useRows("customers").rows;
  const rows = useRows("v_order_commissions", { order: [["po_date", "desc"]] }).rows;
  const [agent, setAgent] = useState(""); const [pay, setPay] = useState<{ key: string; amount: string; on: string; ref: string } | null>(null);
  const shown = rows.filter(r => !agent || r.agent_id === agent);
  const byCur = (f: (r: any) => number) => Object.entries(shown.reduce((acc: Record<string, number>, r) => { acc[r.currency] = (acc[r.currency] ?? 0) + f(r); return acc; }, {}))
    .filter(([, v]) => Math.abs(v) > 0.004).map(([c, v]) => money(v, c)).join(" + ") || money(0, "EUR");
  const key = (r: any) => `${r.sales_order_id}|${r.agent_id}`;
  const save = (r: any) => {
    if (!pay || !(Number(pay.amount) !== 0)) return toast.error("Give the amount paid");
    run(() => db.insert("commission_payouts", { agent_id: r.agent_id, sales_order_id: r.sales_order_id, amount: Number(pay.amount), paid_on: pay.on, reference: pay.ref || null }), "Payout recorded").then(x => { if (x !== undefined) setPay(null); });
  };
  return <>
    <PageHeader title="Commissions" sub="Advisors and introducers get a percentage of what the customers they brought order. It counts in the margin and is to pay once the customer has paid.">
      <LinkButton to="/commissions/new"><Plus />New agreement</LinkButton></PageHeader>
    <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
      <Stat label="To pay now" value={byCur(r => r.to_pay ? Number(r.open) : 0)} hint="the customer has paid" tone={shown.some(r => r.to_pay) ? "warn" : undefined} />
      <Stat label="Earned, customer not paid yet" value={byCur(r => !r.customer_paid ? Number(r.open) : 0)} />
      <Stat label="Paid out" value={byCur(r => Number(r.paid))} />
    </div>
    <Section title="Agreements" className="mb-6">
      <DataTable rows={agreements} rowTo={agreementPath} empty="No agreements yet. An agreement says which customer brings commission to which advisor, and how much." cols={[
        { key: "agent", header: "Advisor", value: a => agents.find(x => x.id === a.agent_id)?.name, render: a => <span className="font-medium text-gray-900">{agents.find(x => x.id === a.agent_id)?.name}</span> },
        { key: "customer", header: "Customer", value: a => customers.find(x => x.id === a.customer_id)?.name, render: a => { const c = customers.find(x => x.id === a.customer_id); return c ? <Link to={customerPath(c)} onClick={e => e.stopPropagation()} className="hover:text-indigo-600">{c.name}</Link> : "?"; } },
        { key: "pct", header: "Commission", align: "right", render: a => `${pctText(a.pct)} of the order value` },
        { key: "valid", header: "Valid", render: a => a.valid_from || a.valid_to ? `${a.valid_from ? date(a.valid_from) : "…"} – ${a.valid_to ? date(a.valid_to) : "…"}` : "always" }]} />
    </Section>
    <Section title="Per order" action={agents.length > 1 ? <select aria-label="Advisor" className={selectClass + " w-48"} value={agent} onChange={e => setAgent(e.target.value)}>
      <option value="">All advisors</option>{agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select> : undefined}>
      <DataTable rows={shown} empty="No orders with commission yet" cols={[
        { key: "pi_number", header: "PI", render: r => <Link to={orderPath(r)} className="font-semibold text-gray-900 hover:text-indigo-600">{r.pi_number}</Link> },
        { key: "customer_name", header: "Customer" }, { key: "agent_name", header: "Advisor" },
        { key: "po_date", header: "Date", render: r => date(r.po_date) },
        { key: "order_value", header: "Order value", align: "right", render: r => money(r.order_value, r.currency) },
        { key: "amount", header: "Commission", align: "right", render: r => <div>{money(r.amount, r.currency)}<div className="text-xs text-gray-500">{r.pct != null ? pctText(r.pct) : ""}</div></div> },
        { key: "paid", header: "Paid", align: "right", render: r => Number(r.paid) ? <div>{money(r.paid, r.currency)}<div className="text-xs text-gray-500">{date(r.last_paid_on)}</div></div> : "–" },
        { key: "state", header: "", value: r => r.open <= 0.004 ? "paid" : r.to_pay ? "to pay" : "waiting", render: r => Number(r.open) <= 0.004 ? <Pill tone="green">paid</Pill>
          : r.to_pay ? <Pill tone="amber">{money(r.open, r.currency)} to pay</Pill> : <Pill tone="grey">waits for the customer</Pill> },
        { key: "x", header: "", render: r => Number(r.open) <= 0.004 ? null : pay?.key === key(r)
          ? <div className="flex items-center gap-1.5" onClick={e => e.stopPropagation()}>
              <input aria-label="Amount paid" inputMode="decimal" className={inputClass + " w-24 text-right"} value={pay.amount} onChange={e => setPay({ ...pay, amount: e.target.value.replace(",", ".") })} />
              <input aria-label="Paid on" type="date" className={inputClass} value={pay.on} onChange={e => setPay({ ...pay, on: e.target.value })} />
              <input aria-label="Reference" placeholder="Reference" className={inputClass + " w-28"} value={pay.ref} onChange={e => setPay({ ...pay, ref: e.target.value })} />
              <Button size="sm" onClick={() => save(r)}>Save</Button><Button size="sm" variant="ghost" onClick={() => setPay(null)}>Cancel</Button></div>
          : <button type="button" className="text-xs font-medium text-indigo-600 hover:underline" onClick={() => setPay({ key: key(r), amount: String(Number(r.open).toFixed(2)), on: today(), ref: "" })}>Mark paid</button> }]} />
    </Section>
  </>;
}

const fieldsFor = (customers: any[], agents: any[]): Field[] => [
  { name: "agent_id", label: "Advisor", type: "select", required: true, free: true, options: agents.map(a => ({ value: a.id, label: a.name })), hint: "Type a new name to add an advisor" },
  { name: "customer_id", label: "Customer", type: "select", required: true, options: customers.map(c => ({ value: c.id, label: c.name })), hint: "The customer this advisor brought us" },
  { name: "pct", label: "Commission %", type: "percent", required: true, span: 1, hint: "Of the order value excl. VAT" },
  { name: "valid_from", label: "Valid from", type: "date", span: 1, hint: "Empty = all orders (by PO date)" },
  { name: "valid_to", label: "Valid until", type: "date", span: 1, hint: "Empty = no end" },
  { name: "notes", label: "Note", type: "textarea" },
];

export function CommissionAgreementForm() {
  const { id } = useParams(); const { db, run } = useApp(); const nav = useNav();
  const { rows, loading } = useRows("commission_agreements"); const customers = useRows("customers", { order: [["name", "asc"]] }).rows;
  const agents = useRows("agents", { order: [["name", "asc"]] }).rows;
  const a = id ? byShort(rows, id) : undefined;
  const [confirm, setConfirm] = useState(false);
  if (loading && !rows.length) return <Loading />;
  if (id && !a) return <NotFound what="Commission agreement" back={{ to: "/commissions", label: "Commissions" }} />;
  return <>
    <FormPage title={a ? "Edit commission agreement" : "New commission agreement"} back={{ to: "/commissions", label: "Commissions" }} fields={fieldsFor(customers, agents)}
      initial={a ?? {}} done="/commissions"
      onSubmit={async v => {
        // an advisor typed that is not in the list yet is added
        let agentId = agents.find(x => x.id === v.agent_id)?.id;
        if (!agentId) { const name = String(v.agent_id ?? "").trim(); if (!name) throw new Error("Choose or type the advisor");
          agentId = (await db.insert<any>("agents", { name })).id; }
        if (!(Number(v.pct) > 0)) throw new Error("Give the commission %");
        const body = { agent_id: agentId, customer_id: v.customer_id, pct: Number(v.pct), valid_from: v.valid_from || null, valid_to: v.valid_to || null, notes: v.notes || null };
        if (a) await db.update("commission_agreements", { id: a.id }, body); else await db.insert("commission_agreements", body);
      }}
      aside={a && <Section title="This agreement"><div className="space-y-3 px-5 py-4 text-sm text-gray-600">
        <p>Deleting it removes the commission from the orders that have not been paid out; payouts already made stay.</p>
        <Button variant="ghost" className="w-full text-rose-600" onClick={() => setConfirm(true)}>Delete agreement</Button></div></Section>} />
    <ConfirmDialog open={confirm} onClose={() => setConfirm(false)} danger title="Delete this agreement?" confirmLabel="Delete" body="The commission is no longer counted on this customer's orders."
      onConfirm={() => a && run(() => db.remove("commission_agreements", { id: a.id }), "Agreement deleted").then(() => nav("/commissions"))} />
  </>;
}

/** on the order's extra costs: the commission on this order */
export function useOrderCommission(orderId: string) {
  return useRows("v_order_commissions", { eq: { sales_order_id: orderId } }).rows;
}

