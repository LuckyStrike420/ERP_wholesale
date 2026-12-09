// Talks to Supabase as the agent's own user, so row security and the audit log apply. Only fetch, no SDK.
import fs from "node:fs";
import path from "node:path";

export const SUPABASE_URL = "https://pliesnqauuhraskygnqj.supabase.co";
export const PUBLISHABLE_KEY = "sb_publishable_F6Dpllpy-jR-BJbm471_Zg_76zL_pzN"; // public by design

/** What apply.ts needs; tests pass a fake. */
export interface Api {
  insert<T = any>(table: string, row: Record<string, unknown> | Record<string, unknown>[]): Promise<T[]>;
  upload(storagePath: string, file: string, mime: string): Promise<void>;
  removeFile(storagePath: string): Promise<void>;
}
export interface ReadApi { select<T = any>(table: string, query: string): Promise<T[]> }

export async function signIn(email: string, password: string): Promise<{ token: string; userId: string }> {
  const r = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { apikey: PUBLISHABLE_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) });
  const j: any = await r.json();
  if (!r.ok) throw new Error(`Inloggen als agent mislukt: ${j.msg ?? j.error_description ?? r.status}`);
  return { token: j.access_token, userId: j.user.id };
}

export function supabaseApi(token: string): Api & ReadApi {
  const h = { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${token}` };
  const check = async (r: Response, what: string) => { if (!r.ok) throw new Error(`${what}: ${r.status} ${(await r.text()).slice(0, 300)}`); return r; };
  return {
    async select(table, query) {
      const rows: any[] = [];
      for (let from = 0; ; from += 1000) { // PostgREST caps a response at 1000 rows
        const r = await check(await fetch(`${SUPABASE_URL}/rest/v1/${table}?${query}`, { headers: { ...h, Range: `${from}-${from + 999}` } }), `lezen ${table}`);
        const page = await r.json() as any[]; rows.push(...page);
        if (page.length < 1000) return rows;
      }
    },
    async insert(table, row) {
      const r = await check(await fetch(`${SUPABASE_URL}/rest/v1/${table}`, { method: "POST",
        headers: { ...h, "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify(row) }), `opslaan ${table}`);
      return r.json() as Promise<any[]>;
    },
    async upload(storagePath, file, mime) {
      await check(await fetch(`${SUPABASE_URL}/storage/v1/object/documents/${storagePath.split("/").map(encodeURIComponent).join("/")}`, {
        method: "POST", headers: { ...h, "Content-Type": mime, "x-upsert": "false" }, body: fs.readFileSync(file) }), `uploaden ${path.basename(file)}`);
    },
    async removeFile(storagePath) {
      await fetch(`${SUPABASE_URL}/storage/v1/object/documents`, { method: "DELETE", headers: { ...h, "Content-Type": "application/json" }, body: JSON.stringify({ prefixes: [storagePath] }) });
    },
  };
}

export function readEnv(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!fs.existsSync(file)) return out;
  for (const l of fs.readFileSync(file, "utf8").split("\n")) { const i = l.indexOf("="); if (i > 0) out[l.slice(0, i).trim()] = l.slice(i + 1).replace(/\r$/, ""); }
  return out;
}

const MIME: Record<string, string> = { ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".rtf": "application/rtf", ".zip": "application/zip", ".ai": "application/postscript" };
export const mimeOf = (f: string) => MIME[path.extname(f).toLowerCase()] ?? "application/octet-stream";

/** Same shape as the web app's paths: <table>/<id>/<8 hex>-<safe name>. */
export function storagePathFor(table: string, id: string, fileName: string, rand: string): string {
  const safe = fileName.normalize("NFKD").replace(/[^\w.\-]+/g, "_").replace(/_+/g, "_").slice(-120);
  return `${table}/${id}/${rand}-${safe}`;
}
