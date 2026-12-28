/**
 * "Choose your uniform" — the picker.
 *
 * This replaced a read-only summary table. The table was a stop on the way to nowhere: it
 * told an employee what they had and then made them navigate somewhere else to act on it.
 * Every number here comes from the API; nothing is computed locally and nothing is
 * hardcoded, which is the whole point — `categoryCtrl.js` still decides allocations in
 * JavaScript (`ssQuantity = 2`, `3` if full-time, `4` if LAX), and this is what replaces it.
 */
four51.app.controller('AllocationCtrl', ['$scope', '$rootScope', '$location', '$q', '$timeout', '$filter', 'Allocation', 'Order', 'Product', 'Stock', 'StockRules', 'Shortage', 'ShortageRules',
  function($scope, $rootScope, $location, $q, $timeout, $filter, Allocation, Order, Product, Stock, StockRules, Shortage, ShortageRules) {

    /**
     * Whose allocation this page is spending.
     *
     * `?for=<employeeId>` means a Champion arrived from the team picker. It is read from
     * the URL rather than held in a service so a reload, a bookmark or a second tab
     * cannot quietly revert to the Champion's own allocation — that version of the bug
     * spends the wrong person's year and looks like nothing happened.
     *
     * Empty for an ordinary employee, and every call below then behaves exactly as it did
     * before. The server authorises the id on every request regardless; this only decides
     * what to ask for.
     */
    var FOR = ($location.search() || {}).for || null;

    // Bound to an object, never bare primitives: anything under an `ng-if` gets a child
    // scope, and writing to a bare name there shadows rather than updates.
    $scope.alloc = {
      enabled: Allocation.isEnabled(),
      loading: false,
      error: null,
      eligibility: null,
      view: null,
      brandKey: 'hertz',
      pools: [],
      closed: [],
      /** sku -> { qty, size } */
      picked: {},
      totalPicked: 0,
      /**
       * Required pools that still have units to take, as [{name, left}] — decision 53.
       *
       * Recomputed on every add and remove rather than from a function in the template.
       * An `ng-repeat` over a function that returns a fresh array runs it on every digest
       * and re-renders the list each time; that is what once made the size-chart table 66
       * rows long. This is a plain property the template can watch.
       */
      outstanding: [],
      /** True when nothing required is left — the only state that may go to the cart. */
      complete: false,
      /**
       * Whether the API told us about obligation at all. False against a service deployed
       * before decision 53, and the page then says nothing about required or optional
       * rather than guessing. See `recount`.
       */
      knowsRequirements: false,
      /** Units already in the Four51 cart, held against the allocation but not yet ordered. */
      totalReserved: 0,
      preview: null,
      submitting: false,
      result: null,
      /** True when a Champion is ordering for someone else. */
      onBehalf: false,
      beneficiaryId: null,
      /** The beneficiary's record, loaded only when ordering on behalf. */
      beneficiary: null,
      /**
       * Someone else whose order is already in the Champion's cart, or null. One employee
       * per cart: while set, Add to cart is off and the page says why.
       */
      cartFor: null
    };

    /** On behalf only: does the cart already hold a different person's order? */
    function checkCartFor() {
      if (!FOR) return;
      whenCartKnown()
        .then(function(order) {
          if (!order || !order.ID || !(order.LineItems && order.LineItems.length)) return null;
          return Allocation.cartHolder(order.ID);
        })
        .then(function(res) {
          var h = res && res.holder;
          $scope.alloc.cartFor = (h && h.employeeId !== FOR) ? h : null;
        })
        .catch(function() { $scope.alloc.cartFor = null; });
    }

    /** Back to the team picker, dropping the beneficiary. */
    $scope.alloc.leaveOnBehalf = function() {
      $location.path('/champion').search({});
    };

    /**
     * The draft order id.
     *
     * The picker calls `previewCart`, which holds nothing — so this id no longer decides
     * whether units are reserved. It still matters for what the preview *compares
     * against*: the API measures a selection against what this id already holds, so a
     * stable id means the preview is judged against this employee's own draft rather than
     * an unrelated one.
     *
     * It is keyed to the employee rather than the click for the reason the reserving
     * version had to be: `release` is reachable only through `validateCart` with the same
     * id, so any id that goes out of scope while holding units strands them until the
     * nightly collector runs. When the real Four51 cart add is wired, that call uses the
     * Four51 order id and this draft is only ever a preview key.
     */
    function draftOrderId() {
      // Keyed on the beneficiary, not the caller: a Champion checking selections for two
      // people in one session must not have the second compared against the first.
      var who = FOR || (Allocation.identity() || {}).employeeId;
      // No identity means no session, and `check()` cannot have got this far — but keep
      // it stable rather than minting a fresh key per click.
      return 'picker-draft:' + (who || 'anon');
    }

    // The columns of the size charts. Not what a product is offered in: that is its own
    // run, below.
    var SIZES = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'];
    $scope.alloc.sizes = SIZES;

    /**
     * The sizes to offer for a product, from the API (`catalog_sizes`, migration 0019).
     *
     * Every product used to be offered XS to 3XL. That built `HTZ-PERFPANT-M-UV-L` for a
     * pant and `HTZ-RFHAT-HZ-L` for a one-size hat, neither of which exists, and cut the
     * tops off at 3XL when Four51 carries them to 6XL. An empty run means one size, ordered
     * as the product id itself. An API from before the run existed sends none at all, and
     * gets the old list rather than a picker with no sizes.
     */
    function sizesFor(product) {
      if (!product || !angular.isArray(product.sizes)) return SIZES;
      return product.sizes;
    }
    $scope.alloc.sizesFor = sizesFor;

    /**
     * Every sized item starts on "Size", with nothing chosen (Trevor, 5 Oct 2026). Tops
     * used to start on L, which is a size nobody picked and would be ordered as it stood.
     */
    function defaultSize() {
      return null;
    }

    /** Product id to whether it comes in sizes, recorded as each row is drawn. */
    var SIZED = {};

    /** A sized product with no size chosen yet cannot be added. */
    $scope.alloc.needsSize = function(product) {
      SIZED[product.productId] = sizesFor(product).length > 0;
      if (!SIZED[product.productId]) return false;
      var row = $scope.alloc.picked[product.productId];
      return !(row && row.size);
    };

    /**
     * Picked a quantity, then set the size back to "Size". The + button already needs a
     * size, but clearing it afterwards left the quantity standing and Add to cart enabled,
     * which would order the base product with no size at all.
     */
    $scope.alloc.qtyWithoutSize = function(productId) {
      var row = $scope.alloc.picked[productId];
      return !!(row && row.qty > 0 && SIZED[productId] && !row.size);
    };

    function anyWithoutSize() {
      var missing = false;
      angular.forEach($scope.alloc.picked, function(row, productId) {
        if ($scope.alloc.qtyWithoutSize(productId)) missing = true;
      });
      return missing;
    }

    /**
     * Offered sized id (upper case) to the id tried before it (`products[].sellFirst`,
     * decision 54) and the id used when it is out (`products[].backup`, absent on an older
     * API). Filled from the entitlement on load.
     */
    var SELL_FIRST = {};
    var BACKUP = {};

    /**
     * Stock as the page shows it: productId to `{ sizes: { L: { state, max } }, allOut }`,
     * the one-size state under ''. Rebuilt when answers arrive, never from the template.
     */
    $scope.alloc.stock = {};
    /** productId to a message about a choice the stock check changed. */
    $scope.alloc.stockNote = {};
    var NAMES = {};    // productId -> the name on its row
    var PRODUCTS = [];

    function chainOf(productId, size) {
      return StockRules.chain(sizedId(productId, size), SELL_FIRST, BACKUP);
    }

    /** `{ state, max }` for one size, `unknown` until Four51 has answered. */
    function stateOf(productId, size) {
      var s = $scope.alloc.stock[productId];
      return (s && s.sizes[size || '']) || { state: 'unknown', max: null };
    }

    /**
     * Turn the raw answers into what each row shows, and undo any choice they rule out.
     */
    function applyStock(stock) {
      STOCK = stock;
      angular.forEach(PRODUCTS, function(product) {
        var id = product.productId;
        var run = sizesFor(product);
        var sizes = {};
        var allOut = true;
        angular.forEach(run.length ? run : [''], function(size) {
          sizes[size] = StockRules.sizeState(chainOf(id, size), stock);
          if (sizes[size].state !== 'out') allOut = false;
        });
        $scope.alloc.stock[id] = { sizes: sizes, allOut: allOut };
        settleChoice(product);
      });
      // What is out of stock decides what is still required.
      recount();
    }

    /** Clear a chosen size that is out, and bring the quantity down to what one id has. */
    function settleChoice(product) {
      var id = product.productId;
      var row = $scope.alloc.picked[id];
      if (!row) return;
      var oneSize = !sizesFor(product).length;
      if (!row.size && !(oneSize && row.qty)) return;
      var s = stateOf(id, row.size);
      var name = StockRules.itemName(NAMES[id], row.size);
      if (s.state === 'out') {
        $scope.alloc.stockNote[id] = name + ' is out of stock. ' + StockRules.ADVICE;
        row.size = null;
        // Nothing left to move the quantity to, so it must not hold up Add to cart.
        if ($scope.alloc.stock[id].allOut) row.qty = 0;
        retotal();
      } else if (s.max !== null && row.qty > s.max) {
        $scope.alloc.stockNote[id] = name + ': only ' + s.max + ' in stock, so the quantity was changed.';
        row.qty = s.max;
        retotal();
      }
    }

    /** Ask about every size in the kit in the background, the open pool's first. */
    function loadStock() {
      var ids = [];
      var pools = $scope.alloc.pools.slice().sort(function(a, b) { return (b.open ? 1 : 0) - (a.open ? 1 : 0); });
      PRODUCTS = [];
      angular.forEach(pools, function(pool) {
        angular.forEach(pool.categories || [], function(c) {
          angular.forEach(c.products || [], function(product) {
            PRODUCTS.push(product);
            NAMES[product.productId] = labelFor(product.productId, c.name);
            var run = sizesFor(product);
            angular.forEach(run.length ? run : [null], function(size) {
              angular.forEach(chainOf(product.productId, size), function(link) { ids.push(link.id); });
            });
          });
        });
      });
      if (ids.length) Stock.load(ids, applyStock);
    }

    /*
     * Out of stock does not hold up the rest (decision 100, js/shortageRules.js). All of this
     * stays empty unless the API says it takes part (`outOfStockAllowed`), so against an older
     * API the page asks for the full allocation, as checkout there will.
     */
    var STOCK = null;       // the last answers, as applyStock got them
    var POOL_ROWS = {};     // poolId -> every size in the pool with its ids
    var CHECKING = {};      // poolId -> true while the size someone needs is being looked up
    /** poolId -> the size this person needs, one of `sizeChoices[poolId]`'s keys. */
    $scope.alloc.need = {};
    $scope.alloc.sizeChoices = {};
    /** poolId -> what is out: { quantity, size, text, all }. Rebuilt by `recount`. */
    $scope.alloc.short = {};
    /** The same as lines for the rail, and what to do about it. */
    $scope.alloc.shortLines = [];
    $scope.alloc.shortAdvice = '';
    /** poolId -> true while the page asks "Size out of stock?". */
    $scope.alloc.askNeed = {};
    /** poolId -> the answer to the size chosen there. */
    $scope.alloc.needNote = {};

    function allowsShort() { return !!$scope.alloc.view && $scope.alloc.view.outOfStockAllowed === true; }

    function needOf(pool) {
      var key = $scope.alloc.need[pool.poolId];
      if (!key) return null;
      return ($scope.alloc.sizeChoices[pool.poolId] || []).filter(function(c) { return c.key === key; })[0] || null;
    }

    function setUpShortages() {
      POOL_ROWS = {};
      if (!allowsShort()) return;
      $scope.alloc.need = Shortage.needs($scope.alloc.view.employeeId);
      $scope.alloc.shortAdvice = ShortageRules.advice($scope.alloc.onBehalf);
      angular.forEach($scope.alloc.pools, function(pool) {
        if (pool.required !== true || !pool.orderable) return;
        POOL_ROWS[pool.poolId] = ShortageRules.chainsFor(pool, null, sizesFor, chainOf);
        $scope.alloc.sizeChoices[pool.poolId] = ShortageRules.sizeChoices(pool, sizesFor);
      });
    }

    /** What these rows can still add on top of what is already picked from them. */
    function stillAddable(rows) {
      var have = ShortageRules.addable(rows, STOCK);
      if (have === null || have === Infinity) return have;
      var seen = {};
      angular.forEach(rows, function(r) {
        var row = $scope.alloc.picked[r.productId];
        if (!row || !row.qty || seen[r.productId] || (row.size || null) !== r.size) return;
        seen[r.productId] = true;
        have -= row.qty;
      });
      return Math.max(0, have);
    }

    /** Units of this pool that cannot be had now, and everything the page says about it. */
    function shortOf(pool, left) {
      var id = pool.poolId;
      delete $scope.alloc.short[id];
      delete $scope.alloc.needNote[id];
      $scope.alloc.askNeed[id] = false;
      if (!POOL_ROWS[id] || !STOCK || left < 1) return 0;

      var need = needOf(pool);
      var needRows = need && ShortageRules.chainsFor(pool, need, sizesFor, chainOf);
      var inSize = need ? stillAddable(needRows) : undefined;
      var s = ShortageRules.shortage(left, stillAddable(POOL_ROWS[id]), inSize);
      var name = $filter('hzPool')(pool.name);
      if (s.short) {
        var row = { quantity: s.short, name: name, size: s.bySize ? need.label : null };
        $scope.alloc.short[id] = {
          quantity: s.short, all: s.short === left, line: ShortageRules.line(row),
          text: 'Out of stock: ' + ShortageRules.line(row) + '.'
        };
      }
      // Nothing to say about a size when the whole pool is out.
      if (s.short === left && !s.bySize) return s.short;
      $scope.alloc.askNeed[id] = $scope.alloc.sizeChoices[id].length > 0 && (!!need ||
        POOL_ROWS[id].some(function(r) {
          var state = StockRules.sizeState(r.links, STOCK);
          return state.max !== null && state.max < left;
        }));
      if (need && s.short < left) $scope.alloc.needNote[id] = needText(need, needRows, inSize, left);
      return s.short;
    }

    function needText(need, rows, inSize, left) {
      if (inSize === null) {
        return rows.some(function(r) { return CHECKING[r.productId]; }) ? 'Checking stock\u2026' : StockRules.TRY_AGAIN;
      }
      var names = [];
      angular.forEach(rows, function(r) {
        if (StockRules.sizeState(r.links, STOCK).max !== 0 && names.indexOf(NAMES[r.productId]) < 0) names.push(NAMES[r.productId]);
      });
      return 'Size ' + need.label + ' is in stock in ' + ShortageRules.joined(names) + '. Add ' +
        (inSize < left ? 'the ' + inSize + ' left first.' : 'it to your selection.');
    }

    /** "This is the size I need": kept for this person, and checked against live stock now. */
    $scope.alloc.needChanged = function(pool) {
      Shortage.setNeed($scope.alloc.view.employeeId, pool.poolId, $scope.alloc.need[pool.poolId]);
      $scope.alloc.result = null;
      var need = needOf(pool);
      if (!need) { recount(); return; }
      var rows = ShortageRules.chainsFor(pool, need, sizesFor, chainOf);
      angular.forEach(rows, function(r) { CHECKING[r.productId] = true; });
      Stock.ask(ShortageRules.idsOf(rows)).then(function(stock) {
        angular.forEach(rows, function(r) { delete CHECKING[r.productId]; });
        applyStock(stock);
        // On a phone the selection bar sits over the foot of the page, and the answer with it.
        $timeout(function() {
          var el = window.innerWidth <= 900 && document.getElementById('hz-need-' + pool.poolId);
          if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center' });
        }, 0, false);
      });
      recount();
    };

    $scope.alloc.allOut = function(product) {
      var s = $scope.alloc.stock[product.productId];
      return !!(s && s.allOut);
    };
    $scope.alloc.sizeOut = function(product, size) {
      return stateOf(product.productId, size).state === 'out';
    };
    $scope.alloc.sizeLabel = function(product, size) {
      return $scope.alloc.sizeOut(product, size) ? size + ' - Out of stock' : size;
    };

    /** True when the quantity is already all one id has of the chosen size. */
    $scope.alloc.atStockLimit = function(product) {
      var row = $scope.alloc.picked[product.productId];
      var s = stateOf(product.productId, row && row.size);
      if (s.state === 'out') return true;
      return s.max !== null && !!row && row.qty >= s.max;
    };

    /** A size was chosen: check that one now, in case the page has been open a while. */
    $scope.alloc.sizeChanged = function(product) {
      var row = $scope.alloc.picked[product.productId];
      delete $scope.alloc.stockNote[product.productId];
      $scope.alloc.result = null;
      settleChoice(product);
      if (!row || !row.size) return;
      var links = chainOf(product.productId, row.size);
      Stock.ask(links.map(function(l) { return l.id; }), 60000).then(applyStock);
    };

    /**
     * Schematic garment outlines, keyed by category.
     *
     * Not photography — Four51 holds the product imagery and we have no URL for it in
     * `catalog_map`. A grey box reads as "image missing"; an outline reads as "this is
     * where the photo goes" and lets the row be judged at its real proportions.
     */
    var ART = {
      'Short Sleeve Polo': 'polo', 'Long Sleeve Polo': 'poloLs',
      'Pants': 'pants', 'Shorts': 'shorts', 'Skirt': 'skirt',
      'Quarter Zip': 'layer', 'Fleece': 'layer', 'Softshell': 'layer', 'Jacket': 'layer',
      'Hat': 'cap', 'Beanie': 'beanie', 'Belt': 'belt', 'Parka': 'layer'
    };

    /**
     * The photo for a product, or null to fall back to the outline. The list of renderings
     * and the reading of the id are shared with the order page: `hzPhoto` in
     * allocationFilters.js.
     */
    function photoFor(productId) {
      return $filter('hzPhoto')(productId);
    }

    /** Which measurements a size chart shows, by category. */
    var CHART = {
      'Short Sleeve Polo': 'top', 'Long Sleeve Polo': 'topLs',
      'Quarter Zip': 'topLs', 'Fleece': 'topLs', 'Softshell': 'topLs', 'Jacket': 'topLs',
      'Parka': 'topLs',
      'Pants': 'bottom', 'Shorts': 'short', 'Skirt': 'skirt',
      'Hat': 'head', 'Beanie': 'head', 'Belt': 'belt'
    };

    /** A readable name for a product. The stopgap lives in `hzGarment`, shared with returns. */
    var garment = $filter('hzGarment');
    function labelFor(productId, categoryName) {
      return garment(productId, categoryName);
    }

    function describe(err) {
      if (!err) return 'Could not load your allocation.';
      if (err.noSession) return 'Please sign in to choose your uniform.';
      if (err.network || err.status === 0) return 'Could not reach the allocation service.';
      if (err.status === 403) return 'The allocation service refused this request.';
      if (err.status === 401) {
        // A 401 under the shim is an allowlist question, and the only useful thing to say
        // is which login was tried. Saying "no username" is just as actionable as naming
        // one — it points at a different fix — and both beat a bare failure.
        if (err.shimUsername) {
          return 'Signed in as "' + err.shimUsername + '", which is not set up for allocation yet.';
        }
        if (err.shimAttempted) {
          return 'Could not read your Four51 username, so allocation could not verify you.';
        }
        return 'Your session could not be verified.';
      }
      return 'Could not load your allocation.';
    }

    function brandKeyFor(brand) {
      if (!brand) return 'hertz';
      var b = brand.toLowerCase();
      if (b.indexOf('dollar') > -1) return 'dollar';
      if (b.indexOf('thrifty') > -1) return 'thrifty';
      return 'hertz';
    }

    /** Units chosen from one pool, across every category and product inside it. */
    $scope.alloc.usedIn = function(pool) {
      var n = 0;
      angular.forEach(pool.categories || [], function(c) {
        angular.forEach(c.products || [], function(p) {
          var row = $scope.alloc.picked[p.productId];
          if (row) n += row.qty;
        });
      });
      return n;
    };

    $scope.alloc.leftIn = function(pool) {
      return pool.remaining - $scope.alloc.usedIn(pool);
    };

    /**
     * May one more be taken?
     *
     * The pool total is the only ceiling (decision 13, reversed and client-confirmed:
     * five Tops means five, in any mix). The server enforces this too — this is the
     * courtesy of not offering something that would be refused, never the control.
     */
    $scope.alloc.canAdd = function(pool) {
      return $scope.alloc.leftIn(pool) > 0;
    };

    $scope.alloc.qtyOf = function(productId) {
      var row = $scope.alloc.picked[productId];
      return row ? row.qty : 0;
    };

    $scope.alloc.sizeOf = function(productId) {
      var row = $scope.alloc.picked[productId];
      return row ? row.size : null;
    };

    $scope.alloc.setSize = function(productId, size) {
      var row = $scope.alloc.picked[productId];
      if (row) row.size = size;
      else $scope.alloc.picked[productId] = { qty: 0, size: size };
    };

    /** The size control's starting value: kept if already chosen, else the default. */
    $scope.alloc.initSize = function(product) {
      var row = $scope.alloc.picked[product.productId];
      if (row && row.size) return;
      SIZED[product.productId] = sizesFor(product).length > 0;
      $scope.alloc.setSize(product.productId, defaultSize());
    };

    function retotal() {
      var n = 0;
      angular.forEach($scope.alloc.picked, function(row) { n += row.qty; });
      $scope.alloc.totalPicked = n;
      $scope.alloc.result = null;
      recount();
    }

    /**
     * What is still required, and whether the selection may go to the cart.
     *
     * A pool counts only when it is BOTH required and orderable. Seasonal Outerwear is
     * required but has no SKUs and a seasonal gate, so demanding it would leave the button
     * disabled for ever with no way for the employee to satisfy it — the same trap the
     * server-side rule avoids in `orders/required.ts`, and the two have to agree or the
     * picker asks for something checkout does not want.
     */
    function recount() {
      /*
       * Does the API tell us about obligation at all?
       *
       * `required` arrived with decision 53. An older API — or a storefront deployed ahead
       * of the service, which is exactly what happened on 18 September — returns pools
       * without it, and `undefined` is falsy: every pool then read as OPTIONAL and the rail
       * congratulated an employee who had chosen nothing with "that is everything you
       * need". Absent data claimed the opposite of the truth, in the one direction that
       * matters.
       *
       * So the three states are kept apart. Required, optional, and NOT KNOWN — and when it
       * is not known the page says nothing about obligation rather than inventing an
       * answer. The button stays enabled, because refusing on an unknown would strand
       * everybody; the server still enforces the rule either way.
       */
      var known = false;
      angular.forEach($scope.alloc.pools, function(p) {
        if (typeof p.required === 'boolean') known = true;
      });
      $scope.alloc.knowsRequirements = known;
      $scope.alloc.shortLines = [];

      if (!known) {
        $scope.alloc.outstanding = [];
        $scope.alloc.complete = true;
        return;
      }

      var out = [];
      angular.forEach($scope.alloc.pools, function(p) {
        if (p.required !== true || !p.orderable) return;
        var left = $scope.alloc.leftIn(p);
        // Out of stock is not owed now: it stays on the allocation (decision 100).
        left -= shortOf(p, left);
        if ($scope.alloc.short[p.poolId]) $scope.alloc.shortLines.push($scope.alloc.short[p.poolId].line);
        if (left > 0) out.push({ name: p.name, left: left });
      });
      $scope.alloc.outstanding = out;
      $scope.alloc.complete = out.length === 0;
    }
    $scope.alloc.recount = recount;

    /**
     * True when something is picked and every pool it comes from is a winter pool.
     *
     * Decision 76, ruling d: an order of winter items only (parka, beanie, snow pants) may be
     * placed while required base items remain, because winter opens in October and is an
     * add-on. The server makes the same call at checkout (orders/required.ts); this only
     * keeps the button from refusing what the server would accept. An older API without
     * `winter` on its pools reads as not-winter, which keeps the ordinary rule.
     */
    $scope.alloc.winterOnly = function() {
      if (!$scope.alloc.totalPicked) return false;
      var only = true;
      angular.forEach($scope.alloc.pools, function(p) {
        if ($scope.alloc.usedIn(p) > 0 && p.winter !== true) only = false;
      });
      return only;
    };

    /** True while any picked item has a quantity but no size: Add to cart waits for it. */
    $scope.alloc.sizeMissing = anyWithoutSize;

    $scope.alloc.add = function(pool, product) {
      if (!$scope.alloc.canAdd(pool)) return;
      if ($scope.alloc.needsSize(product)) return;
      if ($scope.alloc.atStockLimit(product)) return;
      var row = $scope.alloc.picked[product.productId];
      if (row) row.qty += 1;
      else $scope.alloc.picked[product.productId] = { qty: 1, size: defaultSize() };
      retotal();
    };

    $scope.alloc.remove = function(product) {
      var row = $scope.alloc.picked[product.productId];
      if (!row) return;
      row.qty = Math.max(0, row.qty - 1);
      // The row STAYS at zero. It used to be deleted here, which took the chosen size with
      // it: the size dropdown binds to `picked[productId].size`, so dropping back to zero
      // left the model undefined and the control rendered blank — the employee's size
      // silently forgotten for going 1 → 0. `ng-init` only runs when the row is first
      // linked, so nothing put it back.
      //
      // Nothing downstream needs the key gone: `chosen()` already skips `qty < 1`, and
      // `usedIn` adds a zero. A row at zero is a size the employee has chosen and not
      // ordered yet, which is worth keeping for as long as the page is open.
      retotal();
    };

    $scope.alloc.toggle = function(pool) {
      // One open at a time: the whole list expanded is a wall of rows with no shape.
      var wasOpen = pool.open;
      angular.forEach($scope.alloc.pools, function(p) { p.open = false; });
      pool.open = !wasOpen;
    };

    $scope.alloc.openPreview = function(pool, category, product) {
      $scope.alloc.preview = {
        pool: pool,
        category: category,
        product: product,
        name: labelFor(product.productId, category.name),
        art: ART[category.name] || 'polo',
        photo: photoFor(product.productId),
        // Built once, here, and never from the template. See `chartRowsFor`.
        chartRows: chartRowsFor(CHART[category.name] || 'top')
      };
    };
    $scope.alloc.closePreview = function() { $scope.alloc.preview = null; };

    /**
     * Size chart rows, in inches.
     *
     * PLACEHOLDER measurements. Hertz supplies the real chart; these exist so the table can
     * be laid out and judged and must not be mistaken for a garment's actual spec.
     * Different measurements per garment type on purpose — a single generic table would
     * look fine and be wrong.
     *
     * **They are no longer labelled in the UI.** The "Example measurements" badge was
     * removed for the client demo so the dialog reads as finished, which means nothing on
     * screen now distinguishes these invented numbers from a real chart. Replacing them is
     * a release blocker, not a nicety: an employee ordering to a fabricated chart gets the
     * wrong garment and the return comes out of their allocation. Tracked in HANDOFF.md.
     */
    var CHARTS = {
      top:    { rows: ['Chest', 'Body length', 'Sleeve'],
                vals: { XS:[34,27,8], S:[36,28,8.5], M:[40,29,9], L:[44,30,9.5],
                        XL:[48,31,10], '2XL':[52,32,10.5], '3XL':[56,33,11] } },
      topLs:  { rows: ['Chest', 'Body length', 'Sleeve'],
                vals: { XS:[34,27,32], S:[36,28,32.5], M:[40,29,33], L:[44,30,33.5],
                        XL:[48,31,34], '2XL':[52,32,34.5], '3XL':[56,33,35] } },
      bottom: { rows: ['Waist', 'Inseam', 'Hip'],
                vals: { XS:[28,30,36], S:[30,30,38], M:[34,32,42], L:[38,32,46],
                        XL:[42,32,50], '2XL':[46,32,54], '3XL':[50,32,58] } },
      short:  { rows: ['Waist', 'Inseam', 'Hip'],
                vals: { XS:[28,9,36], S:[30,9,38], M:[34,9,42], L:[38,10,46],
                        XL:[42,10,50], '2XL':[46,10,54], '3XL':[50,10,58] } },
      skirt:  { rows: ['Waist', 'Length', 'Hip'],
                vals: { XS:[28,22,36], S:[30,22,38], M:[34,23,42], L:[38,23,46],
                        XL:[42,23,50], '2XL':[46,24,54], '3XL':[50,24,58] } },
      head:   { rows: ['Head circumference'],
                vals: { XS:[21], S:[21.5], M:[22], L:[22.5], XL:[23], '2XL':[23.5], '3XL':[24] } },
      belt:   { rows: ['Length'],
                vals: { XS:[32], S:[34], M:[38], L:[42], XL:[46], '2XL':[50], '3XL':[54] } }
    };

    /**
     * Build the chart rows for a garment type.
     *
     * **Call this when the preview opens, never from the template.** It was bound as
     * `ng-repeat="row in alloc.chartRows(...)"`, which re-ran it on every digest and handed
     * `ngRepeat` a brand-new array of brand-new objects each time. With nothing stable to
     * track by, the repeater treated every pass as a fresh collection and appended the rows
     * again, growing until Angular gave up at its digest limit: the three-row Pants chart
     * rendered **66 rows and stood 2250px tall**, which is what "the size chart looks
     * duplicated" was.
     *
     * Its result is now stored on `alloc.preview` at open time, so the array has one
     * identity for as long as the dialog is up and the repeater has nothing to react to.
     */
    function chartRowsFor(key) {
      var spec = CHARTS[key] || CHARTS.top;
      var out = [];
      for (var i = 0; i < spec.rows.length; i++) {
        var values = [];
        for (var j = 0; j < SIZES.length; j++) {
          var v = spec.vals[SIZES[j]];
          values.push(v ? v[i] : '\u2014');
        }
        out.push({ label: spec.rows[i], values: values });
      }
      return out;
    }

    $scope.alloc.labelFor = labelFor;
    $scope.alloc.photoFor = photoFor;
    $scope.alloc.artFor = function(categoryName) { return ART[categoryName] || 'polo'; };

    /**
     * Ask the gatekeeper whether this selection is allowed.
     *
     * The server is the control, not the steppers above: the storefront caches its
     * category tree in `localStorage` with no expiry, and `PUT order/repeat/:id` clones a
     * past order with no client code running at all. Both reach checkout without any of
     * this UI being involved.
     */
    /**
     * The Four51 product id for a chosen row.
     *
     * Sizes are not variants in this theme — each size is its own product, and the size is
     * the last segment of the InteropID (`HTZ-POLOSS-M-HZ` + `-L`). `categoryCtrl.js:926`
     * relies on the same shape when it reads a size back out of one. Our API resolves the
     * sized id onto the base product by longest prefix, so the ledger still meters the
     * product rather than the size.
     */
    function sizedId(productId, size) {
      return size ? productId + '-' + size : productId;
    }

    /** Everything picked, as { productId, size, qty }. */
    function chosen() {
      var out = [];
      angular.forEach($scope.alloc.picked, function(row, productId) {
        if (!row || row.qty < 1) return;
        out.push({ productId: productId, size: row.size, qty: row.qty });
      });
      return out;
    }

    /**
     * Fetch the Four51 product for each chosen row.
     *
     * A product our catalogue knows about may simply not exist in Four51 yet — the mapping
     * is maintained on our side and the catalogue on theirs. Rather than dropping such a
     * line silently, which would put a short order in the cart and look like the employee
     * mis-clicked, the missing ids are collected and named.
     */
    function fetchProducts(rows, chosenIds) {
      var found = {};
      var missing = [];
      var silent = [];

      // `chosenIds` is what the stock check settled on for each size: the sell-first item,
      // the offered one or its backup. The product is filed under the size the employee
      // chose either way, so the rest of the chain does not change.
      var work = rows.map(function(row) {
        var id = sizedId(row.productId, row.size);
        return lookup(id, chosenIds[id]);
      });

      /** Fetch `fetchId` and file it under `id`. */
      function lookup(id, fetchId) {
        var d = $q.defer();
        var settled = false;

        function settle(bucket) {
          if (settled) return;
          settled = true;
          if (bucket) bucket.push(fetchId);
          d.resolve();
          $rootScope.$evalAsync();
        }

        /*
         * The lookup has to be able to give up.
         *
         * `Product.get` is `.then(success)` with **no rejection branch** and no error
         * callback to pass — see `productService.js`. If Four51 answers 404 for a SKU, or
         * the request fails for any reason at all, the success callback simply never fires.
         * Without this timer that deferred is never resolved, `$q.all` never settles, and
         * the chain stops dead: the Add to cart button stays disabled, no message appears,
         * and the only way out is a page reload. One unmappable size did that.
         *
         * Ten seconds because a catalogue lookup that slow has failed whatever the status
         * code says, and it matches the cart backstop above.
         */
        var giveUp = $timeout(function() { settle(silent); }, 10000);

        try {
          Product.get(fetchId, function(product) {
            $timeout.cancel(giveUp);
            var ok = !!(product && product.InteropID);
            // Recorded before the deferred resolves, so the collected result is complete
            // by the time `$q.all` hands it on.
            if (ok) found[id] = product;
            settle(ok ? null : missing);
          });
        } catch (e) {
          $timeout.cancel(giveUp);
          settle(missing);
        }
        return d.promise;
      }

      return $q.all(work).then(function() {
        return { found: found, missing: missing, silent: silent };
      });
    }

    /**
     * The shipping a new line should carry: the cart's own, when it ships to one place.
     *
     * New lines used to go in with no address and no shipper. Added to a cart whose lines
     * already had both, that made `IsMultipleShip()` true, so checkout stopped applying the
     * order's address to every line, re-choosing the same address changed nothing, and
     * Four51 refused the submit for want of an address the employee could see was chosen.
     * An empty cart, or one genuinely going to several places, still gets blanks for
     * checkout to fill.
     */
    function shippingOf(order) {
      var blank = {
        ShipAccount: null, ShipAddressID: null, ShipFirstName: null, ShipLastName: null,
        Shipper: null, ShipperID: null, ShipperName: null
      };
      var first = order.LineItems && order.LineItems[0];
      if (!first || !first.ShipAddressID) return blank;
      if (angular.isFunction(order.IsMultipleShip) && order.IsMultipleShip()) return blank;
      return {
        ShipAccount: first.ShipAccount || null,
        ShipAddressID: first.ShipAddressID,
        ShipFirstName: first.ShipFirstName || null,
        ShipLastName: first.ShipLastName || null,
        Shipper: first.Shipper || null,
        ShipperID: first.ShipperID || null,
        ShipperName: first.ShipperName || null
      };
    }

    /**
     * Settle which product id fills each chosen size, from stock asked for now.
     *
     * Resolves a map of offered id to the id to order. Rejects, naming every item and size,
     * when any line cannot be filled: nothing is dropped and nothing out of stock is ordered
     * (no backorders, 27 Dec 2026). SkuVault syncs stock into Four51 (Trevor, 23 Sep).
     */
    function chooseStocked(rows) {
      var ids = [];
      var chains = rows.map(function(row) {
        var links = chainOf(row.productId, row.size);
        angular.forEach(links, function(l) { ids.push(l.id); });
        return links;
      });
      return Stock.ask(ids).then(function(stock) {
        var taken = {};
        var use = {};
        var out = [];
        var missing = [];
        var failed = false;
        angular.forEach(rows, function(row, i) {
          var id = sizedId(row.productId, row.size);
          var got = StockRules.pick(chains[i], row.qty, stock, taken);
          if (got.status === 'ok') use[id] = got.id;
          else if (got.status === 'failed') failed = true;
          else if (got.status === 'missing') missing.push(id);
          else out.push(StockRules.shortText(NAMES[row.productId], row.size, row.qty, got.max));
        });
        applyStock(stock);
        if (out.length) return $q.reject({ localList: out.concat(StockRules.ADVICE) });
        if (failed) return $q.reject({ local: StockRules.TRY_AGAIN });
        if (missing.length) return $q.reject({ local: notInCatalogue(missing) });
        return use;
      });
    }

    function notInCatalogue(ids) {
      return 'These are not in the catalogue yet: ' + ids.join(', ') + '. Your uniform champion can help.';
    }

    /**
     * Put the selection in the Four51 cart and go there.
     *
     * Three steps, in this order for a reason:
     *
     *   1. **Preview.** Holds nothing, so a selection that does not fit is refused before
     *      the Four51 order is touched at all. Without it a refusal would leave half a
     *      cart behind for the employee to clean up.
     *   2. **Check stock and resolve the products.** A size nobody can ship, or a missing
     *      product, is named rather than dropped.
     *   3. **Save.** This is where the allocation is actually reserved — `Order.save` goes
     *      through the gate in `allocationGate.js`, which is also what catches anything
     *      that changed between the preview and now.
     *
     * Then to the cart, because the cart is where someone checks the order over before
     * checking out. This button fills the cart; it does not place an order.
     */
    /**
     * The signed-in person's current Four51 order, null for no cart, undefined until the
     * user has loaded. Places holds that carry no name (Allocation.splitHolds).
     */
    function ownOrderId() {
      if (!$scope.user) return undefined;
      return $scope.user.CurrentOrderID || null;
    }
    $scope.$watch(function() { return String(ownOrderId()); }, function() {
      if ($scope.alloc && $scope.alloc.view) $scope.alloc.holds = Allocation.splitHolds($scope.alloc.view, ownOrderId());
    });

    /**
     * Resolve once the current cart is known: the order, or null for "no cart yet".
     *
     * `Four51Ctrl` fetches the current order asynchronously and only then assigns it —
     * `null` when the user has no `CurrentOrderID`, the order when they do. Until that
     * lands, `$scope.currentOrder` is **`undefined`**, and undefined is not null: one means
     * "no cart", the other means "we have not been told yet".
     *
     * The picker used to read `$scope.currentOrder || {}`, which collapsed the two. Clicking
     * Add to cart before the fetch returned therefore posted a bare `{}`, Four51 created a
     * SECOND order and made it current, and whatever was already in the cart was orphaned —
     * the employee's cart "went away". Waiting costs a few hundred milliseconds on the one
     * path where it matters and nothing at all once the value has arrived.
     *
     * The timeout is a backstop, not an expectation: `currentOrder` is assigned on both
     * branches of the user fetch, so if ten seconds pass the session is broken in a way
     * that guessing at a cart would only make worse.
     */
    function whenCartKnown() {
      if ($scope.currentOrder !== undefined) return $q.when($scope.currentOrder);

      var d = $q.defer();
      var settled = false;
      var stop = $scope.$watch('currentOrder', function(value) {
        if (value === undefined || settled) return;
        settled = true;
        stop();
        d.resolve(value);
      });
      $timeout(function() {
        if (settled) return;
        settled = true;
        stop();
        d.reject({ local: 'Your cart is still loading. Please try again in a moment.' });
      }, 10000);
      return d.promise;
    }

    $scope.alloc.addToCart = function() {
      var rows = chosen();
      if (!rows.length || $scope.alloc.submitting || $scope.alloc.sizeMissing()) return;

      $scope.alloc.submitting = true;
      $scope.alloc.result = null;

      var lines = rows.map(function(row, i) {
        return {
          four51LineId: 'pick-' + (i + 1),
          four51ProductId: sizedId(row.productId, row.size),
          quantity: row.qty
        };
      });

      // Carried between steps 2 and 3 of the chain below: the Four51 products, resolved
      // before the cart is known and needed after it is.
      var products = {};

      Allocation.previewCart(draftOrderId(), lines, FOR)
        .then(function() {
          return chooseStocked(rows);
        })
        .then(function(use) {
          return fetchProducts(rows, use);
        })
        .then(function(resolved) {
          // Two different failures, and they need two different answers. A product the
          // catalogue answered about and does not have is a gap someone has to fix, so it
          // names the champion. A product that never answered is probably a bad minute,
          // and telling that employee to contact their champion sends them to bother
          // someone about something that will work on retry.
          if (resolved.silent.length) {
            return $q.reject({
              local: 'We could not reach the catalogue just now. Please try again in a moment.'
            });
          }
          if (resolved.missing.length) {
            return $q.reject({ local: notInCatalogue(resolved.missing) });
          }

          products = resolved.found;
          return whenCartKnown();
        })
        .then(function(current) {
          var order = current || {};
          if (!order.LineItems) order.LineItems = [];
          var ship = shippingOf(order);
          var linesBefore = order.LineItems.length;

          angular.forEach(rows, function(row) {
            order.LineItems.push({
              Product: products[sizedId(row.productId, row.size)],
              Quantity: row.qty,
              ShipAccount: ship.ShipAccount,
              ShipAddressID: ship.ShipAddressID,
              ShipFirstName: ship.ShipFirstName,
              ShipLastName: ship.ShipLastName,
              Shipper: ship.Shipper,
              ShipperID: ship.ShipperID,
              ShipperName: ship.ShipperName,
              // Sizes are separate products here, so there is no variant to choose.
              Variant: null
            });
          });

          // A champion's on-behalf order is still their Four51 order, so the beneficiary
          // has to be remembered against it for the gate and for checkout.
          if (FOR && order.ID) Allocation.setOrderBeneficiary(order.ID, FOR);
          // A new cart has no id yet: tell the gate who it is for before the first save.
          if (FOR && !order.ID) Allocation.setPendingBeneficiary(FOR);

          var d = $q.defer();
          Order.save(order, function(saved) { d.resolve(saved); }, function(ex) {
            // `order` is the cart the rest of the page holds. Lines that were not saved
            // come back off it, or the next try would add them a second time.
            order.LineItems.length = linesBefore;
            // The gate refuses as `{ Message }`, Four51's own error shape.
            var message = ex && (ex.Message || (typeof ex === 'string' ? ex : null));
            d.reject({ local: message || 'That order could not be saved.' });
          });
          return d.promise;
        })
        .then(function(saved) {
          if (FOR && saved && saved.ID) Allocation.setOrderBeneficiary(saved.ID, FOR);
          $scope.alloc.submitting = false;
          $location.path('/cart').search({});
        })
        .catch(function(err) {
          $scope.alloc.submitting = false;
          var messages;
          if (err && err.localList) {
            messages = err.localList;
          } else if (err && err.local) {
            messages = [err.local];
          } else if (err && err.status === 409) {
            messages = Allocation.refusalText(err.body);
          } else if (err && (err.network || err.status === 0)) {
            messages = ['Could not reach the allocation service. Please try again.'];
          } else {
            messages = ['Your selection could not be added just now. Please try again.'];
          }
          $scope.alloc.result = { ok: false, messages: messages };
        });
    };

    $scope.alloc.load = function() {
      if (!$scope.alloc.enabled) return;
      $scope.alloc.loading = true;
      $scope.alloc.error = null;

      Allocation.eligibility(FOR)
        .then(function(eligibility) {
          // A Champion has no allocation of their own, so this page with nobody named is
          // a dead end for them — it would render an empty picker for units they never
          // get. Send them to choose someone instead. The role is only known once the
          // session resolves, which is why this is here rather than before the call.
          if (!FOR && (Allocation.hasRole('champion') || Allocation.hasRole('admin'))) {
            $scope.alloc.loading = false;
            $location.path('/champion').search({});
            return $q.reject({ redirected: true });
          }
          $scope.alloc.eligibility = eligibility;
          if (eligibility && eligibility.status !== 'eligible') return null;
          return Allocation.entitlement(FOR);
        })
        .then(function(view) {
          if (view) {
            $scope.alloc.view = view;
            $scope.alloc.onBehalf = !!view.onBehalf;
            $scope.alloc.beneficiaryId = view.employeeId;

            // Who the Champion is ordering for, in full.
            //
            // Only when ordering on behalf: an employee buying for themselves does not
            // need their own name and department read back to them, and this is a second
            // round trip. `subjectOf` authorises `?for=` the same way the cart does, so a
            // Champion asking for somebody out of scope gets a 403 rather than a record.
            //
            // A failure here is not fatal. The banner falls back to the group and the
            // employee id it already has from the entitlement view, which is what it
            // showed before this existed.
            if ($scope.alloc.onBehalf) {
              Allocation.profile(view.employeeId)
                .then(function(p) { $scope.alloc.beneficiary = p; })
                .catch(function() { $scope.alloc.beneficiary = null; });
            }
            checkCartFor();
            $scope.alloc.brandKey = brandKeyFor(view.brand);
            $scope.alloc.closed = view.seasonalClosed || [];
            $scope.alloc.pools = Allocation.inDisplayOrder(view.pools);

            SELL_FIRST = {};
            BACKUP = {};
            angular.forEach($scope.alloc.pools, function(p) {
              angular.forEach(p.categories || [], function(c) {
                angular.forEach(c.products || [], function(product) {
                  angular.forEach(product.sellFirst || {}, function(first, then) {
                    SELL_FIRST[then.toUpperCase()] = first;
                  });
                  angular.forEach(product.backup || {}, function(spare, offered) {
                    BACKUP[offered.toUpperCase()] = spare;
                  });
                });
              });
            });

            // Units sitting in the cart, unordered. `remaining` already has these taken
            // off it, so without saying so the page simply shows a smaller number than the
            // employee remembers and no reason for it — which reads as items going missing.
            var held = 0;
            angular.forEach($scope.alloc.pools, function(p) { held += p.reserved || 0; });
            $scope.alloc.totalReserved = held;
            // Where they are held: see Allocation.splitHolds and the notices in the view.
            $scope.alloc.holds = Allocation.splitHolds(view, ownOrderId());

            // Open the largest pool: the page should show what it does at rest rather
            // than a column of closed rows.
            var biggest = null;
            angular.forEach($scope.alloc.pools, function(p) {
              if (!biggest || p.remaining > biggest.remaining) biggest = p;
            });
            if (biggest) biggest.open = true;
            setUpShortages();
            // The employee has taken nothing yet, so this is what they owe on arrival.
            recount();
            loadStock();
          }
          $scope.alloc.loading = false;
        })
        .catch(function(err) {
          // A redirect is not a failure; showing an error under a page that is leaving
          // would flash a message nobody can act on.
          if (err && err.redirected) return;
          $scope.alloc.error = describe(err);
          $scope.alloc.loading = false;
        });
    };

    $scope.alloc.load();

    // An order cancelled in Four51 gives its items back (see homeCtrl.js). Asked here too,
    // because employees often come straight to this page rather than the landing page. Once
    // per page session, and the pools are reloaded only when something came back and
    // nothing has been chosen yet, so a reload never throws away someone's picks.
    // The check runs on every page change and when the tab comes back into view
    // (Allocation.checkCancellations); this reloads when it gave anything back.
    $scope.$on('allocation:cancellationsSettled', function() {
      if ($scope.alloc.enabled && !$scope.alloc.totalPicked) $scope.alloc.load();
    });
  }]);

/**
 * Greys out the sizes with no stock in the picker's size list.
 *
 * Angular 1.2's `ng-options` cannot disable an option ("disable when" is 1.4), and its
 * options are plain `<option value="0..n">` in list order after the empty "Size" one. This
 * sets `disabled` on them whenever the stock answers or the drawn options change.
 */
four51.app.directive('hzOutSizes', function() {
  return {
    restrict: 'A',
    link: function(scope, element, attrs) {
      var product = scope.$eval(attrs.hzOutSizes);
      function flags() {
        return scope.alloc.sizesFor(product).map(function(size) {
          return scope.alloc.sizeOut(product, size) ? '1' : '0';
        }).join('');
      }
      // The option count is in the key because ng-options may draw after this first runs.
      scope.$watch(function() { return element[0].options.length + ':' + flags(); }, function() {
        var out = flags();
        angular.forEach(element[0].options, function(option) {
          if (/^\d+$/.test(option.value)) option.disabled = out.charAt(+option.value) === '1';
        });
      });
    }
  };
});
