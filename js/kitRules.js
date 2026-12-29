/**
 * Kit quantities and product visibility from the database, not from Four51 groups.
 *
 * DB-only storefront, PR 5. What this replaces:
 *
 * - The hardcoded polo counts in categoryCtrl (FT 3+2, PT 2+1, LAX 4+2) and the kit
 *   headings that repeated them: now the Polos pool on `GET /me/entitlement`.
 * - Bottoms rows 4 to 6 shown by FT / PT / LAX: now the Bottoms pool's remaining units.
 * - Outerwear rows shown by the cold-weather group: now an open winter pool.
 * - The `HZ` / `DT` SKU suffix from the brand groups: now `/me/profile` brand.
 * - Four51's per-group catalog: now `GET /me/catalog`. A product shows only if it matches
 *   an entry, and is disabled when the entry is not orderable.
 *
 * Pure functions. The browser gets them as the `KitRules` constant (and
 * `window.HzKitRules`); node gets them through `module.exports` (tests/kitRules.test.js).
 */
(function(root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.HzKitRules = api;
    if (root.four51 && root.four51.app) root.four51.app.constant('KitRules', api);
  }
})(typeof window !== 'undefined' ? window : null, function() {

  function lower(s) { return typeof s === 'string' ? s.trim().toLowerCase() : ''; }
  function num(n) { return typeof n === 'number' && isFinite(n) ? Math.max(0, Math.floor(n)) : 0; }

  function findPool(pools, names) {
    for (var i = 0; i < (pools || []).length; i++) {
      if (pools[i] && names.indexOf(lower(pools[i].name)) > -1) return pools[i];
    }
    return null;
  }

  function findCategory(pool, re) {
    var cats = (pool && pool.categories) || [];
    for (var i = 0; i < cats.length; i++) {
      if (cats[i] && re.test(cats[i].name || '')) return cats[i];
    }
    return null;
  }

  /**
   * Short and long sleeve polos to add, from the Polos pool's remaining units.
   *
   * The pool is shared by both categories. When the kit sets a per-category ceiling
   * (`categories[].maxQuantity`) short sleeves take theirs first and long sleeves get
   * what is left, each within its ceiling. With no ceilings the remaining units split the
   * way every kit has: two long sleeves in five, rounded (5 -> 3+2, 3 -> 2+1, 6 -> 4+2).
   */
  function poloCounts(entitlement) {
    var pools = entitlement && entitlement.pools;
    var polos = findPool(pools, ['polos', 'tops']);
    var remaining = num(polos && polos.remaining);
    if (!remaining) return { ss: 0, ls: 0, total: 0 };

    var ssCat = findCategory(polos, /short\s*sleeve/i);
    var lsCat = findCategory(polos, /long\s*sleeve/i);
    var ssMax = ssCat && typeof ssCat.maxQuantity === 'number' ? num(ssCat.maxQuantity) : null;
    var lsMax = lsCat && typeof lsCat.maxQuantity === 'number' ? num(lsCat.maxQuantity) : null;

    var ss, ls;
    if (ssMax !== null || lsMax !== null) {
      ss = Math.min(ssMax === null ? remaining : ssMax, remaining);
      ls = Math.min(lsMax === null ? remaining - ss : lsMax, remaining - ss);
    } else {
      ls = Math.round(remaining * 2 / 5);
      ss = remaining - ls;
    }
    return { ss: ss, ls: ls, total: ss + ls };
  }

  /** Bottoms left to choose: how many bottoms rows to show (the view has six). */
  function bottomsCount(entitlement) {
    var pools = entitlement && entitlement.pools;
    return num((findPool(pools, ['bottoms']) || {}).remaining);
  }

  var WINTER_NAME = /outerwear|winter|parka|beanie/i;

  /**
   * Outerwear: show the rows when a winter pool is open and has units left. When it is
   * shut for the season, `opensOn` says when it returns.
   */
  function outerwear(entitlement) {
    var pools = (entitlement && entitlement.pools) || [];
    var closed = (entitlement && entitlement.seasonalClosed) || [];
    var open = null;
    for (var i = 0; i < pools.length; i++) {
      var p = pools[i];
      if (p && (p.winter === true || WINTER_NAME.test(p.name || ''))) { open = p; break; }
    }
    if (open) return { show: num(open.remaining) > 0, remaining: num(open.remaining), opensOn: null };
    for (var j = 0; j < closed.length; j++) {
      if (closed[j] && WINTER_NAME.test(closed[j].poolName || '')) {
        return { show: false, remaining: 0, opensOn: closed[j].opensOn || null };
      }
    }
    return { show: false, remaining: 0, opensOn: null };
  }

  /** Everything the kit picker reads, in one object for the scope (`kit`). */
  function kitCounts(entitlement) {
    var polos = poloCounts(entitlement);
    return {
      loaded: !!entitlement,
      ssPolos: polos.ss,
      lsPolos: polos.ls,
      polos: polos.total,
      bottoms: bottomsCount(entitlement),
      outerwear: outerwear(entitlement)
    };
  }

  /** SKU suffix from `/me/profile` brand: `DT` for Dollar/Thrifty, `HZ` otherwise. */
  function brandSuffix(brand) {
    var b = lower(brand);
    return b === 'dollar/thrifty' || b === 'dollar' || b === 'thrifty' ? 'DT' : 'HZ';
  }

  /**
   * The `/me/catalog` entry for a Four51 InteropID: the entry whose `sku` equals it or is
   * a prefix of it followed by `-`, case-insensitive, longest `sku` winning. Same rule as
   * the API's cart/resolve-product.ts. Null when nothing matches.
   */
  function matchCatalog(interopId, catalog) {
    var id = lower(interopId);
    if (!id) return null;
    var products = (catalog && catalog.products) || [];
    var best = null;
    for (var i = 0; i < products.length; i++) {
      var sku = lower(products[i] && products[i].sku);
      if (!sku) continue;
      if (id === sku || id.indexOf(sku + '-') === 0) {
        if (!best || sku.length > lower(best.sku).length) best = products[i];
      }
    }
    return best;
  }

  /**
   * Whether a product may be shown and ordered.
   *
   * - No entry: hidden (not in this person's catalog: other brand, unmapped).
   * - `champion_only`: only in a Champion's own cart, never on-behalf. The API already
   *   leaves these out otherwise; this holds the line if it ever does not.
   * - Otherwise shown, and orderable as the entry says.
   */
  function visibility(interopId, catalog) {
    var entry = matchCatalog(interopId, catalog);
    if (!entry) return { show: false, orderable: false, entry: null };
    if (entry.kind === 'champion_only' && !(catalog.champion && !catalog.onBehalf)) {
      return { show: false, orderable: false, entry: entry };
    }
    return { show: true, orderable: entry.orderable === true, entry: entry };
  }

  /**
   * Filter a Four51 product list by `/me/catalog`. Returns a new array of the shown
   * products, each marked `hzOrderable` (and `hzRemaining` for allocation items).
   * With no catalog (API off or failed) the list comes back unchanged: the server-side
   * cart gate is the authority, and an empty store is worse than an unfiltered one.
   */
  function applyCatalog(products, catalog) {
    if (!Array.isArray(products)) return [];
    if (!catalog || !Array.isArray(catalog.products)) return products.slice();
    var out = [];
    for (var i = 0; i < products.length; i++) {
      var p = products[i];
      var v = visibility(p && p.InteropID, catalog);
      if (!v.show) continue;
      p.hzOrderable = v.orderable;
      p.hzRemaining = v.entry && typeof v.entry.remaining === 'number' ? v.entry.remaining : null;
      out.push(p);
    }
    return out;
  }

  /** Split kit lines into those the catalog allows and those it does not. */
  function splitOrderable(interopIds, catalog) {
    var ok = [], refused = [];
    (interopIds || []).forEach(function(id) {
      if (!catalog || !Array.isArray(catalog.products)) { ok.push(id); return; }
      (visibility(id, catalog).orderable ? ok : refused).push(id);
    });
    return { ok: ok, refused: refused };
  }

  var LINE_POLICIES = ['off', 'report', 'enforce'];

  /**
   * The cart line policy from `GET /me/catalog` (`cartLinePolicy`): `off`, `report` or
   * `enforce`. The API refuses unmapped, other-brand and Champion-only lines only in
   * `enforce`. Missing (an API from before the field) or unknown reads as `report`, the
   * API's own default, which changes nothing in the theme.
   */
  function linePolicy(catalog) {
    var mode = catalog && catalog.cartLinePolicy;
    return LINE_POLICIES.indexOf(mode) > -1 ? mode : 'report';
  }

  /**
   * Which kit lines to send to the cart, and which to leave out with the theme's notice.
   *
   * - A line the catalog has but cannot order now (no units left) is always left out.
   * - A line outside this person's catalog (no entry: unmapped or the other brand; or a
   *   Champion-only item where it is not allowed) is what the cart line policy covers.
   *   In `off` and `report` it is left out, exactly as before this field existed. In
   *   `enforce` it is sent, so the API refuses it and the shopper reads the API's own words
   *   (the refusal `Message`, which the cart save already shows verbatim).
   *
   * Returns `{ send, drop, mode }`, each list in the order given.
   */
  function splitKitLines(interopIds, catalog) {
    var mode = linePolicy(catalog);
    var send = [], drop = [];
    (interopIds || []).forEach(function(id) {
      if (!catalog || !Array.isArray(catalog.products)) { send.push(id); return; }
      var v = visibility(id, catalog);
      if (v.orderable) send.push(id);
      else if (mode === 'enforce' && !v.show) send.push(id);
      else drop.push(id);
    });
    return { send: send, drop: drop, mode: mode };
  }

  return {
    poloCounts: poloCounts,
    bottomsCount: bottomsCount,
    outerwear: outerwear,
    kitCounts: kitCounts,
    brandSuffix: brandSuffix,
    matchCatalog: matchCatalog,
    visibility: visibility,
    applyCatalog: applyCatalog,
    splitOrderable: splitOrderable,
    linePolicy: linePolicy,
    splitKitLines: splitKitLines
  };
});
