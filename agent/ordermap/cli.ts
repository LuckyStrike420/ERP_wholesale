// Ordermap-agent command line. Used by the scheduled Claude task (see README.md).
//   npx tsx agent/ordermap/cli.ts scan                 -> writes a plan, prints what needs reading
//   npx tsx agent/ordermap/cli.ts context [customerId] -> customers, products and prices, for filling in new orders
//   npx tsx agent/ordermap/cli.ts apply <plan> [--dry-run]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findBase, findOpenOrdersRoot, readOrderFolders } from "./scan.ts";
import { buildPlan, summarize, type Config, type Plan, type Snapshot, type State } from "./plan.ts";
import { applyPlan } from "./apply.ts";
import { readEnv, signIn, supabaseApi, type ReadApi } from "./api.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const HOME = path.join(os.homedir(), ".ordermap-agent");
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const readJson = <T,>(f: string, dflt: T): T => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : dflt);
const writeJson = (f: string, v: unknown) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 1)); };

function config(): Config {
  const c = readJson<Partial<Config>>(path.join(HOME, "config.json"), {});
  return { ...c, base: c.base || findBase(path.join(os.homedir(), "Library/CloudStorage")) };
}
const statePath = path.join(HOME, "state.json");

async function login() {
  // the agent's own login lives outside the repo, so editing the repo's .env cannot remove it
  const env = { ...readEnv(path.join(REPO, ".env")), ...readEnv(path.join(HOME, "agent.env")), ...process.env };
  if (!env.AGENT_EMAIL || !env.AGENT_PASSWORD) throw new Error(`AGENT_EMAIL en AGENT_PASSWORD ontbreken in ${path.join(HOME, "agent.env")}`);
  const { token, userId } = await signIn(env.AGENT_EMAIL, env.AGENT_PASSWORD);
  return { api: supabaseApi(token), userId };
}

async function snapshot(db: ReadApi): Promise<Snapshot & { products: { id: string }[] }> {
  const [customers, orders, purchaseOrders, orderPos, shipmentOrders, attachments, products] = await Promise.all([
    db.select("customers", "select=id,name"),
    db.select("sales_orders", "select=id,pi_number,customer_id,customer_po,status,order_type,incoterm"),
    db.select("purchase_orders", "select=id,po_number"),
    db.select("sales_order_lines", "select=sales_order_id,purchase_order_id&purchase_order_id=not.is.null"),
    db.select("shipment_orders", "select=shipment_id,sales_order_id"),
    db.select("attachments", "select=entity_table,entity_id,file_name"),
    db.select("products", "select=id"),
  ]);
  return { customers, orders, purchaseOrders, orderPos, shipmentOrders, attachments, products };
}

function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const lock = path.join(HOME, "run.lock");
  fs.mkdirSync(HOME, { recursive: true });
  if (fs.existsSync(lock) && Date.now() - fs.statSync(lock).mtimeMs < 2 * 3600_000) throw new Error("De agent draait al (run.lock). Wacht of verwijder het bestand als hij is vastgelopen.");
  fs.writeFileSync(lock, String(process.pid));
  return fn().finally(() => fs.rmSync(lock, { force: true }));
}

async function scan() {
  const cfg = config(), root = findOpenOrdersRoot(cfg.base), { api } = await login();
  const snap = await snapshot(api), state = readJson<State>(statePath, { processed: {}, asked: {} });
  const plan = buildPlan(readOrderFolders(root), snap, state, cfg, root, today());
  const file = path.join(HOME, "plans", `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeJson(file, plan);
  const name = (id: string | null) => snap.customers.find(c => c.id === id)?.name ?? "?";
  console.log(`Map: ${root}\nPlan: ${file}\n${summarize(plan)}\n`);
  for (const i of plan.items) {
    if (i.kind === "create_order") console.log(`NIEUWE ORDER PI ${i.pi} (${i.customer}, ${i.term ?? "EXW/FOB?"}) klant: ${i.customer_id ? name(i.customer_id) : `kies uit ${i.customer_candidates.map(name).join(" / ") || "geen match"}`}\n  lees: ${i.read_files.join("\n        ") || "(geen PO-bestand gevonden)"}`);
    if (i.kind === "read") console.log(`LEZEN PI ${i.pi ?? "?"}: ${i.file}`);
  }
}

async function context(customerId?: string) {
  const { api } = await login();
  const [customers, products, prices] = await Promise.all([
    api.select("customers", "select=id,name,default_incoterm&order=name"),
    api.select("products", "select=id,name,sku&order=name"),
    api.select("price_agreements", `select=product_id,customer_id,order_type,sale_price,valid_from,valid_to${customerId ? `&or=(customer_id.eq.${customerId},customer_id.is.null)` : "&customer_id=is.null"}`),
  ]);
  console.log(JSON.stringify({ customers, products, prices }, null, 1));
}

async function apply(planFile: string, dryRun: boolean) {
  const cfg = config(), { api, userId } = await login();
  const plan = readJson<Plan>(planFile, null as unknown as Plan);
  const snap = await snapshot(api), state = readJson<State>(statePath, { processed: {}, asked: {} });
  const res = await applyPlan(plan, api, snap, state, { ...cfg, assignee: cfg.assignee }, { dryRun, today: today() });
  if (!dryRun) { writeJson(statePath, state); writeJson(path.join(HOME, "runs", `${path.basename(planFile)}`), { plan: planFile, agent: userId, ...res }); }
  console.log(`${dryRun ? "DROOGTEST — niets opgeslagen\n" : ""}Nieuwe klanten: ${res.newCustomers.length}${res.newCustomers.map(c => `\n  ${c.name} (map ${c.folder}, uit ${c.from})`).join("")}
Concept-orders: ${res.created.length}\n${res.created.map(c => `  PI ${c.pi} ${c.customer} (${c.lines} regels)`).join("\n")}
Documenten geüpload: ${res.uploaded.length}\nTaken met vragen: ${res.tasks.length} (${res.tasks.reduce((a, t) => a + t.questions, 0)} vragen)\n${res.tasks.map(t => `  ${t.title}`).join("\n")}\nNIET GEKOPPELD (geen taak mogelijk, staat alleen in dit rapport; migratie 0046 nog niet toegepast?): ${res.unlinked.map(u => `${u.customer} (${u.questions.length})`).join(", ") || "geen"}${res.unlinked.flatMap(u => u.questions.map(q => `\n  ${u.customer}: ${q}`)).join("")}
Wacht op inkooporder/zending: ${res.waiting.length}\nProblemen: ${res.problems.length}\n${res.problems.map(p => `  ${p}`).join("\n")}`);
  const notIn = plan.items.filter(i => i.kind === "create_order" && !res.created.some(c => c.pi === i.pi)).map(i => `PI ${(i as { pi: string }).pi}`);
  console.log(`Orders uit de map die nog niet in het systeem staan: ${notIn.length}${notIn.length ? ` (${notIn.join(", ")})` : ""}`);
  if (res.problems.length) process.exitCode = 2;
}

const [cmd, arg, flag] = process.argv.slice(2);
const run = cmd === "scan" ? () => withLock(scan) : cmd === "context" ? () => context(arg) : cmd === "apply" && arg ? () => withLock(() => apply(arg, flag === "--dry-run")) : null;
if (!run) { console.error("Gebruik: scan | context [klant-id] | apply <plan.json> [--dry-run]"); process.exit(1); }
run().catch(e => { console.error((e as Error).message); process.exit(1); });
