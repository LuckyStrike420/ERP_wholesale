# Block 2: Steps, Today and the Order Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every order runs along fixed steps (who acts, who of us does it, a deadline). A **Today** start screen shows what is late or due. The order page becomes three columns of steps with their documents.

**Architecture:**
- **Database.** Step lists per flow live in `step_templates`. `order_steps` keeps only what a person recorded: done, skipped, assignee, deadline, revisions, and the date the system first saw a step done. `v_order_steps` derives each step's state from evidence that already exists (uploaded files, payments, shipment dates, PI/PO/packing list made in the app) and from that recorded data.
- **Sync on save.** A commit-time sync does two things for each touched order. It records when a step was first seen done, and it moves the order status forward (never back).
- **Web app.** One shared step component serves both Today and the order page.

**Tech Stack:**
- Database: Postgres migrations, tested with node:test on PGlite (`npm test`).
- Web: React + TS + Tailwind + shadcn in `web/` (`cd web && npx pnpm build`, `npx pnpm lint`).

**Spec:** `docs/superpowers/specs/2026-12-09-order-follow-ups-design.md`: section "Blok 2", rulings 1–6 and answers 7–8. Mockups: `.superpowers/brainstorm/70886-1796820050/content/orderpagina.html` (order page variant A) and `schets-schermen.html` (Today).

## Global Constraints

**Interface**
- Screen text is English, including step labels and messages (spec answer 7).

**Migrations** (from `docs/MIGRATIONS.md`)
- Never edit an applied migration. Write tests first, run them on PGlite.
- Views only gain columns at the end. Views use `security_invoker = true`.
- Grants are explicit. New functions are revoked from PUBLIC and granted to `authenticated`.
- RLS pattern: read `(select app_role()) is not null`, write `(select app_role()) = 'admin'` for templates, and `in ('admin','operations','finance')` for order_steps.
- Numbering: another session has an uncommitted `0046_tasks_without_link.sql`. Use the next free numbers after the highest file present when you start; this plan calls them **0047, 0048, 0049**. Never touch 0046, `agent/`, `tests/ordermap-agent.test.ts` or `tests/terms-tasks.test.ts`.

**Speed**
- New screens and views must not read `v_attention`, `v_order_flags`, `v_order_rule_checks` (except filtered to one order), `v_open_items*`, `v_cash_flow*` or `v_customer_health`.
- `v_orders` and `v_purchase_orders` are allowed (they read stored figures since 0043).
- The app loads at most 2 requests at once. Today may issue at most 4 queries.

**Rules**
- Working days are Monday to Friday: use the existing `add_working_days(date, int)`. Today is `app_today()`.
- Colours: late red `#dc2626` (tailwind `red-600`), due today / attention amber `#f59e0b`, running / info blue `#2563eb`, done green `#16a34a`.
- Order status never moves backwards automatically. It moves only through steps marked `moves_status`. The manual status picker stays.
- Draft orders have no steps. Completed orders show every step as done. Cancelled orders show every step as skipped.

## Review Focus

1. An order with no shipment, no ETA or no payment term must show its anchored steps as `waiting` (deadline unknown), never `late`, and must not error. → test in Task 1.
2. When a payment is voided, or a file is removed, after a step was seen done, the step returns to open/late. State follows the evidence; the recorded first-seen date only supplies the date. → test in Task 2.
3. A validation rule that blocks the next status must not make the save fail (upload, payment). The status simply stays where it is. → test in Task 2.
4. Changing an order's flow by hand mid-way must not duplicate or lose steps. Steps with the same `code` keep their recorded data, and steps not in the new flow disappear from the view. → test in Task 1.
5. Speed: `select * from v_order_steps where order_open` with 150 open orders in PGlite runs in under 3 s, and sync on one save touches only that order. → test in Task 2.

## Decisions taken while planning (rulings, for Sander to read)

- **A step with no assignee belongs to everyone.** "Mine" shows steps assigned to me or to nobody. So "everything on Sander" holds until a step type is given to the colleague in Admin → Steps.
- **The customer balance on FOB is due 7 days before ETA**, as the spec says, not per the payment term. The template can be changed in Admin.
- **One generic artwork slot is added.** `printing_proof` (category artwork, on the PO, all terms) is the drop target for "Printing proofs received". The step also counts any existing `art_*` file on the order's PO.
- **The order page keeps two extra tabs.** Next to the spec's Shipping, Notes and History, it keeps a **Money** tab (payments, corrections, write-offs, supplier payments, extra costs) and a **Documents** tab (all slots). Block 3 rebuilds Money, and nothing is lost before then.
- **The old Overview dashboard stays reachable** at `/overview` (no menu item). Today takes `/`, and the Tasks menu item goes away (its routes stay for loose tasks).
- **Same batch number for a different product** (spec answer 9) is not in this block. It belongs with assembly and stock, and comes in block 5 or as its own small change.
- **Deadlines the spec leaves open** use the defaults in the template tables below. All are adjustable in Admin → Steps.

---

## Template tables (the seed for `step_templates`)

The column meanings are given here once. Day counts are working days (`wd`) or calendar days (`cd`).

**Proof kinds and their references**

| `proof` | `proof_ref` values | done when |
|---|---|---|
| `made` | `pi` | pi_number set and status ≠ draft (done date = `pi_date`) |
| `made` | `purchase_order` | a line is on a PO (done date = earliest `po_date` of those POs) |
| `made` | `packing_list` | `generated_documents` row with doc_type `packing_list` (done date = `created_at::date`) |
| `document` | a slot code, or `artwork` | a file is in that slot on the order, its shipment or its PO (same three places as `v_order_doc_slots`); `artwork` = any slot with category `artwork`. Done date = first file's `created_at::date` |
| `payment` | `customer_deposit` | `deposit_due > 0` and `deposit_outstanding <= tol`. Done date = the date the running sum of the order's non-voided allocations reached `deposit_due - tol`. When `deposit_due = 0`, the state is `not_needed`. |
| `payment` | `customer_balance`, `customer_paid` | `outstanding <= tol` (done date = `last_payment_date`). `customer_balance` is `not_needed` when the deposit is 100%. |
| `payment` | `factory_deposit` | the order has POs, and every PO has `deposit_outstanding <= tol`. `not_needed` when every PO's `deposit_due = 0`. Done date = the latest `last_payment_date` of those POs. |
| `payment` | `factory_balance` | the order has POs and every PO is `fully_paid` |
| `date` | `ready_date`, `etd`, `eta`, `forwarder` | that field is filled on the order's shipment |
| `components` | `ordered`, `received` | see Task 1, step 5 |
| `check` | — | someone marked it done |

**Anchor kinds:** each gives a date, then `+ days` (wd or cd) is added; a negative number counts back.

| Anchor | Date it starts from |
|---|---|
| `po_date` | the customer PO date |
| `step` | when `anchor_step` was done |
| `eta` | shipment ETA |
| `etd` | shipment ETD |
| `deposit_due` | `coalesce(deposit_due_date, pi_date + 7)` |
| `balance_due` | `balance_due_date` |
| `payment_due` | `coalesce(deposit_due_date, balance_due_date, pi_date + payment_days)` |

No date means the state is `waiting`.

`done_by` is the status by which the step is normally done (used at go-live). `moves` means completing the step moves the order to `done_by`. Party: us / customer / factory. Transport: any, customer, us.

**Flow `fob`** (tracks money, artwork, logistics)

| # | code | label | track | party | proof:ref | anchor | done_by | moves |
|---|---|---|---|---|---|---|---|---|
| 10 | pi_sent | PI sent to customer | money | us | made:pi | po_date +1 wd | pi_sent | |
| 20 | customer_deposit | Deposit from customer | money | customer | payment:customer_deposit | deposit_due +0 | deposit_received | ✓ |
| 30 | factory_deposit | Deposit paid to factory | money | us | payment:factory_deposit | step customer_deposit +2 wd | in_production | ✓ |
| 40 | customer_balance | Balance from customer | money | customer | payment:customer_balance | eta −7 cd | delivered | |
| 50 | factory_balance | Balance paid to factory | money | us | payment:factory_balance | step customer_balance +2 wd | delivered | |
| 10 | po_to_factory | PO sent to factory | artwork | us | made:purchase_order | po_date +2 wd | in_production | |
| 20 | proofs_in | Printing proofs received | artwork | factory | document:artwork | step po_to_factory +7 cd | in_production | |
| 30 | proofs_to_customer | Proofs sent to customer | artwork | us | check | step proofs_in +1 wd | in_production | |
| 40 | customer_approval | Customer approved artwork | artwork | customer | check | step proofs_to_customer +3 wd | in_production | |
| 50 | approval_to_factory | Approval sent to factory | artwork | us | check | step customer_approval +1 wd | in_production | |
| 10 | erd_known | ERD received from factory | logistics | factory | date:ready_date | step factory_deposit +7 cd | ready_to_ship | |
| 20 | erd_to_customer | ERD passed to customer | logistics | us | check | step erd_known +1 wd | ready_to_ship | |
| 30 | forwarder_from_customer | Forwarder details from customer | logistics | customer | date:forwarder | step erd_to_customer +3 wd | ready_to_ship | |
| 40 | forwarder_to_factory | Forwarder details sent to factory | logistics | us | check | step forwarder_from_customer +1 wd | ready_to_ship | |
| 50 | docs_to_customer | Packing list and CI sent to customer | logistics | us | made:packing_list | etd −3 cd | shipped | |
| 60 | draft_bl_checked | Draft B/L checked against packing list | logistics | us | check | etd −1 cd | shipped | |
| 70 | etd_eta_known | ETD and ETA known | logistics | factory | date:eta | step erd_known +3 wd | shipped | ✓ |
| 80 | telex_release | Telex release | logistics | factory | document:telex_bl | eta −2 cd | delivered | |

**Shared EXW hand-over steps:** the logistics steps from 10 to 70, used by every EXW flow (with transport variants).

| # | code | label | party | proof:ref | anchor | transport | done_by | moves |
|---|---|---|---|---|---|---|---|---|
| 10 | pallets_ready | Pallets ready | us | check | (first step of this track: see each flow) | any | ready_to_ship | ✓ |
| 20 | packing_docs | Packing list and CI made | us | made:packing_list | step pallets_ready +0 wd | any | ready_to_ship | |
| 30 | pickup_planned | Pick-up planned with customer's forwarder | us | check | step pallets_ready +2 wd | customer | shipped | |
| 30 | transport_booked | Transport booked | us | check | step pallets_ready +2 wd | us | shipped | |
| 40 | signed_cmr | Signed CMR | us | document:cmr | step pallets_ready +3 wd | any | shipped | ✓ |
| 50 | delivered_to_customer | Delivered to customer | us | check | step signed_cmr +3 wd | us | delivered | |
| 60 | proof_of_delivery | Proof of delivery | customer | document:pol | step signed_cmr +5 cd | any | delivered | ✓ |
| 70 | transport_invoice | Transport invoice received | factory | document:transport_invoice | step signed_cmr +14 cd | us | delivered | |

The anchor of `pallets_ready` depends on the flow:
- `exw_stock`: step customer_paid +2 wd
- `exw_factory`: step goods_in_nl +2 wd
- `exw_assembly`: step assembled +1 wd

**Flow `exw_stock`** (money, logistics)
- Money track:
  - 10 customer_po · Customer PO on file · customer · document:customer_po · po_date +0 · pi_sent
  - 20 pi_sent (as in fob)
  - 30 customer_paid · Payment from customer · customer · payment:customer_paid · payment_due +0 · ready_to_ship
- Logistics track: the shared EXW hand-over steps.

**Flow `exw_factory`** (money, artwork, logistics)
- Money track: the fob money steps, except `customer_balance`, which uses the anchor balance_due +0.
- Artwork track: the fob artwork steps.
- Logistics track:
  - 05 goods_in_nl · Goods received in NL · factory · check · step factory_deposit +30 cd · ready_to_ship
  - then the shared EXW hand-over steps.

**Flow `exw_assembly`** (money, assembly, logistics)
- Money track: as `exw_stock`.
- Assembly track:
  - 10 components_ordered · Components ordered · us · components:ordered · po_date +2 wd · in_production
  - 20 components_in · Components received · factory · components:received · step components_ordered +14 cd · in_production
  - 30 assembled · Assembly done · us · check · step components_in +3 wd · ready_to_ship
- Logistics track: the shared EXW hand-over steps.

---

### Task 1: Steps data model and `v_order_steps` (migration 0047)

**Files:**
- Create: `supabase/migrations/0047_order_steps.sql`
- Create: `tests/order-steps.test.ts`
- Modify: `docs/MIGRATIONS.md` (row 0047: "**nee** (klaar, nog toepassen)")

**Interfaces:**
- Produces:
  - Table `step_templates`
    - Key: `(flow, code)`.
    - Columns: `flow text check in ('fob','exw_factory','exw_stock','exw_assembly')`, `code text`, `label text`, `track text check in ('money','artwork','assembly','logistics')`, `sort int`, `party text check in ('us','customer','factory')`, `proof text check in ('made','document','payment','date','components','check')`, `proof_ref text`, `anchor text check in ('po_date','step','eta','etd','deposit_due','balance_due','payment_due')`, `anchor_step text`, `days int`, `working_days boolean`, `transport text default 'any' check in ('any','customer','us')`, `done_by text references order_statuses`, `moves_status boolean default false`, `assignee uuid references profiles(user_id) on delete set null`, `active boolean default true`.
  - Table `order_steps`
    - Key: `(sales_order_id, code)`; `sales_order_id` references `sales_orders` on delete cascade.
    - Columns: `done_at date`, `done_by_user uuid`, `seen_done_at date`, `skipped_reason text`, `assignee uuid references profiles`, `due_override date`, `revisions int not null default 0`, `evidence_after timestamptz` (document evidence for this step only counts files with `created_at > evidence_after`), `note text`, `updated_at timestamptz default now()`.
  - New columns:
    - `sales_orders.flow text check in (… the four …)`: null means automatic.
    - `sales_orders.steps_since date`.
    - `purchase_order_lines.sales_order_id uuid references sales_orders on delete set null`.
  - New doc slot `printing_proof`: label 'Printing proofs', terms all five, stored_on `purchase_order`, category `artwork`, sort 199, po_rule `any`.
  - Function `order_flow(p_order uuid) returns text`: stable, security invoker. Returns the manual `flow` if set. Otherwise it picks, in order of priority:
    1. FOB terms (`coalesce(incoterm, order_type) = 'FOB'`) → `fob`;
    2. a line whose product has a `product_recipes` row → `exw_assembly`;
    3. a line with `purchase_order_id` → `exw_factory`;
    4. otherwise → `exw_stock`.
  - View `v_order_steps`
    - Rows: one per non-draft order × active template of its flow, where `transport in ('any', <us|customer>)` from `v_order_delivery.we_arrange_transport`.
    - Columns, in this order: `sales_order_id, pi_number, customer_id, customer_name, order_status, order_open, flow, track, sort, code, label, party, proof, proof_ref, state, done_on, due_date, assignee, assignee_name, revisions, skipped_reason, note, slot` (`slot` = proof_ref when proof = 'document' and proof_ref ≠ 'artwork', 'printing_proof' for artwork, else null).
    - `order_open` = status not in ('completed','cancelled').
    - `state` is one of `done`, `skipped`, `not_needed`, `late`, `open`, `waiting`.
    - `due_date` = `coalesce(due_override, greatest(anchor date + days, steps_since))`.
    - `done_on` = `coalesce(order_steps.done_at, proof date, order_steps.seen_done_at, app_today())`.
- Consumes: `v_orders` (deposit_due, deposit_outstanding, outstanding, tol via `setting_num('payment_tolerance')`, due dates, eta, etd, pi_date, payment_days, last_payment_date), `v_purchase_orders`, `v_order_delivery`, `attachments`, `doc_slots`, `generated_documents`, `shipment_orders`/`shipments`, `v_batch_item_stock`.

- [ ] **Step 1: Write the failing tests in `tests/order-steps.test.ts`**

Use `freshDb('2026-11-10')`, `seed` and `mkOrder`/`mkPO` from `tests/fixtures.ts`. Add a local helper `steps(db, order)` that returns `{[code]: row}` from `v_order_steps`.

```ts
test('flow: FOB terms → fob; recipe → exw_assembly; PO line → exw_factory; else exw_stock; manual flow wins', ...)
//  assert.equal(await flow(fob), 'fob'); … update sales_orders set flow='exw_stock' → 'exw_stock'
test('fob steps: 18 rows in three tracks, draft order has none', ...)
//  tracks money/artwork/logistics; pi_sent state 'done' with done_on = pi_date for status pi_sent
test('evidence: proofs upload (art_* or printing_proof on the PO) → proofs_in done; packing list made → docs_to_customer done', ...)
test('payments: deposit covered → customer_deposit done on the date the running sum reached it; 0% deposit → not_needed; void → back to open', ...)
test('deadlines: po_date 2026-10-01 → pi_sent due 2026-10-02 (wd); anchored on an undone step → waiting; eta −7 cd; due_override wins', ...)
test('late vs open: due before app_today and not done → late; no ETA → customer_balance waiting, not late', ...)  // Review Focus 1
test('transport: DDP order gets transport_booked/delivered_to_customer/transport_invoice, not pickup_planned', ...)
test('assembly: linked PO line → components_ordered done; batch received for that line → components_in done; unlinked but stock covers the recipe → both done with note "from stock"', ...)
test('flow switch keeps recorded rows: done check on pi_sent survives fob → exw_stock; codes outside the flow vanish', ...)  // Review Focus 4
test('completed order → all done; cancelled → all skipped', ...)
```

Each test asserts concrete states and dates; the dates follow from the template tables above.

- [ ] **Step 2: Run `npm test -- --test-name-pattern="flow|steps|evidence|payments|deadlines|late|transport|assembly|completed"` and see the failures**

Expected: FAIL (relation `v_order_steps` does not exist).

- [ ] **Step 3: Write `0047_order_steps.sql`**
  - Tables, columns, the new slot and the template seed come from the tables above.
  - Add RLS and grants for both tables:
    - `step_templates`: select for authenticated; update/insert/delete for admin only.
    - `order_steps`: select for authenticated; writes only through the Task 2 functions, so grant select only.
  - Add audit triggers like other tables (`trg_audit`).

- [ ] **Step 4: Write `v_order_steps`**
  - Compute `v_orders` once per order (lateral `select … from v_orders where id = o.id`).
  - Compute PO aggregates once per order (lateral over `v_purchase_orders` joined through the order's lines).
  - Compute anchor dates for `step` anchors by joining the same row set on `anchor_step`. Write it as a CTE `base` (state and done date per step), then `final` (anchor date from `base` of the anchor step). One level of step anchoring is enough, because chains resolve through `done_on`.

- [ ] **Step 5: Components proof.** In this step, "linked PO lines" means `purchase_order_lines.sales_order_id = order`.
  - `ordered`: any linked PO line exists. Otherwise, it is also done when every recipe component of the order's assembled products has stock ≥ needed in `v_batch_item_stock` (needed = `qty_per_unit` × order qty). In that case the `note` column reads 'from stock'.
  - `received`: every linked PO line has a `batch_items.purchase_order_line_id` pointing to it, or the same stock rule as above.

- [ ] **Step 6: Run `npm test` and check that it all passes**

Expected: all new tests pass and the existing suite still passes (apart from the other session's known `terms-tasks` failure if 0046 is present; report it, don't fix it).

- [ ] **Step 7: Commit**

```bash
git add supabase/migrations/0047_order_steps.sql tests/order-steps.test.ts docs/MIGRATIONS.md
git commit -m "0047: order steps per flow and v_order_steps"
```

---

### Task 2: Step actions and sync on save (migration 0048)

**Files:**
- Create: `supabase/migrations/0048_step_actions.sql`
- Create: `tests/step-actions.test.ts`
- Modify: `docs/MIGRATIONS.md` (row 0048)

**Interfaces:**
- Consumes: Task 1's tables and `v_order_steps`.
- Produces. All functions are security definer with `search_path = public`. Each checks `app_role() in ('admin','operations','finance')`, raises a plain English message on misuse, and is granted to authenticated.
  - `step_done(p_order uuid, p_code text, p_note text default null) returns void`: only for `proof = 'check'`. Otherwise it raises 'This step completes by itself: <how>'.
  - `step_skip(p_order uuid, p_code text, p_reason text) returns void`: the reason is required.
  - `step_reopen(p_order uuid, p_code text) returns void`: clears `done_at`, `done_by_user` and `skipped_reason`.
  - `step_assign(p_order uuid, p_code text, p_user uuid) returns void`: null means back to the template default.
  - `step_due(p_order uuid, p_code text, p_date date) returns void`: null clears the override.
  - `artwork_revision(p_order uuid, p_note text) returns void`: increments `revisions` on `customer_approval`. It reopens `proofs_in`, `proofs_to_customer` and `customer_approval`: it clears their done/seen dates, and sets `evidence_after = now()` on `proofs_in`, so only files uploaded after the revision count. `p_note` goes into `note` on `customer_approval`.
  - `sync_order_steps(p_order uuid) returns void`: writes `seen_done_at = app_today()` for steps whose state is `done` with no recorded date yet, and clears `seen_done_at` where the state is no longer done. Then, if the highest `done_by` rank among done `moves_status` steps is above the order's current rank and the order is open and not draft, it updates the status inside `begin … exception when others then null; end` (Review Focus 3).
  - Table `steps_dirty (sales_order_id uuid primary key)` plus a deferred constraint trigger that calls `sync_order_steps` for each row, then deletes it. The row triggers do nothing while `current_setting('app.no_step_sync', true) = 'on'`. Row triggers insert order ids from:
    - `sales_orders` (id);
    - `sales_order_lines`, `payment_allocations`, `generated_documents`, `invoices`, `order_steps` (sales_order_id);
    - `payment_allocations.purchase_order_id`, mapped to its orders through their lines;
    - `attachments` (for `sales_orders`, `shipments` → `shipment_orders`, and `purchase_orders` → lines);
    - `shipments` (→ `shipment_orders`);
    - `shipment_orders`;
    - `purchase_order_lines.sales_order_id`;
    - `batch_items` (via `purchase_order_line_id` → `sales_order_id`).

- [ ] **Step 1: Write the failing tests in `tests/step-actions.test.ts`**

```ts
test('step_done only for check steps; step_skip needs a reason; reopen undoes both', ...)
test('assign and due override show in v_order_steps; null restores the default', ...)
test('artwork revision: approval reopened, revisions = 1, old proof file no longer counts, a new upload does', ...)
test('sync: first time a document step is done records seen_done_at = app_today(); removing the file clears it and the step is open again', ...)   // Review Focus 2
test('status moves forward: customer deposit paid on a pi_sent order → deposit_received; never moves back after a void', ...)
test('a validation rule that blocks deposit_received does not make register_customer_payment fail; status stays pi_sent', ...)   // Review Focus 3
test('speed: 150 open FOB orders, select from v_order_steps where order_open < 3000 ms; one payment syncs only its order', ...)  // Review Focus 5
```

- [ ] **Step 2: Run the new tests and see them fail**

- [ ] **Step 3: Write `0048_step_actions.sql`**

- [ ] **Step 4: Run `npm test`. Expected: pass (known foreign failure excepted, as in Task 1).**

- [ ] **Step 5: Commit** with the message `0048: step actions and sync on save`.

---

### Task 3: Go-live for running orders and switching off chase rules (migration 0049)

**Files:**
- Create: `supabase/migrations/0049_steps_go_live.sql`
- Create: `tests/steps-go-live.test.ts`
- Modify: `docs/MIGRATIONS.md` (row 0049)

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces: data changes only (rulings 5 and 6):
  - **steps_since.** `sales_orders.steps_since = app_today()` for every order that is not draft and is open.
  - **Assumed-done steps.** Insert `order_steps (done_at = app_today(), note = 'Assumed done at introduction')` for each of that order's steps whose template `done_by` rank is **strictly below** the order's current status rank, and which is not already `done` by evidence. Use `on conflict do nothing`. Run it with `set local app.no_step_sync = 'on'` and `set local app.no_automations = 'on'` at the top, so nothing moves a status.
  - **Chase rules off.** `update automation_rules set active = false where action = 'task' and only_if in ('deposit_open','balance_open')`.
  - **Chase tasks closed.** Every open task linked through `automation_runs.task_id` to those rules gets `status = 'done'`, `done_at = now()`, and `details = coalesce(details || E'\n\n', '') || 'Closed on introduction of order steps; the step "Deposit from customer" or "Balance from customer" now follows this up.'`
  - **Kept as is.** The margin flag rule and the reorder rule are untouched.
  - **Header comment** gives rollback SQL for the rules and the tasks; the step rows can simply be deleted.

- [ ] **Step 1: Failing tests**

```ts
test('an in_production FOB order at go-live: pi_sent, customer_deposit assumed done; proofs steps (done_by in_production) stay open with due ≥ go-live date', ...)
test('a new order after go-live has steps_since null and real deadlines', ...)
test('chase rules switched off and their open tasks closed with the note; margin and reorder rules untouched', ...)
test('go-live does not change any order status', ...)
```

`applyMigrations` has no stop point. Add an optional third parameter `upTo?: string` to `applyMigrations(db, log, upTo)` in `src/db/migrate.ts`: it skips files whose name sorts after `upTo`. In the test, apply up to `0048`, seed orders, then run the 0049 file's SQL with `db.exec(readFileSync(...))`.

- [ ] **Step 2: Run the new tests and see them fail. Step 3: Write `0049_steps_go_live.sql`. Step 4: `npm test` passes.**

- [ ] **Step 5: Commit** with the message `0049: steps go-live for running orders; chase rules off`.

---

### Task 4: Shared step UI and Admin → Steps

**Files:**
- Create: `web/src/modules/steps/data.ts`
- Create: `web/src/modules/steps/StepItem.tsx`
- Create: `web/src/modules/steps/AdminSteps.tsx`
- Modify: `web/src/modules/documents/Documents.tsx`: export the existing `useFiles` and a new `slotTarget(slotCode, stored_on, o, shipment, lines)`, taken from the target logic inside `OrderDocSlots`.
- Modify: `web/src/modules/admin/Admin.tsx`: add `{ to: "/admin/steps", label: "Steps" }` after Document slots.
- Modify: `web/src/routes.tsx`: add `/admin/steps`.

**Interfaces:**
- Consumes: the RPCs from Task 2, the `v_order_steps` columns from Task 1, and `useRows`/`useApp().db.rpc`/`run` from `@/app/store`.
- Produces:
  - `TRACK_LABEL: Record<string,string>` = `{ money: "Money", artwork: "Artwork", assembly: "Assembly", logistics: "Logistics" }`.
  - `STATE_TONE` (done green, late red, open blue, waiting grey, skipped/not_needed grey with a line-through label).
  - `useStepActions()` returns `{ done(o, code), skip(o, code), reopen(o, code), assign(o, code, user), due(o, code, date), revision(o) }`. Each runs through `run(...)`, with toasts "Step done", "Skipped", and so on. Skip and revision ask for the reason or note in a small dialog.
  - `trackProgress(steps) → { track, done, total }[]`, where done counts done, skipped and not_needed.
  - `<StepItem s={row} compact? onUpload? files? />`
    - Shows a state icon, the label, the date (done_on when done, else due_date as "due 12 Dec" or "3 days late"), the assignee initials, and a party tag "Customer"/"Factory" when the party is not us.
    - Its menu offers: Mark done (check steps only), Skip…, Reopen, Assign to…, Move deadline…, and Revision needed (on `customer_approval`).
  - `<AdminSteps />`: one table per flow.
    - Editable inline: label (text), days (number), default person (select from `profiles` plus "Anyone"), active (checkbox).
    - Read-only: track, party, and "Completes by" (a readable text for proof:ref).

- [ ] **Step 1: Write these files.** Use the existing `DataTable` inline edit (`Col.edit`) for AdminSteps, and the existing `Pill`/`selectClass`/`ConfirmDialog` from `@/app/ui`.
- [ ] **Step 2: `cd web && npx pnpm build && npx pnpm lint`.** Expected: build ok; no new lint warnings (record the before/after counts).
- [ ] **Step 3: Commit** with the message `Steps: shared step item, actions, Admin → Steps`.

---

### Task 5: Today screen

**Files:**
- Create: `web/src/modules/steps/Today.tsx`
- Modify: `web/src/routes.tsx`: `/` → Today (section `today`), `/overview` → the existing Dashboard (section `today`).
- Modify: `web/src/App.tsx`: the first NAV item becomes `{ to: "/", section: "today", label: "Today", icon: Sun }`; remove the Tasks item.
- Modify: `web/src/app/CommandPalette.tsx`: list "Today" and "Overview (figures)" if pages are listed there.

**Interfaces:**
- Consumes: `v_order_steps` (eq `order_open: true`), `v_orders` (eq `is_open: true`) for money, `tasks` (eq `status: 'open'`), Task 4's `StepItem`, `trackProgress`, `useStepActions`, and `useApp().session.id` for "me".
- Produces: the page.
  - **Top.** Four `Stat` cards:
    - **Late**: our steps (party us) in state late, in the current filter.
    - **Due today**: our steps due today.
    - **To receive**: sum of `outstanding` per currency over open orders, shown as one line per currency like the Overview.
    - **To pass on to factory**: count of `factory_deposit`/`factory_balance` steps in open/late.
  - **Filter.** Segmented control: Mine · Colleague · All, saved in `?who=`. Mine = assignee is me or null.
  - **"Needs doing".** One card per order that has a step with party us in state late, or due within 3 days. Sorted late first, then by earliest due date. Each card shows:
    - PI and customer, linking to the order;
    - three (or two) progress bars from `trackProgress`;
    - the next step as `StepItem`. For check steps, a direct "Done" button calls `step_done`.
  - **"Waiting on others".** Steps with party customer or factory in state late/open, due within 7 days. Late ones are red and read "chase".
  - **"Loose tasks".** The existing `TaskItems` with open tasks, plus "+ Task".
  - **Empty state.** "Nothing late or due in the next 3 days."

- [ ] **Step 1: Write `Today.tsx` and wire the routes and nav.**
- [ ] **Step 2: Build and lint** as in Task 4.
- [ ] **Step 3: Commit** with the message `Today: start screen with steps, waiting on others and loose tasks`.

---

### Task 6: Order page variant A

**Files:**
- Modify: `web/src/modules/orders/OrderDetail.tsx`
- Modify: `web/src/modules/orders/OrderTabs.tsx`
- Create: `web/src/modules/orders/OrderHeader.tsx`
- Create: `web/src/modules/steps/OrderSteps.tsx`

**Interfaces:**
- Consumes: Task 4's components and `slotTarget`/`useFiles`; `v_order_steps` eq this order; `attachments` for the chips (same three places as Documents); `v_orders` row (already loaded by `useOrder`); `v_order_rule_checks` eq this order (only for the missing line); and the margin threshold from `automation_rules` (`trigger_type = 'margin_below' and active`).
- Produces:
  - **`<OrderHeader>`**
    - Left: PI, StatusPill, customer link, a flow select (Automatic (<auto flow>) · FOB · EXW from factory · EXW from stock · EXW with assembly; it writes `sales_orders.flow`), terms, currency, customer PO, and the PO numbers as links.
    - Below that, compact figures: total, received, outstanding, margin (when allowed).
    - Right: "Next step" (the first not-done step with party us, ordered by due date), its due date and the assignee. Also a small status select that writes `sales_orders.status`.
    - One "What's missing" line joins the parts below with " · ", or is hidden when empty:
      - failed validation rules (the existing `OrderRuleChecks` data, condensed);
      - "N lines without cost price";
      - "Low margin: 7.5%" when `margin_pct` < the threshold;
      - "Transport cost missing" when `v_order_delivery.transport_missing`.
    - The existing header buttons stay (Register payment, Edit, PI, Invoice, Repeat, Cancel, Delete).
  - **`<OrderSteps o shipment lines>`**
    - One white card per track of the order's flow, side by side: `lg:grid-cols-3`, or `lg:grid-cols-2` with two tracks. Each card shows the track title with "done/total" and lists its `StepItem`s.
    - Each document step shows its files as chips (click opens) and a drop zone. A file dropped there uploads into `slot` at `slotTarget(...)` through `useFiles().upload`. After the upload the step turns done on the next reload, which `run`/`useRows` already does.
  - **Removed from the page:**
    - `OrderPath`, `OrderApproval`, the flags row and the "Next actions" box;
    - the `v_attention` and `v_order_flags` queries;
    - the `Stat` row.
  - **Tabs** under the step columns and the order lines block:
    - Shipping: shipment, packing, shipping_docs;
    - Money: schedule, payments, supplier_payments, costs, money;
    - Documents: slots;
    - Notes: tasks, notes;
    - History: history.
    - The default tab is Shipping. Remember the last tab as today.

- [ ] **Step 1: Write the components and replace the top of `OrderDetail`.**
- [ ] **Step 2: Grep check.** `grep -n "v_attention\|v_order_flags\|OrderPath\|OrderApproval" web/src/modules/orders/OrderDetail.tsx` must print nothing.
- [ ] **Step 3: Build and lint** as in Task 4.
- [ ] **Step 4: Commit** with the message `Order page: header with next step, three step columns, tabs`.

---

### Task 7 (controller): visual check, live and deploy

- [ ] **Local check.** Run the vite dev server locally with a seed that includes the FOB order PI 26169 and the EXW order 26191 (regenerate `web/public/seed.json`; the scratch seed script makes it). Check Today, the order page of both, Admin → Steps, and an upload into a step's drop zone. Compare against `orderpagina.html` and `schets-schermen.html`.
- [ ] **Live database (read-only first).** Count the open orders per computed flow and the steps that would be assumed. Sanity-check that no status would change. Then apply 0047, 0048 and 0049, each in its own transaction with a `schema_migrations` row. Verify:
  - `select count(*) from v_order_steps where order_open and state = 'late'` is a believable number, not hundreds;
  - the chase rules are off.
- [ ] **Release.** Mark rows 0047–0049 as "ja (date)" in `docs/MIGRATIONS.md`, merge to main, push, watch CI, then open the live site's Today page and one live order.
