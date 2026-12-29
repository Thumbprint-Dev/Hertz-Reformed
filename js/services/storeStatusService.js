/**
 * Whether the person signed in may use the store right now (decision 101).
 *
 * index.html shows the store only while `isOpen()`; until the first answer it shows neither
 * the store nor the message, so there is no flash of either. Asked again on navigation, so a
 * tab that was open when the store closed gets the message on its next page. The rules are in
 * js/storeRules.js; who is a tester is never known here, only "open" or "closed".
 */
four51.app.factory('StoreStatus', ['$q', '$timeout', 'AllocationConfig', 'Allocation', 'Security', 'StoreRules',
  function($q, $timeout, AllocationConfig, Allocation, Security, StoreRules) {
    var RECHECK_MS = 15 * 1000;

    var who = null;       // the Four51 session the rest is about
    var answer = null;    // the last real answer for them
    var shown = null;     // what the page goes by: { open, message, unsure }, null before the first
    var askedAt = 0;
    var asking = null;

    /** A different person signed in, in this tab: nothing known about the last one counts. */
    function current() {
      var auth = Security.auth();
      if (auth !== who) { who = auth; answer = null; shown = null; askedAt = 0; asking = null; }
      return auth;
    }

    function check(force) {
      if (!AllocationConfig.enabled || !Security.isAuthenticated()) return $q.when();
      var auth = current();
      if (asking) return asking;
      if (!force && Date.now() - askedAt < RECHECK_MS) return $q.when();
      askedAt = Date.now();

      var done = $q.defer();
      function goOn() { shown = StoreRules.withoutAnswer(answer, AllocationConfig.closedUntil, Date.now()); }
      function finish() { $timeout.cancel(timer); if (asking === done.promise) asking = null; done.resolve(); }
      // Goes on without an answer; one that comes later still counts.
      var timer = $timeout(function() {
        if (auth === who) goOn();
        finish();
      }, StoreRules.waitMs(AllocationConfig.closedUntil, Date.now()));

      asking = done.promise;
      Allocation.storeStatus().then(StoreRules.read, function() { return null; }).then(function(a) {
        if (auth === who) {
          if (a) { answer = a; shown = { open: a.open, message: a.message, unsure: false }; }
          else goOn();
        }
        finish();
      });
      return done.promise;
    }

    return {
      check: check,
      isOpen: function() {
        if (!AllocationConfig.enabled) return true;
        current();
        return !!shown && shown.open;
      },
      /** False until there is something to say: the page shows "Loading" meanwhile. */
      isKnown: function() { current(); return !!shown; },
      isUnsure: function() { return !!shown && shown.unsure; },
      message: function() { return (shown && shown.message) || AllocationConfig.closedMessage; }
    };
  }]);

four51.app.run(['$rootScope', 'Security', 'StoreStatus', function($rootScope, Security, StoreStatus) {
  $rootScope.$on('$routeChangeStart', function() { StoreStatus.check(); });
  // Signing in, in this tab, without a navigation.
  $rootScope.$watch(function() { return Security.isAuthenticated() && Security.auth(); }, function(auth) {
    if (auth) StoreStatus.check();
  });
}]);
