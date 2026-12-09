# Stored order figures (speed step B)

**Date:** 9 December 2026 · **Branch:** `stap-1-beveiliging-en-snelheid` · **Status:** design, waiting for approval

## Why

The app is slow and sometimes shows wrong "all fine" messages. Measured on live on 9 December 2026:

- Each heavy view is fine on its own: `v_orders` 0.2–0.9 s, `v_attention` 0.6–1.0 s.
- One page asks for 12–14 of them at once. Each one recalculates every order line from scratch through a chain about 7 views deep (`v_attention` → `v_orders` → `v_order_lines` → `line_landed()` → `v_line_landed` → …).
- The small Supabase server then needs 5–9 s per view, some views hit the statement timeout (code 57014), and the server stays slow for minutes after such a burst. The same view measured 0.6 s, then 3.3 s, then 1.0 s within a few minutes.

There are only 27 orders and 50 lines. The data volume is not the problem. The problem is how much work each page load causes.

Step A (done, same branch) took the worst load away: no automations run when the app opens, at most 2 queries at once, and honest empty states. Step B removes the repeated work itself.

**Goal:** every screen loads in under 1 second on the current Supabase plan. The same figures still come out, to the cent. It must stay fast when the CRM and more data are added.

## Goals, non-goals, anti-goals

- **Goals:**
  - Line and order money figures are calculated once, when something they depend on changes, and stored.
  - Screens read stored numbers.
  - Every existing test passes unchanged.
- **Non-goals:**
  - Changing any business rule, formula or rounding.
  - Changing the screens. They keep reading the same view names and columns.
  - Speeding up reports that are rarely opened (timeline, recycle bin, stock movements). Those keep their current views.
- **Anti-goals (a failure even if it is fast):**
  - A stored figure that differs from what the calculation would give.
  - A save that gets noticeably slower (over 1 s).
  - Any figure that silently goes stale.

## Approaches considered

1. **Calculation cache refreshed by triggers (chosen).**
   - The existing calculation stays the single source of truth, renamed to `calc_order_lines` / `calc_orders`.
   - Its output is stored in tables.
   - When an input changes, the orders it affects are recalculated at the end of the transaction.
   - Pro: formulas are untouched, and the cache can be checked against the calculation at any time.
   - Con: every input table needs a trigger, and a missed one means stale numbers. The test suite and a drift check guard against that.
2. **Materialized views, refreshed completely after every change.**
   - Simplest to write.
   - But every save recalculates everything (1–3 s on the throttled server), and a materialized view cannot be refreshed partially.
   - Rejected because of the anti-goal on slower saves.
3. **Rewrite the views to be cheaper.**
   - Fewer layers, no function fences.
   - Hard to prove the figures stay identical across about 40 earlier migrations, and it doesn't stop each page from recalculating everything.
   - Rejected.

Also rejected: paying for a bigger Supabase server. It hides the cost instead of removing it, and the CRM would hit the same wall later.

## The design

### What is stored

| Table | Key | Contents |
|---|---|---|
| `order_line_figures` | `line_id` | Every column `v_order_lines` returns today (unit cost and its source, extra and landed costs, revenue, cost, margin, VAT …) |
| `order_figures` | `order_id` | The parts of `v_orders` that do **not** depend on today's date: totals, received, outstanding, deposit amounts, due dates, margin, cost completeness |

Both tables have `refreshed_at`. Only the refresh function writes to them. Every role may read them, which matches today's rule that all roles read everything.

### What stays calculated on read

Anything that changes with the date stays in the view and is calculated from the stored amounts plus `app_today()`: days late, overdue amount, reminder due, payment status buckets. That is simple arithmetic on one row per order.

- `v_order_lines` and `v_orders` keep their names and columns.
- Their body becomes "stored figures plus date arithmetic".
- The old bodies move unchanged to `calc_order_lines` and `calc_orders`.

### When figures are refreshed

- **One refresh function:** `refresh_order_figures(order_ids uuid[])` recalculates the given orders from `calc_*` and upserts both tables. `null` means all orders.
- **Order-level inputs** (sales orders and lines, order cost lines, adjustments, invoices, payments and allocations, write-offs, shipments and shipment links, commissions):
  - A row trigger notes the affected order id(s) in a per-transaction dirty list.
  - One deferred constraint trigger refreshes those orders once, at commit.
  - A save therefore pays for its own order or orders only.
- **Everyday purchasing and stock inputs**, mapped to the orders they touch *(my call; these saves must also stay under 1 s)*:
  - `purchase_orders`, `supplier_invoices`, `purchase_order_lines`: orders with a line on that PO.
  - `batches`, `batch_items`, stock-receiving: orders with a line sold from that batch.
  - `landed_costs`: the order, the orders on that shipment, or the orders sold from that batch, depending on what the cost is booked on.
  - Commissions: the order(s) of that agreement.
- **Rare global inputs** (`app_settings`, `fx_rates`, `product_cost_rules`, `price_agreements`, VAT and payment-terms tables):
  - Mark **all** orders dirty, including completed and cancelled ones *(my call)*. Stored figures always equal the calculation; frozen costs already stay frozen through the existing freeze rules (0002, 0008), so no new business rule is needed.
  - These edits may take 1–3 s on the throttled server; that is acceptable because they are rare.
- **Date-driven inputs:**
  - Landed costs without an invoice date convert currency at today's rate.
  - A nightly pg_cron job (`refresh-order-figures`, 02:50) refreshes all orders.
- **Builder's call:** the builder confirms the full list of inputs by reading what `calc_order_lines` and `calc_orders` read, using `pg_depend` and the function bodies. The lists above are the expected answer, not a limit.

### Safety

1. **The existing 75 tests run against the stored figures automatically,** because they read `v_orders` and `v_order_lines`. A missing trigger makes a test fail.
2. **New test, per scenario family:** after the scenario, `select * from figures_drift()` returns no rows. `figures_drift()` compares stored figures with `calc_*` for all orders.
3. **On live:** a nightly cron runs `figures_drift()` and records any difference in a small `figures_drift_log` table. A new row kind is added at the end of `v_attention` ("Stored figures differ from the calculation", severity Action), so the dashboard shows it without a website change *(my call)*. A stale figure then becomes visible instead of silent.
4. **Rollback:** reapply the previous `v_order_lines` / `v_orders` definitions from migration 0040/0038 and drop the triggers. No business data changes.

### Also in this step (cheap, same goal)

- The sidebar's payment badge and the dashboard read `v_open_items_totals`. Because `v_orders` is now cheap, they become cheap without other changes.
- `trg_run_automations` runs on every order or line write. It moves to the same deferred, once-per-transaction pattern, so a save no longer evaluates every rule over every order.

## Constraints

- Supabase Postgres, plain SQL migrations. The next files are `0043_…`.
- Follow `docs/MIGRATIONS.md`:
  - Never edit an applied migration.
  - Views only gain columns at the end.
  - Explicit grants to `authenticated` (and since 0042, new functions start closed).
  - Run the migration on Supabase first, then deploy the website.
- Tests run on PGlite (`npm test`). Everything must work there too: pg_cron is optional, as in 0019.
- Pushing to GitHub and applying on Supabase is done by Sander. The account on this Mac can only read the repository.

## Done means

Pass/fail:
- `npm test` green, plus the new drift tests.
- `figures_drift()` is empty on live after applying.
- Saving an order, PO, supplier invoice, landed cost or batch takes under 1 s.

Goals, measured and reported (not pass/fail) *(my call)*:
- The overview loads completely in under 2 s cold; each view in under 300 ms.
- This step stores only line and order figures. If `v_attention` or `v_purchase_orders` still miss the goal, stop and report the numbers. Storing purchase-side or attention figures is a follow-up decision, not part of this step.

## Left to the builder

- The exact column split between stored and date-calculated parts of `v_orders`, following the rule above (anything that reads `app_today()` stays calculated).
- Index choice on the figure tables.
- Whether `order_figures` and `order_line_figures` are refreshed by one function or two.

## Changes during build (9 Dec 2026)

Found while reading the code; each keeps the goals and anti-goals.

1. **Only line figures are stored** (`order_line_figures`), not order figures. Every heavy view (`v_orders`, `v_attention`, `v_purchase_orders`, open items, cash flow, health) builds on `v_order_lines`, so they all get cheaper without splitting `v_orders` into stored and date-based columns. Storing order totals too is the next lever if live is still too slow.
2. **One full refresh per transaction instead of mapping each input to its orders.** Lines share supplier-invoice variance across a PO, landed costs across shipments and batches, and costs across products, so a narrow mapping would be the easiest place to miss a link. A full refresh at 300 orders costs about 130 ms per save locally, which is less than before, because automations now also run once per save instead of once per statement.
3. **Same-transaction fallback.** Inside a transaction that changed an input, `v_order_lines` reads the live calculation. 4 existing tests (previews, approvals gate, payment terms) depend on this.
4. **Drift notice:** logged in `figures_drift_log` nightly (0044). The dashboard notice moves to the redesign; `v_attention` is not touched.

**Measured locally** (PGlite, 300 orders / 600 lines, as a signed-in user), old → new:

| View | Old | New |
|---|---:|---:|
| `v_order_lines` | 77 ms | 25 ms |
| `v_orders` | 137 ms | 73 ms |
| `v_attention` | 264 ms | 129 ms |
| `v_open_items` | 176 ms | 101 ms |
| `v_cash_flow` | 213 ms | 62 ms |
| `v_customer_health` | 219 ms | 106 ms |
| Save one order | 168 ms | 131 ms |
