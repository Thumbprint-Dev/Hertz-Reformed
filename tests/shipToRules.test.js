// Run: node --test tests/*.test.js   (Node 18+, no dependencies)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../js/shipToRules.js');

test('only a Champion may choose, by any champion flag or the session role', () => {
  assert.equal(S.canChoose({ championUser: true }, []), true);
  assert.equal(S.canChoose({ hertzChampionUser: true }, []), true);
  assert.equal(S.canChoose({ dollarChampionUser: true }, null), true);
  assert.equal(S.canChoose({ thriftyChampionUser: true }), true);
  assert.equal(S.canChoose({}, ['champion']), true);
});

test('everyone else, CS2 included, cannot choose', () => {
  assert.equal(S.canChoose({}, []), false);
  assert.equal(S.canChoose({ hertzUser: true, fulltimeUser: true }, ['admin']), false);
  assert.equal(S.canChoose(null, undefined), false);
  // A truthy non-boolean is not a flag.
  assert.equal(S.canChoose({ championUser: 'yes' }, []), false);
});

test('mismatch: the order shows another store, for someone who cannot choose', () => {
  const rule = { mode: 'dept_locked', address: { name: 'USNYLGA12' } };
  assert.equal(S.mismatch(rule, { ID: 'a1', AddressName: 'USCALAX01' }, false), true);
  assert.equal(S.mismatch(rule, { ID: 'a1', AddressName: 'USNYLGA12' }, false), false);
  // A Champion picking another store is the point of the picker.
  assert.equal(S.mismatch(rule, { ID: 'a1', AddressName: 'USCALAX01' }, true), false);
  // CS2 (pick_from_list before migration 0056) is held to one address too.
  assert.equal(S.mismatch({ mode: 'pick_from_list', address: { name: 'USNYLGA12' } }, { ID: 'a1', AddressName: 'X' }, false), true);
  assert.equal(S.mismatch(null, { ID: 'a1', AddressName: 'X' }, false), false);
});

test('missing fixed address: only for someone who cannot choose', () => {
  assert.equal(S.missingFixedAddress(null, false), true);
  assert.equal(S.missingFixedAddress({ ID: 'a1' }, false), false);
  assert.equal(S.missingFixedAddress(null, true), false);
});

test('checkout template gates every picker control on canChooseShipTo()', () => {
  const html = require('node:fs').readFileSync(require.resolve('../partials/controls/orderShipping.html'), 'utf8');
  assert.match(html, /ng-show="canChooseShipTo\(\) && \(!orderShipAddress\.ID \|\| changeAddress \|\| showResult\)"/);
  assert.match(html, /ng-show="canChooseShipTo\(\) && user\.Permissions\.contains\('ShipToMultipleAddresses'\)/);
  // The Change button is hidden when locked, and locked = cannot choose.
  assert.match(html, /!readonlyshipping && !isShipLocked\(\)/);
  const js = require('node:fs').readFileSync(require.resolve('../js/directives/ordershipping.js'), 'utf8');
  assert.match(js, /isShipLocked = function\(\) \{\s*return !\$scope\.canChooseShipTo\(\);/);
  // No typed-address form came back (F2).
  assert.doesNotMatch(html, /<addressinput/);
});
