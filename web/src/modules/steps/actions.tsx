/** The step actions as a hook: each runs through run() with a toast; `dialogs` must be rendered once next to the list. */
import { useState, type ReactNode } from "react";
import { useApp } from "@/app/store";

import { AskDialog, type Ask } from "./AskDialog";

export interface StepActions {
  /** mark a check step done */
  done: (order: string, code: string) => Promise<unknown>;
  /** asks for the reason in a dialog */
  skip: (order: string, code: string) => void;
  reopen: (order: string, code: string) => Promise<unknown>;
  /** asks for the person in a dialog when `user` is left out; null = back to the template default */
  assign: (order: string, code: string, user?: string | null) => Promise<unknown> | void;
  /** asks for the date in a dialog when `day` is left out; null = clear the override */
  due: (order: string, code: string, day?: string | null) => Promise<unknown> | void;
  /** asks for a note in a dialog */
  revision: (order: string) => void;
  /** render once: the dialogs the actions open */
  dialogs: ReactNode;
}

export function useStepActions(): StepActions {
  const { db, run } = useApp(); const [ask, setAsk] = useState<Ask | null>(null);
  const done = (order: string, code: string) => run(() => db.rpc("step_done", { p_order: order, p_code: code }), "Step done");
  const reopen = (order: string, code: string) => run(() => db.rpc("step_reopen", { p_order: order, p_code: code }), "Reopened");
  const assign = (order: string, code: string, user?: string | null) => user === undefined ? setAsk({ kind: "assign", order, code }) : run(() => db.rpc("step_assign", { p_order: order, p_code: code, p_user: user }), "Assigned");
  const due = (order: string, code: string, day?: string | null) => day === undefined ? setAsk({ kind: "due", order, code }) : run(() => db.rpc("step_due", { p_order: order, p_code: code, p_date: day }), "Deadline moved");
  const skip = (order: string, code: string) => setAsk({ kind: "skip", order, code });
  const revision = (order: string) => setAsk({ kind: "revision", order });
  const submit = async (v: string) => {
    if (!ask) return;
    if (ask.kind === "skip") await run(() => db.rpc("step_skip", { p_order: ask.order, p_code: ask.code, p_reason: v }), "Skipped");
    else if (ask.kind === "revision") await run(() => db.rpc("artwork_revision", { p_order: ask.order, p_note: v || null }), "Revision noted");
    else if (ask.kind === "due") await due(ask.order, ask.code!, v || null);
    else await assign(ask.order, ask.code!, v || null);
    setAsk(null);
  };
  return { done, skip, reopen, assign, due, revision, dialogs: ask ? <AskDialog ask={ask} onClose={() => setAsk(null)} onSubmit={submit} /> : null };
}
