// Reads the order folders from disk. No decisions here: see plan.ts.
import fs from "node:fs";
import path from "node:path";

export interface DiskFile { rel: string; abs: string; size: number; mtimeMs: number }
export interface DiskFolder { customer: string; name: string | null; abs: string; files: DiskFile[] }

/** The synced "…/Your Products BV" folder. OneDrive renames its sync folders now and then, so look for it instead of fixing one path. */
export function findBase(cloudStorage: string): string {
  const candidates: string[] = [];
  for (const lib of fs.existsSync(cloudStorage) ? fs.readdirSync(cloudStorage) : []) {
    if (!/onedrive/i.test(lib)) continue;
    const libDir = path.join(cloudStorage, lib);
    for (const p of [path.join(libDir, "Your Products BV"), path.join(libDir, "Algemeen - Digitale administratie", "Your Products BV")])
      if (fs.existsSync(p) && fs.readdirSync(p).some(n => /^YP \d{4}$/.test(n) && fs.existsSync(path.join(p, n, "Openstaande orders")))) candidates.push(p);
  }
  if (candidates.length !== 1) throw new Error(candidates.length ? `Meerdere ordermappen gevonden: ${candidates.join(" | ")}. Zet "base" in config.json.` : `Geen "Your Products BV/YP <jaar>/Openstaande orders" gevonden in ${cloudStorage}. Is de SharePoint-bibliotheek gesynchroniseerd?`);
  return candidates[0];
}

/** The newest "YP <year>/Openstaande orders" under `base` ("…/Your Products BV"). */
export function findOpenOrdersRoot(base: string): string {
  const years = fs.readdirSync(base).map(n => n.match(/^YP (\d{4})$/)?.[1]).filter((y): y is string => !!y)
    .filter(y => fs.existsSync(path.join(base, `YP ${y}`, "Openstaande orders"))).sort();
  if (!years.length) throw new Error(`Geen "YP <jaar>/Openstaande orders" gevonden in ${base}`);
  return path.join(base, `YP ${years.at(-1)}`, "Openstaande orders");
}

function walk(dir: string, rel = ""): DiskFile[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const abs = path.join(dir, e.name), r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) return walk(abs, r);
    if (!e.isFile()) return [];
    const st = fs.statSync(abs);
    return [{ rel: r, abs, size: st.size, mtimeMs: Math.round(st.mtimeMs) }];
  });
}

/** One entry per order folder, plus one per customer for loose files (name null). */
export function readOrderFolders(root: string): DiskFolder[] {
  const out: DiskFolder[] = [];
  for (const c of fs.readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith("."))) {
    const cdir = path.join(root, c.name);
    const entries = fs.readdirSync(cdir, { withFileTypes: true });
    const loose = entries.filter(e => e.isFile() && !e.name.startsWith(".") && e.name !== "Icon\r")
      .map(e => { const abs = path.join(cdir, e.name), st = fs.statSync(abs); return { rel: e.name, abs, size: st.size, mtimeMs: Math.round(st.mtimeMs) }; });
    if (loose.length) out.push({ customer: c.name, name: null, abs: cdir, files: loose });
    for (const d of entries.filter(e => e.isDirectory() && !e.name.startsWith(".")))
      out.push({ customer: c.name, name: d.name, abs: path.join(cdir, d.name), files: walk(path.join(cdir, d.name)) });
  }
  return out;
}
