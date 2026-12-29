/**
 * Is the store open? The rules, with no Angular in them (decision 101).
 *
 * The API answers `{ open: true }` or `{ open: false, message }` for whoever is signed in.
 * What is decided here is the rest: what counts as an answer, and what to do without one.
 * tests/storeRules.test.js holds it.
 */
(function(root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && root.four51 && root.four51.app) root.four51.app.constant('StoreRules', api);
})(typeof window !== 'undefined' ? window : null, function() {
  'use strict';

  /** Midnight in New York at the start of 'YYYY-MM-DD', or null when it is not a date.
      Standard time all year: in summer it is an hour late, which only matters in summer. */
  function startOf(day) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day || '')) return null;
    var at = Date.parse(day + 'T00:00:00-05:00');
    return isNaN(at) ? null : at;
  }

  /** Before `closedUntil`, no answer means closed. After it, or with none, it means open. */
  function closedWithoutAnswer(closedUntil, now) {
    var until = startOf(closedUntil);
    return until !== null && now < until;
  }

  /** The API's answer as `{ open, message }`, or null when it is not one. */
  function read(answer) {
    if (!answer || typeof answer !== 'object') return null;
    if (answer.open === true) return { open: true, message: null };
    if (answer.open === false) {
      return { open: false, message: typeof answer.message === 'string' && answer.message ? answer.message : null };
    }
    return null;
  }

  /**
   * What to show when no answer came. `last` is the last real answer for this person in this
   * tab, or null: someone told "closed" is not let in because the next call failed.
   */
  function withoutAnswer(last, closedUntil, now) {
    if (last && !last.open) return { open: false, message: last.message, unsure: true };
    var closed = closedWithoutAnswer(closedUntil, now);
    return { open: !closed, message: null, unsure: closed };
  }

  /** How long to wait for an answer before going on without one. Short once the store is
      live, because then a slow API must not hold up the page (decision 79). */
  function waitMs(closedUntil, now) {
    return closedWithoutAnswer(closedUntil, now) ? 10000 : 3000;
  }

  return { startOf: startOf, closedWithoutAnswer: closedWithoutAnswer, read: read, withoutAnswer: withoutAnswer, waitMs: waitMs };
});
