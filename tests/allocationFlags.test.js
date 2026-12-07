// Run: node --test tests/*.test.js   (Node 18+, no dependencies)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../js/allocationFlags.js');

const pool = (name, granted, extra) => Object.assign({ name, granted, remaining: granted }, extra || {});

test('brand from /me/profile replaces the 01/02/03 groups', () => {
  assert.deepEqual(F.brandFlags('Hertz'), { hertzUser: true, dollarUser: false, thriftyUser: false });
  assert.deepEqual(F.brandFlags('Dollar/Thrifty'), { hertzUser: false, dollarUser: true, thriftyUser: false });
  assert.deepEqual(F.brandFlags('Thrifty'), { hertzUser: false, dollarUser: false, thriftyUser: true });
  assert.deepEqual(F.brandFlags(null), { hertzUser: false, dollarUser: false, thriftyUser: false });
});

test('employment type replaces 1_Full-Time / 2_Part-Time', () => {
  assert.deepEqual(F.employmentFlags('FT'), { fulltimeUser: true, partimeUser: false });
  assert.deepEqual(F.employmentFlags('PT'), { fulltimeUser: false, partimeUser: true });
  assert.deepEqual(F.employmentFlags('Full Time'), { fulltimeUser: true, partimeUser: false });
  assert.deepEqual(F.employmentFlags(undefined), { fulltimeUser: false, partimeUser: false });
});

test('LAX comes from the kit (group label), not a group name', () => {
  const ent = { groupLabel: 'Customer Service 1, Full Time LAX', pools: [pool('Polos', 6), pool('Bottoms', 3)] };
  assert.equal(F.poolFlags(ent).laxUser, true);
  assert.equal(F.poolFlags({ groupLabel: 'Full Time Cold Weather', pools: [] }).laxUser, false);
  // "LAX" must be a word, not part of one.
  assert.equal(F.poolFlags({ groupName: 'Relaxed fit', pools: [] }).laxUser, false);
});

test('cold = a winter pool is present, open or seasonally closed', () => {
  assert.equal(F.poolFlags({ pools: [pool('Seasonal Outerwear', 1, { winter: true })] }).coldUser, true);
  assert.equal(F.poolFlags({ pools: [], seasonalClosed: [{ poolName: 'Seasonal Outerwear' }] }).coldUser, true);
  const warm = F.poolFlags({ pools: [pool('Polos', 5), pool('Bottoms', 3)] });
  assert.equal(warm.coldUser, false);
  assert.equal(warm.warmUser, true);
});

test('noBottoms = no Bottoms pool, or one that grants 0', () => {
  assert.equal(F.poolFlags({ pools: [pool('Polos', 5)] }).noBottomsUser, true);
  assert.equal(F.poolFlags({ pools: [pool('Bottoms', 0)] }).noBottomsUser, true);
  assert.equal(F.poolFlags({ pools: [pool('Bottoms', 3)] }).noBottomsUser, false);
  // Used up is not the same as never granted.
  assert.equal(F.poolFlags({ pools: [{ name: 'Bottoms', granted: 3, remaining: 0 }] }).noBottomsUser, false);
});

test('no entitlement: every pool flag is false', () => {
  assert.deepEqual(F.poolFlags(null), { laxUser: false, coldUser: false, warmUser: false, noBottomsUser: false });
});

test('one championUser from the session role; the three old names are aliases', () => {
  const c = F.roleFlags(['champion']);
  assert.equal(c.championUser, true);
  assert.equal(c.hertzChampionUser, true);
  assert.equal(c.dollarChampionUser, true);
  assert.equal(c.thriftyChampionUser, true);
  assert.equal(c.insightsUser, false);
  const n = F.roleFlags([]);
  assert.equal(n.championUser || n.hertzChampionUser || n.dollarChampionUser || n.thriftyChampionUser, false);
  assert.equal(F.roleFlags(['insights']).insightsUser, true);
  assert.equal(F.roleFlags(undefined).championUser, false);
});

test('computeFlags joins everything and survives failed calls', () => {
  const f = F.computeFlags({
    roles: ['champion'],
    profile: { brand: 'Dollar/Thrifty', employmentType: 'PT' },
    entitlement: { groupLabel: 'Part Time Cold Weather', pools: [pool('Polos', 3), pool('Bottoms', 2), pool('Seasonal Outerwear', 1, { winter: true })] }
  });
  assert.equal(f.dollarUser, true);
  assert.equal(f.partimeUser, true);
  assert.equal(f.coldUser, true);
  assert.equal(f.noBottomsUser, false);
  assert.equal(f.championUser, true);
  assert.equal(f.hertzUser, false);

  const none = F.computeFlags({ roles: null, profile: null, entitlement: null });
  F.FLAG_NAMES.forEach((k) => assert.equal(none[k], false, k));
});

test('applyFlags sets every flag to a boolean, clearing a stale true', () => {
  const scope = { hertzUser: true, championUser: true, unrelated: 1 };
  F.applyFlags(scope, F.computeFlags({ profile: { brand: 'Dollar/Thrifty' } }));
  assert.equal(scope.hertzUser, false);
  assert.equal(scope.dollarUser, true);
  assert.equal(scope.championUser, false);
  assert.equal(scope.unrelated, 1);
  F.FLAG_NAMES.forEach((k) => assert.equal(typeof scope[k], 'boolean', k));
});

test('route guards use roles', () => {
  assert.equal(F.routeAllowed('/insights/', ['insights']), true);
  assert.equal(F.routeAllowed('/insights/', ['champion']), false);
  assert.equal(F.routeAllowed('/addresses', ['champion']), true);
  assert.equal(F.routeAllowed('/address/:id', ['admin']), true);
  assert.equal(F.routeAllowed('/addresses', []), false);
  assert.equal(F.routeAllowed('/catalog', []), null);
});

test('Four51Ctrl and routing.js no longer read group names', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..');
  for (const f of ['js/controllers/Four51Ctrl.js', 'js/routing.js']) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    assert.doesNotMatch(src, /\.Groups\b/, f + ' reads user.Groups');
    assert.doesNotMatch(src, /['"](5_Hertz Uniform Champions|01_Hertz|1_Full-Time|8_LAX|9_No Bottoms|Insights)['"]/, f + ' names a group');
  }
});

test('in the browser it registers the AllocationFlags constant', () => {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const registered = {};
  const window = { four51: { app: { constant: (name, v) => { registered[name] = v; } } } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../js/allocationFlags.js'), 'utf8'), { window });
  assert.equal(typeof registered.AllocationFlags.computeFlags, 'function');
  assert.equal(window.HzAllocationFlags, registered.AllocationFlags);
});
