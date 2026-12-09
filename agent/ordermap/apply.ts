// Carries out a plan: draft orders, document uploads, and one task per folder with the open questions.
// Never sends, deletes, or moves an order past "draft".
import path from "node:path";
import { randomBytes } from "node:crypto";
import { SLOTS, KIND_NL, matchCustomer, nameKey } from "./rules.ts";
import { resolveTarget, type Config, type Plan, type Snapshot, type State } from "./plan.ts";
import { mimeOf, storagePathFor, type Api } from "./api.ts";

export interface Result {
  created: { pi: string; customer: string; lines: number }[];
  newCustomers: { name: string; folder: string; from: string }[];
  uploaded: { pi: string; name: string; slot: string; on: string }[];
  tasks: { customer: string; title: string; questions: number }[];
  unlinked: { customer: string; questions: string[] }[]; // customer not in the system: shown in the run summary
  waiting: { pi: string | null; name: string; reason: string }[];
  problems: string[];
}
type Q = { text: string; file?: string; size?: number; mtimeMs?: number; key?: string };

export async function applyPlan(plan: Plan, api: Api, snap: Snapshot & { products?: { id: string }[] }, state: State, cfg: Config,
  opts: { dryRun?: boolean; today: string; rand?: () => string } = { today: new Date().toISOString().slice(0, 10) }): Promise<Result> {
  const res: Result = { created: [], newCustomers: [], uploaded: [], tasks: [], unlinked: [], waiting: [], problems: [] };
  state.customers ??= {};
  const overrides = () => ({ ...cfg.customers, ...state.customers });
  const norm = (n: string) => nameKey(n).join(" ");
  const rand = opts.rand ?? (() => randomBytes(4).toString("hex"));
  const dry = !!opts.dryRun;
  const questions = new Map<string, { customer: string; pi: string | null; qs: Q[] }>();
  const ask = (i: { folder: string; customer: string; pi: string | null }, q: Q) => {
    const g = questions.get(i.folder) ?? { customer: i.customer, pi: i.pi, qs: [] };
    if (!g.pi && i.pi) g.pi = i.pi;
    g.qs.push(q); questions.set(i.folder, g);
  };
  const productIds = snap.products ? new Set(snap.products.map(p => p.id)) : null;

  // 1. Draft orders
  for (const i of plan.items) {
    if (i.kind !== "create_order") continue;
    // A customer the system does not know yet: create it once, from the details on our PI.
    if (i.decision === "create" && !i.customer_id && i.new_customer?.name?.trim()) {
      const nc = i.new_customer, existing = snap.customers.find(c => norm(c.name) === norm(nc.name)) ?? (state.customers![i.customer] ? { id: state.customers![i.customer] } : undefined);
      try {
        if (existing) i.customer_id = existing.id;
        else {
          const row = { name: nc.name.trim(), street: nc.street ?? null, postal_code: nc.postal_code ?? null, city: nc.city ?? null, country: nc.country ?? null,
            vat_number: nc.vat_number ?? null, email: nc.email ?? null, contact_name: nc.contact_name ?? null, default_incoterm: i.term,
            notes: `Aangemaakt door de agent uit ${nc.source ?? `PI ${i.pi}`} op ${opts.today}. Controleer de gegevens.` };
          i.customer_id = dry ? `dry-customer-${norm(nc.name)}` : (await api.insert<{ id: string }>("customers", row))[0].id;
          snap.customers.push({ id: i.customer_id, name: row.name });
          res.newCustomers.push({ name: row.name, folder: i.customer, from: nc.source ?? `PI ${i.pi}` });
        }
        if (!dry) state.customers![i.customer] = i.customer_id!;
      } catch (e) { res.problems.push(`klant ${nc.name}: ${(e as Error).message}`); }
    }
    // a new order is asked once; the agent asks again only after it was created or the folder changed its PI
    const orderKey = `order:${i.pi}`;
    if (i.decision !== "create") {
      if (!state.asked[orderKey]) ask(i, { text: `Nieuwe order PI ${i.pi}: ${(i.reason ?? "de PO kon niet worden gelezen").replace(/[.\s]+$/, "")}. Maak de order zelf aan of geef aan wat er mist.`, key: orderKey });
      continue;
    }
    const lines = i.lines ?? [];
    const bad = !i.customer_id ? "geen klant gekozen" : !i.term ? "EXW of FOB onbekend" : !lines.length ? "geen orderregels"
      : lines.some(l => !l.product_id || !(l.quantity > 0) || !(l.unit_price >= 0) || (productIds && !productIds.has(l.product_id))) ? "een orderregel is onvolledig" : null;
    if (bad) { if (!state.asked[orderKey]) ask(i, { text: `Nieuwe order PI ${i.pi} niet aangemaakt: ${bad}.`, key: orderKey }); continue; }
    const row = { pi_number: i.pi, order_type: i.term, incoterm: i.term, customer_id: i.customer_id, customer_po: i.po, po_date: i.po_date ?? null, status: "draft",
      notes: `Concept aangemaakt door de agent uit map "${path.basename(i.folder)}" op ${opts.today}. Controleer de regels en zet daarna de status verder.${i.review_note ? ` Let op: ${i.review_note}` : ""}` };
    try {
      const id = dry ? `dry-${i.pi}` : (await api.insert<{ id: string }>("sales_orders", row))[0].id;
      if (!dry) await api.insert("sales_order_lines", lines.map((l, n) => ({ sales_order_id: id, line_no: n + 1, product_id: l.product_id, quantity: l.quantity, unit_price: l.unit_price, notes: l.note ?? null })));
      snap.orders.push({ id, pi_number: i.pi, customer_id: i.customer_id!, customer_po: i.po, status: "draft", order_type: i.term!, incoterm: i.term });
      res.created.push({ pi: i.pi, customer: i.customer, lines: lines.length });
    } catch (e) {
      res.problems.push(`PI ${i.pi}: ${(e as Error).message}`);
      ask(i, { text: `Nieuwe order PI ${i.pi}: opslaan mislukte (${(e as Error).message.slice(0, 120)}). Controleer of er een half aangemaakt concept staat.` });
    }
  }

  // 2. Documents (in the trial period "likely" ones are listed per folder for checking)
  const checks = new Map<string, string[]>();
  for (const i of plan.items) {
    if (i.kind !== "upload" && i.kind !== "read") continue;
    if (i.kind === "read" && !i.slot) { ask(i, { text: `"${i.name}": kon niet bepalen wat dit is${i.why ? ` (${i.why})` : ""}. Waar hoort het?`, file: i.file, size: i.size, mtimeMs: i.mtimeMs }); continue; }
    const slot = i.slot!, pi = i.pi;
    if (!SLOTS[slot] || !pi) { ask(i, { text: `"${i.name}" lijkt ${KIND_NL[slot] ?? slot}. Waar moet het heen?`, file: i.file, size: i.size, mtimeMs: i.mtimeMs }); continue; }
    const t = resolveTarget(slot, pi, i.kind === "upload" ? i.ourPo : undefined, snap);
    if ("wait" in t || !("id" in t)) { res.waiting.push({ pi, name: i.name, reason: "wait" in t ? t.wait : "order ontbreekt" }); continue; }
    const fileName = path.basename(i.file), sp = storagePathFor(t.table, t.id, fileName, rand());
    try {
      if (!dry) {
        await api.upload(sp, i.file, mimeOf(i.file));
        try {
          await api.insert("attachments", { entity_table: t.table, entity_id: t.id, doc_type: slot === "other" && i.why ? `Other: ${i.why}` : SLOTS[slot].label, slot, file_name: fileName, storage_path: sp,
            size_bytes: i.size, mime_type: mimeOf(i.file), notes: `Agent: uit "${path.basename(i.folder)}/${i.name}"` });
        } catch (e) { await api.removeFile(sp); throw e; }
        state.processed[i.file] = { size: i.size, mtimeMs: i.mtimeMs, outcome: "uploaded" };
      }
      res.uploaded.push({ pi, name: i.name, slot, on: t.table });
      if (i.kind === "upload" && i.check) checks.set(i.folder, [...(checks.get(i.folder) ?? []), `${i.name} → ${slot === "other" ? `overig (${i.why})` : KIND_NL[slot] ?? slot}`]);
    } catch (e) { res.problems.push(`${i.name}: ${(e as Error).message}`); }
  }

  // 3. Questions: one task per customer, grouped by order folder inside
  for (const i of plan.items) if (i.kind === "question") ask(i, { text: i.text, file: i.file, size: i.size, mtimeMs: i.mtimeMs, key: i.key });
  for (const [folder, list] of checks) {
    const i = plan.items.find(x => x.folder === folder) as { folder: string; customer: string; pi: string | null };
    ask({ folder, customer: i.customer, pi: i.pi }, { text: `Controleer of deze ${list.length === 1 ? "plaatsing klopt" : `${list.length} plaatsingen kloppen`} (proefperiode): ${list.join("; ")}` });
  }
  const byCustomer = new Map<string, [string, { customer: string; pi: string | null; qs: Q[] }][]>();
  for (const e of questions) byCustomer.set(e[1].customer, [...(byCustomer.get(e[1].customer) ?? []), e]);
  for (const [custName, groups] of byCustomer) {
    const qs = groups.flatMap(([, g]) => g.qs);
    const pis = [...new Set(groups.map(([, g]) => g.pi))];
    const order = pis.length === 1 && pis[0] ? snap.orders.find(o => o.pi_number === pis[0]) : undefined;
    const cands = matchCustomer(custName, snap.customers, overrides());
    const customer = cands.length === 1 ? cands[0] : null;
    const link = order ? { sales_order_id: order.id } : customer ? { customer_id: customer } : null;
    const about = order ? `PI ${order.pi_number} (${custName})` : custName;
    const title = `Agent: ${qs.length === 1 ? "vraag" : `${qs.length} vragen`} over ${about}`;
    const details = groups.map(([folder, g]) => `${path.basename(folder)}\n${g.qs.map(q => `  • ${q.text}`).join("\n")}`).join("\n\n")
      + `\n\nLos het op in de map of in het systeem; de agent kijkt bij de volgende run opnieuw.`;
    // A customer the system does not know: the task stands on its own (needs 0046); before 0046 it stays in the report only.
    const free = !link;
    const fullTitle = free ? `${title} (klant niet in het systeem)` : title;
    try {
      if (!dry) await api.insert("tasks", { title: fullTitle, details, due_date: opts.today, assigned_to: cfg.assignee ?? null, ...(link ?? {}) });
      if (!dry) for (const q of qs) {
        if (q.file) state.processed[q.file] = { size: q.size ?? 0, mtimeMs: q.mtimeMs ?? 0, outcome: "asked" };
        if (q.key) state.asked[q.key] = opts.today;
      }
      res.tasks.push({ customer: custName, title: fullTitle, questions: qs.length });
    } catch (e) {
      if (free) res.unlinked.push({ customer: custName, questions: qs.map(q => q.text) });
      else res.problems.push(`taak "${title}": ${(e as Error).message}`);
    }
  }
  // 4. Errors the agent could not solve itself: one task per run, each error only once (until it is gone and comes back).
  const fresh = res.problems.filter(p => !state.asked[`problem:${p}`]);
  if (fresh.length) {
    const title = `Agent: ${fresh.length === 1 ? "fout" : `${fresh.length} fouten`} in de run van ${opts.today}`;
    const details = fresh.map(p => `  • ${p}`).join("\n") + `\n\nDe agent heeft dit niet zelf kunnen oplossen. Dezelfde fout wordt niet opnieuw gemeld zolang hij blijft bestaan.`;
    try {
      if (!dry) {
        await api.insert("tasks", { title, details, due_date: opts.today, assigned_to: cfg.assignee ?? null });
        for (const p of fresh) state.asked[`problem:${p}`] = opts.today;
      }
      res.tasks.push({ customer: "-", title, questions: fresh.length });
    } catch { /* before 0046: errors stay in the run report */ }
  }
  // an error that is gone may be reported again when it returns
  for (const k of Object.keys(state.asked)) if (k.startsWith("problem:") && !res.problems.includes(k.slice(8)) && !dry) delete state.asked[k];
  for (const i of plan.items) if (i.kind === "wait") res.waiting.push({ pi: null, name: i.name, reason: i.reason });
  return res;
}
