/**
 * Which required items are out of stock, asked at the moment it matters (decision 100).
 *
 * js/shortageRules.js holds the rule. This remembers the size a person said they need, asks
 * Four51 what is left, and turns the API's "you still need these" into what is out of stock
 * and what is not.
 */
four51.app.factory('Shortage', ['$q', '$timeout', '$filter', 'Allocation', 'Stock', 'StockRules', 'ShortageRules',
  function($q, $timeout, $filter, Allocation, Stock, StockRules, ShortageRules) {

    /** Past this the answer is "not known", and the items stay required. */
    var LIMIT_MS = 20000;
    var KEY = 'hz.needSize.';
    var told = {}; // order id -> { poolId: { quantity, size } } the person has been shown

    /**
     * The size someone needs, per pool. For this tab only, like the cart's beneficiary: it is
     * checked against live stock every time it is used, so a lost one costs a second choice.
     */
    function needs(employeeId) {
      try { return JSON.parse(window.sessionStorage.getItem(KEY + employeeId)) || {}; } catch (e) { return {}; }
    }
    function setNeed(employeeId, poolId, key) {
      var all = needs(employeeId);
      if (key) all[poolId] = key; else delete all[poolId];
      try { window.sessionStorage.setItem(KEY + employeeId, JSON.stringify(all)); } catch (e) { /* private browsing */ }
    }

    function sizesOf(product) { return angular.isArray(product.sizes) ? product.sizes : []; }

    /** Chains for a view's products, reading its own sell-first and backup pairs. */
    function chainerFor(view) {
      var first = {};
      var backup = {};
      angular.forEach(view.pools || [], function(pool) {
        angular.forEach(ShortageRules.productsOf(pool), function(p) {
          angular.forEach(p.sellFirst || {}, function(id, k) { first[StockRules.key(k)] = id; });
          angular.forEach(p.backup || {}, function(id, k) { backup[StockRules.key(k)] = id; });
        });
      });
      return function(productId, size) {
        return StockRules.chain(size ? productId + '-' + size : productId, first, backup);
      };
    }

    function needIn(pool, employeeId) {
      var key = needs(employeeId)[pool.poolId];
      if (!key) return null;
      return ShortageRules.sizeChoices(pool, sizesOf).filter(function(c) { return c.key === key; })[0] || null;
    }

    /** One pool: `{ poolId, name, left, quantity, size, unknown }`, `quantity` of `left` being out. */
    function check(view, owed, chainOf) {
      var pool = (view.pools || []).filter(function(p) { return p.poolId === owed.poolId; })[0];
      var row = { poolId: owed.poolId, name: $filter('hzPool')(owed.poolName), left: owed.outstanding,
                  quantity: 0, size: null, unknown: false };
      if (!pool) return $q.when(row);
      var need = needIn(pool, view.employeeId);
      var bySize = need && ShortageRules.chainsFor(pool, need, sizesOf, chainOf);
      var all = ShortageRules.chainsFor(pool, null, sizesOf, chainOf);

      function settle(stock, poolKnown) {
        var inPool = poolKnown ? ShortageRules.supply(all, stock) : null;
        var inSize = need ? ShortageRules.supply(bySize, stock) : undefined;
        var s = ShortageRules.shortage(row.left, inPool, inSize);
        row.quantity = s.short;
        row.size = s.bySize ? need.label : null;
        row.unknown = need ? inSize === null : inPool === null;
        return row;
      }

      return (need ? Stock.ask(ShortageRules.idsOf(bySize)) : $q.when(null)).then(function(stock) {
        // The size alone accounts for all of it: no need to ask about the rest of the pool.
        if (stock && settle(stock, false).quantity === row.left) return row;
        // The listing answers most pools in a few calls. One by one only when what it shows
        // could still mean the pool is out.
        // Either way, only answers from this check count: an older "out" is not proof.
        var since = Date.now() - Stock.FRESH_MS;
        return Stock.refresh().then(function(listed) {
          var seen = 0;
          angular.forEach(ShortageRules.idsOf(all), function(id) {
            var s = listed[StockRules.key(id)];
            if (s && s.state === 'in' && s.at >= since) seen += s.qty;
          });
          if (seen >= row.left) { settle(listed, false); if (!need) row.unknown = false; return row; }
          return Stock.ask(ShortageRules.idsOf(all), Date.now() - since).then(function(s) { return settle(s, true); });
        });
      });
    }

    /**
     * What is out among `outstanding` (`[{ poolId, poolName, outstanding }]`), for this view.
     * Resolves `{ onBehalf, rows }`, or null when the API does not take part (an older one, or
     * a program without the rule) or the answer took too long. Never rejects.
     */
    function work(view, outstanding) {
      if (!view || view.outOfStockAllowed !== true || !outstanding.length) return $q.when(null);
      var chainOf = chainerFor(view);
      var d = $q.defer();
      var timer = $timeout(function() { d.resolve(null); }, LIMIT_MS);
      $q.all(outstanding.map(function(o) { return check(view, o, chainOf); })).then(function(rows) {
        d.resolve({ onBehalf: !!view.onBehalf, rows: rows });
      }, function() { d.resolve(null); })['finally'](function() { $timeout.cancel(timer); });
      return d.promise;
    }

    function outOf(result) { return ((result && result.rows) || []).filter(function(r) { return r.quantity > 0; }); }

    /** What the API is sent: `outOfStock` on /checkout and /checkout/check. */
    function claims(rows) {
      return rows.map(function(r) { return { poolId: r.poolId, quantity: r.quantity, size: r.size }; });
    }

    function noteTold(orderId, rows) {
      told[orderId] = {};
      rows.forEach(function(r) { told[orderId][r.poolId] = { quantity: r.quantity, size: r.size }; });
    }
    function wasTold(orderId, rows) {
      var before = told[orderId] || {};
      return rows.every(function(r) {
        var b = before[r.poolId];
        return b && b.quantity >= r.quantity && b.size === r.size;
      });
    }

    /**
     * For the checkout and cart pages: what this order goes without. `[]` when nothing.
     * `who` is the employee a Champion is ordering for, or null.
     */
    function forOrder(orderId, who) {
      return Allocation.entitlement(who).then(function(view) {
        if (!view) return { onBehalf: false, rows: [] };
        var owed = (view.pools || []).filter(function(p) {
          return p.required === true && p.orderable && p.winter !== true && p.remaining > 0;
        }).map(function(p) { return { poolId: p.poolId, poolName: p.name, outstanding: p.remaining }; });
        return work(view, owed).then(function(result) {
          var rows = outOf(result);
          noteTold(orderId, rows);
          return { onBehalf: !!view.onBehalf, rows: rows };
        });
      });
    }

    function pickerLink(who) { return 'allocation' + (who ? '?for=' + encodeURIComponent(who) : ''); }

    /**
     * The API refused the order as incomplete. Resolves the claims to ask again with, or
     * rejects the refusal to show, `{ Message, link }`; null in place of either keeps the
     * API's own refusal, which is what an older API or a failed lookup gets.
     */
    function answer(orderId, who, outstanding) {
      return Allocation.entitlement(who).then(function(view) {
        return work(view, outstanding || []);
      }, function() { return null; }).then(function(result) {
        if (!result) return $q.reject(null);
        var out = outOf(result);
        var still = result.rows.filter(function(r) { return r.left > r.quantity; });
        if (still.length) {
          var text = 'You still need to add ' + ShortageRules.joined(still.map(function(r) {
            return ShortageRules.line({ quantity: r.left - r.quantity, name: r.name });
          })) + ' before you can place this order.';
          text += still.some(function(r) { return r.unknown; })
            ? ' ' + StockRules.TRY_AGAIN
            : ' If the size you need is out of stock, choose it under \u201cSize out of stock?\u201d on Choose your uniform.';
          return $q.reject({ Message: text, link: pickerLink(who) });
        }
        if (!wasTold(orderId, out)) {
          noteTold(orderId, out);
          return $q.reject({
            Message: 'Out of stock: ' + ShortageRules.joined(out.map(ShortageRules.line)) + '. ' +
              ShortageRules.advice(result.onBehalf) + ' Submit again to place this order without it.',
            outOfStock: true
          });
        }
        return claims(out);
      });
    }

    return {
      needs: needs,
      setNeed: setNeed,
      forOrder: forOrder,
      answer: answer
    };
  }]);

/**
 * What this order goes without, on the cart and at checkout. Draws nothing when nothing is
 * out of stock, and nothing when it could not be worked out: the order is then checked at
 * Submit as before.
 */
four51.app.directive('hzoutofstock', ['Allocation', 'Shortage', 'ShortageRules', function(Allocation, Shortage, ShortageRules) {
  return {
    restrict: 'E',
    scope: { order: '=' },
    template:
      '<div class="hz-oos" role="status" ng-if="oos.rows.length">' +
        '<p class="hz-oos-h">Out of stock</p>' +
        '<ul class="hz-oos-list"><li ng-repeat="t in oos.rows">{{t}}</li></ul>' +
        '<p class="hz-oos-p">{{oos.advice}}</p>' +
      '</div>',
    link: function(scope) {
      scope.oos = { rows: [], advice: '' };
      var asked = 0;
      // Units per product: an edited quantity changes what is still to take.
      scope.$watch(function() {
        var o = scope.order;
        if (!o || !o.ID || !Allocation.isEnabled()) return '';
        return o.ID + ':' + (o.LineItems || []).map(function(li) {
          return ((li.Product || {}).InteropID || '') + 'x' + (li.OriginalQuantity || li.Quantity);
        }).join(',');
      }, function(key) {
        var mine = ++asked;
        scope.oos.rows = [];
        if (!key) return;
        var id = scope.order.ID;
        Allocation.beneficiaryOf(id).then(function(who) { return Shortage.forOrder(id, who); }).then(function(r) {
          if (mine !== asked) return;
          scope.oos.rows = r.rows.map(ShortageRules.line);
          scope.oos.advice = ShortageRules.advice(r.onBehalf);
        }, function() { /* asked again at Submit */ });
      });
    }
  };
}]);
