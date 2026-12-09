# Stored Order Figures Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Order-line figures are calculated once per change and stored, so every screen that builds on `v_order_lines` (orders, attention, purchase orders, open items, reports) stops recalculating them.

**Architecture:**
- The current `v_order_lines` body becomes the view `calc_order_lines`, a verbatim copy of 0037.
- Its output is stored in `order_line_figures`.
- `v_order_lines` keeps its name and columns but reads the stored rows. In a transaction that has changed an input and not yet committed, it falls back to `calc_order_lines`.
- Any change to an input table marks the transaction dirty. One deferred trigger refreshes everything at commit, then runs the automation rules once.

**Tech Stack:** PostgreSQL (Supabase), plain SQL migration, node:test on PGlite.

**Spec:** `docs/superpowers/specs/2026-12-09-stored-order-figures-design.md`

## Global Constraints

- Never edit an applied migration; the new file is `supabase/migrations/0043_stored_line_figures.sql`.
- Views keep their names and columns (`create or replace view` with the identical column list).
- New functions start closed (0042): grant to `authenticated` only what the app calls.
- pg_cron is optional (absent on PGlite): schedule inside `if exists (select from pg_extension where extname = 'pg_cron')`.
- No business rule, formula or rounding changes. `npm test` stays green.

## Review Focus

- **A function that writes and then reads in the same transaction** must see the new figures: `create_order`, `preview_order`, the 0039 deposit trigger and `book_early_discount`. This is handled by the dirty-row fallback; Task 1 tests it in an explicit transaction.
- **Two users saving at the same moment:** refreshes must not deadlock or double-insert. This is handled with a table lock in the refresh function and tested indirectly by the full suite.
- **Tests that change `app.today` after creating data:** landed costs without an invoice date convert at today's rate. Stored figures may then differ from `calc_order_lines`, so the drift check would flag it. The nightly refresh covers live. Any failing test shows the case.
- **An import or bulk load with automations switched off (`app.no_automations`)** must still refresh the figures.
- **A cancelled or completed order** is refreshed like every other order, so it never drifts.

---

### Task 1: Stored line figures with commit-time refresh

**Files:**
- Create: `supabase/migrations/0043_stored_line_figures.sql`
- Test: `tests/stored-figures.test.ts`

**Interfaces:**
- Produces:
  - Table `order_line_figures`, with the same columns as `v_order_lines` and primary key `id`.
  - Table `figures_dirty(kind text primary key)`, where `kind` is `'figures'` or `'automations'`.
  - View `calc_order_lines`.
  - Function `refresh_order_figures() returns int`, the number of rows, SECURITY DEFINER.
  - Function `figures_drift() returns table(id uuid, problem text)`.
  - Trigger function `trg_mark_dirty()`, which takes the kind as TG_ARGV[0].
  - Deferred constraint trigger function `trg_flush_dirty()`.

- [ ] **Step 1: Write the failing tests in `tests/stored-figures.test.ts`**
  - `figures are stored after a change and match the calculation`: seed, `mkOrder` with 2 lines, then:
    - `select count(*) from order_line_figures` = 2
    - `select * from figures_drift()` returns `[]`
  - `inside an open transaction the change is already visible`:
    - `begin`, insert a line on an existing order, then `select count(*) from v_order_lines where sales_order_id = $1` = the new count
    - `rollback`, then the stored count is unchanged
  - `a cost-rule change refreshes existing lines`: update `product_cost_rules.cost_basis` for the fixed product, then the `v_order_lines.unit_cost` of an unfrozen line equals the new cost and `figures_drift()` is empty.
  - `automations still run once after an order change`: create an order with status `pi_sent`; a task titled `Chase deposit PI …` exists, once.

- [ ] **Step 2: Run them and confirm they fail.** Run `npx tsx --test tests/stored-figures.test.ts`. Expected: FAIL, `relation "order_line_figures" does not exist`.

- [ ] **Step 3: Write `0043_stored_line_figures.sql`**
  1. **`calc_order_lines`:** a verbatim copy of the 0037 `v_order_lines` body (`with (security_invoker = true)`).
  2. **The figures table:** `create table order_line_figures as select * from calc_order_lines`, then add the primary key `(id)`. Enable RLS, add policy `read_all` using `(select app_role()) is not null`, and grant select to authenticated.
  3. **The dirty table:** `figures_dirty (kind text primary key)`. RLS on with no policies; only definer functions touch it.
  4. **`refresh_order_figures()`:** SECURITY DEFINER.
     - `lock table order_line_figures in share row exclusive mode`
     - `delete` all, then `insert … select * from calc_order_lines`
     - Return the count.
  5. **`trg_mark_dirty()`:** statement-level, SECURITY DEFINER: `insert into figures_dirty values (TG_ARGV[0]) on conflict do nothing`.
  6. **`trg_flush_dirty()`:** row-level `after insert` constraint trigger on `figures_dirty`, `deferrable initially deferred`, SECURITY DEFINER.
     - If a `'figures'` row exists: delete it and call `refresh_order_figures()`.
     - Then, if an `'automations'` row exists: delete it and, unless `app.no_automations = 'on'`, call `run_automations()` inside `begin … exception when others then null`. That is the same never-block rule as 0019.
  7. **`'figures'` triggers:** `after insert or update or delete or truncate … for each statement execute function trg_mark_dirty('figures')` on the 16 input tables:
     - app_settings, batch_items, batches, commission_agreements, fx_rates, landed_costs, order_cost_lines, order_types
     - price_agreements, product_cost_rules, products, purchase_orders, sales_order_lines, sales_orders, shipment_orders, supplier_invoices
     - Also on purchase_order_lines, shipments, customers and assemblies (cheap over-inclusion).
  8. **Automations:** replace the five 0019 `automations` triggers (drop them) with `trg_mark_dirty('automations')` on the same tables and events.
  9. **`v_order_lines`:** `create or replace view v_order_lines with (security_invoker = true) as select * from order_line_figures where not exists (select from figures_dirty) union all select * from calc_order_lines where exists (select from figures_dirty)`.
  10. **`figures_drift()`:** rows in `(stored except calc)` union `(calc except stored)`, labelled `'stored differs'` and `'calculation differs'`. Grant to authenticated.
  11. **Cron:** schedule `refresh-order-figures` at `'50 2 * * *'`, running `select public.refresh_order_figures()`.
  12. **Initial fill:** `select refresh_order_figures();`

- [ ] **Step 4: Run the new tests, then the whole suite.** Run `npx tsx --test tests/stored-figures.test.ts && npm test`. Expected: all pass. A failing old test points to a missing input table or a same-transaction reader; fix it in 0043.

- [ ] **Step 5: Commit** with `git add supabase/migrations/0043_stored_line_figures.sql tests/stored-figures.test.ts`, message "Stored order-line figures (0043)".

### Task 2: Drift becomes visible on the dashboard; docs

**Files:**
- Create: `supabase/migrations/0044_figures_drift_attention.sql`
- Modify: `docs/MIGRATIONS.md` (rows 0043 and 0044, "nee"), and the design doc (section "Changes during build")
- Test: `tests/stored-figures.test.ts`

**Interfaces:**
- Consumes: `figures_drift()` from Task 1.
- Produces: table `figures_drift_log(checked_at timestamptz, differences int)`, and function `check_figures_drift() returns int`, which logs a row only when the count is above 0. Cron job `check-figures-drift` at `'55 2 * * *'`.

- [ ] **Step 1: Failing test** `drift is logged and never silent`: as superuser, update one `order_line_figures.revenue` by +1, call `check_figures_drift()` (it returns 1), and `figures_drift_log` gains a row.
- [ ] **Step 2: Implement** `check_figures_drift()`.
  - Decision: **no** new `v_attention` row. `v_attention` is defined 10 times and every column change risks the screens.
  - Instead, the refresh at 02:50 fixes any drift, and the 02:55 check records it if it remains.
  - The dashboard notice moves to the redesign step. This is noted in the design doc as a change.
- [ ] **Step 3: Run** `npm test`. Expected: all pass.
- [ ] **Step 4: Commit.**

### Task 3: Measure

- [ ] **Locally:** extend the scratch perf probe (27 orders, 54 lines). Expected: `v_attention` and `v_orders` time is no higher than before, and a save of one order takes under 100 ms locally.
- [ ] **Live:** after Sander's access is in place, apply 0043–0044 and replay the 13 overview requests in parallel. Report the total and slowest time against the goals: overview under 2 s, each view under 300 ms.
