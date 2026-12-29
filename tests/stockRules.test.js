// Run: node --test tests/*.test.js   (Node 18+, no dependencies)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../js/stockRules.js');

const L = 'HTZ-POLOSS-M-HZ-L';
const CIN = L + '-CIN';
const BAK = 'HTZ-POLOSS-M-UV-L';
const n = (qty) => S.read({ InteropID: 'x', QuantityAvailable: qty });
const failed = { state: 'failed', qty: null };
const links = S.chain(L, { [L]: CIN }, { [L]: BAK });

test('a count at or below zero is out, no count is untracked', () => {
  assert.equal(n(3).state, 'in');
  assert.equal(n(0).state, 'out');
  assert.equal(n(-4).state, 'out');
  assert.equal(n(null).state, 'untracked');
  assert.equal(S.read({}).state, 'untracked');
  assert.equal(S.read({ InventoryEnabled: false, QuantityAvailable: 0 }).state, 'untracked');
  assert.equal(S.read(null).state, 'missing');
});

test('chain order is sell first, offered, backup, and an older API without backup works', () => {
  assert.deepEqual(links.map((l) => l.id), [CIN, L, BAK]);
  assert.deepEqual(S.chain(L, { [L]: CIN }, undefined).map((l) => l.id), [CIN, L]);
  assert.deepEqual(S.chain(L, {}, {}).map((l) => l.id), [L]);
  // Lookups are upper case; the id itself keeps its case (28x34).
  const pant = 'HTZ-PERFPANT-M-UV-28x34';
  assert.deepEqual(S.chain(pant, {}, { [pant.toUpperCase()]: 'B' }).map((l) => l.id), [pant, 'B']);
  assert.deepEqual(S.chain(L, { [L]: L }, { [L]: L }).map((l) => l.id), [L]);
});

test('pick takes the first id that covers the whole quantity', () => {
  assert.equal(S.pick(links, 2, { [CIN]: n(2), [L]: n(9), [BAK]: n(9) }).id, CIN);
  assert.equal(S.pick(links, 3, { [CIN]: n(2), [L]: n(9), [BAK]: n(9) }).id, L);
  assert.equal(S.pick(links, 3, { [CIN]: n(2), [L]: n(0), [BAK]: n(9) }).id, BAK);
  // Never split across ids: 2 + 2 does not make 3.
  assert.deepEqual(S.pick(links, 3, { [CIN]: n(2), [L]: n(2), [BAK]: n(0) }), { status: 'out', id: null, max: 2 });
});

test('unknown stock is never used for a sell-first or backup id', () => {
  assert.equal(S.pick(links, 1, { [CIN]: n(null), [L]: n(1), [BAK]: n(1) }).id, L);
  assert.equal(S.pick(links, 1, { [CIN]: n(0), [L]: n(0), [BAK]: n(null) }).status, 'out');
  assert.equal(S.pick(links, 1, { [CIN]: failed, [L]: n(1), [BAK]: n(1) }).id, L);
});

test('an untracked offered id stays orderable', () => {
  assert.equal(S.pick(links, 50, { [CIN]: n(0), [L]: n(null), [BAK]: n(0) }).id, L);
  assert.deepEqual(S.sizeState(links, { [CIN]: n(0), [L]: n(null), [BAK]: n(0) }), { state: 'in', max: Infinity });
});

test('a failed lookup is failed, not out and not sold', () => {
  assert.equal(S.pick(links, 1, { [CIN]: n(0), [L]: failed, [BAK]: n(9) }).status, 'failed');
  assert.equal(S.pick(links, 1, { [CIN]: n(0), [L]: n(0), [BAK]: failed }).status, 'failed');
  assert.equal(S.pick(links, 1, {}).status, 'failed');
});

test('an offered id Four51 does not have uses a stocked backup, else is missing', () => {
  const gone = S.read(null);
  assert.equal(S.pick(links, 1, { [CIN]: n(0), [L]: gone, [BAK]: n(1) }).id, BAK);
  assert.equal(S.pick(links, 1, { [CIN]: n(0), [L]: gone, [BAK]: n(0) }).status, 'missing');
});

test('two lines cannot both be given the last unit', () => {
  const taken = {};
  const stock = { [CIN]: n(0), [L]: n(1), [BAK]: n(1) };
  assert.equal(S.pick(links, 1, stock, taken).id, L);
  assert.equal(S.pick(links, 1, stock, taken).id, BAK);
  assert.equal(S.pick(links, 1, stock, taken).status, 'out');
});

test('a size greys out only when every id answered and none has stock', () => {
  assert.deepEqual(S.sizeState(links, { [CIN]: n(0), [L]: n(-1), [BAK]: n(0) }), { state: 'out', max: 0 });
  assert.deepEqual(S.sizeState(links, { [CIN]: n(4), [L]: n(2), [BAK]: n(0) }), { state: 'in', max: 4 });
  assert.equal(S.sizeState(links, { [CIN]: n(0), [L]: n(0) }).state, 'unknown');
  assert.equal(S.sizeState(links, { [CIN]: n(0), [L]: failed, [BAK]: n(0) }).state, 'unknown');
  assert.equal(S.sizeState(links, {}).state, 'unknown');
  assert.equal(S.sizeState(links, { [CIN]: n(0), [L]: S.read(null), [BAK]: n(0) }).state, 'unknown');
  // Something answered with stock, something did not: orderable, with no ceiling claimed.
  assert.deepEqual(S.sizeState(links, { [CIN]: failed, [L]: n(2), [BAK]: n(0) }), { state: 'in', max: null });
});

const line = (id, qty, held) => ({ Product: { InteropID: id, Name: id }, Quantity: qty, OriginalQuantity: held });
const checked = (lines, stock) => S.check(S.demand({ LineItems: lines }), stock);

test('units already saved in this order count as available to it', () => {
  // Four51 shows 0 because this cart holds the last two.
  assert.equal(checked([line(L, 2, 2)], { [L]: n(0) }).short.length, 0);
  // Stock was corrected below what the cart holds: only one is really there.
  const c = checked([line(L, 2, 2)], { [L]: n(-1) });
  assert.equal(c.short.length, 1);
  assert.equal(c.short[0].have, 1);
  // A new line holds nothing yet.
  assert.equal(checked([line(L, 1)], { [L]: n(0) }).short[0].have, 0);
});

test('lines of the same product are added together', () => {
  const c = checked([line(L, 2, 2), line(L, 2)], { [L]: n(1) });
  assert.equal(c.short.length, 1);
  assert.equal(c.short[0].wanted, 4);
  assert.equal(c.short[0].have, 3);
});

test('order check: failed and unanswered block separately, untracked passes, gone is short', () => {
  const c = checked([line('A', 1), line('B', 1), line('C', 1), line('D', 1, 1)],
    { A: failed, C: n(null), D: S.read(null) });
  assert.deepEqual(c.failed.map((r) => r.id), ['A', 'B']);
  assert.deepEqual(c.short.map((r) => r.id), ['D']);
});

test('only new or raised lines count as increases', () => {
  const rows = S.demand({ LineItems: [line('A', 1, 1), line('B', 1, 2), line('C', 3, 2), line('D', 1)] });
  assert.deepEqual(S.increases(rows).map((r) => r.id), ['C', 'D']);
});

test('variant-level inventory is counted per variant', () => {
  const p = { InteropID: 'P', Name: 'P', IsVariantLevelInventory: true };
  const rows = S.demand({ LineItems: [
    { Product: p, Variant: { InteropID: 'v1' }, Quantity: 1 }, { Product: p, Variant: { InteropID: 'v2' }, Quantity: 1 }] });
  assert.deepEqual(rows.map((r) => r.key), ['P|V1', 'P|V2']);
});

test('messages name the item and size, and say nothing about restocks', () => {
  assert.equal(S.shortText("Men's Polo", 'L', 2, 0), "Men's Polo, size L is out of stock.");
  assert.equal(S.shortText("Men's Polo", 'L', 3, 2), "Men's Polo, size L: only 2 in stock, you chose 3.");
  assert.equal(S.shortText('Hat', null, 1, 0), 'Hat is out of stock.');
  assert.doesNotMatch(S.ADVICE + S.CART_ADVICE, /later|back/i);
});
