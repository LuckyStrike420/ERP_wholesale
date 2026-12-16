# Block 4: Prices on the customer — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The customer page gets a Prices tab with the agreed $ and € prices per product: the purchase price that follows from each, and the margin. The product page shows the batches in stock and which customers have their own price.

**Architecture:**
- One migration:
  - Folds the "standard agreements" (agreements without a customer) into the product's own standard price.
  - Adds two views: `v_batches_in_stock` and `v_customer_prices`.
  - Adds two functions that write agreements: `set_customer_price` and `remove_customer_price`.
- The purchase price comes from the existing `calc_unit_cost`. For € (EXW), it uses the batch that ships next: the oldest batch with stock.
- A new order line still takes its price from `suggest_sale_price`, unchanged.

**Tech Stack:** Postgres (Supabase), tested with PGlite and node:test (`npm test`). React + TS + Tailwind in `web/`.

**Spec:** `docs/superpowers/specs/2026-12-09-order-follow-ups-design.md`, section "Blok 4". The mockup Sander approved is `.superpowers/prices-mockup.html` (artifact https://claude.ai/artifact/CLxesn4BmtRJQC8xrVZD4y).

## Global Constraints

- The UI stays English.
- Never change an applied migration.
- Tests come first (PGlite, `npm test`).
- Views use `security_invoker = true`.
- Grant explicitly: `grant select/execute … to authenticated`, revoke from public. Guard the anon revoke with `if exists (select from pg_roles where rolname='anon')`.
- Apply to Supabase first, then the website. Never run `npm run supabase:setup` on live. Every UPDATE/DELETE needs a WHERE (pg_safeupdate).
- Never add euros and dollars together:
  - $ means order type FOB (USD), € means order type EXW (EUR); `order_types` holds only these two.
  - On screen, $ and € are separate column groups.
- Another session shares the checkout:
  - Do not touch `agent/`, `0046*`, `tests/ordermap-agent.test.ts` or `tests/terms-tasks.test.ts`.
  - Never run `git add -A`.

## What Sander decided (15–16 Dec)

1. **The Prices tab lists only products with a price agreed for this customer.** Every other product uses the standard price.
2. **Both currencies can always be filled in,** for each product: the customer price in $ and in €, and the standard price on the product in $ and in €.
3. **No start or end dates on screen.**
4. **For a product bought per batch (such as Clever Cane in €), the batch decides the purchase price.**
   - There is no standard purchase price for such a product.
   - The tab calculates with the batch that ships next.
   - On the order line, the chosen batch decides, as it does now.

## Rules this plan settles (my calls)

1. **The standard price lives only on the product** (`products.sale_price_fob/exw`).
   - The 2 live agreements without a customer are folded in:
     - If the product already has a price, it stays: Clever Cane keeps € 9.31, not the agreement's € 9.30.
     - Otherwise the agreement's price is copied.
   - Then those agreements are deleted. The audit log keeps them.
   - After this, `customer_id` is required.
2. **One current agreement per customer, product, type and quantity step.** A unique index enforces this: `(customer_id, product_id, order_type, coalesce(moq,0)) where valid_to is null`.
3. **Old orders keep their purchase price.**
   - `calc_unit_cost` finds an agreed purchase price by the *exact* sale price.
   - So when the price of an agreement that order lines already use changes, the old row is not overwritten. It is closed (`valid_to = app_today()-1`) and a new row starts (`valid_from = app_today()`).
   - If no order line uses it, the row is updated in place.
   - Removing a price works the same way: a used row is closed, an unused row is deleted.
   - These dates stay internal and never appear on screen.
4. **Ships next** = the batch item for that product with `stock > 0`, oldest `received_date` first (nulls last), then `batch_number`.
   - Its € purchase price per piece = `calc_unit_cost` with that batch item, plus `v_batch_landed.per_unit_eur` (0 when no landed costs are booked).
   - A product with no batch in stock falls back to the agreed purchase price, and then to the cost rule, as `calc_unit_cost` already does.
5. **Margin colours:**
   - red when negative;
   - amber below 10%, matching the "Margin below 10%" warning;
   - green otherwise.
6. **The agreed purchase price can be edited on the tab.**
   - It is the Purchase cell of a non-batch price. Empty means the cost rule applies.
   - `/prices` stays hidden (block 1). Its form now requires a customer.

## Review Focus

- **Changing JML's $ 8.34 when open orders use it:** the old order lines keep $ 7.49 as their agreed purchase price. Test in Task 1 (`price change on a used agreement closes the old row`).
- **A product sold only per batch, with no stock left:** the tab shows "no purchase price", never 0. Test in Task 1 (`no batch in stock and no rule → cost null`).
- **Quantity steps:** 600 pcs → € 12.00, 100 pcs → € 13.00, and the tab shows both rows. Test in Task 1 (`suggest_sale_price uses the quantity step`).
- **Typing "8,50" with a comma, or clearing a cell:**
  - a comma is read as a decimal point;
  - an empty customer price removes that currency's agreement;
  - when both currencies are empty, the row is gone after a reload.

  Checked in Task 2's browser check.
- **Two people adding the same product and currency:** the unique index stops the second insert, and the tab shows the error message. Test in Task 1 (`second current agreement for the same key is refused`).

---

### Task 1: Migration 0055 — standard price on the product, views, write functions

**Files:**
- Create: `supabase/migrations/0055_prices_on_customer.sql`
- Test: `tests/customer-prices.test.ts`
- Modify: `docs/MIGRATIONS.md` (row 0055, live "nee")

**Interfaces:**
- Consumes:
  - `price_agreements`
  - `products.sale_price_fob/exw`
  - `calc_unit_cost(product, customer, order_type, unit_price, batch_item, override, date)`
  - `v_batch_item_stock` (batch_item_id, product_id, batch_number, received_date, stock)
  - `batch_items` (cost_basis, share_above_basis)
  - `v_batch_landed` (batch_item_id, per_unit_eur)
  - `app_today()`
- Produces:
  - `v_batches_in_stock`: `batch_item_id, product_id, batch_number, received_date, stock, cost_basis, share_above_basis, landed_per_unit numeric (0 if none), ships_next bool` (exactly one true per product with stock).
  - `v_customer_prices`: only current rows (`valid_from` null or ≤ today, `valid_to` null or ≥ today). Columns: `id, customer_id, customer_name, product_id, product_name, sku, order_type, currency, sale_price, moq, agreed_cost, standard_price, unit_cost numeric|null, cost_source text|null ('batch'|'agreement'|'product_rule'), batch_number text|null, margin numeric|null, margin_pct numeric|null`.
    - `unit_cost` includes `landed_per_unit` when `cost_source = 'batch'`.
    - `margin = sale_price - unit_cost`.
    - `margin_pct = margin / sale_price`, null when the sale price is 0.
  - `set_customer_price(p_customer uuid, p_product uuid, p_order_type text, p_moq int, p_sale_price numeric, p_agreed_cost numeric) returns uuid`: upsert by the key in rule 2, versioning per rule 3. A null `p_sale_price` raises.
  - `remove_customer_price(p_id uuid) returns void`: deletes or closes per rule 3.

Both functions are `security invoker`, granted to authenticated. A row counts as "used" when a `v_order_lines` line of a non-cancelled order has the same customer, product, `order_type` and `round(unit_price,4) = round(sale_price,4)`.

- [ ] **Step 1: Write the failing tests** in `tests/customer-prices.test.ts`, using `freshDb`, `seed`, `mkOrder` and `num`. The seed has `fixed` (FOB/EXW basis 4.56) and `share` (EXW 9.94 + 50%).
  - `standard agreements fold into the product`:
    - The migration runs `fold_standard_agreements()` once. Keep the function (revoked from authenticated) so the test can run it again.
    - In the test, first `alter table price_agreements alter column customer_id drop not null`.
    - Insert standard agreements for two products: one whose product price is already set, one whose price is empty. Then call `fold_standard_agreements()`.
    - Expected: the price that was set stays, the empty one is copied in, and `count(*) where customer_id is null` = 0.
    - Set `not null` again; inserting a row with a null customer then raises.
  - `FOB price with agreed cost`: `set_customer_price(cust, fixed, 'FOB', null, 8.34, 7.49)` → `v_customer_prices` row with `unit_cost` 7.49, `cost_source` 'agreement', `margin` 0.85, `margin_pct` ≈ 0.1019.
  - `FOB price without agreed cost uses the rule`: price 6 → `unit_cost` 4.56, 'product_rule'.
  - `EXW uses the batch that ships next`:
    - Two batches for `share`: B-OLD (received 2026-10-01, stock 0 after an adjustment of −100) and B-NEW (2026-11-01, stock 50, basis 5, share 0).
    - Add a landed cost on B-NEW of €100 over 50 pcs, allocated by quantity.
    - At € 13: `unit_cost` = 5 + 2 = 7, `cost_source` 'batch', `batch_number` 'B-NEW'.
    - `v_batches_in_stock` has `ships_next` true only for B-NEW.
  - `no batch in stock and no rule → cost null`: a new product with only an EXW price → `unit_cost`, `margin` and `margin_pct` are null.
  - `quantity step rows`: Set 13 (moq null) and 12 (moq 576), both EXW.
    - Expected: two rows.
    - `suggest_sale_price(product, cust, 'EXW', today, 600)` → 12; with qty 100 → 13.
  - `suggest_sale_price falls back to the product price`: no agreement for cust2 → returns `sale_price_exw`, source 'product_price'.
  - `price change on an unused agreement updates in place`: same id, new price, one row in `price_agreements`.
  - `price change on a used agreement closes the old row`:
    - An FOB order for cust at 8.34 using it; then `set_customer_price(… 8.50, 7.49)`.
    - Expected: two rows; the old one has `valid_to` = today−1.
    - The order line still shows `unit_cost` 7.49 and `cost_source` 'agreement'.
    - `v_customer_prices` shows only 8.50.
  - `remove_customer_price`:
    - An unused row is deleted.
    - A used row is closed and disappears from `v_customer_prices`, and its order line keeps 7.49.
  - `second current agreement for the same key is refused`: a direct insert of a duplicate (cust, fixed, 'FOB', moq null) raises a unique violation.
  - `access`:
    - `has_table_privilege('authenticated','v_customer_prices','select')` and the same for `v_batches_in_stock`.
    - `has_function_privilege('authenticated','set_customer_price(uuid,uuid,text,int,numeric,numeric)','execute')`.
    - `fold_standard_agreements()` is not executable by authenticated.

- [ ] **Step 2: Run them to see them fail**
  - Run: `npm test 2>&1 | tail -30`
  - Expected: the new tests FAIL (relation/function does not exist); every other test passes.

- [ ] **Step 3: Write `supabase/migrations/0055_prices_on_customer.sql`**, in this order:
  1. The header comment (what, why, roll back).
  2. `fold_standard_agreements()`, then `select fold_standard_agreements();`.
  3. `alter table price_agreements alter column customer_id set not null`.
  4. The partial unique index from rule 2.
  5. `v_batches_in_stock`, then `v_customer_prices`.
     - `standard_price` = `case order_type when 'EXW' then sale_price_exw else sale_price_fob end`.
     - `currency` comes from `order_types`.
     - Call `calc_unit_cost` once per row via `left join lateral`, passing the ships-next `batch_item_id` only for EXW.
  6. The two functions.
  7. Grants and revokes.

- [ ] **Step 4: Run the tests**
  - Run: `npm test 2>&1 | tail -30`
  - Expected: all pass (138 + new, 1 skipped).

- [ ] **Step 5: Add row 0055 to `docs/MIGRATIONS.md` (live "nee") and commit**
  ```bash
  git add supabase/migrations/0055_prices_on_customer.sql tests/customer-prices.test.ts docs/MIGRATIONS.md
  git commit -m "Prices on the customer: standard price on the product, views and write functions"
  ```

### Task 2: Customer page — tabs Overview · Prices

**Files:**
- Create: `web/src/modules/parties/CustomerPrices.tsx`
- Modify: `web/src/modules/parties/Parties.tsx` (`CustomerDetail`)

**Interfaces:**
- Consumes:
  - `v_customer_prices` (eq customer_id)
  - `products` (for "Add product" and standard prices of a row that has no agreement yet)
  - `rpc set_customer_price` / `remove_customer_price`
  - `money`, `pct` from `@/app/format`
- Produces: `CustomerPrices({ customer }: { customer: any })`.

- [ ] **Step 1: Add the tabs to `CustomerDetail`.**
  - The tab sits in the address (`?tab=prices`); no param means Overview.
  - Copy the look of `OrderTabs`: same classes, `role="tablist"`.
  - Overview = today's `BlockGrid`, unchanged. Prices = `<CustomerPrices customer={c} />`.

- [ ] **Step 2: Build `CustomerPrices`, as in the mockup's JML and Pro Idee views.**
  - **Header:** "Agreed prices", with the hint "only products with a price agreed for this customer. Everything else uses the standard price.", and a "+ Add product" button.
  - **Columns:** Product (name, SKU), then a "$ Dollar · FOB" group and a "€ Euro · EXW" group, each with Standard · Customer · Purchase · Margin.
  - **Rows:** one row per product from the rows with `moq` null. A quantity step (`moq` set) is a sub-row "↳ from N pcs" under its product, in its own currency's columns.
  - **Customer cell:** an input with placeholder "add $" or "add €".
    - On blur or Enter: parse with the comma read as a decimal point, then call `set_customer_price`.
    - Empty: call `remove_customer_price` on that row's id.
    - Below the input: "±x.x% vs std" when a standard price exists.
  - **Purchase cell:**
    - For `cost_source` 'batch': read-only, "€ 7.00", with the line "batch B-NEW".
    - Otherwise: an input for `agreed_cost`, with the placeholder showing the rule cost and the line "agreed" or "rule".
    - Saving calls `set_customer_price` with the same price.
    - Null cost shows the amber "no purchase price".
  - **Margin cell:** `pct` plus the amount, coloured per rule 5. "—" when there is no price.
  - **"+ Add product":** a Combobox of products not yet listed, which adds an empty row on the client. The row is saved when a price is typed.
    - **"+ quantity price"** under a row asks for the quantity and the price, then calls `set_customer_price` with `p_moq`.
    - **✕ on a row** removes all of that row's agreements, after a confirm.
  - **Errors:** an rpc error shows its message under the table, using the existing toast/notify if there is one.
  - **Footer:** "Purchase price follows from the customer price: agreed purchase price, else the product's cost rule; in € from the batch that ships next. An empty customer price means orders use the standard price."
  - Reload after each write.

- [ ] **Step 3: Build and lint.**
  - Run: `cd web && npx pnpm build && npx pnpm lint 2>&1 | tail -3`
  - Expected: the build is clean, and lint has no new errors (baseline about 108 warnings).

- [ ] **Step 4: Browser check** in local test mode (http://localhost:5174), with the Review Focus cases:
  - type 8,50;
  - clear one currency;
  - clear both, then reload;
  - add a product;
  - add a quantity price;
  - check that a JML-like FOB row shows "agreed" and the margin.

- [ ] **Step 5: Commit**
  ```bash
  git add web/src/modules/parties/CustomerPrices.tsx web/src/modules/parties/Parties.tsx
  git commit -m "Customer page: Prices tab with agreed \$ and € prices, purchase price and margin"
  ```

### Task 3: Product page — batches in stock and customers with their own price

**Files:**
- Create: `web/src/modules/catalog/ProductPrices.tsx`
- Modify: `web/src/modules/catalog/Catalog.tsx` (`ProductForm` aside; `PriceForm` customer required, label "Customer")

**Interfaces:**
- Consumes: `v_batches_in_stock` (eq product_id), `v_customer_prices` (eq product_id), `customerPath` from `@/app/paths`.
- Produces: `ProductPrices({ product }: { product: any })`, shown in the `ProductForm` aside above `RecipeSection`, for an existing product only.

- [ ] **Step 1: Build `ProductPrices`, as in the mockup's product view.**
  - **"Batches in stock · € EXW purchase price":**
    - Columns: Batch (with the pill "ships next"), Received, In stock, Purchase / pc (with "fixed" or "+ x% share"), Landed costs / pc ("none booked yet" when 0), Total / pc.
    - "Margin at standard € x" is worked out on the client: `basis + (std − basis) × share + landed`. Leave this column out when there is no € standard price.
    - The block is hidden when there is no stock.
  - **"Customers with their own price":**
    - Columns: Customer (link to `customerPath(c) + "?tab=prices"`), Currency pill, Customer price, vs standard, Margin, Quantity price.
    - Quantity steps go into the "Quantity price" column of their product's row: "€ 12.00 from 576 pcs".
  - The standard $ and € prices stay where they are, in the form's "Standard sale price" section; both are always fillable.

- [ ] **Step 2: In `PriceForm`, make `customer_id` required with the label "Customer".**

- [ ] **Step 3: Build, lint and browser check.**
  - Run: `cd web && npx pnpm build && npx pnpm lint 2>&1 | tail -3`
  - Expected: a clean build and no new lint errors.
  - Then open a product that has a batch and customer prices, and check the numbers against the customer's Prices tab.

- [ ] **Step 4: Commit**
  ```bash
  git add web/src/modules/catalog/ProductPrices.tsx web/src/modules/catalog/Catalog.tsx
  git commit -m "Product page: batches in stock with purchase price, and customers with their own price"
  ```

### After the tasks (controller)

1. Run the final review.
2. Merge to main.
3. Apply 0055 on live with the apply script.
4. Read-only checks:
   - no agreement without a customer;
   - Clever Cane `sale_price_exw` = 9.31;
   - `v_customer_prices` has 10 rows (12 agreements − 2 standard);
   - JML rows show 'agreement' costs;
   - Pro Idee shows batch 27472601.
5. Push and watch the deploy.
