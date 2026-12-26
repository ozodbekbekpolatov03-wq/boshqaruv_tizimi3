// Dashboard aqlli avtomatik yangilash (har 45 soniyada, foydalanuvchi ishlamayotganda)
(function () {
  var INTERVAL_MS = 45000;
  function shouldPause() {
    if (document.hidden) return true;
    if (document.querySelector('.modal-overlay.open')) return true;
    var active = document.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'SELECT' || active.tagName === 'TEXTAREA')) {
      return true;
    }
    var search = document.querySelector('[data-search-input]');
    if (search && search.value.trim() !== '') return true;
    return false;
  }
  function schedule() {
    setTimeout(function () {
      if (shouldPause()) {
        schedule();
        return;
      }
      location.reload();
    }, INTERVAL_MS);
  }
  schedule();
})();
