/** Shared step vocabulary: track names, state looks, progress per track and the readable "completes by" text. */
export const TRACK_LABEL: Record<string, string> = { money: "Money", artwork: "Artwork", assembly: "Assembly", logistics: "Logistics" };
export const TRACK_ORDER = ["money", "artwork", "assembly", "logistics"];
export const FLOW_LABEL: Record<string, string> = { fob: "FOB", exw_factory: "EXW from factory", exw_stock: "EXW from stock", exw_assembly: "EXW with assembly" };
export const FLOW_ORDER = ["fob", "exw_factory", "exw_stock", "exw_assembly"];

/** tone = Pill tone; text = colour of the icon and date text; strike = label struck through */
export const STATE_TONE: Record<string, { tone: string; text: string; strike?: boolean; label: string }> = {
  done: { tone: "green", text: "text-green-600", label: "Done" },
  late: { tone: "red", text: "text-red-600", label: "Late" },
  open: { tone: "blue", text: "text-blue-600", label: "Open" },
  waiting: { tone: "grey", text: "text-gray-500", label: "Waiting" },
  skipped: { tone: "grey", text: "text-gray-500", strike: true, label: "Skipped" },
  not_needed: { tone: "grey", text: "text-gray-500", strike: true, label: "Not needed" },
};

const FINISHED = ["done", "skipped", "not_needed"];
/** per track: how many steps are finished (done, skipped or not needed) out of all */
export function trackProgress(steps: { track: string; state: string }[]): { track: string; done: number; total: number }[] {
  const m = new Map<string, { track: string; done: number; total: number }>();
  for (const s of steps) {
    const t = m.get(s.track) ?? { track: s.track, done: 0, total: 0 };
    t.total++; if (FINISHED.includes(s.state)) t.done++; m.set(s.track, t);
  }
  return [...m.values()].sort((a, b) => TRACK_ORDER.indexOf(a.track) - TRACK_ORDER.indexOf(b.track));
}

/** how a step completes, in words (same wording as the database function step_how); slots = doc_slots rows for file labels */
export function stepHow(t: { proof: string; proof_ref: string | null }, slots: { code: string; label: string }[] = []): string {
  const ref = t.proof_ref ?? "";
  const text: Record<string, Record<string, string>> = {
    made: { pi: "when the PI has a number", purchase_order: "when a line of the order is on a purchase order", packing_list: "when the packing list is made in the app" },
    payment: { customer_deposit: "when the customer deposit is paid", customer_balance: "when the customer has paid the balance", customer_paid: "when the customer has paid the order", factory_deposit: "when the factory deposit is paid", factory_balance: "when the factory is paid in full" },
    date: { ready_date: "when the shipment has a ready date", etd: "when the shipment has an ETD", eta: "when the shipment has an ETA", forwarder: "when the shipment has a forwarder" },
    components: { ordered: "when the components are on a purchase order for this order, or in stock", received: "when the components for this order are received, or in stock" },
  };
  if (t.proof === "check") return "when someone marks it done";
  if (t.proof === "document") { const code = ref === "artwork" ? "printing_proof" : ref; return `when a file is in ${slots.find(s => s.code === code)?.label ?? ref}`; }
  return text[t.proof]?.[ref] ?? "from its evidence";
}
