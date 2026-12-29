// Run: node --test tests/*.test.js   (Node 18+, no dependencies)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../js/stockRules.js');
const R = require('../js/shortageRules.js');

const sizesOf = (p) => p.sizes;
const chainOf = (id, size) => S.chain(size ? id + '-' + size : id, {}, { 'SS-M-HZ-L': 'BAK-M-UV-L', 'LS-M-HZ-L': 'BAK-M-UV-L' });
const pool = (...products) => ({ categories: [{ products }] });
const SS = { productId: 'SS-M-HZ', sizes: ['M', 'L'] };
const LS = { productId: 'LS-M-HZ', sizes: ['M', 'L'] };
const W = { productId: 'SS-W-HZ', sizes: ['M', 'L'] };
const SHELL = { productId: 'SSHELL-US-HZ', sizes: ['L', '6XL'] };
const MAT = { productId: 'HTZ-MATTOP-HZ', sizes: ['L'] };
const stock = (o) => Object.fromEntries(Object.entries(o).map(([k, q]) =>
  [k, q === 'failed' ? { state: 'failed' } : S.read(q === 'missing' ? null : { QuantityAvailable: q })]));
const L = { fit: 'M', size: 'L' };

test('sizes to choose from: named by cut only when there is more than one', () => {
  assert.deepEqual(R.sizeChoices(pool(SS, LS), sizesOf).map((c) => c.label), ['M', 'L']);
  assert.deepEqual(R.sizeChoices(pool(MAT, W, SS, SHELL), sizesOf).map((c) => c.label),
    ["Men's M", "Men's L", "Women's M", "Women's L", '6XL', 'Maternity L']);
});

test('a needed size looks at the same cut and the cut for everyone, never maternity or the other', () => {
  const rows = R.chainsFor(pool(SS, LS, W, SHELL, MAT), L, sizesOf, chainOf);
  assert.deepEqual(rows.map((r) => r.productId), ['SS-M-HZ', 'LS-M-HZ', 'SSHELL-US-HZ']);
});

test('backups count, and one shared by two styles counts once', () => {
  const rows = R.chainsFor(pool(SS, LS), L, sizesOf, chainOf);
  const at = stock({ 'SS-M-HZ-L': 0, 'LS-M-HZ-L': 1, 'BAK-M-UV-L': 3 });
  assert.equal(R.supply(rows, at), 4);
  assert.equal(R.supply(rows, stock({ 'SS-M-HZ-L': 0, 'LS-M-HZ-L': -2, 'BAK-M-UV-L': 0 })), 0);
});

test('one add takes what the best id of each style has, never more than there is', () => {
  const rows = R.chainsFor(pool(SS, LS), L, sizesOf, chainOf);
  assert.equal(R.addable(rows, stock({ 'SS-M-HZ-L': 0, 'LS-M-HZ-L': 0, 'BAK-M-UV-L': 2 })), 2);
  assert.equal(R.addable(rows, stock({ 'SS-M-HZ-L': 2, 'LS-M-HZ-L': 0, 'BAK-M-UV-L': 1 })), 3);
});

test('an answer that is missing, failed, uncounted or not in Four51 never makes anything short', () => {
  const rows = R.chainsFor(pool(SS), L, sizesOf, chainOf);
  for (const at of [{}, { 'SS-M-HZ-L': 0 }, { 'SS-M-HZ-L': 0, 'BAK-M-UV-L': 'failed' },
    { 'SS-M-HZ-L': 'failed', 'BAK-M-UV-L': 0 }, { 'SS-M-HZ-L': null, 'BAK-M-UV-L': 0 },
    { 'SS-M-HZ-L': 'missing', 'BAK-M-UV-L': 0 }]) {
    const have = R.supply(rows, stock(at));
    assert.ok(have === null || have === Infinity, JSON.stringify(at));
    assert.deepEqual(R.shortage(5, have, have), { short: 0, bySize: false });
  }
  assert.equal(R.supply([], {}), null, 'a pool with nothing in it says nothing');
});

test('only what cannot be had is short', () => {
  assert.deepEqual(R.shortage(5, 0), { short: 5, bySize: false });
  assert.deepEqual(R.shortage(5, 40), { short: 0, bySize: false });
  assert.deepEqual(R.shortage(5, 3), { short: 2, bySize: false });
  assert.deepEqual(R.shortage(5, 40, 0), { short: 5, bySize: true });
  assert.deepEqual(R.shortage(5, 40, 3), { short: 2, bySize: true });
  assert.deepEqual(R.shortage(5, 0, 0), { short: 5, bySize: false }, 'the whole pool is the plainer reason');
  assert.deepEqual(R.shortage(5, null, 0), { short: 5, bySize: true });
});

test('the words say what, order the rest, come back, and never when', () => {
  assert.equal(R.line({ quantity: 2, name: 'Tops', size: "Men's L" }), "2 Tops (size Men's L)");
  assert.match(R.advice(false), /stays on your allocation, so come back/);
  assert.match(R.advice(true), /employee\u2019s allocation/);
  for (const t of [R.advice(false), R.advice(true)]) assert.doesNotMatch(t, /restock|expected|soon|week|\d/i);
});
