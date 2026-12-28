/**
 * No backorders: what may be ordered, from Four51's stock counts.
 *
 * Hertz US launches with backorders off (Monika, 27 Dec 2026). A size can be ordered only
 * when one product id in its chain has enough stock for the whole quantity. The chain, in
 * the order the ids are tried:
 *
 *   1. the "sell first" id (`products[].sellFirst`, old Cintas stock, decision 54)
 *   2. the offered id, the size the picker builds
 *   3. the backup id (`products[].backup`; absent on an older API)
 *
 * What a Four51 answer means:
 *
 *   in         a count above zero
 *   out        a count of zero or less
 *   untracked  no count, or inventory switched off. The offered id stays orderable; an id
 *              tried first or as a backup is not used on an unknown count.
 *   missing    Four51 has no such product
 *   failed     the lookup did not answer. Never sold: "could not check, try again".
 *
 * Pure functions, no Angular. The browser gets them as the `StockRules` constant (and
 * `window.HzStockRules`); node gets them through `module.exports` (tests/stockRules.test.js).
 * The lookups themselves are in js/services/stockService.js.
 */
(function(root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.HzStockRules = api;
    if (root.four51 && root.four51.app) root.four51.app.constant('StockRules', api);
  }
})(typeof window !== 'undefined' ? window : null, function() {

  /**
   * RESTOCK DATES GO HERE. Nothing supplies them yet, so this returns '' and no page says
   * anything about when a size is back. When there is a source, return a sentence for the
   * product id (for example "Expected back March 3.") and it appears after every out of
   * stock message and on the picker.
   */
  function restockNote(productId) { // eslint-disable-line no-unused-vars
    return '';
  }

  var ADVICE = 'Choose another size or style, or check back later.';
  var CART_ADVICE = 'Remove it from your cart, then choose another size or style, or check back later.';
  var TRY_AGAIN = 'We could not check stock just now. Please try again in a moment.';

  function key(id) { return String(id || '').toUpperCase(); }
  function isNumber(n) { return typeof n === 'number' && isFinite(n); }

  /** A Four51 product (or variant) as `{ state, qty }`. */
  function read(item) {
    if (!item) return { state: 'missing', qty: 0 };
    if (item.InventoryEnabled === false || !isNumber(item.QuantityAvailable)) {
      return { state: 'untracked', qty: null };
    }
    var n = Math.floor(item.QuantityAvailable);
    return { state: n > 0 ? 'in' : 'out', qty: n };
  }

  /** The ids to try for an offered size, in order. Maps are keyed by upper-case offered id. */
  function chain(offeredId, sellFirst, backup) {
    var k = key(offeredId);
    var out = [];
    var seen = {};
    function push(id, role) {
      if (!id || seen[key(id)]) return;
      seen[key(id)] = true;
      out.push({ id: id, role: role });
    }
    // The offered id is claimed first so a pair that names it again cannot move it.
    seen[k] = true;
    if (sellFirst) push(sellFirst[k], 'first');
    out.push({ id: offeredId, role: 'offered' });
    if (backup) push(backup[k], 'backup');
    return out;
  }

  function stockOf(stock, id) { return (stock && stock[key(id)]) || null; }

  /** Units this chain link can supply: a number, Infinity (untracked offered id), or null (not known). */
  function supply(link, stock) {
    var s = stockOf(stock, link.id);
    if (!s || s.state === 'failed') return null;
    if (s.state === 'untracked') return link.role === 'offered' ? Infinity : 0;
    if (s.state === 'missing') return 0;
    return Math.max(0, s.qty);
  }

  /**
   * How a size reads in the picker: `{ state, max }`.
   *
   * `out` only when every id was answered and none has stock. Anything not answered yet is
   * `unknown` and stays selectable, because Add to cart asks again. A size whose offered id
   * is not in Four51 at all is `unknown` too: that is a catalogue gap, which Add to cart
   * names, not a stock shortage.
   */
  function sizeState(links, stock) {
    var max = 0;
    var unknown = false;
    links.forEach(function(link) {
      var n = supply(link, stock);
      if (n === null) { unknown = true; return; }
      var s = stockOf(stock, link.id);
      if (link.role === 'offered' && s.state === 'missing') unknown = true;
      if (n > max) max = n;
    });
    // An unanswered id could hold more than the ones that did answer, so no ceiling is claimed.
    if (max > 0) return { state: 'in', max: unknown ? null : max };
    return unknown ? { state: 'unknown', max: null } : { state: 'out', max: 0 };
  }

  /**
   * Which id to order `qty` of. One id covers the whole line; a line is never split.
   *
   * `taken` holds units earlier lines of the same selection have claimed, by upper-case id,
   * and is updated on success, so two lines cannot both be given the last unit.
   *
   * Returns `{ status, id, max }`: `ok`, `out`, `failed` (an id that might have covered it
   * could not be checked) or `missing` (the offered id is not in Four51, nothing else covers).
   */
  function pick(links, qty, stock, taken) {
    taken = taken || {};
    var max = 0;
    var failed = false;
    var missing = false;
    for (var i = 0; i < links.length; i++) {
      var link = links[i];
      var n = supply(link, stock);
      if (n === null) {
        // The offered id must be answered before moving on to its backup. An id tried
        // first is skipped when unknown, as it always has been.
        failed = true;
        if (link.role === 'offered') break;
        continue;
      }
      var s = stockOf(stock, link.id);
      if (link.role === 'offered' && s.state === 'missing') missing = true;
      n -= taken[key(link.id)] || 0;
      if (n >= qty) {
        taken[key(link.id)] = (taken[key(link.id)] || 0) + qty;
        return { status: 'ok', id: link.id, max: n };
      }
      if (n > max) max = n;
    }
    if (failed) return { status: 'failed', id: null, max: null };
    if (missing && max === 0) return { status: 'missing', id: null, max: 0 };
    return { status: 'out', id: null, max: max };
  }

  /**
   * The lines of a Four51 order, grouped by what their stock is counted against.
   *
   * `held` is what Four51 has already taken out of its count for this order: the quantity
   * last saved (`OriginalQuantity`, see quantityfield.js, which adds it back the same way).
   */
  function demand(order) {
    var byId = {};
    var out = [];
    ((order && order.LineItems) || []).forEach(function(li) {
      var product = li && li.Product;
      var id = product && product.InteropID;
      var qty = Number(li && li.Quantity) || 0;
      if (!id || qty < 1) return;
      var variant = (product.IsVariantLevelInventory && li.Variant && li.Variant.InteropID) || null;
      var k = key(id) + (variant ? '|' + key(variant) : '');
      if (!byId[k]) {
        byId[k] = { key: k, id: id, variant: variant, name: product.Name || id, wanted: 0, held: 0, lines: [] };
        out.push(byId[k]);
      }
      byId[k].wanted += qty;
      byId[k].held += Number(li.OriginalQuantity) || 0;
      byId[k].lines.push(li);
    });
    return out;
  }

  /** Only what asks for more than Four51 already holds for this order: a new or raised line. */
  function increases(rows) {
    return rows.filter(function(r) { return r.wanted > r.held; });
  }

  /**
   * Check order rows against stock. Returns `{ short, failed }`, both lists of rows; `short`
   * rows carry `have`, the most this order can take. A product Four51 no longer has is
   * short with none: it cannot be shipped. Untracked passes.
   */
  function check(rows, stock) {
    var short = [];
    var failed = [];
    rows.forEach(function(r) {
      var s = stock && stock[r.key];
      if (!s || s.state === 'failed') { failed.push(r); return; }
      if (s.state === 'untracked') return;
      r.have = s.state === 'missing' ? 0 : Math.max(0, s.qty + r.held);
      if (r.have < r.wanted) short.push(r);
    });
    return { short: short, failed: failed };
  }

  /** "Men's Short Sleeve Polo, size L", or just the name for a one-size item. */
  function itemName(name, size) { return size ? name + ', size ' + size : name; }

  /** One sentence for one item: out of stock, or fewer left than asked for. */
  function shortText(name, size, wanted, have, productId) {
    var note = restockNote(productId);
    var text = have > 0
      ? itemName(name, size) + ': only ' + have + ' in stock, you chose ' + wanted + '.'
      : itemName(name, size) + ' is out of stock.';
    return note ? text + ' ' + note : text;
  }

  return {
    ADVICE: ADVICE,
    CART_ADVICE: CART_ADVICE,
    TRY_AGAIN: TRY_AGAIN,
    restockNote: restockNote,
    key: key,
    read: read,
    chain: chain,
    sizeState: sizeState,
    pick: pick,
    demand: demand,
    increases: increases,
    check: check,
    itemName: itemName,
    shortText: shortText
  };
});
