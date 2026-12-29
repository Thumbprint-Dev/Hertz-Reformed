four51.app.controller('Four51Ctrl', ['$scope', '$route', '$location', 'Punchout', '$451', 'User', 'Order', 'Security', 'OrderConfig', 'Category', 'AppConst','XLATService', 'GoogleAnalytics', 'OrderSearchCriteria', 'SpendingAccount', '$q', 'Allocation', 'AllocationFlags', 'StoreStatus',
function ($scope, $route, $location, Punchout, $451, User, Order, Security, OrderConfig, Category, AppConst, XLATService, GoogleAnalytics, OrderSearchCriteria, SpendingAccount, $q, Allocation, AllocationFlags, StoreStatus) {
	$scope.AppConst = AppConst;
	$scope.scroll = 0;
	$scope.isAnon = $451.isAnon; //need to know this before we have access to the user object
	$scope.Four51User = Security;
	$scope.StoreStatus = StoreStatus; // index.html shows the store only while this says open
	if ($451.isAnon && !Security.isAuthenticated()) {
		User.login(function () {
			$route.reload();
		});
	}

	// fix Bootstrap fixed-top and fixed-bottom from jumping around on mobile input when virtual keyboard appears
	if ($(window).width() < 960) {
		$(document)
			.on('focus', ':input:not("button")', function (e) {
				$('.navbar-fixed-bottom, .headroom.navbar-fixed-top').css("position", "relative");
			})
			.on('blur', ':input', function (e) {
				$('.navbar-fixed-bottom, .headroom.navbar-fixed-top').css("position", "fixed");
			});
	}
	

	// http://stackoverflow.com/questions/12592472/how-to-highlight-a-current-menu-item-in-angularjs
    $scope.isActive = function(path) {
        var cur_path = $location.path().replace('/', '');
        var result = false;

        if (path instanceof Array) {
            angular.forEach(path, function(p) {
                if (p == cur_path && !result)
                    result = true;
            });
        }
        else {
            if (cur_path == path)
                result = true;
        }
        return result;
    };
    
        $scope.isActivePartialPath = function(path) {
		var cur_path = $location.path().replace('/', '');
		var result = false;

		if (path instanceof Array) {
				angular.forEach(path, function(p) {
						if ((cur_path.search(p) >= 0) && !result)
								result = true;
				});
		}
		else {
				if (cur_path.search(path) >= 0)
						result = true;
		}
		return result;
};

    // extension of above isActive in path
    $scope.isInPath = function(path) {
        var cur_path = $location.path().replace('/', '');
        var result = false;

        if(cur_path.indexOf(path) > -1) {
            result = true;
        }
        else {
            result = false;
        }
        return result;
    };
    
    //Punchout
    $scope.PunchoutSession = Punchout.punchoutSession;

	/**
	 * Set the user flags from the allocation API (DB-only storefront: no Four51 groups).
	 *
	 * Same flag names as before, so templates are unchanged: brand from /me/profile,
	 * FT/PT from its employmentType, LAX / cold / no-bottoms from /me/entitlement, and
	 * Champion / Insights from the session's roles. Each call may fail on its own; its
	 * flags are then false. `allocationFlagsLoaded` turns true once, either way, for code
	 * that has to wait for the brand (the category fan-out).
	 */
	function loadAllocationFlags() {
		if (!Allocation.isEnabled()) {
			AllocationFlags.applyFlags($scope, AllocationFlags.computeFlags({}));
			$scope.allocationFlagsLoaded = true;
			return;
		}
		function orNull(p) { return p.then(null, function() { return null; }); }
		$q.all([
			orNull(Allocation.whoAmI()),
			orNull(Allocation.profile()),
			orNull(Allocation.entitlement())
		]).then(function(r) {
			var flags = AllocationFlags.computeFlags({
				roles: r[0] && r[0].roles,
				profile: r[1],
				entitlement: r[2]
			});
			AllocationFlags.applyFlags($scope, flags);
			$scope.allocationFlagsLoaded = true;
		});
	}

	function init() {
		if (Security.isAuthenticated()) {
			User.get(function (user) {
				$scope.user = user;
        $scope.adminMember = false;
                // User flags (brand, FT/PT, LAX, cold, no bottoms, Champion, Insights) come
                // from the allocation API, not from Four51 group names. See loadAllocationFlags.
                loadAllocationFlags();

                $scope.user.Culture.CurrencyPrefix = XLATService.getCurrentLanguage(user.CultureUI, user.Culture.Name)[1];
                $scope.user.Culture.DateFormat = XLATService.getCurrentLanguage(user.CultureUI, user.Culture.Name)[2];
         
        //         var setLocation = store.get('locationSet');
        // 		if (!setLocation) {
        // 		  store.set('locationSet', true)
        // 		  $location.path('catalog/adt_shop');
        // 		} 
        
    // $scope.openOrderCount = 0;
    
    // Watch for changes to openOrderCount
    // $scope.$watch('openOrderCount', function(newVal, oldVal) {
    //     if (newVal !== oldVal) {
    //         $scope.openOrderCount = newVal; // Explicitly setting again, even though it already is
    //         console.log('Four51Ctrl changed from', oldVal, 'to', newVal);
    //         console.log('Four51Ctrl openOrderCount 1', openOrderCount);
    //     }
    // });
    
    // OrderSearchCriteria.query(function(orders) {
    //     angular.forEach(orders, function(order) {
    //         if (order.DisplayName == "Open") {
    //             $scope.openOrderCount = order.Count;
    //         }
    //     });
    // });
    
    OrderSearchCriteria.query(function(orders) {
    $scope.totalOrderCount = 0;
    angular.forEach(orders, function(order) {
        $scope.totalOrderCount += order.Count;
    });
});
    
            //Punchout
            // PunchoutUser has to be resolved on every load — it drives the cart's
            // Submit button and the return-post URL. Only the landing redirect is
            // once per session, which is what punchoutconfig tracks.
            var punchoutConfigured = store.get('punchoutconfig');
            angular.forEach($scope.user.Permissions,function(permission){
                if(permission == "PunchoutUser"){
                    $scope.PunchoutUser = true;
                }
            });
            if($scope.PunchoutUser && !punchoutConfigured){
                if($scope.PunchoutSession && $scope.PunchoutSession.PunchOutOperation == 'Edit') $location.path('cart');
                else if($scope.PunchoutSession && $scope.PunchoutSession.PunchoutLandingCategory) $location.path('catalog/' + $scope.PunchoutSession.PunchoutLandingCategory);
                else if($scope.PunchoutSession && $scope.PunchoutSession.PunchoutLandingProduct) $location.path('product/' + $scope.PunchoutSession.PunchoutLandingProduct);
                store.set('punchoutconfig','true');
            }

          //SPENDING ACCOUNTS NAV
          SpendingAccount.query(function(data) {
            $scope.userSpendingAccounts = data;
          });


	            if (!$scope.user.TermsAccepted)
		            $location.path('conditions');

				if (user.CurrentOrderID) {
					Order.get(user.CurrentOrderID, function (ordr) {
						$scope.currentOrder = ordr;
						OrderConfig.costcenter(ordr, user);
					});
				}
				else
					$scope.currentOrder = null;

				if (user.Company.GoogleAnalyticsCode) {
					GoogleAnalytics.analyticsLogin(user.Company.GoogleAnalyticsCode);
				}

			});
			Category.tree(function (data) {
				$scope.tree = data;
				$scope.$broadcast("treeComplete", data);
			});
		}
	}

	try {
		trackJs.configure({
			trackAjaxFail: false
		});
	}
	catch(ex) {}

    $scope.errorSection = '';

    function cleanup() {
        Security.clear();
    }

    $scope.$on('event:auth-loginConfirmed', function(){
        $route.reload();
	});
	// Nothing of the store is loaded until it is known to be open (decision 101). Whichever
	// comes second, the route or the answer, starts it.
	var routed = false;
	$scope.$on("$routeChangeSuccess", function() {
		routed = true;
		if (StoreStatus.isOpen()) init();
	});
	$scope.$watch(function() { return StoreStatus.isOpen(); }, function(open, was) {
		if (open && !was && routed) init();
	});
    $scope.$on('event:auth-loginRequired', cleanup);
}]);
