/**
 * The storefront's user flags, from the allocation API instead of Four51 group names.
 *
 * ## Why
 *
 * The Hertz US store is moving to no Four51 user groups (DB-only storefront, 7 Dec 2026).
 * Four51Ctrl used to set `hertzUser`, `fulltimeUser`, `coldUser`, the three Champion flags
 * and the rest by matching `user.Groups[].Name` against literal strings. Every one of
 * those facts already lives in our database, so this computes the SAME flag names from
 * `GET /me/profile`, `GET /me/entitlement` and the session's roles. The ~97 template
 * references keep working unchanged.
 *
 * ## Shape
 *
 * Pure functions, no Angular, no network. The browser gets them as the
 * `AllocationFlags` constant (and `window.HzAllocationFlags`); node gets them through
 * `module.exports`, which is what `tests/allocationFlags.test.js` uses.
 */
(function(root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.HzAllocationFlags = api;
    if (root.four51 && root.four51.app) root.four51.app.constant('AllocationFlags', api);
  }
})(typeof window !== 'undefined' ? window : null, function() {

  /** Every flag this module owns. Each is set to a boolean, so a stale `true` never lingers. */
  var FLAG_NAMES = [
    'hertzUser', 'dollarUser', 'thriftyUser',
    'fulltimeUser', 'partimeUser',
    'laxUser', 'coldUser', 'warmUser', 'noBottomsUser',
    'championUser', 'hertzChampionUser', 'dollarChampionUser', 'thriftyChampionUser',
    'insightsUser'
  ];

  function lower(s) { return typeof s === 'string' ? s.trim().toLowerCase() : ''; }

  function hasRole(roles, role) {
    return Array.isArray(roles) && roles.indexOf(role) > -1;
  }

  /**
   * Brand from `/me/profile` (`Hertz`, `Dollar/Thrifty`; `Thrifty` is allowed for
   * completeness). Replaces the 01_Hertz / 02_Dollar/Thrifty / 03_Thrifty groups.
   */
  function brandFlags(brand) {
    var b = lower(brand);
    return {
      hertzUser: b === 'hertz',
      dollarUser: b === 'dollar/thrifty' || b === 'dollar',
      thriftyUser: b === 'thrifty'
    };
  }

  /** `FT` / `PT` from `/me/profile.employmentType`. Replaces 1_Full-Time / 2_Part-Time. */
  function employmentFlags(employmentType) {
    var t = lower(employmentType).replace(/[\s_-]/g, '');
    return {
      fulltimeUser: t === 'ft' || t === 'fulltime',
      partimeUser: t === 'pt' || t === 'parttime'
    };
  }

  /** A pool by name, case-insensitive. `Polos` also answers to `Tops`. */
  function findPool(pools, name) {
    var want = lower(name);
    var aliases = want === 'polos' || want === 'tops' ? ['polos', 'tops'] : [want];
    for (var i = 0; i < (pools || []).length; i++) {
      if (pools[i] && aliases.indexOf(lower(pools[i].name)) > -1) return pools[i];
    }
    return null;
  }

  /** What the kit grants for a pool; `remaining` when the API sent no `granted`. */
  function poolSize(pool) {
    if (!pool) return 0;
    if (typeof pool.granted === 'number') return pool.granted;
    return typeof pool.remaining === 'number' ? pool.remaining : 0;
  }

  var WINTER_NAME = /outerwear|winter|parka|beanie/i;

  /**
   * LAX, cold and no-bottoms from `/me/entitlement`.
   *
   * - laxUser: the person is on the LAX kit. The API names it in the group label
   *   (`Customer Service 1, Full Time LAX`) and the group name, from `groups.is_lax`.
   * - coldUser: a winter pool is present, open (`pools[].winter`) or shut for the season
   *   (`seasonalClosed[]`, which carries no winter flag, so it is matched by name).
   * - warmUser: an entitlement was read and has no winter pool.
   * - noBottomsUser: no Bottoms pool, or one that grants 0.
   *
   * With no entitlement (API off or failed) every flag is false: the page shows the
   * default kit rather than guessing.
   */
  function poolFlags(entitlement) {
    if (!entitlement || typeof entitlement !== 'object') {
      return { laxUser: false, coldUser: false, warmUser: false, noBottomsUser: false };
    }
    var pools = Array.isArray(entitlement.pools) ? entitlement.pools : [];
    var closed = Array.isArray(entitlement.seasonalClosed) ? entitlement.seasonalClosed : [];

    var label = (entitlement.groupLabel || '') + ' ' + (entitlement.groupName || '');
    var lax = /\bLAX\b/i.test(label);

    var cold = pools.some(function(p) { return p && (p.winter === true || WINTER_NAME.test(p.name || '')); }) ||
      closed.some(function(c) { return c && WINTER_NAME.test(c.poolName || ''); });

    var bottoms = findPool(pools, 'Bottoms');
    return {
      laxUser: lax,
      coldUser: cold,
      warmUser: !cold,
      noBottomsUser: poolSize(bottoms) <= 0
    };
  }

  /**
   * Champion and Insights from the session's `roles[]` (POST /auth/session).
   *
   * One `championUser` replaces the three brand Champion groups. The three old names stay
   * as aliases with the same value, so the 13 files that read them keep working; the
   * brand is not a Champion's limit (`champion_scope` is, server-side).
   */
  function roleFlags(roles) {
    var champion = hasRole(roles, 'champion');
    return {
      championUser: champion,
      hertzChampionUser: champion,
      dollarChampionUser: champion,
      thriftyChampionUser: champion,
      insightsUser: hasRole(roles, 'insights')
    };
  }

  /**
   * All flags at once. Any input may be null (a call that failed): its flags come back false.
   *
   * @param {{profile?: object, entitlement?: object, roles?: string[]}} src
   */
  function computeFlags(src) {
    src = src || {};
    var profile = src.profile || {};
    var out = {};
    [brandFlags(profile.brand),
     employmentFlags(profile.employmentType),
     poolFlags(src.entitlement),
     roleFlags(src.roles)].forEach(function(part) {
      Object.keys(part).forEach(function(k) { out[k] = !!part[k]; });
    });
    return out;
  }

  /** Copy computed flags onto an Angular scope (or any object). */
  function applyFlags(target, flags) {
    FLAG_NAMES.forEach(function(name) { target[name] = !!(flags && flags[name]); });
    return target;
  }

  /**
   * Route guard, by role. Returns true (allowed), false (send them away) or null (this
   * path is not guarded).
   *
   * - `/insights/`: the `insights` role (replaces the Insights group).
   * - `/address...`: a Champion, or an admin (replaces the three Champion groups).
   */
  function routeAllowed(path, roles) {
    if (!path) return null;
    if (path === '/insights/') return hasRole(roles, 'insights');
    if (path.indexOf('/address') === 0) return hasRole(roles, 'champion') || hasRole(roles, 'admin');
    return null;
  }

  return {
    FLAG_NAMES: FLAG_NAMES,
    brandFlags: brandFlags,
    employmentFlags: employmentFlags,
    poolFlags: poolFlags,
    roleFlags: roleFlags,
    computeFlags: computeFlags,
    applyFlags: applyFlags,
    routeAllowed: routeAllowed,
    findPool: findPool
  };
});
