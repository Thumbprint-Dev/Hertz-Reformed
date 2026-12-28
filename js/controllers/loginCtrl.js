four51.app.controller('LoginCtrl', ['$scope', '$sce', '$route', '$location', '$http', '$timeout', 'User', 
function ($scope, $sce, $route, $location, $http, $timeout, User) {
    $scope.PasswordReset = $location.search().token != null;
    var codes = ['PasswordSecurityException'];

    // Test store only: testers have no company sign-in (Trevor, 27 Dec 2026). Every other
    // store keeps SSO as its only way in. Four51 still checks the username and password.
    $scope.passwordLogin = String(four51.apiName()).toLowerCase() === 'hertzsandbox';
    $scope.loginMessage = null;
    $scope.buttonText = $scope.PasswordReset ? 'Reset Password' : "Logon";
    $scope.$on('event:auth-loginFailed', function(event, message) {
        $scope.loginMessage = message;
    });

    // build a post method for password reset
    $scope.login = function() {
        $scope.loginMessage = null;
        // need to reset any error codes that might be set so we can handle new ones
        angular.forEach(codes, function(c) {
            $scope[c] = null;
        });
        $scope.credentials.PasswordResetToken = $location.search().token;
        $scope.PasswordReset ? _reset() : _login();
    };

    var _reset = function() {
        User.reset($scope.credentials,
            function(user) {
                $timeout(function() {
                    delete $scope.PasswordReset;
                    delete $scope.credentials;
                    $scope.buttonText = "Logon";
                    $location.path('catalog');
                });
            },
            function(ex) {
                $timeout(function() {
                    $scope.loginMessage = $sce.trustAsHtml(ex.Message);
                });
            }
        );
    };

    var _login = function() {
        // Wrap the callback-based function in a promise
        return new Promise((resolve, reject) => {
            User.login($scope.credentials, function(data) {
                $timeout(function() {
                    if ($scope.credentials.Email) {
                        $scope.loginMessage = data.LogonInfoSent;
                        $scope.EmailNotFoundException = false;
                        $scope.showEmailHelp = false;
                    }
                    // Assume user data is part of the login response
                    $scope.user = data.user || data; // Adjust as needed based on actual response
                    resolve(data);
                });
            }, function(ex) {
                $timeout(function() {
                    $scope.credentials = {};
                    $scope[ex.Code.text] = true;
                    $scope.loginMessage = ex.Message || "User name and password not found";
                    if (ex.Code.is('PasswordSecurity'))
                        $scope.loginMessage = $sce.trustAsHtml(ex.Message);
                    if (ex.Code.is('EmailNotFoundException') && $scope.credentials.Email)
                        $scope.loginMessage = $sce.trustAsHtml(ex.Detail);
                    $scope.credentials.Username = null;
                    $scope.credentials.Password = null;
                    $scope.credentials.CurrentPassword = null;
                    $scope.credentials.NewPassword = null;
                    $scope.credentials.ConfirmPassword = null;
                });
                reject(ex);
            });
        })
        .then(function(data) {
            // Ensure $scope.user is defined
            return new Promise((resolve, reject) => {
                if ($scope.user) {
                    resolve($scope.user);
                } else {
                    reject('Error: $scope.user is undefined.');
                }
            });
        })
        .then(function(user) {
            $timeout(function() {
                delete $scope.credentials;
            });
        })
        .catch(function(error) {
            console.error(error);
            $timeout(function() {
                $scope.credentials = {};
                $scope.loginMessage = error || "User name and password not found";
            });
        });
    };
}]);
