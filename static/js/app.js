/* Davomat — Global UI Controller (Theme, Sidebar, Modals, Toasts, Search, Confirm, Password Toggle) */
(function () {
  var THEME_KEY = 'davomat_theme';

  // ---- Theme Switcher ----
  function getPreferredTheme() {
    try {
      var saved = localStorage.getItem(THEME_KEY);
      if (saved === 'dark' || saved === 'light') return saved;
    } catch (e) {}
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    document.querySelectorAll('[data-theme-label]').forEach(function (el) {
      el.textContent = theme === 'dark' ? 'Yorug‘' : 'Tungi';
    });
    document.querySelectorAll('[data-theme-toggle]').forEach(function (btn) {
      btn.setAttribute('aria-pressed', theme === 'dark' ? 'true' : 'false');
    });
    document.querySelectorAll('[data-icon-sun]').forEach(function (el) {
      el.style.display = theme === 'dark' ? 'inline-block' : 'none';
    });
    document.querySelectorAll('[data-icon-moon]').forEach(function (el) {
      el.style.display = theme === 'dark' ? 'none' : 'inline-block';
    });
    try { localStorage.setItem(THEME_KEY, theme); } catch (e) {}
    document.dispatchEvent(new CustomEvent('davomat:theme', { detail: { theme: theme } }));
  }

  window.DavomatTheme = { get: getPreferredTheme, apply: applyTheme };

  // ---- Toast System ----
  function getToastContainer() {
    var c = document.getElementById('toast-container');
    if (!c) {
      c = document.createElement('div');
      c.id = 'toast-container';
      c.className = 'toast-container';
      c.setAttribute('aria-live', 'polite');
      document.body.appendChild(c);
    }
    return c;
  }

  window.showToast = function (text, type) {
    if (!text) return;
    type = type || 'info';
    var labels = { success: 'Tayyor:', error: 'Xato:', info: 'Eslatma:' };
    var c = getToastContainer();
    var el = document.createElement('div');
    el.className = 'toast ' + type;
    var body = document.createElement('div');
    var tag = document.createElement('span');
    tag.className = 'toast-tag';
    tag.textContent = labels[type] || '';
    body.appendChild(tag);
    body.appendChild(document.createTextNode(text));
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-close';
    btn.setAttribute('aria-label', 'Yopish');
    btn.textContent = '×';
    btn.addEventListener('click', function () { el.remove(); });
    el.appendChild(body);
    el.appendChild(btn);
    c.appendChild(el);
    setTimeout(function () {
      el.style.opacity = '0';
      el.style.transform = 'translateX(12px)';
      el.style.transition = 'opacity 180ms ease, transform 180ms ease';
      setTimeout(function () { el.remove(); }, 200);
    }, 4500);
  };

  // ---- Modal System ----
  window.openModal = function (id) {
    var m = document.getElementById(id);
    if (!m) return;
    m.classList.add('open');
    m.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    var first = m.querySelector('input:not([type=hidden]), select, textarea, button.btn-primary');
    if (first) setTimeout(function () { first.focus(); }, 60);
  };

  window.closeModal = function (id) {
    var m = id ? document.getElementById(id) : document.querySelector('.modal-overlay.open');
    if (!m) return;
    m.classList.remove('open');
    m.setAttribute('aria-hidden', 'true');
    if (!document.querySelector('.modal-overlay.open')) {
      document.body.style.overflow = '';
    }
  };

  // ---- Confirm Modal for forms with data-confirm ----
  var pendingConfirmForm = null;
  function ensureConfirmModal() {
    if (document.getElementById('confirm-modal')) return;
    var overlay = document.createElement('div');
    overlay.id = 'confirm-modal';
    overlay.className = 'modal-overlay';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.innerHTML =
      '<div class="modal-dialog" role="dialog" aria-modal="true" aria-labelledby="confirm-modal-title">' +
        '<div class="modal-head">' +
          '<h3 id="confirm-modal-title">Tasdiqlash</h3>' +
          '<button type="button" class="modal-close" data-modal-close aria-label="Yopish">×</button>' +
        '</div>' +
        '<div class="modal-body"><p id="confirm-modal-text" style="margin:0;color:var(--text-secondary);"></p></div>' +
        '<div class="modal-foot">' +
          '<button type="button" class="btn" data-modal-close>Bekor qilish</button>' +
          '<button type="button" class="btn btn-danger-solid" id="confirm-modal-ok">Tasdiqlash</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(overlay);
    overlay.querySelector('#confirm-modal-ok').addEventListener('click', function () {
      if (pendingConfirmForm) {
        var f = pendingConfirmForm;
        pendingConfirmForm = null;
        f.dataset.confirmed = '1';
        window.closeModal('confirm-modal');
        f.submit();
      }
    });
  }

  // Clear stuck button spinners on browser back/forward cache restore
  window.addEventListener('pageshow', function () {
    document.querySelectorAll('.btn-loading').forEach(function (btn) {
      btn.classList.remove('btn-loading');
      var sp = btn.querySelector('.spinner');
      if (sp) sp.remove();
    });
  });

  document.addEventListener('DOMContentLoaded', function () {
    applyTheme(getPreferredTheme());
    ensureConfirmModal();

    // Theme toggle buttons
    document.querySelectorAll('[data-theme-toggle]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
        applyTheme(cur === 'dark' ? 'light' : 'dark');
      });
    });

    // Server flash messages -> Toast notifications
    var flashEl = document.getElementById('flash-messages');
    if (flashEl) {
      try {
        var msgs = JSON.parse(flashEl.textContent || '[]');
        msgs.forEach(function (m) {
          window.showToast(m.text, m.tags || 'info');
        });
      } catch (e) {}
    }

    // Mobile sidebar drawer
    var sidebar = document.getElementById('sidebar');
    var backdrop = document.getElementById('sidebar-backdrop');
    var menuBtn = document.getElementById('menu-btn');
    function closeSidebar() {
      if (sidebar) sidebar.classList.remove('open');
      if (backdrop) backdrop.classList.remove('open');
    }
    if (menuBtn && sidebar && backdrop) {
      menuBtn.addEventListener('click', function () {
        sidebar.classList.toggle('open');
        backdrop.classList.toggle('open');
      });
      backdrop.addEventListener('click', closeSidebar);
    }

    // Delegated click handlers: modals & password visibility toggle
    document.addEventListener('click', function (e) {
      var pwBtn = e.target.closest('[data-pw-toggle]');
      if (pwBtn) {
        var target = document.getElementById(pwBtn.getAttribute('data-pw-toggle'));
        if (target) {
          var showing = target.type === 'text';
          target.type = showing ? 'password' : 'text';
          pwBtn.setAttribute('aria-label', showing ? "Parolni ko'rsatish" : "Parolni yashirish");
        }
        return;
      }

      var openBtn = e.target.closest('[data-modal-open]');
      if (openBtn) {
        e.preventDefault();
        window.openModal(openBtn.getAttribute('data-modal-open'));
        return;
      }
      var closeBtn = e.target.closest('[data-modal-close]');
      if (closeBtn) {
        var overlay = closeBtn.closest('.modal-overlay');
        if (overlay) window.closeModal(overlay.id);
        return;
      }
      if (e.target.classList && e.target.classList.contains('modal-overlay')) {
        window.closeModal(e.target.id);
      }
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        window.closeModal();
        closeSidebar();
      }
    });

    // Custom confirm dialogs & safe submit loading spinner
    document.addEventListener('submit', function (e) {
      var form = e.target;
      if (form.dataset && form.dataset.confirm && form.dataset.confirmed !== '1') {
        e.preventDefault();
        pendingConfirmForm = form;
        document.getElementById('confirm-modal-text').textContent = form.dataset.confirm;
        window.openModal('confirm-modal');
        return;
      }
      if (form.hasAttribute('data-no-loading')) return;
      var method = String(form.getAttribute('method') || 'get').toLowerCase();
      if (method !== 'post') return;
      var submitBtn = form.querySelector('button[type="submit"]:not(.no-spin)');
      if (submitBtn && !submitBtn.disabled && !submitBtn.classList.contains('btn-loading')) {
        submitBtn.classList.add('btn-loading');
        var sp = document.createElement('span');
        sp.className = 'spinner';
        sp.setAttribute('aria-hidden', 'true');
        submitBtn.prepend(sp);
      }
    });

    // Live client-side table/list search with empty-state support
    document.querySelectorAll('[data-search-input]').forEach(function (input) {
      var selector = input.getAttribute('data-search-input');
      input.addEventListener('input', function () {
        var q = input.value.trim().toLowerCase();
        var items = document.querySelectorAll(selector);
        var shown = 0;
        items.forEach(function (el) {
          var hay = (el.getAttribute('data-search-text') || el.textContent || '').toLowerCase();
          var vis = !q || hay.indexOf(q) !== -1;
          el.style.display = vis ? '' : 'none';
          if (vis) shown++;
        });
        document.querySelectorAll('[data-search-empty="' + selector + '"]').forEach(function (empty) {
          empty.classList.toggle('hidden', shown > 0);
        });
      });
    });

    // Strict segment-boundary active nav highlight
    var curPath = window.location.pathname.replace(/\/+$/, '') || '/';
    document.querySelectorAll('.sidebar-nav .nav-link, .public-nav a').forEach(function (a) {
      var rawHref = a.getAttribute('href') || '';
      var href = rawHref.split('?')[0].replace(/\/+$/, '') || '/';
      if (href === '/') {
        if (curPath === '/') a.classList.add('active');
      } else if (curPath === href || curPath.indexOf(href + '/') === 0) {
        a.classList.add('active');
      }
    });
  });
})();
