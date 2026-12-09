/**
 * Pages built from blocks in a fixed order (layouts are no longer customisable; rows already saved in user_layouts are left alone and unused).
 *
 *   const lay = useLayout("order", BLOCK_IDS);
 *   <BlockGrid lay={lay} blocks={[{ id, title, size, node }, …]} />
 */
import type { ReactNode } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type Size = "full" | "half";
export interface Block { id: string; title: string; size?: Size; node: ReactNode | null | false }
export interface Layout { order: string[]; hidden: string[]; size: Record<string, Size> }
const empty: Layout = { order: [], hidden: [], size: {} };
/** Layouts are fixed: the default order, nothing hidden, nothing to edit. Saved rows in user_layouts stay in the database, unused. */
export function useLayout(page: string, _legacyKey?: string) {
  const save = (_l: Layout) => undefined;
  const setEditing = (_e: boolean | ((e: boolean) => boolean)) => undefined;
  return { page, layout: empty, save, editing: false, setEditing };
}
export type LayoutState = ReturnType<typeof useLayout>;

export function CustomizeButton(_props: { lay: LayoutState; label?: string }) { return null; }

/** the blocks in the user's order; a block whose node is empty (does not apply now) is skipped */
export function BlockGrid({ lay, blocks }: { lay: LayoutState; blocks: Block[] }) {
  const { layout, save } = lay;
  const ids = blocks.map(b => b.id);
  const order = [...layout.order.filter(id => ids.includes(id)), ...ids.filter(id => !layout.order.includes(id))];
  const byId = Object.fromEntries(blocks.map(b => [b.id, b]));
  const sizeOf = (b: Block) => layout.size[b.id] ?? b.size ?? "full";
  const move = (id: string, d: -1 | 1) => { const o = [...order]; const i = o.indexOf(id), j = i + d; if (j < 0 || j >= o.length) return; [o[i], o[j]] = [o[j], o[i]]; save({ ...layout, order: o }); };
  const toggle = (id: string) => save({ ...layout, order, hidden: layout.hidden.includes(id) ? layout.hidden.filter(x => x !== id) : [...layout.hidden, id] });
  const resize = (b: Block) => save({ ...layout, order, size: { ...layout.size, [b.id]: sizeOf(b) === "full" ? "half" : "full" } });
  return <>
    {lay.editing && <section className="mb-6 rounded-xl border border-indigo-200 bg-indigo-50/40 p-4" aria-label="Page layout">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div><h2 className="text-sm font-semibold text-gray-900">Blocks on this page</h2><p className="text-xs text-gray-500">Saved for you on every device. Half-width blocks sit side by side.</p></div>
        <div className="flex gap-2"><Button size="sm" variant="ghost" onClick={() => save(empty)}>Reset</Button><Button size="sm" onClick={() => lay.setEditing(false)}>Done</Button></div></div>
      <ul className="grid gap-2 sm:grid-cols-2">{order.map((id, i) => { const b = byId[id]; const on = !layout.hidden.includes(id);
        return <li key={id} className={cn("flex items-center gap-3 rounded-lg border bg-white px-3 py-2", on ? "border-gray-200" : "border-dashed border-gray-300 opacity-60")}>
          <input type="checkbox" checked={on} onChange={() => toggle(id)} className="h-4 w-4 accent-indigo-600" aria-label={`Show ${b.title}`} />
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-gray-900">{b.title}{!b.node && <span className="ml-1 text-xs font-normal text-gray-400">(empty now)</span>}</span>
          <button type="button" onClick={() => resize(b)} className="rounded-md border border-gray-200 px-2 py-0.5 text-xs font-medium text-gray-600 hover:border-indigo-300 hover:text-indigo-700" aria-label={`Width of ${b.title}`}>{sizeOf(b) === "full" ? "Full" : "Half"}</button>
          <Button size="icon" variant="ghost" className="h-7 w-7" disabled={i === 0} onClick={() => move(id, -1)} aria-label={`Move ${b.title} up`}><ArrowUp className="h-3.5 w-3.5" /></Button>
          <Button size="icon" variant="ghost" className="h-7 w-7" disabled={i === order.length - 1} onClick={() => move(id, 1)} aria-label={`Move ${b.title} down`}><ArrowDown className="h-3.5 w-3.5" /></Button>
        </li>; })}</ul>
    </section>}
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
      {order.filter(id => !layout.hidden.includes(id) && byId[id].node).map(id => <div key={id} className={cn("min-w-0", sizeOf(byId[id]) === "full" && "lg:col-span-2")}>{byId[id].node}</div>)}
    </div>
  </>;
}
