/**
 * Four51 stock lookups for the no-backorder rules (js/stockRules.js decides, this asks).
 *
 * Two ways to ask, because a kit is up to a few hundred sized products:
 *
 *   - `load(ids)` for the picker: reads the category listing, 100 products a call (the same
 *     `Products?CategoryInteropID=` call the order page uses), then asks one by one only for
 *     what the listing did not hold. Never more than LANES requests at once.
 *   - `ask(ids)` for a decision (add to cart, checkout): one request per product, with an
 *     answer no older than FRESH_MS.
 *
 * `$http`, not `Product.get`: that one has no error branch, so a product Four51 does not
 * have would never answer at all.
 */
four51.app.factory('Stock', ['$http', '$q', '$timeout', '$451', 'Allocation', 'Category', 'StockRules', 'hzSkuParts',
  function($http, $q, $timeout, $451, Allocation, Category, StockRules, hzSkuParts) {

    var LANES = 4;
    var TIMEOUT_MS = 8000;
    /** A decision may reuse an answer this old: the add check and the save it leads to. */
    var FRESH_MS = 5000;
    var PAGE = 100;

    var known = {};     // key -> { state, qty, at }
    var inFlight = {};  // key -> promise, once its request has gone out
    var untracked = {}; // key -> true, already logged
    var waiting = [];
    var running = 0;

    /** Run `fn` when a lane is free. `first` jumps the queue: someone is waiting on it. */
    function lane(fn, first) {
      var d = $q.defer();
      var job = function() {
        running++;
        fn().then(d.resolve, d.reject)['finally'](function() {
          running--;
          if (waiting.length) waiting.shift()();
        });
      };
      if (running < LANES) job();
      else if (first) waiting.unshift(job);
      else waiting.push(job);
      return d.promise;
    }

    function get(path, params) {
      return $http.get($451.api(path), { params: params, timeout: TIMEOUT_MS });
    }

    function record(k, stock) {
      known[k] = { state: stock.state, qty: stock.qty, at: Date.now() };
      return known[k];
    }

    function noteUntracked(keys) {
      var fresh = keys.filter(function(k) {
        return known[k] && known[k].state === 'untracked' && !untracked[k];
      });
      if (!fresh.length) return;
      fresh.forEach(function(k) { untracked[k] = true; });
      console.log('[stock] ' + fresh.length + ' product(s) with no stock count in Four51, left orderable: ' + fresh.join(', '));
    }

    /** One product, or one variant of it (`target` is `{ key, id, variant }`). Never rejects. */
    function one(target, first) {
      var k = target.key;
      if (inFlight[k]) return inFlight[k];
      return lane(function() {
        // Asked by someone else while this one queued.
        if (inFlight[k]) return inFlight[k];
        inFlight[k] = fetch(target)['finally'](function() { delete inFlight[k]; });
        return inFlight[k];
      }, first);
    }

    function fetch(target) {
      var k = target.key;
      return (target.variant
        ? get('variant', { ProductInteropID: target.id, VariantInteropID: target.variant })
        : get('Products/' + encodeURIComponent(target.id))
      ).then(function(res) {
        var item = res && res.data;
        // An empty or unrecognisable answer says nothing about stock.
        if (!item || !item.InteropID) return record(k, { state: 'failed', qty: null });
        return record(k, StockRules.read(item));
      }, function(res) {
        return record(k, res && res.status === 404 ? StockRules.read(null) : { state: 'failed', qty: null });
      });
    }

    function targetOf(id) { return { key: StockRules.key(id), id: id, variant: null }; }

    function askTargets(targets, maxAge) {
      var now = Date.now();
      return $q.all(targets.map(function(t) {
        var have = known[t.key];
        if (have && have.state !== 'failed' && now - have.at <= maxAge) return have;
        return one(t, true);
      })).then(function() {
        noteUntracked(targets.map(function(t) { return t.key; }));
        return known;
      });
    }

    /** Current stock for these product ids, as the map StockRules reads. Never rejects. */
    function ask(ids, maxAge) {
      return askTargets(ids.map(targetOf), maxAge === undefined ? FRESH_MS : maxAge);
    }

    /**
     * The category to list. Hertz's sized products are assigned to "Allocation Items"
     * (HANDOFF.md, 23 Sep 2026); found by name, because its id is Four51's to choose.
     */
    function allocationCategories(tree) {
      var out = [];
      (function walk(list) {
        angular.forEach(list || [], function(c) {
          if (c && c.InteropID && /allocation/i.test(c.Name + ' ' + c.InteropID)) out.push(c.InteropID);
          if (c) walk(c.SubCategories);
        });
      })(tree);
      return out;
    }

    var tree = null;
    function categories() {
      if (!tree) {
        var d = $q.defer();
        Category.tree(function(t) { d.resolve(t); });
        // Category.tree has no error branch. Without this a failed call would leave the
        // product by product lookups waiting for good.
        $timeout(function() { d.resolve(null); }, TIMEOUT_MS);
        tree = d.promise;
      }
      return tree.then(allocationCategories);
    }

    /** List one category, page by page, keeping only products that came with a count. */
    function list(categoryId, onUpdate) {
      function page(n) {
        return lane(function() {
          return get('Products', { CategoryInteropID: categoryId, SearchTerms: '', Page: n, PageSize: PAGE });
        }).then(function(res) {
          var data = (res && res.data) || {};
          angular.forEach(data.List || [], function(p) {
            // No count in a listing may only mean the listing leaves it out: asked singly.
            if (p && p.InteropID && typeof p.QuantityAvailable === 'number') {
              record(StockRules.key(p.InteropID), StockRules.read(p));
            }
          });
          onUpdate();
          return data.Count || 0;
        });
      }
      return page(1).then(function(count) {
        var rest = [];
        for (var n = 2; n <= Math.ceil(count / PAGE); n++) rest.push(page(n));
        return $q.all(rest);
      });
    }

    var listed = null;
    var listedAt = 0;
    var LIST_MS = 60 * 1000;

    /** The listing, at most once a minute. A failure just leaves more to ask one by one. */
    function sweep(onUpdate) {
      if (!listed || Date.now() - listedAt > LIST_MS) {
        listedAt = Date.now();
        listed = categories().then(function(ids) {
          return $q.all(ids.map(function(id) { return list(id, onUpdate); }));
        })['catch'](function(err) {
          console.warn('[stock] category listing unavailable; asking product by product', err && err.status);
        });
      }
      return listed;
    }

    /**
     * Fill in stock for these ids in the background. `onUpdate(stock)` runs as answers
     * arrive. The page never waits on this.
     */
    function load(ids, onUpdate) {
      function tell() { onUpdate(known); }
      return sweep(tell).then(function() {
        tell();
        var missing = ids.filter(function(id) {
          var have = known[StockRules.key(id)];
          return !have || have.state === 'failed' || Date.now() - have.at > LIST_MS;
        });
        return $q.all(missing.map(function(id) { return one(targetOf(id), false).then(tell); }));
      }).then(function() {
        noteUntracked(ids.map(StockRules.key));
        tell();
      });
    }

    /** The category listing, read again when it is older than a decision allows. Resolves the map. */
    function refresh() {
      if (Date.now() - listedAt > FRESH_MS) listed = null;
      return sweep(function() {}).then(function() { return known; });
    }

    /** Forget these ids: an order save changes what Four51 counts as available. */
    function forget(order) {
      StockRules.demand(order).forEach(function(r) { delete known[r.key]; });
    }

    function sizeOf(id) { return hzSkuParts(id).size; }

    /** The refusal, in the shape Four51's own errors take. Some pages read Message, some Detail. */
    function refusal(text) { return { Message: text, Detail: text, stock: true }; }

    function decide(rows, advice) {
      if (!rows.length) return $q.when(true);
      return askTargets(rows, FRESH_MS).then(function(stock) {
        var result = StockRules.check(rows, stock);
        if (result.short.length) {
          result.short.forEach(function(r) {
            r.lines.forEach(function(li) { li.stockShort = true; });
          });
          return $q.reject(refusal(result.short.map(function(r) {
            return StockRules.shortText(r.name, sizeOf(r.id), r.wanted, r.have);
          }).join(' ') + ' ' + (advice || StockRules.ADVICE)));
        }
        if (result.failed.length) return $q.reject(refusal(StockRules.TRY_AGAIN));
        return true;
      });
    }

    /** Every line of the order must be in stock. Rejects `{ Message }`. For cart and checkout. */
    function checkOrder(order) {
      if (!Allocation.isEnabled()) return $q.when(true);
      angular.forEach((order && order.LineItems) || [], function(li) { delete li.stockShort; });
      return decide(StockRules.demand(order), StockRules.CART_ADVICE);
    }

    /**
     * Only what this save adds must be in stock. A line that went out of stock while it sat
     * in the cart is stopped at checkout; refusing every save over it would also refuse the
     * edit that fixes it.
     */
    function checkAdded(order) {
      if (!Allocation.isEnabled()) return $q.when(true);
      return decide(StockRules.increases(StockRules.demand(order)));
    }

    /**
     * A past order about to be repeated. Four51 copies it on its own side, so its lines are
     * read here first, straight from the API: Order.get would announce it as the open cart.
     */
    function checkRepeat(orderId) {
      if (!Allocation.isEnabled()) return $q.when(true);
      return get('order/' + encodeURIComponent(orderId)).then(function(res) {
        var past = res && res.data;
        if (!past || !past.LineItems) return $q.reject(refusal(StockRules.TRY_AGAIN));
        // Nothing is held for the copy yet, whatever the past order once held.
        return decide(StockRules.demand({
          LineItems: past.LineItems.map(function(li) {
            return { Product: li.Product, Variant: li.Variant, Quantity: li.Quantity };
          })
        }));
      }, function() { return $q.reject(refusal(StockRules.TRY_AGAIN)); });
    }

    return {
      ask: ask,
      load: load,
      refresh: refresh,
      FRESH_MS: FRESH_MS,
      forget: forget,
      checkOrder: checkOrder,
      checkAdded: checkAdded,
      checkRepeat: checkRepeat
    };
  }]);
