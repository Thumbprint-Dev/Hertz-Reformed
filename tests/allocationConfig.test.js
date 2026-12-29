// Run: node --test tests/*.test.js   (Node 18+, no dependencies)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const C = require('../js/allocationConfig.js');

const TEST_API = 'https://allocation-api-lcenhqeh3q-uc.a.run.app';
const PROD_API = 'https://prod.example.invalid';
const on = Object.assign({}, C.SETTINGS, { sandboxOnProduction: true, productionBaseUrl: PROD_API });
const off = Object.assign({}, on, { sandboxOnProduction: false });

test('on: hertzsandbox calls production with the no-password sign-in off', () => {
  for (const name of ['hertzsandbox', 'HertzSandbox']) {
    const c = C.pick(on, name);
    assert.equal(c.baseUrl, PROD_API);
    assert.equal(c.localAuthShim, false);
    assert.equal(c.enabled, true);
  }
});

test('on: a pinned shim login is switched off too', () => {
  assert.equal(C.pick(Object.assign({}, on, { localAuthShim: 'web-htz' }), 'hertzsandbox').localAuthShim, false);
});

test('off: hertzsandbox is back on the test API, and only that setting changed', () => {
  const c = C.pick(off, 'hertzsandbox');
  assert.equal(c.baseUrl, TEST_API);
  assert.equal(c.localAuthShim, true);
});

test('every other store is the same whether the setting is on or off', () => {
  for (const name of ['hertz', 'hertzuniforms', 'hertzsandbox2', 'hertzcanada', '', undefined]) {
    const a = C.pick(on, name);
    const b = C.pick(off, name);
    assert.equal(a.baseUrl, TEST_API);
    assert.equal(a.baseUrl, b.baseUrl);
    assert.equal(a.localAuthShim, b.localAuthShim);
    assert.equal(a.tokenRefreshSeconds, b.tokenRefreshSeconds);
  }
});

test('the setting is only true with a real production address filled in', () => {
  if (C.SETTINGS.sandboxOnProduction) assert.match(C.SETTINGS.productionBaseUrl, /^https:\/\/[a-z0-9.-]+\.run\.app$/);
  else assert.equal(C.SETTINGS.sandboxOnProduction, false);
  assert.doesNotMatch(C.SETTINGS.productionBaseUrl, /\/$/);
});

test('in the browser, the page gets the settings for the store in its address', () => {
  // As index.html loads it: after 451.js has defined four51.apiName().
  const src = fs.readFileSync(path.join(__dirname, '../js/allocationConfig.js'), 'utf8')
    .replace('sandboxOnProduction: false', 'sandboxOnProduction: true');
  for (const [store, base, shim] of [['hertzsandbox', C.SETTINGS.productionBaseUrl, false], ['hertz', TEST_API, true]]) {
    const got = {};
    const window = { four51: { apiName: () => store, app: { constant: (n, v) => { got[n] = v; } } } };
    vm.runInNewContext(src, { window });
    assert.equal(got.AllocationConfig.baseUrl, base);
    assert.equal(got.AllocationConfig.localAuthShim, shim);
  }
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  assert.ok(html.indexOf('js/451.js') < html.indexOf('js/allocationConfig.js'));
});
