/**
 * Where the allocation API lives.
 *
 * One place to change it, because it differs per environment and must never be guessed
 * from `window.location` — the storefront is served by Four51, our API is not.
 *
 * `enabled: false` is the safe default and the whole point of this file. Everything the
 * allocation integration adds is behind it, so the theme ships and runs exactly as it does
 * today until someone deliberately turns it on. Two things have to be true first:
 *
 *   1. The API is reachable from a browser at all. Cloud Run currently grants
 *      `run.invoker` only to the scheduler service account, so a browser gets a 403 after
 *      a perfectly successful deploy (open decision 44).
 *   2. Four51 API credentials exist, so `POST /auth/session` can resolve a session token
 *      to an employee rather than throwing (open decision B2).
 *
 * Neither is a code problem and neither is fixed here. Until both are settled, leaving
 * this false means the allocation panel simply does not render.
 *
 * ## hertzsandbox on production
 *
 * One setting, `sandboxOnProduction`, points the hertzsandbox store (and only that store) at
 * the production API, to check production before launch:
 *
 *   true    hertzsandbox calls `productionBaseUrl`, with the testing shim off
 *   false   hertzsandbox calls the test API, as every other store does
 *
 * Nothing else has to change either way: the shim follows the setting, because production
 * refuses it. Every other store ignores the setting. `pick` below is the whole rule;
 * tests/allocationConfig.test.js holds it.
 */
(function(root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && root.four51 && root.four51.app) {
    root.four51.app.constant('AllocationConfig', api.pick(api.SETTINGS, root.four51.apiName()));
  }
})(typeof window !== 'undefined' ? window : null, function() {
  'use strict';

  var SETTINGS = {
    enabled: true,

    // hertzsandbox only: true = the production API, false = the test API. See the top of the file.
    sandboxOnProduction: true,

    // The production API: `terraform output api_url` in infra/envs/prod (Hertz-Database).
    // No trailing slash. Used only when sandboxOnProduction is true.
    productionBaseUrl: 'https://allocation-api-q3q72xktta-uc.a.run.app',

    // No trailing slash. The test environment's Cloud Run URL.
    baseUrl: 'https://allocation-api-lcenhqeh3q-uc.a.run.app',

    /**
     * The days the store is meant to be closed: 'YYYY-MM-DD', or '' for never.
     *
     * Whether the store is open is the API's to say (HR Feed Admin > Settings > Store open or
     * closed), and Trevor opens it there with no change here. This date only decides what
     * happens when the API gives NO answer:
     *
     *   before this date (midnight in New York)   the message, and a Try again button
     *   from this date on, or ''                  the store, as always (decision 79)
     *
     * Set it a day or more after the planned opening, and it stops mattering by itself. This
     * file is public: only a date goes here, never who may get in. See js/storeRules.js.
     */
    closedUntil: '',

    // Shown only when there is no answer, so the API's own message is not known.
    closedMessage: "We're getting the new Hertz uniform store ready. It opens soon. Please check back.",

    // Our session token is short-lived by design (15 minutes). Re-exchange a little early
    // rather than letting a request fail and retry.
    tokenRefreshSeconds: 780,

    /**
     * TESTING SHIM. Authenticate as whoever is signed in, via the API's local auth stub.
     *
     * Why it exists: until Four51 API credentials are available, the deployed service runs
     * its local auth stub, which resolves `local:<username>` and cannot resolve a real
     * Four51 session token at all. Without this there is no way to exercise the integration
     * end to end against the real storefront.
     *
     * It used to be a fixed string — `local:web-htz` — which meant *every* visitor acted as
     * that one employee no matter who signed in. That made a second test account
     * impossible: a Champion would log in and see the first employee's allocation.
     * It now sends the signed-in Four51 username, so the person at the keyboard is the
     * person the API sees.
     *
     * What it costs: the username is asserted by the browser rather than proven. It is
     * bounded on the server by LOCAL_TOKEN_ALLOWLIST, which names the handful of test logins
     * the stub will resolve and refuses everything else — so the exposure is a synthetic
     * test account, not an arbitrary one. That is an acceptable trade on a sandbox holding
     * generated data and an unacceptable one anywhere near real employees.
     *
     * `true` reads the signed-in username. A **string** pins that username instead, which is
     * the escape hatch for when Four51 reports something the server allowlist does not
     * expect — a site-prefixed login, say — so a test is never blocked on working that out:
     *
     *     localAuthShim: 'web-htz'
     *
     * MUST be false before any real HR feed lands. Leaving it on is the difference between a
     * test fixture and an impersonation endpoint.
     */
    localAuthShim: true
  };

  /** The settings a store runs with. `apiName` is Four51's name for the store, from its URL. */
  function pick(settings, apiName) {
    var out = {};
    Object.keys(settings).forEach(function(k) { out[k] = settings[k]; });
    if (settings.sandboxOnProduction === true && String(apiName).toLowerCase() === 'hertzsandbox') {
      out.baseUrl = settings.productionBaseUrl;
      out.localAuthShim = false;
    }
    return out;
  }

  return { SETTINGS: SETTINGS, pick: pick };
});
