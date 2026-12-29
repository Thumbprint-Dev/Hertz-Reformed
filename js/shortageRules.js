/**
 * Out of stock does not hold up the rest of the order (decision 100, Monika, 28 Dec 2026).
 *
 * "Employees should order available items now and return to place orders for the remaining
 * items once inventory is replenished." The whole allocation is still required (decision 53),
 * except the units nobody can order now: every size in a pool is out, or the size this person
 * needs is. This works out how many units that is. js/services/shortageService.js asks Four51
 * and the API; js/controllers/allocationCtrl.js and js/allocationGate.js use the answer.
 *
 * The rule that keeps it honest: only an answered count can make something short. A lookup
 * that failed, a product with no count, and a size that is not in Four51 at all are "not
 * known", and a pool that is not known stays required, as before.
 *
 * Nothing here says when stock may be back: nobody knows (Trevor, 27 Dec 2026).
 *
 * Pure functions, no Angular, the same shape as js/stockRules.js.
 */
(function(root, factory) {
  var node = typeof module === 'object' && module.exports;
  var api = factory(node ? require('./stockRules.js') : root.HzStockRules);
  if (node) module.exports = api;
  if (root) {
    root.HzShortageRules = api;
    if (root.four51 && root.four51.app) root.four51.app.constant('ShortageRules', api);
  }
})(typeof window !== 'undefined' ? window : null, function(StockRules) {

  var LABELS = { M: "Men's ", W: "Women's ", MAT: 'Maternity ' };

  /**
   * Who a garment is cut for, from its id: 'M', 'W', 'MAT' (maternity) or '' (everyone).
   * Maternity is its own cut, so nobody is told to take a maternity top because the size they
   * need is out.
   */
  function fitOf(productId) {
    var id = String(productId || '').toUpperCase();
    if (/^(HTZ-)?MAT/.test(id)) return 'MAT';
    if (/-M-/.test(id)) return 'M';
    if (/-W-/.test(id)) return 'W';
    return '';
  }

  /** A cut for everyone covers men's and women's sizes too. */
  function covers(need, product, sizes) {
    var fit = fitOf(product.productId);
    if (fit !== need.fit && !(fit === '' && need.fit !== 'MAT')) return false;
    return sizes.some(function(s) { return StockRules.key(s) === StockRules.key(need.size); });
  }

  function productsOf(pool) {
    var out = [];
    ((pool && pool.categories) || []).forEach(function(c) {
      (c.products || []).forEach(function(p) { out.push(p); });
    });
    return out;
  }

  /**
   * The sizes a person can say they need from this pool, `[{ key, fit, size, label }]`.
   * "Men's L" where the pool has more than one cut, "L" where it has one. A cut for everyone
   * is listed on its own only for sizes no other cut has, since `covers` counts it already.
   */
  function sizeChoices(pool, sizesOf) {
    var seen = {};
    var out = [];
    var fits = {};
    function add(fit, size) {
      var key = fit + '|' + StockRules.key(size);
      if (seen[key]) return;
      seen[key] = true;
      fits[fit] = true;
      out.push({ key: key, fit: fit, size: size });
    }
    var products = productsOf(pool);
    products.forEach(function(p) {
      var fit = fitOf(p.productId);
      if (fit) sizesOf(p).forEach(function(size) { add(fit, size); });
    });
    products.forEach(function(p) {
      if (fitOf(p.productId)) return;
      sizesOf(p).forEach(function(size) {
        if (!seen['M|' + StockRules.key(size)] && !seen['W|' + StockRules.key(size)]) add('', size);
      });
    });
    var many = Object.keys(fits).length > 1;
    ['M', 'W', '', 'MAT'].forEach(function(fit, rank) {
      out.forEach(function(o) { if (o.fit === fit) o.rank = rank; });
    });
    // Array.sort is not stable everywhere, so the original order is part of the comparison.
    out.forEach(function(o, i) { o.at = i; });
    out.sort(function(a, b) { return a.rank - b.rank || a.at - b.at; });
    return out.map(function(o) {
      return { key: o.key, fit: o.fit, size: o.size, label: (many ? LABELS[o.fit] || '' : '') + o.size };
    });
  }

  /** The chains of everything in the pool that could fill `need` (null: anything in it). */
  function chainsFor(pool, need, sizesOf, chainOf) {
    var rows = [];
    productsOf(pool).forEach(function(p) {
      var run = sizesOf(p);
      if (need && !covers(need, p, run)) return;
      var sizes = need ? run.filter(function(s) { return StockRules.key(s) === StockRules.key(need.size); })
                       : (run.length ? run : [null]);
      sizes.forEach(function(size) {
        rows.push({ productId: p.productId, size: size, links: chainOf(p.productId, size) });
      });
    });
    return rows;
  }

  /** Every product id in those chains, once. */
  function idsOf(rows) {
    var seen = {};
    var out = [];
    rows.forEach(function(r) {
      r.links.forEach(function(l) {
        var k = StockRules.key(l.id);
        if (!seen[k]) { seen[k] = true; out.push(l.id); }
      });
    });
    return out;
  }

  /**
   * Units Four51 can still supply across these chains: a number, Infinity when one of them
   * has no count, or null when an answer is missing. An id two sizes share counts once.
   */
  function supply(rows, stock) {
    var seen = {};
    var total = 0;
    var unknown = rows.length === 0;
    rows.forEach(function(r) {
      r.links.forEach(function(link) {
        var k = StockRules.key(link.id);
        if (seen[k]) return;
        seen[k] = true;
        var s = stock && stock[k];
        if (!s || s.state === 'failed') { unknown = true; return; }
        if (s.state === 'untracked') { if (link.role === 'offered') total = Infinity; return; }
        if (s.state === 'missing') { if (link.role === 'offered') unknown = true; return; }
        total += Math.max(0, s.qty);
      });
    });
    if (total === Infinity) return Infinity;
    return unknown ? null : total;
  }

  /**
   * Units one Add to cart can take from these chains. A line is one id, never split, so a
   * size gives what its best id has; the rest is asked for at checkout, where `supply` counts.
   */
  function addable(rows, stock) {
    var all = supply(rows, stock);
    if (all === null || all === Infinity) return all;
    var best = 0;
    rows.forEach(function(r) { best += StockRules.sizeState(r.links, stock).max || 0; });
    return Math.min(all, best);
  }

  /** Of `left` units still to take, how many cannot be had when `have` are left to buy. */
  function shortBy(left, have) {
    if (have === null || have === Infinity) return 0;
    return Math.max(0, left - Math.max(0, have));
  }

  /**
   * How a pool stands: `{ short, bySize }`.
   *
   *   left         units still to take
   *   inPool       units anyone can still buy from the pool (null: not known)
   *   inSize       the same in the size this person needs; undefined when none was named
   *
   * `bySize` is true when it is the size, not the whole pool, that is out.
   */
  function shortage(left, inPool, inSize) {
    var all = shortBy(left, inPool);
    var size = inSize === undefined ? 0 : shortBy(left, inSize);
    return { short: Math.max(all, size), bySize: size > all };
  }

  /** "2 Tops (size Men's L)" */
  function line(row) { return row.quantity + ' ' + row.name + (row.size ? ' (size ' + row.size + ')' : ''); }

  function joined(parts) {
    return parts.length < 2 ? parts.join('') : parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1];
  }

  /** What is out, order the rest, come back. Never a date. */
  function advice(onBehalf) {
    return 'Order the other items now. What is out of stock stays on ' +
      (onBehalf ? 'this employee\u2019s' : 'your') + ' allocation, so come back and order it later.';
  }

  return {
    fitOf: fitOf,
    productsOf: productsOf,
    sizeChoices: sizeChoices,
    chainsFor: chainsFor,
    idsOf: idsOf,
    supply: supply,
    addable: addable,
    shortage: shortage,
    line: line,
    joined: joined,
    advice: advice
  };
});
