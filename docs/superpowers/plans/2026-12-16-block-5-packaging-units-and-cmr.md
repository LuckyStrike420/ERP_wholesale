# Block 5: Packaging Units and CMR Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Products get packaging units (from a standard list plus names you add yourself). On the order you say how each line is packed: mixed pallets and opened cartons included. The packing list and a new printable CMR (official layout, 4 coloured copies, plain A4) are filled from that.

**Architecture:**
- **Migration 0056** adds:
  - a list of unit names;
  - units per product (the master carton stays on `products`);
  - packing rows per order line.

  `draft_document()` passes each line's packing to the documents and learns the type `cmr`.
- **Calculation** happens in one pure TypeScript module (`packing.ts`), used by the order page, the packing list and the CMR. It is tested directly with tsx, like the reports engine.
- **The CMR** is a `generated_documents` row like the other documents. Its lines are the CMR goods rows (boxes 6–12), made from the order once and then your own text.

**Tech Stack:**
- Postgres (Supabase), with migrations tested on PGlite (`npm test`).
- React + TypeScript + Tailwind in `web/`.

**Spec:**
- `docs/superpowers/specs/2026-12-09-order-follow-ups-design.md`, section "Blok 5: verpakkingseenheden en documenten".
- CMR layout: `.superpowers/cmr-mockup.html`, published at https://claude.ai/artifact/7aeaZgHqw3vNA5CRHWQ9sb and approved by Sander on 16 Dec.

**Sander's answers (16 Dec), binding:**
- Mixed pallets exist, though not often.
- Sometimes a master carton is opened, so it holds 5 pieces instead of 6.
- There is a standard list of unit names, and he must be able to add names himself.
- The CMR prints on plain paper in the layout of the official CMR / AVC 2002, with 4 copies:
  - 1 red: sender
  - 2 blue: consignee
  - 3 green: carrier
  - 4 black: carrier

## Global Constraints

**Language and look**
- All screen text is English. Sander reads Dutch, but the app stays English (spec point 7).
- CMR labels are Dutch and English ("Afzender (naam, adres, land) / Sender (name, address, country)"). The header is French / Dutch / German, exactly as in the mockup.
- CMR copy colours: `#d7261e`, `#1f4fb4`, `#3f9a2b`, `#3a3a3a`.
- CMR copy texts:
  - 1: "expéditeur / afzender / Absender"
  - 2: "destinataire / geadresseerde / Empfänger"
  - 3 and 4: "transporteur / vervoerder / Frachtführer"

**Migrations**
- The new migration is `supabase/migrations/0056_packaging_units.sql`. Start it with a comment block that includes a rollback, like 0055.
- New tables follow 0003/0048:
  - `enable row level security`;
  - `grant select, insert, update, delete … to authenticated`;
  - policy `read_all` (`app_role() is not null`);
  - policy `write_ops` (`app_role() in ('admin','operations')`);
  - `create trigger audit … execute function trg_audit()`.
- Views are `with (security_invoker = true)`, granted select to authenticated, with anon revoked inside a `DO` block.
- Every `UPDATE` and `DELETE` needs a `WHERE` (pg_safeupdate on live).

**Documents**
- Saved documents never change by themselves; "Fill again from order" takes the new data.
- Documents saved before this block have no `packing` key and must work exactly as before.

**Web code**
- Writes go through `useApp()`:
  - `run(fn, okText)` returns undefined on error and shows a toast;
  - `save(fn)` returns false on error.
- Reads go through `useRows(view, { eq, order })`.

**Shared checkout**
- Another session shares this checkout. Never touch `agent/`, `0046*`, `tests/ordermap-agent.test.ts` or `tests/terms-tasks.test.ts`. Never `git add -A`.
- Work in the worktree `.superpowers/wt-b5` on branch `blok-5-verpakking`.

## Rulings I made (for Sander to check)

1. **The CMR made in the app does not count as the `cmr` slot.**
   - The spec says the CMR "fills the slot `cmr`". But the step "Signed CMR" (0048) completes as soon as that slot is present, and a printed, unsigned form is not a signed CMR.
   - So the CMR made in the app is listed in the slot as "(to sign, made in the app)" with a "Make CMR" link, the same way the proof of delivery works in slot `pol`.
   - Only the uploaded signed scan makes the slot present.
2. **The master carton is not a row in `product_packaging_units`.**
   - It stays the existing carton fields on `products` (spec: "de bestaande doosvelden … vullen de omdoos").
   - The view `v_product_packaging` shows it as the unit "Master carton".
3. **Pallet weight.**
   - A mixed pallet's gross weight on the CMR is its cartons plus `pallet_tare_kg`, a new app setting with default 20.
   - A unit of kind pallet (for example "Low pallet · 144 pcs · 115 kg") already includes its pallet.
   - Packing list lines show goods only, as now.
4. **An opened carton** weighs in proportion to its pieces (8 of 32 = a quarter of the carton weight) and keeps the full carton volume.
5. **Packing is entered per order, not per shipment.** No live order shares a shipment with packing that differs per order, and one CMR covers one order (see 0053).

## Review Focus

1. **Packed pieces that do not match the line quantity.** For example, the line was changed after packing. The order page shows a warning on that line, and the documents still use the packing as entered. Test: `packLine` returns `packed_pieces`, and `packingMismatch` is true.
2. **A product without carton data, packed in a unit with no weight or size.** Weights and CBM stay empty (a line to fill in), never 0. Test: `packLine` gives `gross_kg: null`.
3. **Old saved documents (no `packing` key) and orders without packing rows** compute exactly as before. Test: `calc` without packing equals the old results.
4. **A unit name that is still in use is deleted.** The database refuses it. Renaming a name carries through to every product and packing row. Test in SQL.
5. **A pallet put on a mixed pallet** (a row of kind pallet with `pallet_no`) is refused with the message "A pallet cannot be put on a pallet". Test in SQL.

---

### Task 1: Unit names and units per product (database)

**Files:**
- Create: `supabase/migrations/0056_packaging_units.sql`
- Test: `tests/packaging-units.test.ts`

**Interfaces:**
- Produces: table `packaging_unit_names`:
  - `name text primary key`
  - `kind text not null check (kind in ('package','pallet'))`
  - `sort int not null default 100`
  - `builtin boolean not null default false`
- Seed rows (name, kind, sort, builtin):
  - Retail box, package, 10
  - Inner carton, package, 20
  - Master carton, package, 30, builtin
  - Low pallet, pallet, 40
  - High pallet, pallet, 50
  - Euro pallet, pallet, 60
- A builtin name cannot be deleted or renamed. A trigger raises "Master carton is built in".
- Produces: table `product_packaging_units`:
  - `id uuid pk default gen_random_uuid()`
  - `product_id uuid not null references products on delete cascade`
  - `name text not null references packaging_unit_names(name) on update cascade on delete restrict`
  - `pieces int not null check (pieces > 0)`
  - `net_kg numeric`, `gross_kg numeric`
  - `length_cm numeric`, `width_cm numeric`, `height_cm numeric`
  - `unique (product_id, name)`
  - `check (name <> 'Master carton')`
- Produces: view `v_product_packaging`, with columns `product_id, unit_id (null for the master carton), name, kind, pieces, net_kg, gross_kg, length_cm, width_cm, height_cm, sort`.
  - The master carton row comes from `products` (`units_per_carton`, `carton_net_kg`, `carton_weight_kg`, `carton_length_cm/width_cm/height_cm`) only where `units_per_carton` is set.
  - The other rows come from `product_packaging_units` joined to the names.
- Produces: app setting `pallet_tare_kg = '20'` (insert, `on conflict do nothing`).

- [ ] **Step 1: Write the failing tests** in `tests/packaging-units.test.ts`, using `freshDb`, `seed` and `one/all` like `tests/documents.test.ts`:
  - `test('standard unit names; you can add one, rename it, not delete it while used')`:
    - the names in sort order are `['Retail box','Inner carton','Master carton','Low pallet','High pallet','Euro pallet']`;
    - insert `('Display', 'package')` and give product `fixed` a unit `Display` of 12 pieces;
    - renaming `Display` → `Display box` shows on the product unit;
    - deleting `Display box` is rejected with `/foreign key|violates/`;
    - deleting or renaming `Master carton` is rejected with `/built in/`.
  - `test('v_product_packaging: master carton from the product plus own units')`:
    - set `fixed` to `units_per_carton 6, carton_weight_kg 7.5, carton_length_cm 40, carton_width_cm 30, carton_height_cm 20`;
    - add `Low pallet` with `pieces 144, gross_kg 115`;
    - the view for `fixed` gives `[['Master carton','package',6,7.5,null],['Low pallet','pallet',144,115,'<uuid>']]` as `[name, kind, pieces, gross_kg, unit_id]`, with unit_id checked as non-null for the second row;
    - a product without `units_per_carton` has no master carton row;
    - inserting a `Master carton` unit is rejected with `/check/`.
  - `test('packaging tables: read for everyone, write for admin and operations only')`: follow the access test pattern in `tests/customer-prices.test.ts`.
- [ ] **Step 2: Run the tests.** `npx tsx --test tests/packaging-units.test.ts` should FAIL with relation "packaging_unit_names" does not exist.
- [ ] **Step 3: Write the Task 1 part of `0056_packaging_units.sql`.** Write the tables, the builtin trigger, the view, the setting, the policies, the grants and the audit triggers as in the Interfaces block.
- [ ] **Step 4: Run the tests again.** `npx tsx --test tests/packaging-units.test.ts` should PASS (3 tests).
- [ ] **Step 5: Commit.** `git add supabase/migrations/0056_packaging_units.sql tests/packaging-units.test.ts && git commit -m "Packaging: standard unit names you can add to, and units per product next to the master carton"`

### Task 2: Packing per order line, and the CMR in `draft_document`

**Files:**
- Modify: `supabase/migrations/0056_packaging_units.sql` (append)
- Test: `tests/packaging-units.test.ts` (append)

**Interfaces:**
- Consumes: the Task 1 tables and view.
- Produces: table `order_line_packing`:
  - `id uuid pk`
  - `sales_order_line_id uuid not null references sales_order_lines on delete cascade`
  - `name text not null references packaging_unit_names(name) on update cascade on delete restrict`
  - `units int not null check (units > 0)`
  - `pieces int not null check (pieces > 0)`: pieces in each unit as packed (lower than standard = opened)
  - `pallet_no int check (pallet_no > 0)`: the mixed pallet it is on, numbered per order
  - `sort int not null default 0`
  - Policies, grants and audit as in Task 1.
  - A trigger rejects `pallet_no` on a name of kind pallet with "A pallet cannot be put on a pallet".
- Produces: `place_line(p_address text, p_country text) returns text`, immutable:
  - Take the last non-empty line of the address, followed by ", " and the country.
  - When `p_country` is null, the address's own last line is the country and the line before it is the place.
- Produces: `draft_document(p_order uuid, p_type text)`, a re-created copy of the 0053 version. The changes are:
  - **Type:** `p_type` may also be `'cmr'`. The number prefix is `'CMR-'`.
  - **Packing per line:** every line gets `'packing'`, a JSON array in `sort` order (empty array when there is none). Each element is `{name, kind, units, pieces, pallet_no, unit_pieces, net_kg, gross_kg, length_cm, width_cm, height_cm}`.
    - `unit_pieces`, weights and sizes come from `v_product_packaging` for that product and name, and are null when the product has no such unit.
    - `pieces` is the packed count.
  - **Pallets:** `header.pallets` = the number of distinct `pallet_no` + the sum of `units` of kind pallet, over the order's packing. Without packing rows it falls back to `sh.pallets` as now.
  - **For `'cmr'` only, also in the header:**
    - `place_of_delivery`: `coalesce(nullif(o.delivery_place,''), place_line(c.address, country_name(c.country)))`
    - `place_of_taking_over`: `place_line(warehouse_address, null)`
    - `documents_attached`: "Packing list PL-…" (the latest saved packing list, if any) and "Invoice …" (if any), joined with " · "
    - `sender_instructions`: the `terms` text
    - `carriage`: `'paid'` for DAP/DDP, otherwise `'forward'`
    - `established_in`: the place part of `place_of_taking_over` (before the first ", ")
    - `pallet_tare_kg`: the setting as a number
- Produces: the `generated_documents` doc_type check is widened with `'cmr'`.

- [ ] **Step 1: Write the failing tests:**
  - `test('packing rows: a pallet cannot go on a pallet; deleted with the order line')`:
    - inserting `Low pallet` with `pallet_no 1` is rejected with `/pallet cannot be put on a pallet/`;
    - deleting the order line removes its packing rows.
  - `test('draft_document passes the packing and counts pallets')`:
    - order line `fixed` 40 pcs, packed as `Master carton 1×32 on pallet 1` and `Master carton 1×8 on pallet 1` (the product has upc 32, gross 10);
    - line `pct` 288 pcs, packed as `Low pallet 2×144` (unit gross 115);
    - the packing list draft has `header.pallets = 3` and line 1 `packing` = `[{name:'Master carton',kind:'package',units:1,pieces:32,pallet_no:1,unit_pieces:32,gross_kg:10,…},{…pieces:8…}]`;
    - a line without packing has `packing = []`;
    - an order without packing rows still takes `pallets` from the shipment.
  - `test('draft_document for a CMR')`:
    - warehouse_address `'De Langkamp 6\n3961 MS Wijk bij Duurstede\nThe Netherlands'`, customer address `'str. Gheorghieni 15-17\n050875 Bucuresti'`, country `RO`, order type EXW;
    - the result has `doc_number = 'CMR-<pi>'`, `place_of_delivery = '050875 Bucuresti, Romania'`, `place_of_taking_over = '3961 MS Wijk bij Duurstede, The Netherlands'`, `established_in = '3961 MS Wijk bij Duurstede'`, `carriage = 'forward'`, `pallet_tare_kg = 20`;
    - with a saved packing list, `documents_attached` starts with `'Packing list PL-'`;
    - a DAP order gives `carriage = 'paid'`;
    - `generated_documents` accepts `doc_type 'cmr'`.
- [ ] **Step 2: Run the tests.** `npx tsx --test tests/packaging-units.test.ts` should FAIL on the 3 new tests.
- [ ] **Step 3: Append the Task 2 part to 0056.** It contains the table with its trigger, policies and audit, `place_line`, the doc_type check, and the re-created `draft_document`. Extend the rollback comment to "draft_document() from 0053".
- [ ] **Step 4: Run the full suite.** `npx tsx --test tests/packaging-units.test.ts` should PASS (6 tests). Then run `npm test > .superpowers/sdd/b5-test.log 2>&1; tail -5 .superpowers/sdd/b5-test.log`. Expected: all pass (154 + 6, 1 skipped). `documents.test.ts` and `delivery-proof-docs.test.ts` must stay green.
- [ ] **Step 5: Commit.** `git add supabase/migrations/0056_packaging_units.sql tests/packaging-units.test.ts && git commit -m "Packing per order line (mixed pallets, opened cartons); draft_document passes it on and drafts a CMR"`

### Task 3: The calculation (`packing.ts`)

**Files:**
- Create: `web/src/modules/documents/packing.ts`
- Modify: `web/src/modules/documents/ShippingDocument.tsx:34-46` (`calc` uses the packing when present)
- Test: `tests/packing.test.ts` (imports `../web/src/modules/documents/packing.ts`, like `tests/reports.test.ts`)

**Interfaces:**
- Consumes: the line JSON shape from Task 2: `packing: Pack[]` plus the existing line keys.
- Produces:
  - `export interface Pack { name: string; kind: "package" | "pallet"; units: number; pieces: number; pallet_no: number | null; unit_pieces: number | null; net_kg: number | null; gross_kg: number | null; length_cm: number | null; width_cm: number | null; height_cm: number | null }`
  - `export function packLine(l: Line): { cartons: number | null; pallets: number; net_kg: number | null; gross_kg: number | null; cbm: number | null; packed_pieces: number }`
    - **cartons:** a package row counts its `units`. A pallet row counts `ceil(units*pieces / l.units_per_carton)`, or null without `units_per_carton`.
    - **pallets:** the `units` of pallet rows only. Mixed pallets are counted per order by `cmrGoods`.
    - **net_kg / gross_kg:** `units * kg * pieces / unit_pieces`, null when any row lacks the value. Rounding as `calc`: kg to 2 decimals, cbm to 3.
    - **cbm:** `units * L*W*H / 1e6`.
  - `export function packingMismatch(l: Line): boolean`: true when the packing is not empty and `packed_pieces !== qty`.
  - `export function autoPack(qty: number, upc: number | null): { units: number; pieces: number }[]`: full master cartons, plus one opened carton for the rest.
  - `export interface GoodsRow { marks: string; packages: number | null; packing: string; nature: string; statistical: string; gross_kg: number | null; cbm: number | null }`
  - `export function cmrGoods(lines: Line[], o: { pi: string | null; tareKg: number }): GoodsRow[]`
  - `export function cmrTotals(rows: GoodsRow[]): { packages: number | null; gross_kg: number | null; cbm: number | null }`: null when any row is null.
  - `export function defaultsFromLine(l: Line, p: Record<string, any>): Record<string, number> | null`: the product patch (`units_per_carton`, `carton_length_cm/width_cm/height_cm`, `carton_net_kg`, `carton_weight_kg`) for values on the line that differ from the product.
    - The per-carton weights are a typed total divided by `calc(l).cartons`, rounded to 2 decimals, and only for lines without packing.
    - Returns null when nothing differs.
- `calc(l)` keeps its signature. When `l.packing?.length`, `auto` = `packLine(l)` (cartons, net_kg, gross_kg, cbm). Typed values still win.

- [ ] **Step 1: Write the failing tests** in `tests/packing.test.ts`:
  - `test('autoPack: full master cartons plus one opened carton')`:
    - `autoPack(40, 32)` deep-equals `[{units:1,pieces:32},{units:1,pieces:8}]`;
    - `autoPack(40, 20)` = `[{units:2,pieces:20}]`;
    - `autoPack(40, null)` = `[]`;
    - `autoPack(0, 6)` = `[]`.
  - `test('packLine: opened carton weighs its share, keeps full volume; missing data stays empty')`:
    - the line has qty 40, upc 32 and packing `[MC 1×32 gross 10 net 9 40×30×20, MC 1×8 same unit]`;
    - the result is `{cartons:2, pallets:0, gross_kg:12.5, net_kg:11.25, cbm:0.048, packed_pieces:40}`;
    - the same rows with `gross_kg:null` give `gross_kg: null`;
    - `packingMismatch` with qty 41 is true, and with qty 40 is false.
  - `test('packLine: whole pallets')`: `[Low pallet 2×144 gross 115 0.96 m³ each]` with upc 6 gives `{cartons:48, pallets:2, gross_kg:230, cbm:…}`.
  - `test('calc without packing is unchanged')`: the line shape from `tests/documents.test.ts` (qty 100, upc 24, 10.5/11.2 kg, 60×40×30) still gives cartons 5, net 52.5, gross 56, cbm 0.36, both with `packing: []` and with no key.
  - `test('cmrGoods: a mixed pallet, whole pallets, loose cartons and an unpacked line')`. Lines:
    - Scratch Solution (SKU YP205955APP), 40 pcs on pallet 1 as MC 1×32 + MC 1×8, gross 10 per carton;
    - Turbo Vac (SKU YP20595TV), 40 pcs on pallet 1 as MC 2×20, gross 8;
    - Shine & Seal (SKU 28973), 40 pcs, no packing, no carton data;
    - a product packed as Low pallet 2×144 at 115 kg.

    `cmrGoods(lines, {pi:'26202', tareKg:20})` gives, in this order:
    1. `{marks:'PI 26202\nPallet 1 of 3', packages:1, packing:'Pallet (mixed)', nature:'Mixed pallet, 80 pcs\n· Scratch Solution (SKU YP205955APP): 40 pcs, 1 × Master carton (32 pcs) + 1 × Master carton (8 pcs, opened)\n· Turbo Vac (SKU YP20595TV): 40 pcs, 2 × Master carton (20 pcs)', statistical:'', gross_kg:48.5, cbm:null}`, where 48.5 = 10 + 2.5 + 16 + 20 tare;
    2. `{marks:'PI 26202\nPallets 2–3 of 3', packages:2, packing:'Low pallet', nature:'<name> (SKU <sku>): 288 pcs', gross_kg:230, …}`;
    3. `{marks:'PI 26202', packages:null, packing:'', nature:'Shine & Seal (SKU 28973): 40 pcs', gross_kg:null, cbm:null}`.

    `cmrTotals` gives `{packages:null, gross_kg:null, cbm:null}`.
  - `test('defaultsFromLine: typed carton data becomes the product default')`:
    - a line with upc 30 against a product with upc null gives `{units_per_carton:30}`;
    - a typed gross 56 with 5 cartons gives `carton_weight_kg 11.2`;
    - identical values give `null`.
- [ ] **Step 2: Run the tests.** `npx tsx --test tests/packing.test.ts` should FAIL with cannot find module `packing.ts`.
- [ ] **Step 3: Implement `packing.ts`** with the exported functions above. Row order in `cmrGoods`:
  1. mixed pallets by `pallet_no`;
  2. whole-pallet rows in line order;
  3. loose package rows (no `pallet_no`), one row per line and unit, with marks "PI …", packages = units and packing = unit name;
  4. lines without packing, with packages = `calc(l).cartons`, packing `'Carton'` when that is known (otherwise `''`), and gross and cbm from `calc`.

  The total pallet count N = distinct `pallet_no` + the units of all pallet rows. Pallets are numbered in the order above. Change `calc` as the Interfaces block says, and keep the two exports `calc` and `Line`. Export `n` and `fmt` from `ShippingDocument.tsx` only if `packing.ts` needs them; otherwise keep its own copy.
- [ ] **Step 4: Run the tests again.** `npx tsx --test tests/packing.test.ts` should PASS (6 tests). Then `cd web && npx pnpm build` should finish without type errors.
- [ ] **Step 5: Commit.** `git add web/src/modules/documents/packing.ts web/src/modules/documents/ShippingDocument.tsx tests/packing.test.ts && git commit -m "Packing calculation: opened cartons, whole and mixed pallets, CMR goods rows"`

### Task 4: Packaging units on the product page

**Files:**
- Create: `web/src/modules/catalog/ProductPackaging.tsx`
- Modify: `web/src/modules/catalog/Catalog.tsx:110` (render it before `ProductPrices` in the `FormPage` children)

**Interfaces:**
- Consumes: `v_product_packaging`, `packaging_unit_names` and `product_packaging_units` (Task 1).
- Produces: `export function ProductPackaging({ product }: { product: any })`.

Section "Packaging units", with columns Unit · Pieces · Net kg · Gross kg · L×W×H cm · ✕.
- **The Master carton row** is read-only from the product, with the hint "Edit under Packing above". Without `units_per_carton` it shows "No master carton yet: fill in Pieces per carton above".
- **Own units** are edited in place. A value saves on blur or Enter with `save()`, and the cell resets when that returns false (like `PriceInput` in `CustomerPrices.tsx`). A comma counts as a decimal point. Sizes are typed as "120×80×150", parsed like the carton size on the packing list.
- **"+ Add unit"** shows a `Combobox` of the names the product does not have yet, plus "Add a new name…". That option opens a small form with Name and Kind (Box / Pallet) and inserts into `packaging_unit_names` first.
- **✕** removes the unit.

- [ ] **Step 1: Build the component and render it.**
- [ ] **Step 2: Build and lint.** `cd web && npx pnpm build && npx pnpm lint 2>&1 | tail -3`. The build passes, and lint warnings stay at about 108, with no new errors.
- [ ] **Step 3: Check in the browser** (worktree `web/` without `.env` runs in local PGlite mode at http://localhost:5174). On "Fixed cost product":
  - add "Low pallet", 144 pcs, 115 kg, 120×80×150;
  - add a new name "Display" (Box), 12 pcs;
  - reload, and both are still there;
  - the Master carton row shows the product's carton data.
- [ ] **Step 4: Commit.** `git add web/src/modules/catalog/ProductPackaging.tsx web/src/modules/catalog/Catalog.tsx && git commit -m "Product page: packaging units, from the standard list or a name of your own"`

### Task 5: Packing on the order (Shipping tab)

**Files:**
- Create: `web/src/modules/orders/OrderPacking.tsx`
- Modify: `web/src/modules/orders/OrderTabs.tsx:91-120` (the `packing` block renders `OrderPacking`; remove `PackingSummary` and update its caller)

**Interfaces:**
- Consumes:
  - `order_line_packing` and `v_product_packaging` (Tasks 1–2);
  - `packLine`, `packingMismatch`, `autoPack` (Task 3);
  - the order lines as `PackingSummary` receives them now. Each needs its `id`; add it where the lines are built if it is missing.
- Produces: `export function OrderPacking({ o, lines, products, shipment }: { o: any; lines: any[]; products: any[]; shipment: any })`.

Section "Packing", with one block per order line: product name, quantity, then its packing rows.
- **Each row reads** "`units` × `name` (`pieces` pcs)", with "opened" in amber when pieces is below the unit's standard. Pallet is shown as "on pallet 1" for package rows. The units, pieces and pallet number can be edited, and ✕ removes the row.
- **"+ Add"** picks one of the product's units from `v_product_packaging` (pieces prefilled with the standard), then units and pallet number.
- **"Pack in master cartons"** appears when the line has no rows and the product has `units_per_carton`. It inserts the `autoPack` rows.
- **Pallet number** has a small datalist of the numbers already used on this order.
- **Line footer:** packed pieces against the quantity. When `packingMismatch` is true it shows in amber: "Packed 41 of 40 pcs".
- **Section footer:** pallets (distinct pallet numbers + whole pallets), cartons, gross kg and CBM over all lines, using `packLine` and falling back to `calc` for lines without packing. "?" means unknown, as now.
- **Without any packing rows** the section looks like the current `PackingSummary`, with the "Pack in master cartons" buttons per line.

- [ ] **Step 1: Build the component and swap it in.**
- [ ] **Step 2: Build and lint**, as in Task 4.
- [ ] **Step 3: Check in the browser.** Order with Customer A, two lines:
  - "Pack in master cartons" on a line of 40 with upc 32 gives 1 × 32 and 1 × 8 (opened);
  - put both on pallet 1;
  - add a second line's cartons to pallet 1, and the footer shows 1 pallet;
  - change pieces so the total is 41, and the amber warning appears;
  - reload, and everything is kept.
- [ ] **Step 4: Commit.** `git add web/src/modules/orders/OrderPacking.tsx web/src/modules/orders/OrderTabs.tsx && git commit -m "Order page: say how each line is packed: cartons, opened cartons, mixed and whole pallets"`

### Task 6: Packing list uses the packing; "Save as product default"

**Files:**
- Modify: `web/src/modules/documents/ShippingDocument.tsx` (packing list rows)

**Interfaces:**
- Consumes: `calc` (now packing-aware), `defaultsFromLine` (Task 3), and `useRows("products")`.

The packing list's Ctns, N.W., G.W. and CBM come from the packing through `calc`, so no change is needed for that.
- **On a line with packing**, show a small grey line under the SKU (`print:hidden`) such as "1 × Master carton (32) + 1 × Master carton (8, opened) · pallet 1", so it is clear where the numbers come from.
- **On a line with a `product_id`** where `defaultsFromLine(l, product)` is not null, show the link "Save as product default" (`print:hidden`). It runs `run(() => db.update("products", { id: l.product_id }, patch), "Saved on <product name>")`.

- [ ] **Step 1: Build it.**
- [ ] **Step 2: Build and lint**, as in Task 4.
- [ ] **Step 3: Check in the browser.**
  - A packing list of the Task 5 order shows 3 cartons from the packing, with the grey packing line.
  - On a product without carton data, type Pcs/ctn 30 and the link appears.
  - Click it, and the product page shows Pieces per carton 30. The link is gone after a reload.
- [ ] **Step 4: Commit.** `git add web/src/modules/documents/ShippingDocument.tsx && git commit -m "Packing list: numbers from the order's packing; typed carton data can be saved as the product default"`

### Task 7: The CMR document

**Files:**
- Create: `web/src/modules/documents/CmrDocument.tsx`
- Modify: `web/src/modules/documents/ShippingDocument.tsx`:
  - `DocType` and `DOC_LABEL` get `cmr: "CMR"`;
  - `ShippingDocumentNew` and `refill` convert the draft with `cmrFromDraft`;
  - `Editor` renders `CmrBody` instead of the `<article>` for `cmr`;
  - `ShippingDocumentsSection` gets a "+ CMR" link when `incoterm ?? order_type` is in EXW/FCA/DAP/DDP;
  - export `Ed`, `EdArea` and `field` for reuse.
- Modify: `web/src/modules/documents/Documents.tsx:136-171` (slot `cmr`: list the saved CMRs as "`number` (to sign, made in the app)" and a "Make CMR" link when there are none, like `pol`; ruling 1)
- Modify: `web/src/index.css` (print rules for `.cmr-page`)

**Interfaces:**
- Consumes: `cmrGoods` and `cmrTotals` (Task 3); the CMR header keys from Task 2.
- Produces:
  - `export function cmrFromDraft(draft: { header: any; lines: Line[] }, pi: string | null): { header: any; lines: GoodsRow[] }`. The header is kept as is. The lines become `cmrGoods(draft.lines, { pi, tareKg: Number(draft.header.pallet_tare_kg ?? 20) })`.
  - `export function CmrBody({ d, h, setH, setL, addLine, removeLine }: …)`.

The layout copies `.superpowers/cmr-mockup.html`: the header, boxes 1–24 in the same grid, the heavy borders on 16–20 and 23, the side text, the box 20 table and the ADR row. Keep its measurements in mm.
- **On screen** there is one copy (copy 1), with inputs for every value in black:
  - **Header fields:**
    - 1 shipper; 2 consignee; 3 `place_of_delivery`; 4 `place_of_taking_over` + `taking_over_date`; 5 `documents_attached`;
    - 13 `sender_instructions`; 14 `carriage` as two checkboxes, one at a time; 15 `cod`;
    - 16 carrier + `vehicle_plate`; 17 `successive_carriers`; 18 `reservations`; 19 `special_agreements`;
    - 21 `established_in` + `established_on`; Nr. = `cmr_number`.
  - **Goods rows** are editable, one row per line: marks, packages, packing, nature (multi-line), statistical, gross kg, CBM. A row can be added or removed, and a totals row comes from `cmrTotals`.
- **An empty value prints as a dotted line.**
- **In print** there are 4 copies, each one A4 page (`.cmr-page`: 210×297 mm, padding 7mm 8mm 6mm 15mm, `break-after: page`, `print-color-adjust: exact`). Each copy has its own colour, big copy number and recipient text (Global Constraints). Copies 2–4 are `hidden print:block`.
- **The footer** reads "Copy N of 4".

- [ ] **Step 1: Build `CmrDocument.tsx`** and wire it into `ShippingDocument.tsx`, `Documents.tsx` and `index.css`.
- [ ] **Step 2: Build and lint**, as in Task 4.
- [ ] **Step 3: Check in the browser.** On the Task 5 order (EXW, with a CMR number set):
  - "+ CMR" opens `CMR-<pi>` with boxes 1–5 filled and "Carriage forward" ticked;
  - goods row 1 is the mixed pallet with both products;
  - type the carrier and save;
  - the Documents → Logistics slot "CMR / waybill" lists it as "to sign" and stays Missing;
  - print preview shows 4 pages, red, blue, green and black, each fitting one A4 with the typed carrier on all 4;
  - an older packing list still opens and prints as before.
- [ ] **Step 4: Run the full suite.** `npm test > .superpowers/sdd/b5-test.log 2>&1; tail -5 .superpowers/sdd/b5-test.log` should all pass.
- [ ] **Step 5: Commit.** `git add web/src/modules/documents/CmrDocument.tsx web/src/modules/documents/ShippingDocument.tsx web/src/modules/documents/Documents.tsx web/src/index.css && git commit -m "CMR: the official layout on plain A4, four coloured copies, filled from the order and its packing"`

### Task 8: Migration register

**Files:**
- Modify: `docs/MIGRATIONS.md` (row 0056: what it does, applied on live: "nee")

- [ ] **Step 1: Add the row** in the style of 0055.
- [ ] **Step 2: Commit.** `git add docs/MIGRATIONS.md && git commit -m "Migrations: 0056 packaging units"`

After the final review and merge, follow the deploy flow:
1. apply 0056 on live with the `applyNN.mjs` script (it reads from the main checkout, so merge first);
2. check live read-only (unit names, `draft_document` for PI 26202 with type `cmr`);
3. mark 0056 "ja" and push to main.
