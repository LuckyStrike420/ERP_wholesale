import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoPack, calc, cmrGoods, cmrTotals, defaultsFromLine, packLine, packingMismatch, type Pack } from '../web/src/modules/documents/packing.ts';

const mc = (units: number, pieces: number, extra: Partial<Pack> = {}): Pack => ({
  name: 'Master carton', kind: 'package', units, pieces, pallet_no: null, unit_pieces: 32,
  net_kg: 9, gross_kg: 10, length_cm: 40, width_cm: 30, height_cm: 20, ...extra });

test('autoPack: full master cartons plus one opened carton', () => {
  assert.deepEqual(autoPack(40, 32), [{ units: 1, pieces: 32 }, { units: 1, pieces: 8 }]);
  assert.deepEqual(autoPack(40, 20), [{ units: 2, pieces: 20 }]);
  assert.deepEqual(autoPack(40, null), []);
  assert.deepEqual(autoPack(0, 6), []);
});

test('packLine: opened carton weighs its share, keeps full volume; missing data stays empty', () => {
  const l = { qty: 40, units_per_carton: 32, packing: [mc(1, 32), mc(1, 8)] };
  assert.deepEqual(packLine(l), { cartons: 2, pallets: 0, gross_kg: 12.5, net_kg: 11.25, cbm: 0.048, packed_pieces: 40 });
  const noKg = { ...l, packing: [mc(1, 32, { gross_kg: null }), mc(1, 8, { gross_kg: null })] };
  assert.equal(packLine(noKg).gross_kg, null);
  assert.equal(packingMismatch({ ...l, qty: 41 }), true);
  assert.equal(packingMismatch(l), false);
  assert.equal(packingMismatch({ qty: 41, packing: [] }), false);
});

test('packLine: whole pallets', () => {
  const lp: Pack = { name: 'Low pallet', kind: 'pallet', units: 2, pieces: 144, pallet_no: null, unit_pieces: 144, net_kg: null, gross_kg: 115, length_cm: 120, width_cm: 80, height_cm: 100 };
  const r = packLine({ qty: 288, units_per_carton: 6, packing: [lp] });
  assert.deepEqual([r.cartons, r.pallets, r.gross_kg, r.cbm, r.net_kg], [48, 2, 230, 1.92, null]);
  assert.equal(packLine({ qty: 288, units_per_carton: null, packing: [lp] }).cartons, null);
});

test('calc without packing is unchanged', () => {
  const l = { qty: 100, units_per_carton: 24, net_kg_carton: 10.5, gross_kg_carton: 11.2, length_cm: 60, width_cm: 40, height_cm: 30 };
  for (const x of [l, { ...l, packing: [] }]) {
    const c = calc(x);
    assert.deepEqual([c.cartons, c.net_kg, c.gross_kg, c.cbm], [5, 52.5, 56, 0.36]);
  }
  // with packing the worked-out values come from it; a typed value still wins
  const p = calc({ qty: 40, units_per_carton: 32, packing: [mc(1, 32), mc(1, 8)] });
  assert.deepEqual([p.cartons, p.gross_kg], [2, 12.5]);
  assert.equal(calc({ qty: 40, units_per_carton: 32, packing: [mc(1, 32), mc(1, 8)], gross_kg: 13 }).gross_kg, 13);
});

test('cmrGoods: a mixed pallet, whole pallets, loose cartons and an unpacked line', () => {
  const noDims = { length_cm: null, width_cm: null, height_cm: null };
  const lines = [
    { description: 'Scratch Solution', sku: 'YP205955APP', qty: 40, units_per_carton: 32, packing: [mc(1, 32, { pallet_no: 1, ...noDims }), mc(1, 8, { pallet_no: 1, ...noDims })] },
    { description: 'Turbo Vac', sku: 'YP20595TV', qty: 40, units_per_carton: 20, packing: [mc(2, 20, { pallet_no: 1, unit_pieces: 20, gross_kg: 8, ...noDims })] },
    { description: 'Shine & Seal', sku: '28973', qty: 40, packing: [] },
    { description: 'Clever Cane', sku: 'CC1', qty: 288, packing: [{ name: 'Low pallet', kind: 'pallet', units: 2, pieces: 144, pallet_no: null, unit_pieces: 144, net_kg: null, gross_kg: 115, length_cm: 120, width_cm: 80, height_cm: 100 } as Pack] },
    { description: 'Loose', sku: null, qty: 64, packing: [mc(2, 32)] },
  ];
  const rows = cmrGoods(lines, { pi: '26202', tareKg: 20 });
  assert.deepEqual(rows[0], { marks: 'PI 26202\nPallet 1 of 3', packages: 1, packing: 'Pallet (mixed)',
    nature: 'Mixed pallet, 80 pcs\n· Scratch Solution (SKU YP205955APP): 40 pcs, 1 × Master carton (32 pcs) + 1 × Master carton (8 pcs, opened)\n· Turbo Vac (SKU YP20595TV): 40 pcs, 2 × Master carton (20 pcs)',
    statistical: '', gross_kg: 48.5, cbm: null });
  assert.deepEqual(rows[1], { marks: 'PI 26202\nPallets 2–3 of 3', packages: 2, packing: 'Low pallet', nature: 'Clever Cane (SKU CC1): 288 pcs', statistical: '', gross_kg: 230, cbm: 1.92 });
  assert.deepEqual(rows[2], { marks: 'PI 26202', packages: 2, packing: 'Master carton', nature: 'Loose: 64 pcs, 2 × Master carton (32 pcs)', statistical: '', gross_kg: 20, cbm: 0.048 });
  assert.deepEqual(rows[3], { marks: 'PI 26202', packages: null, packing: '', nature: 'Shine & Seal (SKU 28973): 40 pcs', statistical: '', gross_kg: null, cbm: null });
  assert.equal(rows.length, 4);
  assert.deepEqual(cmrTotals(rows), { packages: null, gross_kg: null, cbm: null });
  assert.deepEqual(cmrTotals(rows.slice(1, 3)), { packages: 4, gross_kg: 250, cbm: 1.968 });
});

test('defaultsFromLine: typed carton data becomes the product default', () => {
  assert.deepEqual(defaultsFromLine({ qty: 60, units_per_carton: 30 }, { units_per_carton: null }), { units_per_carton: 30 });
  assert.deepEqual(defaultsFromLine({ qty: 100, units_per_carton: 24, gross_kg: 56 }, { units_per_carton: 24 }), { carton_weight_kg: 11.2 });
  assert.equal(defaultsFromLine({ qty: 100, units_per_carton: 24, length_cm: 60 }, { units_per_carton: 24, carton_length_cm: 60 }), null);
});

test('packingSummary: the grey line under a packing list row', async () => {
  const { packingSummary } = await import('../web/src/modules/documents/packing.ts');
  assert.equal(packingSummary({ packing: [mc(4, 32, { pallet_no: 1 }), mc(1, 16, { pallet_no: 1 })] }), '4 × Master carton (32 pcs) + 1 × Master carton (16 pcs, opened) · pallet 1');
  assert.equal(packingSummary({ packing: [mc(1, 32, { pallet_no: 2 }), mc(1, 8)] }), '1 × Master carton (32 pcs) + 1 × Master carton (8 pcs, opened) · pallet 2');
  assert.equal(packingSummary({ packing: [] }), '');
});

test('cmrGoods: mixed pallets keep the number typed on the order page; whole pallets come after the highest', async () => {
  const { cmrGoods } = await import('../web/src/modules/documents/packing.ts');
  const lp = { name: 'Low pallet', kind: 'pallet', units: 1, pieces: 144, pallet_no: null, unit_pieces: 144, net_kg: null, gross_kg: 115, length_cm: null, width_cm: null, height_cm: null } as Pack;
  const rows = cmrGoods([
    { description: 'A', qty: 64, units_per_carton: 32, packing: [mc(1, 32, { pallet_no: 2 }), mc(1, 32, { pallet_no: 5 })] },
    { description: 'B', qty: 144, packing: [lp] },
  ], { pi: '1', tareKg: 20 });
  assert.deepEqual(rows.map(r => r.marks), ['PI 1\nPallet 2 of 3', 'PI 1\nPallet 5 of 3', 'PI 1\nPallet 6 of 3']);
});
