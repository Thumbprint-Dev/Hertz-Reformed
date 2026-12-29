'use strict';
var test = require('node:test');
var assert = require('node:assert');
var fs = require('node:fs');
var path = require('node:path');
var R = require('../js/storeRules.js');
var SETTINGS = require('../js/allocationConfig.js').SETTINGS;

var DAY = '2027-01-19';
var before = Date.parse('2027-01-18T23:59:59-05:00');
var after = Date.parse('2027-01-19T00:00:00-05:00');

test('no answer: closed before closedUntil in New York, open from it on', function() {
  assert.deepEqual(R.withoutAnswer(null, DAY, before), { open: false, message: null, unsure: true });
  assert.deepEqual(R.withoutAnswer(null, DAY, after), { open: true, message: null, unsure: false });
});

test('no answer and no date, or something that is not a date: open, as always', function() {
  ['', undefined, null, 'soon', '19/01/2027', '2027-13-45'].forEach(function(d) {
    assert.equal(R.withoutAnswer(null, d, before).open, true, String(d));
  });
});

test('no answer after a real one: "closed" stays closed; "open" follows the date', function() {
  var closed = { open: false, message: 'Back soon.' };
  assert.deepEqual(R.withoutAnswer(closed, '', after), { open: false, message: 'Back soon.', unsure: true });
  assert.equal(R.withoutAnswer({ open: true, message: null }, DAY, before).open, false);
  assert.equal(R.withoutAnswer({ open: true, message: null }, '', before).open, true);
});

test('only { open: true } and { open: false } are answers', function() {
  assert.deepEqual(R.read({ open: true }), { open: true, message: null });
  assert.deepEqual(R.read({ open: false, message: 'm' }), { open: false, message: 'm' });
  assert.deepEqual(R.read({ open: false, message: 7 }), { open: false, message: null });
  [null, undefined, 'open', {}, { open: 'true' }, { token: 't' }].forEach(function(a) { assert.equal(R.read(a), null); });
});

test('a live store waits less for an answer than a closed one', function() {
  assert.ok(R.waitMs('', after) < R.waitMs(DAY, before));
});

test('the shipped settings: closedUntil is empty or a real date, and the message has no date', function() {
  assert.ok(SETTINGS.closedUntil === '' || R.startOf(SETTINGS.closedUntil) !== null, SETTINGS.closedUntil);
  assert.ok(SETTINGS.closedMessage && !/\d/.test(SETTINGS.closedMessage));
});

test('this repo is public: nothing in it lists testers', function() {
  assert.deepEqual(Object.keys(SETTINGS).filter(function(k) { return /tester|allow/i.test(k); }), []);
  var html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  assert.match(html, /ng-if="Four51User\.isAuthenticated\(\) && StoreStatus\.isOpen\(\)" id="content"/);
});
