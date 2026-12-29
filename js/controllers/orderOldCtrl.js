/**
 * One order from the old Hertz store, read only (Trevor, 27 Dec 2026).
 *
 * Built from our record (`GET /me/old-orders?order=<number>`), which holds the number, the day,
 * the status and the items, and nothing about price, address or shipping. The API answers only
 * for the signed-in person, and says the same of an order that is not theirs as of one that does
 * not exist, so both read "Order not found". No answer at all is a different thing and says so.
 */
four51.app.controller('OrderOldCtrl', ['$scope', '$routeParams', '$timeout', 'Allocation',
  function($scope, $routeParams, $timeout, Allocation) {
    $scope.old = { loading: true, order: null, missing: false, failed: false };

    $scope.old.units = function() {
      var n = 0;
      angular.forEach(($scope.old.order && $scope.old.order.lines) || [], function(l) { n += l.quantity || 0; });
      return n;
    };

    function failed() {
      if (!$scope.old.loading) return;
      $scope.old.loading = false;
      $scope.old.failed = true;
    }
    if (!Allocation.isEnabled()) return failed();

    // The request has no time limit of its own, and the page must not wait for ever.
    $timeout(failed, 10000);
    Allocation.oldOrders($routeParams.number)
      .then(function(res) {
        $scope.old.order = ((res && res.orders) || [])[0] || null;
        $scope.old.missing = !$scope.old.order;
        $scope.old.failed = false;
        $scope.old.loading = false;
      })
      .catch(failed);
  }]);
