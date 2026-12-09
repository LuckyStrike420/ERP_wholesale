# Block 1: New Look and Trim — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the app the approved "style B" look (dark navy side menu, light blue-grey background, white cards) and hide every module Sander doesn't use, without deleting any data.

**Architecture:** One list of hidden route prefixes (`web/src/app/hidden.ts`, plain TS with no imports so the root test runner can load it) filters `ROUTES`, the side menu and the Cmd+K palette. Colours change in one place: Tailwind config remaps the `indigo`, `rose` and `emerald` palettes, and `index.css` changes the shadcn tokens. A migration switches off approval policies, because the approval gate would otherwise block status changes while its screen is hidden.

**Tech Stack:** React 19 + TypeScript + Tailwind 3 + shadcn (`web/`), Postgres migrations (`supabase/migrations/`), node:test on PGlite (`tests/`, run with `npm test` from the repo root).

**Spec:** `docs/superpowers/specs/2026-12-09-order-follow-ups-design.md` (section "Blok 1"). Mockups: `.superpowers/brainstorm/70886-1796820050/content/schets-schermen.html`.

## Global Constraints

- The UI language stays **English**.
- Colours (spec): navigation `#0f2742`, active item `#1e3a5f`, background `#f1f4f8`, content on white cards with a soft shadow, late `#dc2626`, today `#f59e0b`, running `#2563eb`, done `#16a34a`. Indigo stops being the accent.
- Hiding means removed from the menu, routes and palette, and not loaded. Data and database objects stay. Turning a module back on means removing it from one list.
- Migrations: never edit an applied file. Tests come first. Use explicit grants. **Apply on Supabase before deploying the website.** Record each migration in `docs/MIGRATIONS.md`.
- At most 2 parallel requests (`MAX_PARALLEL = 2` in `web/src/app/store.tsx`). Don't add queries to the shell.
- This block does **not** build Today, the steps engine or the three-column order page; those are block 2. In block 1, `/` stays the Overview and Tasks keeps its menu item.

## Review Focus

1. **A bookmarked or recently-opened link to a hidden page** (`/prices/…`, `/reports`, `/approvals`, `/customers/health`, `/commissions/…`) should show the normal "not found" page with a link to the overview, not crash. Pinned by the test in Task 1 (`isHidden`) and the manual check in Task 6.
2. **A low-margin order on live** must still move from Draft to PI sent after the approvals screen is gone. Pinned by the Task 2 test.
3. **Links inside kept pages that point to hidden pages** (customer page → health, landed-cost page → `/commissions`, insight cards → `/reports/forecast`) must not be shown. Pinned by the grep check in Task 5, step 4.
4. **Landed costs must stay reachable** (`/costs/new`, `/costs/:id` are how landed costs get entered from an order; the spec keeps the calculation). Pinned by the Task 1 test asserting `isHidden('/costs/new') === false`.
5. **Print views** (PI, PO PDF, packing list) must stay white with no navy menu. The aside already has `print:!hidden`; verify in Task 6 by opening `/orders/:ref/pi` in print preview.

---

### Task 1: One list of hidden pages

**Files:**
- Create: `web/src/app/hidden.ts`
- Modify: `web/src/routes.tsx` (export filtered `ROUTES`)
- Modify: `web/src/app/CommandPalette.tsx:26-27` (filter the page list)
- Test: `tests/hidden-modules.test.ts`

**Interfaces:**
- Produces: `export const HIDDEN_PREFIXES: readonly string[]` and `export function isHidden(path: string): boolean` from `web/src/app/hidden.ts`. These are used by Task 3 (menu) and Task 5.

- [ ] **Step 1: Write the failing test** in `tests/hidden-modules.test.ts`, importing `../web/src/app/hidden.ts`:

```ts
test('hidden modules: unused pages are hidden, kept ones are not', () => {
  for (const p of ['/approvals', '/approvals/all', '/reports', '/reports/custom/abc', '/commissions', '/commissions/12ab',
                   '/prices', '/prices/new', '/customers/health', '/admin/permissions', '/admin/approvals', '/admin/approvals/new'])
    assert.equal(isHidden(p), true, p);
  for (const p of ['/', '/orders', '/orders/26169', '/customers', '/customers/jml', '/payments', '/tasks', '/costs/new', '/costs/abc',
                   '/stock/assemblies', '/admin', '/admin/validation-rules', '/admin/document-slots', '/products/x', '/pricesx'])
    assert.equal(isHidden(p), false, p);
});
```

- [ ] **Step 2: Run** `npm test -- --test-name-pattern="hidden modules"`. Expected: FAIL (module not found).

- [ ] **Step 3: Implement `web/src/app/hidden.ts`.**
  - `HIDDEN_PREFIXES = ['/approvals', '/reports', '/commissions', '/prices', '/customers/health', '/admin/permissions', '/admin/approvals']`.
  - `isHidden(path)` is true when `path` equals a prefix or starts with `prefix + '/'`. That is why `/pricesx` is not hidden.
  - The file has no imports, so the root `tsx` runner can load it.
  - The header comment says this is the one switch to bring a module back.

- [ ] **Step 4: Filter routes and palette.**
  - In `routes.tsx`, rename the array to `ALL_ROUTES` and add `export const ROUTES = ALL_ROUTES.filter(r => !isHidden(r.path))`. Remove the now-unused imports only if the build flags them; keeping them is fine.
  - In `CommandPalette.tsx`, drop entries whose path `isHidden`.

- [ ] **Step 5: Run** `npm test -- --test-name-pattern="hidden modules"`, then `cd web && pnpm build`. Expected: PASS, and the build has no type errors.

- [ ] **Step 6: Commit** with message "Hide unused modules behind one list".

### Task 2: Switch off approval policies (migration 0045)

**Files:**
- Create: `supabase/migrations/0045_approvals_off.sql`
- Test: `tests/approvals-off.test.ts`
- Modify: `docs/MIGRATIONS.md` (add row `0045_approvals_off`, status "**nee** (klaar, nog toepassen)")

**Interfaces:** none. Data only: `update approval_policies set active = false where active;`. The header comment says why: the approvals screen is hidden in block 1, and re-enabling it in Admin is a data change.

- [ ] **Step 1: Write the failing test.** On `freshDb()` + `seed()`:
  - Run `update approval_policies set active = true, margin_below = 0.10`.
  - Create a ~5% margin order exactly as in `tests/approvals.test.ts` lines 15-20.
  - Execute the text of `supabase/migrations/0045_approvals_off.sql` with `db.exec(readFileSync(...))`.
  - Assert `update sales_orders set pi_number='AO1', status='pi_sent'` succeeds.
  - Assert `select count(*) from approval_policies where active` = 0.

- [ ] **Step 2: Run** `npm test -- --test-name-pattern="approvals off"`. Expected: FAIL (file not found).

- [ ] **Step 3: Write the migration** (one statement plus the header comment).

- [ ] **Step 4: Run** the full `npm test`. Expected: everything passes. `approvals.test.ts` still passes because it switches the policy back on itself.

- [ ] **Step 5: Commit** with message "0045: switch off approval policies (screen hidden)".

### Task 3: The new side menu (style B)

**Files:**
- Modify: `web/src/App.tsx:19-25` (`NAV`), `:44-92` (shell markup), `:15` and `:41` (remove `usePendingApprovals`)
- Modify: `web/src/app/Favorites.tsx` (`SidebarRecords` shows recent records only)
- Modify: the 5 `FavoriteStar` uses (`Purchasing.tsx:83`, `Catalog.tsx:76`, `Parties.tsx:65`, `Parties.tsx:165`, `OrderDetail.tsx:150`), which get removed

**Interfaces:**
- Consumes: `isHidden` (Task 1), used as a safety filter on menu items.
- Produces: no new exports.

- [ ] **Step 1: Replace `NAV`** with one flat list, in this order and with these labels:

  | Label | Route | Icon |
  |---|---|---|
  | Overview | `/` | `LayoutDashboard` |
  | Orders | `/orders` | `ShoppingCart` |
  | Payments | `/payments` | `Receipt` |
  | Customers | `/customers` | `Users` |
  | Purchase orders | `/purchasing` | `ClipboardList` |
  | Suppliers | `/suppliers` | `Factory` |
  | Shipping | `/shipping` | `Ship` |
  | NL stock | `/stock` | `Boxes` |
  | Products | `/products` | `Package` |
  | Tasks | `/tasks` | `CheckSquare` |

  Drop the group headings. Keep the existing `see_costs` filter for purchasing, and the Tasks and Payments badges. Remove the Approvals badge and its hook.

- [ ] **Step 2: Restyle the aside.**
  - Aside: `bg-[#0f2742] text-slate-300`, no right border.
  - Brand: white text. The "YP" tile uses `bg-white/10`.
  - Search button: `bg-white/5 border-white/10 text-slate-300`.
  - Items: `text-slate-300 hover:bg-white/5 hover:text-white`. The active item is `bg-[#1e3a5f] text-white font-medium`; icons are `text-slate-400`, white when active.
  - Badges: late uses `bg-[#dc2626] text-white`, today uses `bg-[#f59e0b] text-white`.
  - Footer: user name in white, role in slate-400. Add a small `Admin` link with the `Settings` icon above it, highlighted when `section === "admin"`.
  - The mobile drawer reuses the same markup.
  - The main area uses `bg-background`, instead of `bg-gray-50`.
  - The mobile header "Order" button uses `bg-primary`.
  - The sign-in page "YP" tile uses `bg-[#0f2742]`.

- [ ] **Step 3: Simplify `SidebarRecords`** so it only renders the "Recent" list, with recent-item text in slate-300.
  - Remove `FavoriteStar` from the five pages and its export.
  - Keep `useRecord`, because recent records depend on it.

- [ ] **Step 4: Run** `cd web && pnpm build && pnpm lint`. Expected: no errors, and no new lint warnings.

- [ ] **Step 5: Commit** with message "Style B side menu; drop favourites and approvals badge".

### Task 4: Colours in one place

**Files:**
- Modify: `web/tailwind.config.js`
- Modify: `web/src/index.css:7-25` (light tokens only)

**Interfaces:** none.

- [ ] **Step 1: Remap palettes** in `theme.extend.colors`. Use `require('tailwindcss/colors')`:
  - `rose: colors.red`
  - `emerald: colors.green`
  - `indigo` becomes this brand scale:

    | Shade | Value |
    |---|---|
    | 50 | `#eef4fb` |
    | 100 | `#dbe7f5` |
    | 200 | `#b9cfe9` |
    | 300 | `#8fb0d9` |
    | 400 | `#5b88c2` |
    | 500 | `#2f63a6` |
    | 600 | `#1e4b85` |
    | 700 | `#173a69` |
    | 800 | `#12304f` |
    | 900 | `#0f2742` |
    | 950 | `#0a1b2e` |

  This recolours the ~79 `indigo-*` uses in one place.

- [ ] **Step 2: Set tokens** in `:root`:
  - `--background: 214 32% 96%` (#f1f4f8)
  - `--primary: 212 63% 16%` (#0f2742)
  - `--ring: 212 63% 16%`
  - `--card: 0 0% 100%`

  If `Card` in `web/src/app/ui.tsx` sets its own `bg-*` or border, make it `bg-white shadow-sm border-gray-200/70`.

- [ ] **Step 3: Run** `cd web && pnpm build`. Expected: PASS.

- [ ] **Step 4: Commit** with message "Style B colours: navy brand, red/green status, blue-grey background".

### Task 5: Fixed layouts and a trimmed overview

**Files:**
- Modify: `web/src/app/Layout.tsx:26-62`
- Modify: `web/src/modules/dashboard/Dashboard.tsx:21-49`
- Modify: `web/src/modules/parties/Parties.tsx` (customer page insight blocks)
- Modify: `web/src/modules/insights/Insights.tsx:78,93,110` and `web/src/modules/costs/LandedCosts.tsx:80` (links to hidden pages)

**Interfaces:**
- Keep the existing exports of `Layout.tsx` (`useLayout`, `CustomizeButton`, `BlockGrid`, types). Behaviour changes; signatures stay the same.

- [ ] **Step 1: Make layouts fixed.**
  - `useLayout` ignores `user_layouts` (no query) and returns the default order with `editing: false`.
  - `CustomizeButton` renders `null`.
  - Saved rows in `user_layouts` stay in the database, unused.

- [ ] **Step 2: Trim the Overview.**
  - Remove the `targets`, `health` and `reorders` widgets and the custom `report:*` widgets, including the `reports` query.
  - Remove the Customize controls, and render the remaining widgets in their default order.

- [ ] **Step 3: Trim the customer page and links.**
  - Remove the customer-health and reorder blocks from `CustomerDetail`.
  - Turn the `/customers/health`, `/reports/forecast` and `/commissions` links in `Insights.tsx`/`LandedCosts.tsx` into plain text, or remove them when the block itself is gone.

- [ ] **Step 4: Verify** that no visible link points at a hidden page. Run this from the repo root:

  ```bash
  grep -rnE 'to="?/(approvals|reports|commissions|prices|customers/health|admin/permissions|admin/approvals)' web/src --include=*.tsx | grep -v 'routes.tsx\|modules/reports/\|modules/approvals/\|modules/sales/Commissions\|HealthPage\|admin/Permissions'
  ```

  Expected: no output.
- [ ] **Step 5: Run** `cd web && pnpm build && pnpm lint` and `npm test`. Expected: all pass.

- [ ] **Step 6: Commit** with message "Fixed page layouts; overview without hidden-module widgets".

### Task 6: Look at it, then go live

**Files:** `docs/MIGRATIONS.md` (mark 0045 applied with the date).

- [ ] **Step 1: Visual check.** Run `cd web && pnpm dev` and open it in the browser pane (local test database mode). Screenshot and compare against `schets-schermen.html` for these pages: Overview, Orders, an order, Payments, Customers → a customer, Products, Admin.
  - Check: navy menu with 10 items plus Admin at the bottom, blue-grey background, white cards, no indigo/purple.
  - Opening `/prices` shows "not found" with a link to the overview.
  - `/orders/:ref/pi` print preview is white with no menu.

- [ ] **Step 2: Fix** anything that looks off, rebuild and re-check. Commit with message "Style B polish".

- [ ] **Step 3: Apply 0045 on live.**
  - This needs Sander's database password. Ask him to save it again with the earlier `printf 'SUPABASE_DB_PASSWORD=%s\n' "$(pbpaste)" > ~/ERP_wholesale/.env` command. Never print it.
  - Apply the migration in its own transaction and insert a row into `supabase_migrations.schema_migrations`, like 0042–0044.
  - Verify with `select count(*) from approval_policies where active` = 0.

- [ ] **Step 4: Update `docs/MIGRATIONS.md`** to "ja (<date>)", merge the branch into `main` and push. CI runs `npm test` and then deploys. Wait for the run to succeed and open the live site to confirm the new look.
