import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { classifyFile, parseFolderName, matchCustomer } from "../agent/ordermap/rules.ts";
import { findBase, findOpenOrdersRoot, readOrderFolders } from "../agent/ordermap/scan.ts";
import { buildPlan, type Snapshot, type State } from "../agent/ordermap/plan.ts";
import { applyPlan } from "../agent/ordermap/apply.ts";
import type { Api } from "../agent/ordermap/api.ts";

const kind = (rel: string, folder = "PO038821 - PI 26169 - CLC OLM PO3012200") => classifyFile(rel, parseFolderName(folder))?.kind;

test("folder names give PI, PO and delivery term", () => {
  assert.deepEqual(parseFolderName("PO 5926 - PI 26193 - Fluidity EXW"), { pi: "26193", po: "5926", invoice: null, term: "EXW" });
  assert.deepEqual(parseFolderName("20260157 Brightline PO 6790 - PI 26136 - Saniskin 12.000 pcs (DE PO5440)"), { pi: "26136", po: "6790", invoice: "20260157", term: null });
  assert.equal(parseFolderName("PO 267200258 - PI 2619x - RMS 20FT").pi, null);
  assert.equal(parseFolderName("PI 267 - PO015941").pi, null);
});

test("file names map to the right document slot", () => {
  assert.equal(kind("PO038821.pdf"), "customer_po");
  assert.equal(kind("PI 26169 - PO 038821 - CLC OLM.pdf"), "our_pi");
  assert.equal(kind("REV PI 26169 - PO 038821 - CLC OLM.pdf"), "our_pi");
  assert.equal(kind("PO 2792 - CLC OLM.pdf"), "our_po");
  assert.equal(kind("REV PO 2792 - CLC OLM.pdf"), "our_po");
  assert.equal(kind("RF-PI260056_YP PO#2792_OLM CLC 1x20GP.pdf"), "supplier_pi");
  assert.equal(kind("RF-CI260055_YP PO#2791_OLM CLC 1x20GP.pdf"), "supplier_ci");
  assert.equal(kind("Acme Dep 26169.pdf"), "customer_deposit_payment");
  assert.equal(kind("YP Dep 260056.pdf"), "our_deposit_payment");
  assert.equal(kind("Payment Scheme 38821.xlsx"), "other");
  assert.equal(kind("CLEVER CANE MEDICAL-JP-PO3012200/CLEVER CANE MEDICAL Short JP/Clever-Cane-Short-MC-shipmark 68.5-78.5CM.jpg"), "art_shipping_marks");
  assert.equal(kind("CLEVER CANE MEDICAL-JP-PO3012200/CLEVER CANE MEDICAL Medium JP/Instruction Manaual 210x290mm 2026.4.22.jpg"), "art_manual");
  assert.equal(kind("PL 26184.pdf", "PO 4500207588 - PI 26184 - CLC"), "packing_list");
  assert.equal(kind("CMR 26184.pdf", "PO 4500207588 - PI 26184 - CLC"), "cmr");
  assert.equal(kind("Order 4500207588.pdf", "PO 4500207588 - PI 26184 - CLC"), "customer_po");
  assert.equal(kind("20260191.pdf", "PO 4500207588 - PI 26184 - CLC"), "commercial_invoice");
  assert.equal(kind("Ophaal bewijs.png", "PO 4500207588 - PI 26184 - CLC"), "pol");
  assert.equal(kind("doc00594020261126130601.pdf", "PO 5926 - PI 26193 - Fluidity EXW"), "unknown");
  assert.equal(kind("CM2910202601.pdf", "PO 267500847 - PI 26179 - Kelton"), "supplier_pi");
  assert.equal(kind(".DS_Store"), undefined);
  // A customer PO that looks like ours (Lambda PO 2765) stays the customer's
  assert.equal(kind("PO 2765 - Lambda.pdf", "PO 2765 - PI 26187 - Clever Cane"), "customer_po");
});

test("folder customer names match system customers", () => {
  const cs = [{ id: "g", name: "Nova GmbH" }, { id: "t", name: "Tau SP. z.o.o." }, { id: "n", name: "Kappa Direct LLC" }, { id: "h", name: "Harbor TV (Group) Ltd." }];
  assert.deepEqual(matchCustomer("Nova", cs), ["g"]);
  assert.deepEqual(matchCustomer("Tau", cs), ["t"]);
  assert.deepEqual(matchCustomer("Kappa Direct", cs), ["n"]);
  assert.deepEqual(matchCustomer("Harbor", cs), ["h"]);
  assert.deepEqual(matchCustomer("Onbekend BV", cs), []);
  assert.deepEqual(matchCustomer("Acme - OLM", cs, { "Acme - OLM": "j" }), ["j"]);
});

function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "ordermap-"));
  const put = (rel: string, body = "x") => { const f = path.join(base, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
  put("YP 2026/Openstaande orders/Nova/PO 5926 - PI 26193 - Fluidity EXW/doc0059.pdf");
  put("YP 2026/Openstaande orders/Nova/PO 5926 - PI 26193 - Fluidity EXW/PI 26193 - PO 5926 - eZwell Fluidity.pdf");
  put("YP 2026/Openstaande orders/Acme - OLM/PO038821 - PI 26169 - CLC OLM/PO038821.pdf");
  put("YP 2026/Openstaande orders/Acme - OLM/PO038821 - PI 26169 - CLC OLM/Acme Dep 26169.pdf");
  put("YP 2026/Openstaande orders/Acme - OLM/PO038821 - PI 26169 - CLC OLM/PO 2792 - CLC OLM.pdf");
  put("YP 2026/Openstaande orders/Acme - OLM/PO038821 - PI 26169 - CLC OLM/Payment Scheme.xlsx");
  put("YP 2026/Openstaande orders/Omega/PO 267500847 - PI 26179 - Kelton FOB/PI 26179 - PO 267500847 - Kelton.pdf");
  put("YP 2026/Openstaande orders/Nova/PO 4903 - Kelton Power Grip Handle EXW/Order.pdf");
  put("YP 2026/Openstaande orders/Brightline/Overzicht.xlsx");
  put("YP 2026/Openstaande orders/Acme - OLM/PO038821 - PI 26169 - CLC OLM/NJ Design Factuur 26054.pdf");
  put("YP 2026/Openstaande orders/Acme - OLM/PO038821 - PI 26169 - CLC OLM/Pallet info SS.docx");
  return { base, root: path.join(base, "YP 2026/Openstaande orders") };
}
const snap = (): Snapshot & { products: { id: string }[] } => ({
  customers: [{ id: "c-nova", name: "Nova GmbH" }, { id: "c-acme", name: "Acme Direct" }, { id: "c-omega", name: "Omega BV" }, { id: "c-delta", name: "Delta Plus" }, { id: "c-intel", name: "Brightline" }],
  orders: [{ id: "o-26169", pi_number: "26169", customer_id: "c-acme", customer_po: "038821", status: "ready_to_ship", order_type: "FOB", incoterm: "FOB" },
    { id: "o-26179", pi_number: "26179", customer_id: "c-delta", customer_po: "01/2026", status: "completed", order_type: "EXW", incoterm: "EXW" }],
  purchaseOrders: [{ id: "po-2792", po_number: "2792" }],
  orderPos: [{ sales_order_id: "o-26169", purchase_order_id: "po-2792" }],
  shipmentOrders: [],
  attachments: [{ entity_table: "sales_orders", entity_id: "o-26169", file_name: "PO038821.pdf" }],
  products: [{ id: "p-fluid" }],
});
const cfg = { base: "", customers: { "Acme - OLM": "c-acme" } };
const empty = (): State => ({ processed: {}, asked: {} });

test("the newest year folder is used", () => {
  const { base } = fixture();
  fs.mkdirSync(path.join(base, "YP 2027/Openstaande orders"), { recursive: true });
  assert.ok(findOpenOrdersRoot(base).endsWith(path.join("YP 2027", "Openstaande orders")));
});

test("the synced folder is found after OneDrive renames it", () => {
  const cloud = fs.mkdtempSync(path.join(os.tmpdir(), "cloud-"));
  fs.mkdirSync(path.join(cloud, "OneDrive-YOURPRODUCTSB.V-Algemeen-Digitaleadministratie/Your Products BV/YP 2026/Openstaande orders"), { recursive: true });
  fs.mkdirSync(path.join(cloud, "OneDrive-YOURPRODUCTSB.V-Algemeen-General"), { recursive: true });
  assert.ok(findBase(cloud).endsWith(path.join("OneDrive-YOURPRODUCTSB.V-Algemeen-Digitaleadministratie", "Your Products BV")));
  const old = fs.mkdtempSync(path.join(os.tmpdir(), "cloud-"));
  fs.mkdirSync(path.join(old, "OneDrive-SharedLibraries-X/Algemeen - Digitale administratie/Your Products BV/YP 2026/Openstaande orders"), { recursive: true });
  assert.ok(findBase(old).includes("Algemeen - Digitale administratie"));
  assert.throws(() => findBase(fs.mkdtempSync(path.join(os.tmpdir(), "cloud-"))), /Geen/);
});

test("plan: new orders, uploads, waits and questions", () => {
  const { root } = fixture();
  const plan = buildPlan(readOrderFolders(root), snap(), empty(), cfg, root, "2026-12-10");
  const by = (k: string) => plan.items.filter(i => i.kind === k) as any[];
  // Nova 26193 is new: draft order with the scan to read
  const co = by("create_order");
  assert.equal(co.length, 1);
  assert.equal(co[0].pi, "26193"); assert.equal(co[0].customer_id, "c-nova"); assert.equal(co[0].term, "EXW");
  assert.ok(co[0].read_files.some((f: string) => f.endsWith("doc0059.pdf")));
  // 26169: deposit on the order, our PO on PO 2792; the customer PO was already uploaded
  const up = by("upload").map(u => `${u.pi}:${u.slot}`).sort();
  assert.deepEqual(up, ["26169:customer_deposit_payment", "26169:other", "26169:other", "26169:our_po", "26193:our_pi"]);
  assert.ok(!plan.items.some(i => "name" in i && i.name === "Pallet info SS.docx"), "pallet info belongs to the product");
  // 26179 belongs to another customer in the system: asked, nothing uploaded
  const qs = by("question").map(q => q.text);
  assert.ok(qs.some(t => t.includes("PI 26179") && t.includes("Delta Plus")));
  assert.ok(qs.some(t => t.includes("PO 4903") || t.includes("geen PI-nummer")));
  assert.ok(qs.some(t => t.includes("Overzicht.xlsx")));
  assert.ok(by("read").some(r => r.name === "doc0059.pdf"));
});

test("trial period: likely documents are placed but listed for checking", () => {
  const { root } = fixture();
  fs.writeFileSync(path.join(root, "Nova/PO 5926 - PI 26193 - Fluidity EXW/bewijs-van-betaling.pdf"), "x");
  const during = buildPlan(readOrderFolders(root), snap(), empty(), { ...cfg, trialUntil: "2026-12-23" }, root, "2026-12-10");
  const after = buildPlan(readOrderFolders(root), snap(), empty(), { ...cfg, trialUntil: "2026-12-23" }, root, "2026-12-24");
  const item = (p: typeof during) => p.items.find(i => i.kind === "upload" && i.name === "bewijs-van-betaling.pdf") as any;
  assert.equal(item(during).check, true);
  assert.equal(item(after).check, false);
});

function fakeApi() {
  const calls: { op: string; table?: string; row?: any; path?: string }[] = [];
  let n = 0;
  const api: Api = {
    async insert(table, row) { calls.push({ op: "insert", table, row }); return (Array.isArray(row) ? row : [row]).map(() => ({ id: `${table}-${++n}` })) as any; },
    async upload(p) { calls.push({ op: "upload", path: p }); },
    async removeFile(p) { calls.push({ op: "remove", path: p }); },
  };
  return { api, calls };
}

test("apply: creates the draft, uploads to it, and files one task per folder", async () => {
  const { root } = fixture();
  const s = snap(), state = empty();
  const plan = buildPlan(readOrderFolders(root), s, state, cfg, root, "2026-12-10");
  const co = plan.items.find(i => i.kind === "create_order")!;
  Object.assign(co, { decision: "create", po_date: "2026-11-26", lines: [{ product_id: "p-fluid", quantity: 464, unit_price: 9.54 }] });
  const { api, calls } = fakeApi();
  const res = await applyPlan(plan, api, s, state, { ...cfg, assignee: "u-sander" }, { today: "2026-12-10", rand: () => "abcd1234" });

  const order = calls.find(c => c.table === "sales_orders")!.row;
  assert.equal(order.status, "draft"); assert.equal(order.pi_number, "26193"); assert.equal(order.customer_id, "c-nova"); assert.equal(order.order_type, "EXW");
  assert.equal(calls.find(c => c.table === "sales_order_lines")!.row[0].quantity, 464);
  assert.deepEqual(res.created, [{ pi: "26193", customer: "Nova", lines: 1 }]);
  // our PI goes onto the new draft; the deposit onto 26169; our PO onto PO 2792
  const att = calls.filter(c => c.table === "attachments").map(c => `${c.row.entity_id}:${c.row.slot}`).sort();
  assert.deepEqual(att, ["o-26169:customer_deposit_payment", "o-26169:other", "o-26169:other", "po-2792:our_po", "sales_orders-1:our_pi"]);
  assert.ok(calls.some(c => c.table === "attachments" && c.row.doc_type === "Other: factuur van leverancier/dienst"));
  assert.ok(calls.filter(c => c.op === "upload").every(c => /^(sales_orders|purchase_orders)\/[^/]+\/abcd1234-/.test(c.path!)));
  // tasks: one per customer, linked to the order or customer, assigned to Sander
  const tasks = calls.filter(c => c.table === "tasks").map(c => c.row);
  assert.equal(new Set(tasks.map(t => t.title)).size, tasks.length);
  assert.ok(tasks.length >= 2 && tasks.length <= 4);
  assert.ok(tasks.some(t => t.customer_id === "c-nova" && t.details.includes("PO 4903")));
  assert.ok(tasks.every(t => t.assigned_to === "u-sander" && (t.sales_order_id || t.customer_id)));
  assert.ok(tasks.some(t => t.sales_order_id === "o-26179" && t.details.includes("Delta Plus")));
  // nothing is asked or uploaded twice on the next run
  const again = buildPlan(readOrderFolders(root), s, state, cfg, root, "2026-12-11");
  assert.equal(again.items.filter(i => i.kind === "upload" || i.kind === "question").length, 0);
});

test("apply: an incomplete new order is asked, not created; dry run writes nothing", async () => {
  const { root } = fixture();
  const s = snap(), state = empty();
  const plan = buildPlan(readOrderFolders(root), s, state, cfg, root, "2026-12-10");
  Object.assign(plan.items.find(i => i.kind === "create_order")!, { decision: "create", lines: [{ product_id: "p-unknown", quantity: 1, unit_price: 1 }] });
  const { api, calls } = fakeApi();
  const res = await applyPlan(plan, api, s, state, cfg, { today: "2026-12-10" });
  assert.equal(calls.some(c => c.table === "sales_orders"), false);
  assert.ok(calls.some(c => c.table === "tasks" && c.row.details.includes("onvolledig")));
  assert.equal(res.created.length, 0);

  const dry = fakeApi();
  await applyPlan(buildPlan(readOrderFolders(root), snap(), empty(), cfg, root, "2026-12-10"), dry.api, snap(), empty(), cfg, { today: "2026-12-10", dryRun: true });
  assert.equal(dry.calls.length, 0);
});

test("apply: an unknown customer is created once from our PI and reused", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "ordermap-"));
  const root = path.join(base, "YP 2026/Openstaande orders");
  for (const [dir, file] of [["PO 6843 - PI 26151 - Saniskin EXW", "PI 26151 - PO 6843 - Saniskin.pdf"], ["PO 6835 - PI 26150 - Saniskin EXW", "PI 26150 - PO 6835 - Saniskin.pdf"]]) {
    fs.mkdirSync(path.join(root, "Zeta Shop Direct", dir), { recursive: true });
    fs.writeFileSync(path.join(root, "Zeta Shop Direct", dir, file), "x");
  }
  fs.writeFileSync(path.join(root, "Zeta Shop Direct", "Overzicht.xlsx"), "x");
  const s = snap(), state = empty();
  const plan = buildPlan(readOrderFolders(root), s, state, cfg, root, "2026-12-10");
  const orders = plan.items.filter(i => i.kind === "create_order") as any[];
  assert.equal(orders.length, 2);
  assert.ok(orders.every(o => o.customer_id === null && o.read_files.some((f: string) => /PI 2615[01]/.test(f))), "our PI is offered for reading");
  for (const o of orders) Object.assign(o, { decision: "create", new_customer: { name: "Zeta Shop Direct Ltd", city: "Miami", country: "USA", source: `PI ${o.pi}` },
    lines: [{ product_id: "p-fluid", quantity: 10, unit_price: 1 }] });
  const { api, calls } = fakeApi();
  const res = await applyPlan(plan, api, s, state, { ...cfg, assignee: "u" }, { today: "2026-12-10" });
  const made = calls.filter(c => c.table === "customers");
  assert.equal(made.length, 1);
  assert.equal(made[0].row.name, "Zeta Shop Direct Ltd");
  const cid = "customers-1";
  assert.ok(calls.filter(c => c.table === "sales_orders").every(c => c.row.customer_id === cid));
  assert.equal(res.created.length, 2);
  assert.equal(state.customers!["Zeta Shop Direct"], cid);
  // the loose file is now linked to the new customer instead of only being reported
  assert.equal(res.unlinked.length, 0);
  assert.ok(calls.some(c => c.table === "tasks" && c.row.customer_id === cid));
});

test("apply: questions without a customer and run errors become tasks, errors only once", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "ordermap-"));
  const root = path.join(base, "YP 2026/Openstaande orders");
  fs.mkdirSync(path.join(root, "Sigma TV"), { recursive: true });
  fs.writeFileSync(path.join(root, "Sigma TV", "Overzicht.xlsx"), "x");
  const s = snap(), state = empty();
  const plan = buildPlan(readOrderFolders(root), s, state, cfg, root, "2026-12-10");
  const failing = fakeApi();
  failing.api.upload = async () => { throw new Error("opslag niet bereikbaar"); };
  fs.writeFileSync(path.join(base, "PI 26169.pdf"), "x");
  const up = { kind: "upload", folder: "x", customer: "Acme - OLM", pi: "26169", name: "PI 26169.pdf", file: path.join(base, "PI 26169.pdf"), size: 1, mtimeMs: 1, slot: "our_pi", why: "", conf: "high" };
  plan.items.push(up as any);
  const run = async (api: Api) => applyPlan(plan, api, s, state, { ...cfg, assignee: "u" }, { today: "2026-12-10" });
  const res = await run(failing.api);
  const tasks = failing.calls.filter(c => c.table === "tasks").map(c => c.row);
  const tek = tasks.find(t => /Sigma TV/.test(t.title));
  assert.ok(tek && /klant niet in het systeem/.test(tek.title) && !tek.customer_id && !tek.sales_order_id, "unlinked task without a link");
  const err = tasks.find(t => /fout/.test(t.title));
  assert.ok(err && !err.customer_id && /opslag niet bereikbaar/.test(err.details), "error task");
  assert.equal(res.unlinked.length, 0);
  // next run, same error: not reported again
  const again = fakeApi(); again.api.upload = failing.api.upload;
  await run(again.api);
  assert.ok(!again.calls.some(c => c.table === "tasks" && /fout/.test(c.row.title)));
  // before 0046 the database refuses a task without a link: it stays in the report
  const old = fakeApi();
  old.api.insert = async (t, r: any) => { if (t === "tasks" && !r.customer_id && !r.sales_order_id) throw new Error("violates check constraint"); return [{ id: "x" }] as any; };
  const res2 = await applyPlan(buildPlan(readOrderFolders(root), s, empty(), cfg, root, "2026-12-10"), old.api, s, empty(), { ...cfg, assignee: "u" }, { today: "2026-12-10" });
  assert.deepEqual(res2.unlinked.map(u => u.customer), ["Sigma TV"]);
});

test("apply: a new order that could not be created is asked only once", async () => {
  const { root } = fixture();
  const s = snap(), state = empty();
  const mk = () => buildPlan(readOrderFolders(root), s, state, cfg, root, "2026-12-10");
  const first = fakeApi();
  await applyPlan(mk(), first.api, s, state, { ...cfg, assignee: "u" }, { today: "2026-12-10" });
  const asked = (c: typeof first.calls) => c.filter(x => x.table === "tasks").some(x => /Nieuwe order PI 26193/.test(x.row.details));
  assert.ok(asked(first.calls));
  const second = fakeApi();
  await applyPlan(mk(), second.api, s, state, { ...cfg, assignee: "u" }, { today: "2026-12-11" });
  assert.ok(!asked(second.calls));
});
