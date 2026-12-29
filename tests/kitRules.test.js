// Run: node --test tests/*.test.js   (Node 18+, no dependencies)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../js/kitRules.js');

const ent = (pools, extra) => Object.assign({ pools }, extra || {});
const polos = (remaining, cats) => ({ name: 'Polos', granted: remaining, remaining, categories: cats || [] });

test('polo split with no category ceilings matches the old FT / PT / LAX counts', () => {
  assert.deepEqual(K.poloCounts(ent([polos(5)])), { ss: 3, ls: 2, total: 5 }); // FT
  assert.deepEqual(K.poloCounts(ent([polos(3)])), { ss: 2, ls: 1, total: 3 }); // PT
  assert.deepEqual(K.poloCounts(ent([polos(6)])), { ss: 4, ls: 2, total: 6 }); // LAX
});

test('polo split follows category ceilings and the units left', () => {
  const cats = [{ name: 'Short Sleeve Polo', maxQuantity: 3 }, { name: 'Long Sleeve Polo', maxQuantity: 2 }];
  assert.deepEqual(K.poloCounts(ent([polos(5, cats)])), { ss: 3, ls: 2, total: 5 });
  // Two left after an earlier order: short sleeves first, nothing invented.
  assert.deepEqual(K.poloCounts(ent([polos(2, cats)])), { ss: 2, ls: 0, total: 2 });
  assert.deepEqual(K.poloCounts(ent([polos(0, cats)])), { ss: 0, ls: 0, total: 0 });
});

test('no Polos pool or no entitlement: zero, never the old hardcoded numbers', () => {
  assert.deepEqual(K.poloCounts(ent([{ name: 'Bottoms', remaining: 3 }])), { ss: 0, ls: 0, total: 0 });
  assert.deepEqual(K.poloCounts(null), { ss: 0, ls: 0, total: 0 });
});

test('bottoms rows = Bottoms pool remaining', () => {
  assert.equal(K.bottomsCount(ent([{ name: 'Bottoms', remaining: 5 }])), 5);
  assert.equal(K.bottomsCount(ent([{ name: 'bottoms', remaining: 3 }])), 3);
  assert.equal(K.bottomsCount(ent([])), 0);
});

test('outerwear shows only for an open winter pool with units left', () => {
  assert.deepEqual(K.outerwear(ent([{ name: 'Winter Beanie', winter: true, remaining: 1 }])), { show: true, remaining: 1, opensOn: null });
  assert.equal(K.outerwear(ent([{ name: 'Seasonal Outerwear', winter: true, remaining: 0 }])).show, false);
  const shut = K.outerwear(ent([], { seasonalClosed: [{ poolName: 'Seasonal Outerwear', opensOn: '2027-10-01' }] }));
  assert.deepEqual(shut, { show: false, remaining: 0, opensOn: '2027-10-01' });
  assert.equal(K.outerwear(ent([{ name: 'Polos', remaining: 5 }])).show, false);
});

test('kitCounts gathers it all', () => {
  const k = K.kitCounts(ent([polos(5), { name: 'Bottoms', remaining: 5 }]));
  assert.equal(k.loaded, true);
  assert.equal(k.ssPolos, 3);
  assert.equal(k.lsPolos, 2);
  assert.equal(k.bottoms, 5);
  assert.equal(k.outerwear.show, false);
  assert.equal(K.kitCounts(null).loaded, false);
});

test('brand suffix from the profile brand', () => {
  assert.equal(K.brandSuffix('Hertz'), 'HZ');
  assert.equal(K.brandSuffix('Dollar/Thrifty'), 'DT');
  assert.equal(K.brandSuffix(null), 'HZ');
});

const catalog = (products, extra) => Object.assign({ brand: 'Hertz', champion: false, onBehalf: false, products }, extra || {});

test('catalog match: exact or sku + "-", case-insensitive, longest sku wins', () => {
  const c = catalog([
    { sku: 'HTZ-POLOSS-M', kind: 'allocation', orderable: true },
    { sku: 'HTZ-POLOSS-M-HZ', kind: 'allocation', orderable: true },
  ]);
  assert.equal(K.matchCatalog('htz-poloss-m-hz-xl', c).sku, 'HTZ-POLOSS-M-HZ');
  assert.equal(K.matchCatalog('HTZ-POLOSS-M-HZ', c).sku, 'HTZ-POLOSS-M-HZ');
  assert.equal(K.matchCatalog('HTZ-POLOSS-M-DT-XL', c).sku, 'HTZ-POLOSS-M');
  // A prefix without the dash is not a match.
  assert.equal(K.matchCatalog('HTZ-POLOSSX', c), null);
  assert.equal(K.matchCatalog('', c), null);
});

test('visibility: shown only on a match, disabled when not orderable', () => {
  const c = catalog([
    { sku: 'HTZ-POLOSS-M-HZ', kind: 'allocation', remaining: 3, orderable: true },
    { sku: 'HTZ-PARKA-UV', kind: 'allocation', remaining: 0, orderable: false },
  ]);
  assert.deepEqual(
    [K.visibility('HTZ-POLOSS-M-HZ-L', c).show, K.visibility('HTZ-POLOSS-M-HZ-L', c).orderable], [true, true]);
  assert.deepEqual(
    [K.visibility('HTZ-PARKA-UV-M', c).show, K.visibility('HTZ-PARKA-UV-M', c).orderable], [true, false]);
  assert.equal(K.visibility('HTZ-POLOSS-M-DT-L', c).show, false); // other brand: no entry
});

test('champion_only: only in a Champion\'s own cart, never on-behalf', () => {
  const row = { sku: 'HTZ-POLOSS-M-THFT', kind: 'champion_only', remaining: null, orderable: true };
  assert.equal(K.visibility('HTZ-POLOSS-M-THFT-L', catalog([row], { champion: true })).orderable, true);
  assert.equal(K.visibility('HTZ-POLOSS-M-THFT-L', catalog([row], { champion: true, onBehalf: true })).show, false);
  assert.equal(K.visibility('HTZ-POLOSS-M-THFT-L', catalog([row], { champion: false })).show, false);
});

test('applyCatalog filters and marks; no catalog leaves the list alone', () => {
  const list = [{ InteropID: 'HTZ-POLOSS-M-HZ-L' }, { InteropID: 'HTZ-PARKA-UV-M' }, { InteropID: 'OTHER-1' }];
  const c = catalog([
    { sku: 'HTZ-POLOSS-M-HZ', kind: 'allocation', remaining: 3, orderable: true },
    { sku: 'HTZ-PARKA-UV', kind: 'allocation', remaining: 0, orderable: false },
  ]);
  const out = K.applyCatalog(list, c);
  assert.deepEqual(out.map((p) => [p.InteropID, p.hzOrderable, p.hzRemaining]),
    [['HTZ-POLOSS-M-HZ-L', true, 3], ['HTZ-PARKA-UV-M', false, 0]]);
  assert.equal(K.applyCatalog(list, null).length, 3);
  assert.deepEqual(K.applyCatalog(null, c), []);
});

test('splitOrderable keeps only what the catalog allows', () => {
  const c = catalog([{ sku: 'HTZ-POLOSS-M-HZ', kind: 'allocation', remaining: 3, orderable: true }]);
  assert.deepEqual(K.splitOrderable(['HTZ-POLOSS-M-HZ-L', 'HTZ-BEANIE-HZ'], c),
    { ok: ['HTZ-POLOSS-M-HZ-L'], refused: ['HTZ-BEANIE-HZ'] });
  assert.deepEqual(K.splitOrderable(['X'], null), { ok: ['X'], refused: [] });
});

test('categoryCtrl has no hardcoded polo counts left', () => {
  const src = require('node:fs').readFileSync(require.resolve('../js/controllers/categoryCtrl.js'), 'utf8');
  assert.doesNotMatch(src, /ssQuantity = [0-9]/);
  assert.doesNotMatch(src, /lsQuantity = [0-9]/);
  const view = require('node:fs').readFileSync(require.resolve('../partials/productListView.html'), 'utf8');
  assert.doesNotMatch(view, /allocated [0-9]+ (short|bottoms)/);
  assert.doesNotMatch(view, /fulltimeUser|partimeUser|laxUser|coldUser/);
});

// ---- cartLinePolicy from /me/catalog (DB #77) ----
const cat = (mode, extra) => Object.assign({
  champion: false, onBehalf: false,
  products: [
    { sku: 'HTZ-POLOSS', kind: 'allocation', orderable: true, remaining: 3 },
    { sku: 'HTZ-BELT', kind: 'allocation', orderable: false, remaining: 0 },
    { sku: 'HTZ-VEST', kind: 'champion_only', orderable: true },
  ],
}, mode === undefined ? {} : { cartLinePolicy: mode }, extra || {});
const kit = ['HTZ-POLOSS-M', 'HTZ-BELT-L', 'DT-POLOSS-M', 'HTZ-VEST-M'];

test('linePolicy reads cartLinePolicy; missing or unknown reads as report', () => {
  assert.equal(K.linePolicy(cat('off')), 'off');
  assert.equal(K.linePolicy(cat('report')), 'report');
  assert.equal(K.linePolicy(cat('enforce')), 'enforce');
  assert.equal(K.linePolicy(cat()), 'report');
  assert.equal(K.linePolicy(cat('ENFORCE')), 'report');
  assert.equal(K.linePolicy(null), 'report');
});

test('report, off and no field: kit lines split exactly as before (splitOrderable)', () => {
  for (const mode of ['report', 'off', undefined]) {
    const s = K.splitKitLines(kit, cat(mode));
    const old = K.splitOrderable(kit, cat(mode));
    assert.deepEqual(s.send, old.ok, String(mode));
    assert.deepEqual(s.drop, old.refused, String(mode));
    assert.deepEqual(s.send, ['HTZ-POLOSS-M']);
  }
});

test('enforce: out-of-catalog lines go to the API (its refusal is shown); no units left is still dropped', () => {
  const s = K.splitKitLines(kit, cat('enforce'));
  assert.equal(s.mode, 'enforce');
  // DT- is the other brand (no entry); the vest is Champion-only and this is not a Champion.
  assert.deepEqual(s.send, ['HTZ-POLOSS-M', 'DT-POLOSS-M', 'HTZ-VEST-M']);
  assert.deepEqual(s.drop, ['HTZ-BELT-L']);
});

test("enforce: a Champion's own cart keeps the Champion-only item as an ordinary line", () => {
  const s = K.splitKitLines(['HTZ-VEST-M'], cat('enforce', { champion: true }));
  assert.deepEqual(s, { send: ['HTZ-VEST-M'], drop: [], mode: 'enforce' });
});

test('no catalog (API off or failed): everything is sent, whatever the mode', () => {
  assert.deepEqual(K.splitKitLines(kit, null), { send: kit, drop: [], mode: 'report' });
});
