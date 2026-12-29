/**
 * Who may choose a ship-to address at checkout (DB-only storefront, PR 6).
 *
 * Rule (Trevor, 7 Dec 2026): everyone ships to ONE fixed address, their store, CS2
 * included. Only Uniform Champions choose from the Address List. Nobody types an address
 * (F2 already removed that form for everyone).
 *
 * Champion status comes from the database: the session's `champion` role, which reaches
 * the theme as `championUser` (PR 4) or, before PR 4, the `hertz/dollar/thriftyChampionUser`
 * flags. Any one of them is enough.
 *
 * Pure functions. The browser gets them as the `ShipToRules` constant; node gets them
 * through `module.exports` (tests/shipToRules.test.js).
 */
(function(root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.HzShipToRules = api;
    if (root.four51 && root.four51.app) root.four51.app.constant('ShipToRules', api);
  }
})(typeof window !== 'undefined' ? window : null, function() {

  var CHAMPION_FLAGS = ['championUser', 'hertzChampionUser', 'dollarChampionUser', 'thriftyChampionUser'];

  /** A Champion, by any of the scope flags or the session's roles. */
  function isChampion(flags, roles) {
    flags = flags || {};
    for (var i = 0; i < CHAMPION_FLAGS.length; i++) {
      if (flags[CHAMPION_FLAGS[i]] === true) return true;
    }
    return Array.isArray(roles) && roles.indexOf('champion') > -1;
  }

  /** Only a Champion may pick from the Address List (the picker, Change, multi-address). */
  function canChoose(flags, roles) {
    return isChampion(flags, roles);
  }

  /**
   * The order shows an address that is not the person's own location. Only meaningful for
   * someone who cannot choose: a Champion picking another store is the point of the picker.
   * Compared by Address List name, which the Four51 upload uses.
   */
  function mismatch(rule, address, chooser) {
    if (chooser) return false;
    return !!(rule && rule.address && rule.address.name &&
      address && address.ID && address.AddressName && address.AddressName !== rule.address.name);
  }

  /** No address on the order and no way to pick one: they must ask for one to be set up. */
  function missingFixedAddress(address, chooser) {
    return !chooser && !(address && address.ID);
  }

  return {
    isChampion: isChampion,
    canChoose: canChoose,
    mismatch: mismatch,
    missingFixedAddress: missingFixedAddress
  };
});
