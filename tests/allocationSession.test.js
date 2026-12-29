/**
 * Two people, one tab: signing out does not reload the page, so our session must follow the
 * Four51 login. Runs the real allocationService with stand-ins for Angular and the network.
 * node --test tests/
 */
var test = require('node:test');
var assert = require('node:assert');
var fs = require('node:fs');
var path = require('node:path');
var flags = require('../js/allocationFlags.js');

function service() {
  var world = { auth: null, exchanges: [], calls: [], hold: null };
  var made;
  var app = { factory: function(name, deps) { made = { deps: deps.slice(0, -1), fn: deps[deps.length - 1] }; } };
  function defer() { var d = {}; d.promise = new Promise(function(a, b) { d.resolve = a; d.reject = b; }); return d; }
  function Xhr() {}
  Xhr.prototype.open = function(m, u) { this.u = u; };
  Xhr.prototype.setRequestHeader = function(k, v) { if (k === 'Authorization') this.bearer = v; };
  Xhr.prototype.send = function(body) {
    var self = this;
    function answer() {
      self.status = 200;
      if (/auth\/session$/.test(self.u)) {
        var who = JSON.parse(body).four51Token;
        world.exchanges.push(who);
        self.responseText = JSON.stringify({ token: 'ours-' + who, employeeId: who, roles: who === 'ana' ? ['champion'] : [] });
      } else {
        world.calls.push(self.bearer);
        self.responseText = '{}';
      }
      self.onload();
    }
    if (world.hold) world.hold.push(answer); else setImmediate(answer);
  };
  var root = { $on: function() {}, $evalAsync: function(fn) { if (fn) fn(); } };
  var known = {
    $q: { defer: defer, when: function(v) { return Promise.resolve(v); }, reject: function(e) { return Promise.reject(e); } },
    $rootScope: root, $timeout: setTimeout, AllocationFlags: flags,
    AllocationConfig: { enabled: true, baseUrl: 'http://api.invalid', tokenRefreshSeconds: 780, localAuthShim: false },
    Security: { auth: function() { return world.auth; }, isAuthenticated: function() { return !!world.auth; } }
  };
  var src = fs.readFileSync(path.join(__dirname, '../js/services/allocationService.js'), 'utf8');
  new Function('four51', 'XMLHttpRequest', 'window', 'document', src)({ app: app }, Xhr, { sessionStorage: {} }, { addEventListener: function() {} });
  world.root = root;
  world.api = made.fn.apply(null, made.deps.map(function(d) { return known[d] || {}; }));
  return world;
}

test('the next person in the same tab is never answered as the last one', async function() {
  var w = service();
  w.auth = 'ana';
  await w.api.eligibility();
  await w.api.eligibility();
  assert.deepStrictEqual(w.exchanges, ['ana']);
  assert.strictEqual(w.api.hasRole('champion'), true);
  assert.strictEqual(w.root.championUser, true);

  w.auth = 'ben';
  assert.strictEqual(w.api.hasRole('champion'), false);
  assert.strictEqual(w.root.championUser, false);
  await w.api.eligibility();
  assert.deepStrictEqual(w.calls, ['Bearer ours-ana', 'Bearer ours-ana', 'Bearer ours-ben']);
  assert.strictEqual(w.api.identity().employeeId, 'ben');
});

test('an answer for the last person that comes late is thrown away', async function() {
  var w = service();
  w.auth = 'ana';
  w.hold = [];
  var late = w.api.whoAmI();
  await new Promise(setImmediate);
  var ana = w.hold;
  w.hold = null;
  w.auth = 'ben';
  await w.api.whoAmI();
  ana.forEach(function(go) { go(); });
  await assert.rejects(late);
  assert.strictEqual(w.api.identity().employeeId, 'ben');
  await w.api.eligibility();
  assert.deepStrictEqual(w.calls, ['Bearer ours-ben']);
});
