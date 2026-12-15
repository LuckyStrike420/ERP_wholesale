# Block 3: Payments per order — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Payments page becomes one list with a row per open order: customer on the left, factory on the right, the next money step underneath, with "to receive · to pay · to pass on" at the top.

**Architecture:** One new migration adds two light views: `v_money_pos` (a row per order × PO, plus POs without an order) and `v_money_totals` (sums per currency). The customer side comes from the existing `v_orders`, and the next money step from the existing `v_order_steps` (`track = 'money'`). The page `/payments` gets a new component. The tabs become "By order" and "Ledger". Booking a payment does not change (`register_customer_payment`, `register_supplier_payment`).

**Tech Stack:** Postgres views (Supabase), tested with PGlite and node:test (`npm test`). React + TS + Tailwind in `web/`.

**Spec:** `docs/superpowers/specs/2026-12-09-order-follow-ups-design.md` (section "Blok 3", plus choice 4 "PO gedeeld door meerdere orders").

## Global Constraints

- The UI stays English: all screen text in English.
- Never change an applied migration. Tests come first (PGlite, `npm test`). Views use `security_invoker = true`. Grant explicitly: `grant select on … to authenticated` (new objects are closed to PUBLIC, 0042).
- Apply to Supabase first, then the website. Live tracks migrations in `supabase_migrations.schema_migrations`. Never run `npm run supabase:setup` on live.
- The app loads at most 2 requests at a time (`MAX_PARALLEL = 2`). The new page reads at most 4 views: `v_orders`, `v_money_pos`, `v_money_totals`, `v_order_steps`.
- Never add euros and dollars together: every amount is per currency, as `PerCurrency` already does.
- Another session shares the checkout. Do not touch `agent/`, `0046*`, `tests/ordermap-agent.test.ts` or `tests/terms-tasks.test.ts`. Never run `git add -A`.

## Rules this plan settles (my calls, from the spec and the step rules in 0048)

1. **To pass on** follows the step rules. Rule: "factory deposit after customer deposit; factory balance after customer balance".
   - Balance part: if every order on the PO is fully paid (`outstanding <= tol`), the PO's whole `outstanding` is to pass on.
   - Deposit part: otherwise, if every order has paid its deposit (`deposit_outstanding <= tol`), the PO's `deposit_outstanding` is to pass on.
   - Otherwise nothing.
   - No conversion is needed, so a USD PO on a EUR order works.
2. **Factory state per part** (`deposit_state`, `balance_state`), in this order of precedence:
   - `none`: the part is 0; only for the deposit.
   - `paid`
   - `late`: its own due date has passed.
   - `to_pass_on`
   - `after_customer`: still waiting for the customer.
   - `open`: a PO without an order.
3. **Shared PO** (does not happen live yet): shown at every order, with `shared_with` = the other PI numbers. Totals count each PO once.
4. **Which orders are listed:** `is_open` and `status <> 'draft'`. An order that is fully paid on both sides stays visible until it is completed. The filter chip "Open money" (default) hides those.
5. **The old lists "To receive" and "To pay" disappear.** `/payments/suppliers` shows the same page, so old links keep working. `v_open_items*` stay, because the menu badge reads them.

## Review Focus

- **An order without a PO** (stock order, or no PO made yet): the factory side says "No PO yet", and the row still appears. Test in Task 1 (`orders without PO still listed via v_orders; no v_money_pos row`) and in Task 2's browser check.
- **0% customer deposit and 30% factory deposit:** the factory deposit is to pass on right away, because nothing is waiting on the customer. Test in Task 1.
- **USD PO on a EUR order:** totals stay per currency, and the PO's amount appears under USD. Test in Task 1.
- **A voided payment** no longer counts. This follows from `v_orders`/`v_purchase_orders`; test in Task 1.
- **A cancelled order whose PO is still open:** the order drops off, and its PO shows under "Purchases without an open order". Test in Task 1.

---

### Task 1: Views `v_money_pos` and `v_money_totals`

**Files:**
- Create: `supabase/migrations/0054_payments_per_order.sql`
- Test: `tests/payments-per-order.test.ts`
- Modify: `docs/MIGRATIONS.md` (row 0054, live "nee")

**Interfaces:**
- Consumes: `v_orders` (id, pi_number, customer_name, currency, status, is_open, deposit_due, deposit_outstanding, outstanding), `v_purchase_orders` (id, po_number, supplier_name, currency, deposit_due, deposit_outstanding, outstanding, fully_paid, deposit_due_date, balance_due_date, payable, paid), `sales_order_lines.purchase_order_id`, `setting_num('payment_tolerance')`, `app_today()`.
- Produces:
  - `v_money_pos`: `sales_order_id uuid|null, pi_number, purchase_order_id, po_number, supplier_name, currency, payable, paid, deposit_due, deposit_outstanding, outstanding, deposit_due_date, balance_due_date, deposit_state text, balance_state text, to_pass_on numeric, shared_with text|null`. One row per (open non-draft order, PO), plus one row per open PO (`outstanding > tol`) that has no open order (`sales_order_id null`).
  - `v_money_totals`: `currency, to_receive, overdue_in, to_pay, overdue_out, to_pass_on, orders int, pos int`. One row per currency that has anything.

- [ ] **Step 1: Write the failing tests** in `tests/payments-per-order.test.ts`. Use `freshDb()` (today = 2026-11-10), `seed`, `mkOrder`, `mkPO` and `order`/`po` from `tests/fixtures.ts`. Book payments with `register_customer_payment(order, date, amount)` and `register_supplier_payment(po, date, amount)`. Set the PO's deposit with `update purchase_orders set deposit_pct = 0.3 where id = …`.
  - `before the customer pays: factory deposit after_customer, nothing to pass on`: an order (deposit 30%) with a linked PO (deposit 30%) gives one `v_money_pos` row with `deposit_state='after_customer'`, `balance_state='after_customer'` and `to_pass_on=0`.
  - `customer deposit in: PO deposit to pass on`: pay the order's `deposit_due`. Then `deposit_state='to_pass_on'`, `to_pass_on = po.deposit_outstanding`, and `v_money_totals.to_pass_on` for EUR is that same amount.
  - `factory deposit paid, customer fully paid: balance to pass on`: pay the PO deposit and the order's full outstanding. Then `deposit_state='paid'`, `balance_state='to_pass_on'` and `to_pass_on = po.outstanding`.
  - `late beats waiting`: a PO with `deposit_due_date = '2026-11-01'` and an unpaid customer gives `deposit_state='late'`, `to_pass_on=0`, and `overdue_out` = the deposit outstanding.
  - `0% customer deposit: factory deposit to pass on at once`: an order with `deposit_pct=0` gives `deposit_state='to_pass_on'`.
  - `USD PO on a EUR order stays per currency`: the PO currency is USD and the order currency EUR. `v_money_totals` has a USD row with `to_pay` = the PO outstanding, and the EUR row has `to_pay = 0` (or no EUR to_pay).
  - `voided payment does not count`: void the customer deposit with `void_payment`, and the state goes back to `after_customer`.
  - `cancelled order: its open PO moves to the no-order rows`: `update sales_orders set status='cancelled'` gives `sales_order_id is null` on that PO's row.
  - `orders without PO still listed via v_orders; no v_money_pos row`: no row for that order in `v_money_pos`, and `v_money_totals.orders` counts it.
  - `shared PO: one row per order, counted once`: two orders with lines on one PO give two rows, each with `shared_with` = the other PI number. `v_money_totals.pos = 1` and `to_pay` = the PO outstanding (once).
  - `authenticated can read, anon cannot`: same pattern as `tests/function-access.test.ts`.

- [ ] **Step 2: Run them and see them fail**
  Run: `npm test -- --test-name-pattern="" tests/payments-per-order.test.ts` (or `node --test` as `package.json` does).
  Expected: FAIL with `relation "v_money_pos" does not exist`.

- [ ] **Step 3: Write `0054_payments_per_order.sql`**
  - The two views from "Produces", using rules 1–3 above. `shared_with` = `string_agg` of the other open orders' PI numbers on the same PO, or null.
  - `v_money_totals` sums the customer side from `v_orders` (open, non-draft, `outstanding > tol`, `overdue_amount`). It sums the factory side from `v_money_pos` over distinct `purchase_order_id`, in the PO's currency.
  - Add `grant select … to authenticated` and `revoke all … from anon`.
  - Add a roll-back line at the top: `drop view v_money_totals, v_money_pos`.

- [ ] **Step 4: Run all tests and see them pass**
  Run: `npm test`
  Expected: 136 tests (125 + 11 new), all pass except 1 skipped.

- [ ] **Step 5: Commit**
  ```bash
  git add supabase/migrations/0054_payments_per_order.sql tests/payments-per-order.test.ts docs/MIGRATIONS.md
  git commit -m "Payments per order: views for the factory side and the totals"
  ```

### Task 2: The page "By order"

**Files:**
- Modify: `web/src/modules/payments/Payments.tsx`. Replace `OpenItems`, `ToReceive` and `ToPay` with `ByOrder`. Keep `Ledger`, `VoidPayment`, `PerCurrency` and `SummaryCard`. `PaymentTabs` becomes "By order" (`/payments`) and "Ledger".
- Modify: `web/src/routes.tsx:26,53`. `/payments` and `/payments/suppliers` both render `ByOrder`.
- Regenerate local seed only if the page needs data it lacks: `/private/tmp/claude-501/s/303938238329/scratchpad/mkseed.mts`.

**Interfaces:**
- Consumes: `v_money_pos`, `v_money_totals` (Task 1), `v_orders` (`eq: { is_open: true }`, drop `status === 'draft'` on the client), and `v_order_steps` (`eq: { order_open: true, track: 'money' }`, ordered by `sort`). The next money step = the first row per order whose `state` is not `done`/`skipped`. Show its label, who is up (customer / factory / us) and its due date.
- Produces: `export function ByOrder()`.

- [ ] **Step 1: Build `ByOrder`**
  - Top: three `SummaryCard`s from `v_money_totals` with `PerCurrency`: "To receive" (hint: overdue amount), "To pay" (hint: overdue), and "To pass on" (hint "received from the customer, not yet paid to the factory").
  - Filter chips: "Open money" (default; hides rows where everything is paid), "Overdue", "To pass on", "Waiting for customer", "All". Also a search on PI, customer, PO and supplier.
  - One card per order:
    - Header: PI number (link to the order) · customer · `StatusPill`.
    - Left "Customer": Deposit and Balance, each with its amount and a pill: paid (green) / open / late (red, with days late) / "none" when the deposit is 0.
    - Right "Factory": per PO row, `PO number · supplier`, with Deposit and Balance pills (`paid`, `late`, `to pass on` amber, `after customer` grey). Add "shared with PI …" when `shared_with` is set. Show "No PO yet" when there are no rows.
    - Footer: the next money step, plus a "Payment" link to `orderPath(o) + "/payment"`, and per PO to `poPath(po) + "/payment"`.
  - Sort: overdue first, then to pass on, then the next step's due date.
  - Below the list: a section "Purchases without an open order" lists the `v_money_pos` rows with `sales_order_id == null`, each with its outstanding amount and a Payment link.

- [ ] **Step 2: Build and lint**
  Run: `cd web && npx pnpm build && npx pnpm lint`
  Expected: build passes, and no new warnings in `Payments.tsx` or `routes.tsx`.

- [ ] **Step 3: Check in the browser** (local test mode, http://localhost:5174/payments).
  - The cards show both sides.
  - An order without a PO shows "No PO yet".
  - Booking a customer deposit on an order with a PO moves that PO to "to pass on", and the total updates.
  - `/payments/suppliers` opens the same page.
  - The Ledger tab still works.

- [ ] **Step 4: Commit**
  ```bash
  git add web/src/modules/payments/Payments.tsx web/src/routes.tsx
  git commit -m "Payments: one list per order, customer left and factory right, with what to pass on"
  ```

### Task 3: Live

- [ ] **Step 1:** Create `applyNN.mjs` from `apply51.mjs`, then apply 0054 to live in one transaction and record it in `schema_migrations`, then `notify pgrst`.
- [ ] **Step 2:** Read-only check on live:
  - `select count(*) from v_money_pos` returns about 19–20 rows.
  - `v_money_totals` has an EUR and a USD row.
  - Both views run in under 200 ms.
  - `authenticated` has select; `anon` does not.
- [ ] **Step 3:** Mark 0054 "ja" with the date in `docs/MIGRATIONS.md`. Commit, push to main and watch the deploy (`gh run watch`).
