(function () {
  var params = new URLSearchParams(window.location.search);
  var err = params.get('error');
  if (err) {
    var box = document.getElementById('login-error');
    box.textContent = 'Sign-in was cancelled or failed. Please try again.';
    box.classList.remove('hidden');
  }
})();
