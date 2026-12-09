// Turns the folders on disk plus what the system already holds into a plan. Pure: no disk, no network.
import { classifyFile, matchCustomer, parseFolderName, samePo, SLOTS, KIND_NL, type Confidence } from "./rules.ts";
import type { DiskFolder } from "./scan.ts";

export interface Snapshot {
  customers: { id: string; name: string }[];
  orders: { id: string; pi_number: string | null; customer_id: string; customer_po: string | null; status: string; order_type: string; incoterm: string | null }[];
  purchaseOrders: { id: string; po_number: string }[];
  orderPos: { sales_order_id: string; purchase_order_id: string }[];
  shipmentOrders: { shipment_id: string; sales_order_id: string | null }[];
  attachments: { entity_table: string; entity_id: string; file_name: string }[];
}
export interface State {
  processed: Record<string, { size: number; mtimeMs: number; outcome: "uploaded" | "asked" | "skipped" }>;
  asked: Record<string, string>; // folder-level question key -> date asked
  customers?: Record<string, string>; // customer folder name -> customer id, learned when the agent created or matched it
}
export interface Config { base: string; customers?: Record<string, string>; trialUntil?: string; assignee?: string }

export interface Line { product_id: string; quantity: number; unit_price: number; note?: string }
/** Customer details as printed on our PI, for a customer the system does not know yet. */
export interface NewCustomer { name: string; street?: string; postal_code?: string; city?: string; country?: string; vat_number?: string; email?: string; contact_name?: string; source?: string }
export type Item =
  | { kind: "create_order"; folder: string; customer: string; pi: string; po: string | null; term: "EXW" | "FOB" | null;
      customer_id: string | null; customer_candidates: string[]; read_files: string[];
      decision: "pending" | "create" | "ask"; reason?: string; po_date?: string | null; lines?: Line[]; new_customer?: NewCustomer | null; review_note?: string }
  | { kind: "upload"; folder: string; customer: string; file: string; name: string; size: number; mtimeMs: number;
      pi: string; slot: string; why: string; conf: Confidence | "read"; ourPo?: string; check?: boolean }
  | { kind: "read"; folder: string; customer: string; file: string; name: string; size: number; mtimeMs: number;
      pi: string | null; slot?: string; why?: string }
  | { kind: "question"; folder: string; customer: string; pi: string | null; text: string; file?: string; size?: number; mtimeMs?: number; key?: string }
  | { kind: "wait"; folder: string; file: string; name: string; slot: string; reason: string };
export interface Plan { created: string; root: string; items: Item[] }

export type Target = { table: "sales_orders" | "purchase_orders" | "shipments"; id: string } | { table: "sales_orders"; pi: string } | { wait: string };

const one = <T,>(xs: T[]) => (xs.length === 1 ? xs[0] : undefined);

/** Where a document of `slot` for order `pi` goes, given what the system holds. */
export function resolveTarget(slot: string, pi: string, ourPo: string | undefined, snap: Snapshot, newPis: Set<string> = new Set()): Target {
  const meta = SLOTS[slot];
  if (!meta) return { wait: `geen vak voor ${KIND_NL[slot] ?? slot}` };
  const order = snap.orders.find(o => o.pi_number === pi);
  if (meta.on === "order") return order ? { table: "sales_orders", id: order.id } : newPis.has(pi) ? { table: "sales_orders", pi } : { wait: "order staat nog niet in het systeem" };
  if (meta.on === "purchase_order") {
    const byNr = ourPo ? snap.purchaseOrders.find(p => p.po_number.replace(/\D/g, "") === ourPo) : undefined;
    if (byNr) return { table: "purchase_orders", id: byNr.id };
    if (!order) return { wait: "inkooporder staat nog niet in het systeem" };
    const pos = [...new Set(snap.orderPos.filter(x => x.sales_order_id === order.id).map(x => x.purchase_order_id))];
    const po = one(pos);
    return po ? { table: "purchase_orders", id: po } : { wait: pos.length ? "meerdere inkooporders; welke?" : "inkooporder staat nog niet in het systeem" };
  }
  if (!order) return { wait: "zending staat nog niet in het systeem" };
  const sh = one([...new Set(snap.shipmentOrders.filter(x => x.sales_order_id === order.id).map(x => x.shipment_id))]);
  return sh ? { table: "shipments", id: sh } : { wait: "zending staat nog niet in het systeem" };
}

/** File names already stored on the order, its purchase orders or its shipments. */
function storedNames(orderId: string | undefined, snap: Snapshot): Set<string> {
  if (!orderId) return new Set();
  const ids = new Set([orderId, ...snap.orderPos.filter(x => x.sales_order_id === orderId).map(x => x.purchase_order_id),
    ...snap.shipmentOrders.filter(x => x.sales_order_id === orderId).map(x => x.shipment_id)]);
  return new Set(snap.attachments.filter(a => ids.has(a.entity_id)).map(a => a.file_name.toLowerCase()));
}

export function buildPlan(folders: DiskFolder[], snap: Snapshot, state: State, cfg: Config, root: string, today: string): Plan {
  const items: Item[] = [];
  const trial = !!cfg.trialUntil && today <= cfg.trialUntil;
  const fresh = (f: { abs: string; size: number; mtimeMs: number }) => { const p = state.processed[f.abs]; return !p || p.size !== f.size || p.mtimeMs !== f.mtimeMs; };
  const folderQ = (folder: string, customer: string, pi: string | null, text: string) => {
    const key = `${folder}|${text}`;
    if (!state.asked[key]) items.push({ kind: "question", folder, customer, pi, text, key });
  };

  for (const d of folders) {
    const folder = d.abs;
    if (d.name === null) { // loose files on customer level
      for (const f of d.files.filter(fresh)) items.push({ kind: "question", folder, customer: d.customer, pi: null, file: f.abs, size: f.size, mtimeMs: f.mtimeMs,
        text: `Los bestand "${f.rel}" bij ${d.customer}: bij welke order(s) hoort het?` });
      continue;
    }
    const p = parseFolderName(d.name);
    const candidates = matchCustomer(d.customer, snap.customers, { ...cfg.customers, ...state.customers });
    if (!p.pi) { folderQ(folder, d.customer, null, `Map "${d.name}" heeft geen PI-nummer. Geef de map een PI-nummer, of zeg dat het geen order is.`); continue; }
    const order = snap.orders.find(o => o.pi_number === p.pi);
    if (order && candidates.length && !candidates.includes(order.customer_id)) {
      const owner = snap.customers.find(c => c.id === order.customer_id)?.name ?? "een andere klant";
      folderQ(folder, d.customer, p.pi, `PI ${p.pi} staat in het systeem al op naam van ${owner}, maar deze map hoort bij ${d.customer}. Welk nummer klopt?`);
      continue;
    }
    if (order && p.po && /\d/.test(order.customer_po ?? "") && !samePo(p.po, order.customer_po)) {
      folderQ(folder, d.customer, p.pi, `PI ${p.pi}: de map noemt PO ${p.po}, het systeem PO ${order.customer_po}. Welke klopt?`);
      continue;
    }
    const term = p.term ?? (order ? ((order.incoterm ?? order.order_type) as "EXW" | "FOB") : null);
    const stored = storedNames(order?.id, snap);
    const classified = d.files.map(f => ({ f, c: classifyFile(f.rel, p) })).filter(x => x.c !== null) as { f: DiskFolder["files"][number]; c: NonNullable<ReturnType<typeof classifyFile>> }[];

    if (!order) items.push({ kind: "create_order", folder, customer: d.customer, pi: p.pi, po: p.po, term, customer_id: one(candidates) ?? null,
      customer_candidates: candidates, decision: "pending",
      // without a known customer, our PI is read too: its address block is how the agent creates the customer
      read_files: classified.filter(x => x.c.kind === "customer_po" || x.c.kind === "unknown" || (!candidates.length && x.c.kind === "our_pi")).map(x => x.f.abs) });

    for (const { f, c } of classified) {
      if (!fresh(f) || stored.has(f.rel.split("/").pop()!.toLowerCase())) continue;
      const base = { folder, customer: d.customer, file: f.abs, name: f.rel, size: f.size, mtimeMs: f.mtimeMs };
      if (c.conf === "none" || c.kind === "zip") { items.push({ kind: "read", ...base, pi: p.pi }); continue; }
      if (c.kind === "product_data") continue; // belongs to the product, not the order (later)
      if (!SLOTS[c.kind]) { // no slot of its own: "Other" on the order, labelled with what it is
        c.why = c.kind === "art_other" ? c.why : KIND_NL[c.kind] ?? c.why; c.kind = "other"; if (c.conf === "low") c.conf = "mid";
      }
      const meta = SLOTS[c.kind];
      if (meta.terms && term && !meta.terms.includes(term)) {
        items.push({ kind: "question", ...base, pi: p.pi, text: `"${f.rel}" lijkt ${KIND_NL[c.kind]}, maar dat vak bestaat niet bij ${term}. Welk vak?` }); continue;
      }
      if (meta.terms && !term) { items.push({ kind: "wait", folder, file: f.abs, name: f.rel, slot: c.kind, reason: "EXW of FOB nog onbekend" }); continue; }
      if (c.conf === "low") {
        items.push({ kind: "question", ...base, pi: p.pi, text: `"${f.rel}": ${c.why}. Waar hoort het?` }); continue;
      }
      const t = resolveTarget(c.kind, p.pi, c.ourPo, snap, new Set(order ? [] : [p.pi]));
      if ("wait" in t) { items.push({ kind: "wait", folder, file: f.abs, name: f.rel, slot: c.kind, reason: t.wait }); continue; }
      // In the trial period, "likely" documents are placed but listed for checking.
      items.push({ kind: "upload", ...base, pi: p.pi, slot: c.kind, why: c.why, conf: c.conf, ourPo: c.ourPo, check: c.conf === "mid" && trial });
    }
  }
  return { created: today, root, items };
}

export function summarize(plan: Plan): string {
  const n = (k: Item["kind"]) => plan.items.filter(i => i.kind === k).length;
  return `nieuwe orders: ${n("create_order")} | uploaden: ${n("upload")} | te lezen: ${n("read")} | vragen: ${n("question")} | wachten: ${n("wait")}`;
}
