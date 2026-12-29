/**
 * What everyone but a tester sees while the store is closed: the message, Try again and
 * Sign out (decision 101). Before the first answer, only "Loading". Styles: `.hz-closed` in
 * custom.css. The message is text, never HTML.
 */
four51.app.directive('storeclosed', ['$timeout', 'StoreStatus', 'User', function($timeout, StoreStatus, User) {
  return {
    restrict: 'E',
    scope: {},
    template: [
      '<div class="hz-closed">',
        '<p class="hz-closed-wait" ng-if="!store.isKnown()" role="status">Loading the store</p>',
        '<div ng-if="store.isKnown()">',
          '<header class="hz-hd"><div class="hz-hd-bar">',
            '<span class="hz-hd-logo"><img src="https://images.hertz.com/misc/overlay/hertz-logo-black.png" alt="Hertz" /></span>',
            '<button type="button" class="hz-closed-out" ng-click="signOut()">Sign out</button>',
          '</div></header>',
          '<main class="hz-closed-main">',
            '<h1 class="hz-closed-h" tabindex="-1">Hertz uniform store</h1>',
            '<p class="hz-closed-p">{{store.message()}}</p>',
            '<p class="hz-closed-note" ng-if="store.isUnsure()">We could not reach the store just now.</p>',
            '<button type="button" class="hz-closed-btn" ng-click="again()" aria-disabled="{{look.busy}}">Try again</button>',
            '<p class="hz-closed-status" role="status">{{look.said}}</p>',
          '</main>',
        '</div>',
      '</div>'
    ].join(''),
    link: function(scope, element) {
      scope.store = StoreStatus;
      scope.look = { busy: false, said: '' };

      scope.again = function() {
        if (scope.look.busy) return;
        scope.look = { busy: true, said: 'Checking' };
        StoreStatus.check(true).then(function() {
          scope.look = { busy: false, said: StoreStatus.isUnsure() ? 'Still no answer. Please try again in a minute.' : 'The store is not open yet.' };
        });
      };
      scope.signOut = function() { User.logout(); };

      // The page just changed under them: say so to a screen reader, and start the keyboard here.
      scope.$watch('store.isKnown()', function(known) {
        if (known) $timeout(function() {
          var h = element[0].querySelector('.hz-closed-h');
          if (h) h.focus();
        });
      });
    }
  };
}]);
