'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../stockroom-core.js');

const NOW = '2026-12-28T10:00:00.000Z';
const add = (data, input, at) => S.addProduct(data, input, at || NOW);
const move = (data, input, at) => S.recordMovement(data, input, at || NOW);

function shop() {
  let d = S.emptyData();
  d = add(d, { name: 'Ceramic mug', sku: 'MUG-01', category: 'Kitchen', price: '500', cost: '300', reorderLevel: '3', stock: '10', supplier: 'Acme Traders', supplierNote: 'Ask for Wanjiru' }).data;
  d = add(d, { name: 'School shoe', sku: 'SHOE-01', category: 'Shoes', price: '2800', cost: '1800', reorderLevel: '2', variants: '38, 39, 40', supplier: 'Shoe House' }).data;
  return d;
}

const byName = (d, name) => d.products.find((p) => p.name === name);
const sizeId = (d, name, label) => byName(d, name).variants.find((v) => v.label === label).id;

test('parseKes converts shillings to whole cents without float drift', () => {
  assert.equal(S.parseKes('250', 'Price'), 25000);
  assert.equal(S.parseKes('250.5', 'Price'), 25050);
  assert.equal(S.parseKes('1,200.50', 'Price'), 120050);
  assert.equal(S.parseKes('KES 99.99', 'Price'), 9999);
  assert.equal(S.parseKes('0.10', 'Price') + S.parseKes('0.20', 'Price'), 30);
  assert.equal(S.parseKes('', 'Cost', { optional: true }), null);
  assert.throws(() => S.parseKes('', 'Price'), /required/);
  assert.throws(() => S.parseKes('-5', 'Price'), /amount/);
  assert.throws(() => S.parseKes('1.234', 'Price'), /amount/);
  assert.throws(() => S.parseKes('abc', 'Price'), /amount/);
});

test('formatKes and centsText render cents', () => {
  assert.equal(S.formatKes(120050), 'KES 1,200.50');
  assert.equal(S.formatKes(5), 'KES 0.05');
  assert.equal(S.formatKes(280000), 'KES 2,800');
  assert.equal(S.formatKes(null), 'Not recorded');
  assert.equal(S.centsText(120050), '1200.50');
  assert.equal(S.centsText(null), '');
});

test('parseWhole accepts whole numbers only', () => {
  assert.equal(S.parseWhole('007', 'Stock'), 7);
  assert.throws(() => S.parseWhole('1.5', 'Stock'), /whole number/);
  assert.throws(() => S.parseWhole('-1', 'Stock'), /whole number/);
  assert.throws(() => S.parseWhole('', 'Stock'), /whole number/);
  assert.throws(() => S.parseWhole('0', 'Quantity', 1), /1 or more/);
});

test('suggestSku makes a readable SKU that is unique', () => {
  assert.equal(S.suggestSku('Leather school shoe', []), 'LEAT-01');
  assert.equal(S.suggestSku('leather bag', [{ sku: 'LEAT-01' }]), 'LEAT-02');
  assert.equal(S.suggestSku('!!', []), 'ITEM-01');
});

test('addProduct stores cents, opening stock and rejects duplicate SKUs in any case', () => {
  const d = shop();
  const mug = byName(d, 'Ceramic mug');
  assert.equal(mug.priceCents, 50000);
  assert.equal(mug.costCents, 30000);
  assert.equal(S.stockOf(mug), 10);
  assert.equal(d.movements.filter((m) => m.productId === mug.id)[0].type, 'restock');
  assert.throws(() => add(d, { name: 'Other', sku: 'mug-01', price: '10' }), /already used/);
  assert.throws(() => add(d, { name: '', sku: 'X-1', price: '10' }), /Product name is required/);
  assert.throws(() => add(d, { name: 'Neg', sku: 'X-2', price: '-10' }), /amount/);
  assert.throws(() => add(d, { name: 'Bad sku', sku: '=cmd', price: '10' }), /SKU can use/);
});

test('sizes start at zero stock and are tracked separately', () => {
  const d = shop();
  const shoe = byName(d, 'School shoe');
  assert.deepEqual(shoe.variants.map((v) => [v.label, v.stock]), [['38', 0], ['39', 0], ['40', 0]]);
  const after = move(d, { productId: shoe.id, variantId: sizeId(d, 'School shoe', '39'), type: 'restock', quantity: 4 }).data;
  assert.equal(S.stockOf(byName(after, 'School shoe')), 4);
  assert.throws(() => move(after, { productId: shoe.id, type: 'sale', quantity: 1 }), /Choose a size/);
});

test('sale reduces stock, uses the default price unless a price is typed, and stores cost at time of sale', () => {
  const d = shop();
  const mug = byName(d, 'Ceramic mug');
  const sold = move(d, { productId: mug.id, variantId: mug.variants[0].id, type: 'sale', quantity: 2, payment: 'mpesa' }).data;
  assert.equal(S.stockOf(byName(sold, 'Ceramic mug')), 8);
  assert.equal(sold.movements[0].unitPriceCents, 50000);
  assert.equal(sold.movements[0].unitCostCents, 30000);
  assert.equal(sold.movements[0].paymentType, 'mpesa');
  const discounted = move(sold, { productId: mug.id, variantId: mug.variants[0].id, type: 'sale', quantity: 1, unitPrice: '420' }).data;
  assert.equal(discounted.movements[0].unitPriceCents, 42000);
});

test('stock never goes below zero and a refused sale changes nothing', () => {
  const d = shop();
  const mug = byName(d, 'Ceramic mug');
  const before = JSON.stringify(d);
  assert.throws(() => move(d, { productId: mug.id, variantId: mug.variants[0].id, type: 'sale', quantity: 50 }), /Only 10 in stock/);
  assert.throws(() => move(d, { productId: mug.id, variantId: mug.variants[0].id, type: 'damage', quantity: 11 }), /below zero/);
  assert.equal(JSON.stringify(d), before);
});

test('return and damage move stock the right way, with notes', () => {
  const d = shop();
  const mug = byName(d, 'Ceramic mug');
  const v = mug.variants[0].id;
  const ret = move(d, { productId: mug.id, variantId: v, type: 'return', quantity: 2, note: 'Cracked lid swap' }).data;
  assert.equal(S.stockOf(byName(ret, 'Ceramic mug')), 12);
  assert.equal(ret.movements[0].note, 'Cracked lid swap');
  const dmg = move(ret, { productId: mug.id, variantId: v, type: 'damage', quantity: 3 }).data;
  assert.equal(S.stockOf(byName(dmg, 'Ceramic mug')), 9);
});

test('stock count sets the stock and records the difference', () => {
  const d = shop();
  const mug = byName(d, 'Ceramic mug');
  const counted = move(d, { productId: mug.id, variantId: mug.variants[0].id, type: 'count', counted: 7, note: 'Monthly count' }).data;
  assert.equal(S.stockOf(byName(counted, 'Ceramic mug')), 7);
  assert.equal(counted.movements[0].delta, -3);
  assert.equal(counted.movements[0].quantity, 3);
  assert.throws(() => move(counted, { productId: mug.id, variantId: mug.variants[0].id, type: 'count', counted: 7 }), /matches/);
});

test('restock with a unit cost updates the cost; undo puts the old cost back', () => {
  const d = shop();
  const mug = byName(d, 'Ceramic mug');
  const r = move(d, { productId: mug.id, variantId: mug.variants[0].id, type: 'restock', quantity: 5, unitCost: '350' }).data;
  assert.equal(byName(r, 'Ceramic mug').costCents, 35000);
  assert.equal(r.movements[0].unitCostCents, 35000);
  const undone = S.undoLastMovement(r);
  assert.equal(byName(undone, 'Ceramic mug').costCents, 30000);
  assert.equal(S.stockOf(byName(undone, 'Ceramic mug')), 10);
});

test('undo reverses the last movement and refuses when nothing is left', () => {
  const d = shop();
  const mug = byName(d, 'Ceramic mug');
  const v = mug.variants[0].id;
  const sold = move(d, { productId: mug.id, variantId: v, type: 'sale', quantity: 4 }).data;
  const back = S.undoLastMovement(sold);
  assert.equal(S.stockOf(byName(back, 'Ceramic mug')), 10);
  assert.equal(back.movements.length, d.movements.length);
  assert.throws(() => S.undoLastMovement(S.emptyData()), /nothing to undo/);
  const twice = move(sold, { productId: mug.id, variantId: v, type: 'restock', quantity: 5 }).data;
  const once = S.undoLastMovement(twice);
  assert.equal(S.stockOf(byName(once, 'Ceramic mug')), 6);
  assert.equal(S.stockOf(byName(S.undoLastMovement(once), 'Ceramic mug')), 10);
});

test('undo of a count returns the earlier stock', () => {
  const d = shop();
  const mug = byName(d, 'Ceramic mug');
  const counted = move(d, { productId: mug.id, variantId: mug.variants[0].id, type: 'count', counted: 1 }).data;
  assert.equal(S.stockOf(byName(S.undoLastMovement(counted), 'Ceramic mug')), 10);
});

test('editing a product keeps size stock, refuses to drop sizes that still hold stock', () => {
  let d = shop();
  const shoe = byName(d, 'School shoe');
  d = move(d, { productId: shoe.id, variantId: sizeId(d, 'School shoe', '38'), type: 'restock', quantity: 2 }).data;
  const renamed = S.updateProduct(d, shoe.id, { name: 'School shoe black', sku: 'SHOE-01', price: '2900', cost: '1800', reorderLevel: '2', variants: '38, 39, 40, 41' });
  assert.equal(byName(renamed, 'School shoe black').priceCents, 290000);
  assert.equal(S.stockOf(byName(renamed, 'School shoe black')), 2);
  assert.throws(() => S.updateProduct(d, shoe.id, { name: 'School shoe', sku: 'SHOE-01', price: '2800', variants: '39, 40' }), /still has 2/);
  assert.throws(() => S.updateProduct(d, shoe.id, { name: 'X', sku: 'MUG-01', price: '1' }), /already used/);
});

test('archive hides a product from the attention view and stock value; delete removes its history', () => {
  let d = shop();
  const mug = byName(d, 'Ceramic mug');
  assert.equal(S.stockValueAtCost(d), 10 * 30000 + 0);
  d = S.setArchived(d, mug.id, true);
  assert.equal(S.stockValueAtCost(d), 0);
  assert.equal(S.attention(d, NOW).outOfStock.length, 1);
  const deleted = S.deleteProduct(d, mug.id);
  assert.equal(deleted.products.length, 1);
  assert.equal(deleted.movements.filter((m) => m.productId === mug.id).length, 0);
});

test('filterProducts matches search, status and sort', () => {
  let d = shop();
  d = move(d, { productId: byName(d, 'Ceramic mug').id, variantId: byName(d, 'Ceramic mug').variants[0].id, type: 'sale', quantity: 8 }).data;
  assert.deepEqual(S.filterProducts(d.products, { status: 'low' }).map((p) => p.name), ['Ceramic mug']);
  assert.deepEqual(S.filterProducts(d.products, { status: 'out' }).map((p) => p.name), ['School shoe']);
  assert.deepEqual(S.filterProducts(d.products, { query: '39' }).map((p) => p.name), ['School shoe']);
  assert.deepEqual(S.filterProducts(d.products, { sort: 'stock' }).map((p) => p.name), ['School shoe', 'Ceramic mug']);
});

test('report counts sales in the period, uses cost at time of sale and skips profit on unknown cost', () => {
  let d = shop();
  const mug = byName(d, 'Ceramic mug');
  const v = mug.variants[0].id;
  const old = S.offsetIso(NOW, 10);
  d = move(d, { productId: mug.id, variantId: v, type: 'sale', quantity: 2, unitPrice: '600' }, NOW).data;
  d = move(d, { productId: mug.id, variantId: v, type: 'sale', quantity: 5 }, old).data;
  d.movements.push({ ...d.movements[1], id: 'legacy-1', unitCostCents: null, quantity: 1, delta: -1, unitPriceCents: 40000, legacy: true });
  d = move(d, { productId: mug.id, variantId: v, type: 'damage', quantity: 1 }, NOW).data;
  const from = S.dayKey(S.offsetIso(NOW, 1));
  const to = S.dayKey(NOW);
  const r = S.report(d, from, to);
  assert.equal(r.unitsSold, 3);
  assert.equal(r.salesCount, 2);
  assert.equal(r.salesCents, 2 * 60000 + 40000);
  assert.equal(r.profitCents, 2 * (60000 - 30000));
  assert.equal(r.salesWithoutCost, 1);
  assert.equal(r.damagedUnits, 1);
  assert.equal(r.bestSellers[0].name, 'Ceramic mug');
  assert.equal(r.bestSellers[0].units, 3);
  const wide = S.report(d, S.dayKey(old), to);
  assert.equal(wide.unitsSold, 8);
});

test('report lists slow stock and best sellers in order', () => {
  let d = shop();
  const shoe = byName(d, 'School shoe');
  d = move(d, { productId: shoe.id, variantId: sizeId(d, 'School shoe', '38'), type: 'restock', quantity: 6 }).data;
  const mug = byName(d, 'Ceramic mug');
  d = move(d, { productId: mug.id, variantId: mug.variants[0].id, type: 'sale', quantity: 1 }).data;
  const r = S.report(d, '2000-01-01', '2100-01-01');
  assert.deepEqual(r.slowStock.map((x) => x.name), ['School shoe']);
  assert.equal(r.slowStock[0].stock, 6);
  assert.equal(r.bestSellers.length, 1);
});

test('attention lists out-of-stock and low products and counts today sales', () => {
  let d = shop();
  const mug = byName(d, 'Ceramic mug');
  d = move(d, { productId: mug.id, variantId: mug.variants[0].id, type: 'sale', quantity: 8, unitPrice: '450' }, NOW).data;
  const a = S.attention(d, NOW);
  assert.deepEqual(a.outOfStock.map((p) => p.name), ['School shoe']);
  assert.deepEqual(a.low.map((p) => p.name), ['Ceramic mug']);
  assert.equal(a.todaySalesCount, 1);
  assert.equal(a.todaySalesCents, 8 * 45000);
  assert.equal(a.stockValueCostCents, 2 * 30000);
});

test('reorder groups by supplier and the copied text lists order quantities', () => {
  const d = shop();
  const groups = S.reorderGroups(d);
  assert.deepEqual(groups.map((g) => g.supplier), ['Shoe House']);
  assert.equal(groups[0].items[0].suggestedQty, 4);
  const low = add(d, { name: 'Glue', sku: 'GL-1', price: '50', reorderLevel: '5', stock: '1', supplier: 'acme traders' }).data;
  const grouped = S.reorderGroups(low);
  assert.deepEqual(grouped.map((g) => g.supplier), ['acme traders', 'Shoe House']);
  const text = S.reorderText(grouped);
  assert.match(text, /Glue \(GL-1\): order 9, in stock 1/);
  assert.ok(!text.includes('\u2014') && !text.includes('\u2013'));
});

test('applyCounts only records changed counts', () => {
  const d = shop();
  const mug = byName(d, 'Ceramic mug');
  const result = S.applyCounts(d, [{ productId: mug.id, variantId: mug.variants[0].id, counted: 10 }, { productId: mug.id, variantId: mug.variants[0].id, counted: 9 }], NOW, 'Count day');
  assert.equal(result.changed, 1);
  assert.equal(S.stockOf(byName(result.data, 'Ceramic mug')), 9);
});

test('CSV round trip keeps commas, quotes and new lines', () => {
  let d = S.emptyData();
  d = add(d, { name: 'Bag, "large"', sku: 'BAG-1', category: 'Bags', price: '1,500', cost: '900', reorderLevel: '2', supplier: 'Odd, Ltd', supplierNote: 'Line one\nline two', stock: '3' }).data;
  const csv = S.toCsv(d);
  const rows = S.parseCsv(csv);
  assert.equal(rows[1][1], 'Bag, "large"');
  assert.equal(rows[1][9], 'Line one line two');
  const plan = S.planCsvImport(csv, S.emptyData());
  assert.equal(plan.ok, true);
  assert.equal(plan.products[0].fields.name, 'Bag, "large"');
  assert.equal(plan.products[0].fields.supplierNote, 'Line one line two');
  assert.deepEqual(S.parseCsv('a,"x\r\ny ""z"""\n1,2'), [['a', 'x\r\ny "z"'], ['1', '2']]);
  assert.equal(plan.products[0].fields.priceCents, 150000);
  const imported = S.applyCsvImport(S.emptyData(), plan, NOW);
  assert.equal(S.stockOf(imported.products[0]), 3);
});

test('CSV export guards formulas and import removes the guard', () => {
  let d = S.emptyData();
  d = add(d, { name: '=HYPERLINK("http://x")', sku: 'F-1', price: '10', supplier: '+cmd', supplierNote: '@sum' }).data;
  const csv = S.toCsv(d);
  assert.match(csv, /'=HYPERLINK/);
  const plan = S.planCsvImport(csv, S.emptyData());
  assert.equal(plan.products[0].fields.name, '=HYPERLINK("http://x")');
  assert.equal(plan.products[0].fields.supplier, '+cmd');
});

test('CSV import reports bad rows, skips existing SKUs and rejects a bad header', () => {
  const d = shop();
  const csv = [
    'sku,name,variant,price_kes,stock,reorder_level',
    'NEW-1,Good item,,100,2,1',
    ',No sku,,100,1,1',
    'NEW-2,Bad price,,abc,1,1',
    'NEW-3,Bad stock,,100,-4,1',
    'MUG-01,Already here,,100,1,1',
    'NEW-4,Two sizes,S,100,1,1',
    'NEW-4,Two sizes,S,100,1,1',
    'NEW-5,Mixed,,100,1,1',
    'NEW-5,Mixed,M,100,1,1'
  ].join('\n');
  const plan = S.planCsvImport(csv, d);
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.products.map((p) => p.fields.sku), ['NEW-1', 'NEW-4', 'NEW-5']);
  assert.equal(plan.skipped.length, 1);
  assert.equal(plan.skipped[0].sku, 'MUG-01');
  const rows = plan.errors.map((e) => e.row).sort((a, b) => a - b);
  assert.deepEqual(rows, [3, 4, 5, 8, 10]);
  assert.equal(S.planCsvImport('name,price\nx,1', d).ok, false);
  assert.equal(S.planCsvImport('sku,name,price_kes\n"unclosed,x,1', d).ok, false);
  assert.equal(S.planCsvImport('', d).ok, false);
  assert.throws(() => S.applyCsvImport(d, S.planCsvImport('name,price\nx,1', d), NOW), /must include/);
});

test('parseCsv handles CRLF, blank lines and escaped quotes', () => {
  assert.deepEqual(S.parseCsv('a,"b ""c""",d\r\n\r\n1,2,3\r\n'), [['a', 'b "c"', 'd'], ['1', '2', '3']]);
  assert.deepEqual(S.parseCsv('\uFEFFx,y'), [['x', 'y']]);
});

test('migrates the version 1 saved format without losing records', () => {
  const legacy = {
    products: [
      { id: 'a1', name: 'Ceramic mug', sku: 'MUG-01', quantity: 7, reorderLevel: 3, price: 19.99 },
      { id: 'b2', name: 'Plate', sku: 'PL-1', quantity: 0, reorderLevel: 1, price: 250 }
    ],
    transactions: [
      { id: 't2', productId: 'a1', productName: 'Ceramic mug', sku: 'MUG-01', type: 'sale', quantity: 3, date: '2026-12-20T09:00:00.000Z' },
      { id: 't1', productId: 'a1', productName: 'Ceramic mug', sku: 'MUG-01', type: 'delivery', quantity: 5, date: '2026-12-19T09:00:00.000Z' }
    ]
  };
  const r = S.loadState(null, JSON.stringify(legacy), NOW);
  assert.equal(r.source, 'migrated');
  const mug = r.data.products[0];
  assert.equal(mug.priceCents, 1999);
  assert.equal(S.stockOf(mug), 7);
  assert.equal(mug.costCents, null);
  assert.equal(r.data.movements.length, 2);
  assert.equal(r.data.movements[0].type, 'sale');
  assert.equal(r.data.movements[0].unitPriceCents, 1999);
  assert.equal(r.data.movements[0].unitCostCents, null);
  assert.equal(r.data.movements[1].type, 'restock');
  assert.equal(r.data.movements[0].legacy, true);
  assert.equal(S.report(r.data, '2000-01-01', '2100-01-01').profitCents, 0);
  assert.equal(S.report(r.data, '2000-01-01', '2100-01-01').salesWithoutCost, 1);
  const saved = S.loadState(S.serialize(r.data), JSON.stringify(legacy), NOW);
  assert.equal(saved.source, 'saved');
  assert.equal(saved.data.products.length, 2);
});

test('corrupt or odd storage is handled without throwing', () => {
  const broken = S.loadState('{not json', null, NOW);
  assert.equal(broken.source, 'corrupt');
  assert.equal(broken.corruptText, '{not json');
  assert.equal(broken.data.products.length, 0);
  assert.equal(S.loadState('null', null, NOW).source, 'corrupt');
  assert.equal(S.loadState('{"products":{}}', null, NOW).source, 'corrupt');
  assert.equal(S.loadState(null, '[1,2', NOW).source, 'legacy-corrupt');
  assert.equal(S.loadState(null, null, NOW).source, 'new');
  const fresh = S.loadState(null, null, NOW).data;
  assert.deepEqual(fresh.products, []);
});

test('normalizeData drops bad items and keeps good ones', () => {
  const good = shop();
  const raw = JSON.parse(S.serialize(good));
  raw.products.push({ id: 'bad', name: 'Bad', sku: 'B', priceCents: 1.5, variants: [] });
  raw.products.push({ id: 'dup', name: 'Dup', sku: 'D', priceCents: 1, variants: [{ id: 'x', label: '', stock: -1 }] });
  raw.movements.push({ id: 'm-bad', type: 'hack', productId: 'p', quantity: 1, delta: 1 });
  const r = S.normalizeData(raw);
  assert.equal(r.dropped, 3);
  assert.equal(r.data.products.length, 2);
  assert.equal(r.data.movements.length, good.movements.length);
  assert.throws(() => S.normalizeData({ products: 'nope' }), /not Stockroom data/);
});

test('photos must be small JPEG data URLs', () => {
  assert.equal(S.photoOk('data:image/jpeg;base64,/9j/4AAQ'), true);
  assert.equal(S.photoOk('javascript:alert(1)'), false);
  assert.equal(S.photoOk('data:image/jpeg;base64,<script>'), false);
  assert.equal(S.photoOk('data:image/jpeg;base64,' + 'A'.repeat(300000)), false);
});

test('backup round trip, legacy export import and the 7 day reminder', () => {
  const d = shop();
  const text = S.makeBackup(d, NOW);
  const back = S.readBackup(text, NOW);
  assert.equal(back.data.products.length, 2);
  assert.equal(back.data.meta.lastBackupAt, NOW);
  const legacy = S.readBackup(JSON.stringify({ products: [{ id: 'z', name: 'Old', sku: 'O-1', quantity: 2, reorderLevel: 1, price: 5 }], transactions: [] }), NOW);
  assert.equal(S.stockOf(legacy.data.products[0]), 2);
  assert.throws(() => S.readBackup('hello', NOW), /not a valid backup/);
  assert.throws(() => S.readBackup('{"app":"other"}', NOW), /not a Stockroom backup/);
  const old = S.offsetIso(NOW, 8);
  const eightDaysOld = { ...d, meta: { createdAt: old, lastBackupAt: null } };
  assert.equal(S.backupReminderDue(eightDaysOld, Date.parse(NOW)), true);
  assert.equal(S.backupReminderDue({ ...d, meta: { createdAt: NOW, lastBackupAt: null } }, Date.parse(NOW)), false);
  assert.equal(S.backupReminderDue(S.emptyData(), Date.parse(NOW)), false);
  const recent = { ...eightDaysOld, meta: { createdAt: old, lastBackupAt: S.offsetIso(NOW, 2) } };
  assert.equal(S.backupReminderDue(recent, Date.parse(NOW)), false);
});

test('sample shop is labelled, can be removed in one step and leaves real products alone', () => {
  let d = shop();
  const realMovements = d.movements.length;
  d = S.addSampleShop(d, NOW);
  const samples = d.products.filter((p) => p.sample);
  assert.equal(samples.length, S.SAMPLE_PRODUCTS.length);
  assert.ok(samples.every((p) => p.name.startsWith('Sample')));
  assert.throws(() => S.addSampleShop(d, NOW), /already added/);
  const removed = S.removeSampleShop(d);
  assert.deepEqual(removed.products.map((p) => p.name), ['Ceramic mug', 'School shoe']);
  assert.equal(removed.movements.length, realMovements);
  assert.equal(S.stockOf(byName(removed, 'Ceramic mug')), 10);
});

test('every movement keeps stock within zero to a sensible limit through a sequence', () => {
  let d = shop();
  const mug = byName(d, 'Ceramic mug');
  const v = mug.variants[0].id;
  const steps = [
    { type: 'sale', quantity: 3 }, { type: 'return', quantity: 1 }, { type: 'damage', quantity: 2 },
    { type: 'count', counted: 0 }, { type: 'restock', quantity: 4 }, { type: 'sale', quantity: 4 }
  ];
  for (const step of steps) {
    d = move(d, { productId: mug.id, variantId: v, ...step }).data;
    assert.ok(S.stockOf(byName(d, 'Ceramic mug')) >= 0);
  }
  assert.equal(S.stockOf(byName(d, 'Ceramic mug')), 0);
});

test('sample movements read newest first and do not go before real ones', () => {
  const at = '2026-12-29T09:00:00.000Z';
  const real = S.addProduct(S.emptyData(), { name: 'Real shoe', sku: 'R-1', price: '1000', stock: '3', reorderLevel: '1' }, at).data;
  const d = S.addSampleShop(real, at);
  assert.equal(d.movements[0].productName, 'Real shoe');
  assert.equal(S.backupReminderDue(S.addSampleShop(S.emptyData(), at), Date.parse(at)), false);
  const times = d.movements.filter((m) => m.sample).map((m) => m.at);
  assert.deepEqual(times, [...times].sort().reverse());
});

test('payment label goes only on the newest sale', () => {
  const at = '2026-12-29T09:00:00.000Z';
  const added = S.addProduct(S.emptyData(), { name: 'Shoe', sku: 'S-1', price: '1000', stock: '3', reorderLevel: '1' }, at);
  assert.throws(() => S.setLastPayment(added.data, 'cash'));
  const pair = { productId: added.product.id, variantId: added.product.variants[0].id };
  const sold = S.recordMovement(added.data, { ...pair, type: 'sale', quantity: '1' }, at).data;
  assert.equal(S.setLastPayment(sold, 'mpesa').movements[0].paymentType, 'mpesa');
  assert.throws(() => S.setLastPayment(sold, 'card'));
  assert.equal(S.setLastPayment(sold, 'cash').movements.length, sold.movements.length);
});
