// Naming rules for the order folders in SharePoint ("YP <year>/Openstaande orders").
// Folder:  <customer>/<[invoice nr] [customer] PO <nr> - PI <nr> - <products> [EXW|FOB]>
// Files:   recognised by their name; anything unclear is asked, never guessed.

export type Confidence = "high" | "mid" | "low" | "none";
export type StoredOn = "order" | "purchase_order" | "shipment";

export interface ParsedFolder { pi: string | null; po: string | null; invoice: string | null; term: "EXW" | "FOB" | null }
export interface Classified { kind: string; why: string; conf: Confidence; ourPo?: string }

/** Document slots of the system ("doc_slots"), with where each one is stored. Kinds not listed here have no slot. */
export const SLOTS: Record<string, { label: string; on: StoredOn; terms?: ("EXW" | "FOB")[] }> = {
  customer_po: { label: "Customer PO", on: "order" },
  our_pi: { label: "Our PI", on: "order" },
  commercial_invoice: { label: "Our commercial invoice", on: "order" },
  packing_list: { label: "Packing list", on: "order" },
  payment_proof: { label: "Customer payment proof", on: "order", terms: ["EXW"] },
  customer_deposit_payment: { label: "Customer deposit payment", on: "order", terms: ["FOB"] },
  customer_balance_payment: { label: "Customer balance payment", on: "order", terms: ["FOB"] },
  pol: { label: "Proof of delivery", on: "order", terms: ["EXW"] },
  transport_invoice: { label: "Transport invoice", on: "order" },
  other: { label: "Other", on: "order" },
  our_po: { label: "Our PO", on: "purchase_order" },
  supplier_pi: { label: "Supplier PI", on: "purchase_order" },
  supplier_ci: { label: "Supplier commercial invoice", on: "purchase_order" },
  our_deposit_payment: { label: "Our deposit payment", on: "purchase_order", terms: ["FOB"] },
  our_balance_payment: { label: "Our balance payment", on: "purchase_order", terms: ["FOB"] },
  bl: { label: "Draft bill of lading", on: "shipment", terms: ["FOB"] },
  telex_bl: { label: "Telex bill of lading", on: "shipment", terms: ["FOB"] },
  cmr: { label: "CMR / waybill", on: "shipment", terms: ["EXW"] },
  art_master_carton: { label: "Master carton", on: "purchase_order" },
  art_inner_carton: { label: "Inner carton", on: "purchase_order" },
  art_retail_box: { label: "Retail box / gift box", on: "purchase_order" },
  art_manual: { label: "Instruction manual", on: "purchase_order" },
  art_rating_label: { label: "Rating label", on: "purchase_order" },
  art_product_print: { label: "Logo / print on the product", on: "purchase_order" },
  art_barcode: { label: "Barcode / EAN label", on: "purchase_order" },
  art_warning_label: { label: "Warning & safety labels", on: "purchase_order" },
  art_warranty_card: { label: "Warranty card / insert", on: "purchase_order" },
  art_shipping_marks: { label: "Shipping marks", on: "purchase_order" },
};

/** Dutch names used in questions and reports. */
export const KIND_NL: Record<string, string> = {
  customer_po: "PO van de klant", our_pi: "onze PI", our_po: "onze PO aan de fabriek", supplier_pi: "PI van de fabriek/leverancier",
  supplier_ci: "CI van de fabriek", commercial_invoice: "onze factuur", payment_proof: "betaalbewijs", customer_deposit_payment: "aanbetaling klant",
  customer_balance_payment: "saldo klant", our_deposit_payment: "onze aanbetaling", our_balance_payment: "ons saldo", packing_list: "paklijst",
  cmr: "CMR", bl: "draft B/L", telex_bl: "telex B/L", pol: "ophaal-/afleverbewijs", transport_invoice: "transportfactuur", other: "overig (bijv. betaalschema)",
  art_other: "artwork (soort onduidelijk)", certificate: "certificaat", credit_note: "creditnota",
  supplier_invoice: "factuur van leverancier/dienst", delivery_note: "delivery note", product_data: "productgegevens (hoort bij product)",
  zip: "zip-bestand", unknown: "onbekend document",
};

const digits = (s: string) => s.replace(/\D/g, "").replace(/^0+/, "");

export function parseFolderName(name: string): ParsedFolder {
  const pi = name.match(/\bPI\s*(\d{5})\b/i)?.[1] ?? null;
  const po = name.match(/\bPO\s*#?\s*([A-Z]*\d[A-Z0-9-]*)/i)?.[1] ?? null;
  const invoice = name.match(/^(20\d{6})\b/)?.[1] ?? null;
  const term = (name.match(/\b(EXW|FOB)\b/i)?.[1]?.toUpperCase() ?? null) as ParsedFolder["term"];
  return { pi, po, invoice, term };
}

/** Our own PO numbers to the factory: 4 digits starting 26–29 (PO 2792), also in a factory's "YP PO#2792". */
export function ourPoNumber(fileName: string, customerPo: string | null): string | undefined {
  const m = fileName.match(/(?:^(?:REV\s*)?PO\s*|YP\s*PO\s*#\s*)(2[6-9]\d{2})\b/i);
  if (!m) return undefined;
  if (customerPo && digits(customerPo) === m[1]) return undefined; // that is the customer's PO number
  return m[1];
}

const ART: [RegExp, string][] = [
  [/shipmark|shipping ?mark|mc marking|masterkarton|markierung/i, "art_shipping_marks"], [/rating ?label/i, "art_rating_label"],
  [/manual|manaual|handleiding|bedienungsanleitung/i, "art_manual"], [/hang ?tag|insert|warranty|beileger/i, "art_warranty_card"],
  [/barcode|\bean\b|条形码|条码/i, "art_barcode"], [/warning|safety|warn/i, "art_warning_label"], [/inner/i, "art_inner_carton"],
  [/retail|gift ?box|colou?r ?box|_rtl_|retaildoos|small_box|package_/i, "art_retail_box"], [/master|\bmc\b|outer/i, "art_master_carton"],
  [/logo|poly ?bag|opp|etikett/i, "art_product_print"],
];

/** Classify one file by its path inside the order folder. `rel` uses "/" between folders. */
export function classifyFile(rel: string, folder: ParsedFolder): Classified | null {
  const b = rel.split("/").pop()!, l = b.toLowerCase(), dirs = rel.split("/").slice(0, -1).join("/").toLowerCase();
  const art = (conf: Confidence, why: string): Classified => {
    for (const [re, kind] of ART) if (re.test(b)) return { kind, why, conf };
    return { kind: "art_other", why: conf === "high" ? why : "artwork, soort niet uit de naam te halen", conf: conf === "high" ? "high" : "mid" };
  };
  if (b.startsWith(".") || b.startsWith("~$") || b === "Icon\r" || /\.(eps|txt|indd|idml|ini|lnk)$/.test(l) || /(^|\/)links(\/|$)/.test(dirs)) return null;
  if (/print ?proof/.test(dirs) || /print ?proof/i.test(b)) return art("high", "printing proof van de fabriek");
  if (l.endsWith(".zip") && /artwork|proof/.test(dirs)) return { kind: "art_other", why: "artwork (zip)", conf: "mid" };
  if (/mc marking|masterkarton|markierung/i.test(b)) return { kind: "art_shipping_marks", why: "omdoosmarkering", conf: "high" };
  if (/(^|\/)(artwork|oud)(\/|$)/.test(dirs) || (/\.(jpe?g|png|ai|psd|tiff?)$/.test(l) && dirs !== "" && !/ophaal|cmr|delivery|bewijs/i.test(b))) return art("mid", "artwork");
  if (/^rev\b.*\bpi\b/i.test(b)) return { kind: "our_pi", why: "onze PI, revisie", conf: "high" };
  if (/^pi\s*\d{5}/i.test(b)) return { kind: "our_pi", why: "onze PI", conf: "high" };
  const ourPo = ourPoNumber(b, folder.po);
  if (/rf-pi|\bpi\b.*yp\s*po\s*#/i.test(b)) return { kind: "supplier_pi", why: "PI van de fabriek", conf: "high", ourPo };
  if (/rf-ci|\bci\b.*yp\s*po\s*#/i.test(b)) return { kind: "supplier_ci", why: "CI van de fabriek", conf: "high", ourPo };
  if (/rf-pl/i.test(b)) return { kind: "packing_list", why: "paklijst van de fabriek", conf: "mid", ourPo };
  if (/^cm\d{10}/i.test(b)) return { kind: "supplier_pi", why: "PI van Cosmos Marketing (CM-nummer)", conf: "mid" };
  if (/^prf\b|orderconfirmation|^cso\d|^pi-[a-z]/i.test(b)) return { kind: "supplier_pi", why: "PI/orderbevestiging leverancier", conf: "mid" };
  if (/^yp\s*dep/i.test(b)) return { kind: "our_deposit_payment", why: "onze aanbetaling aan de fabriek", conf: "high" };
  if (/^yp\s*bal/i.test(b)) return { kind: "our_balance_payment", why: "ons saldo aan de fabriek", conf: "high" };
  if (/\bdep(osit)?\b/i.test(b)) return { kind: "customer_deposit_payment", why: "aanbetaling klant", conf: "high" };
  if (/\bbal(ance)?\b/i.test(b)) return { kind: "customer_balance_payment", why: "saldo klant", conf: "mid" };
  if (/payment ?scheme|betaal ?schema/i.test(b)) return { kind: "other", why: "betaalschema", conf: "mid" };
  if (/bewijs-van-betaling|payment ?proof|\bpaym|nalog|swift|remittance|^pp\b|lieferantenzahlung/i.test(b)) return { kind: "payment_proof", why: "betaalbewijs", conf: "mid" };
  if (ourPo && /^(rev\s*)?po\b/i.test(b)) return { kind: "our_po", why: "onze PO aan de fabriek", conf: "high", ourPo };
  if (/^(pl|packing ?list)\b/i.test(b)) return { kind: "packing_list", why: "paklijst", conf: "high" };
  if (/^cmr/i.test(b)) return { kind: "cmr", why: "CMR", conf: "high" };
  if (/telex|hbl|tlx/i.test(b)) return { kind: "telex_bl", why: "telex B/L", conf: "high" };
  if (/\bb\/?l\b|bill of lading|draft/i.test(b) || l.endsWith(".rtf")) return { kind: "bl", why: "bill of lading", conf: "mid" };
  if (/ophaal|delivery notice|\bpod\b|afleverbewijs/i.test(b)) return { kind: "pol", why: "ophaal-/afleverbewijs", conf: "mid" };
  if (/transport-?invoice/i.test(b)) return { kind: "transport_invoice", why: "transportfactuur", conf: "high" };
  if (/delivery ?note|pakbon/i.test(b)) return { kind: "delivery_note", why: "delivery note/pakbon", conf: "mid" };
  if (/^(ci\s*)?20\d{6}\b/i.test(b) || /^invoice/i.test(b)) return { kind: "commercial_invoice", why: "onze factuur", conf: "high" };
  if (/^cn\s*\d+/i.test(b)) return { kind: "credit_note", why: "creditnota", conf: "mid" };
  if (/factuur/i.test(b)) return { kind: "supplier_invoice", why: "factuur van leverancier/dienst", conf: "mid" };
  if (/pallet info|stock/i.test(b)) return { kind: "product_data", why: "palletinfo/voorraad", conf: "mid" };
  if (/inspection|certific|declaration|rcep|\bcoc\b|msds|\bsds\b|test ?report/i.test(b)) return { kind: "certificate", why: "certificaat/inspectierapport", conf: "mid" };
  if (/^zwim-/i.test(b)) return { kind: "customer_po", why: "PO van de klant", conf: "high" };
  const pd = folder.po ? digits(folder.po) : "";
  if (pd.length >= 4 && digits(b).includes(pd)) return { kind: "customer_po", why: "PO van de klant (PO-nummer in de naam)", conf: "mid" };
  if (/purchase.?order|bestelling|^order\b/i.test(b)) return { kind: "customer_po", why: "PO van de klant", conf: "mid" };
  if (l.endsWith(".zip")) return { kind: "zip", why: "zip-bestand", conf: "low" };
  return { kind: "unknown", why: "naam zegt niets; moet gelezen worden", conf: "none" };
}

/** Normalised words of a company name, for matching a folder name to a customer. */
export function nameKey(s: string): string[] {
  return s.toLowerCase().replace(/\b(b\.?v\.?|gmbh|ltd|llc|sp\.? ?z\.?o\.?o\.?|srl|s\.?c\.?|s\.?a\.?|inc|group|the)\b/g, " ")
    .split(/[^a-z0-9]+/).filter(w => w.length >= 2);
}

/** Customer ids whose name shares its first word with the folder name (or is listed in overrides). */
export function matchCustomer(folderCustomer: string, customers: { id: string; name: string }[], overrides: Record<string, string> = {}): string[] {
  if (overrides[folderCustomer]) return [overrides[folderCustomer]];
  const f = nameKey(folderCustomer);
  if (!f.length) return [];
  const exact = customers.filter(c => nameKey(c.name).join(" ") === f.join(" "));
  if (exact.length) return exact.map(c => c.id);
  return customers.filter(c => { const k = nameKey(c.name); return k[0] === f[0] || (k.length > 0 && f.includes(k[0])); }).map(c => c.id);
}

export const samePo = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && digits(a) !== "" && digits(a) === digits(b);
