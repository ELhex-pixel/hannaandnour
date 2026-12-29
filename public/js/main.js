/**
 * Hanna & Nour - Main JavaScript (shared UI only)
 * Handles header/navigation, toasts, modals, tabs, newsletter,
 * wishlist & quick-add delegation. Page-specific logic lives in
 * dedicated scripts: shop.js, product.js, cart-page.js, checkout.js, account.js.
 */

(function() {
  'use strict';

  function tr(key, params) {
    return window.I18n && typeof window.I18n.t === 'function' ? window.I18n.t(key, params) : key;
  }

  /* ==============================================
     Toast Notifications
     ============================================== */

  function showToast(title, message, type) {
    const container = document.getElementById('toastContainer');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.setAttribute('role', 'alert');

    const icon = document.createElement('span');
    icon.className = 'toast-icon ' + (type === 'error' ? 'error' : 'success');
    icon.textContent = type === 'error' ? '\u2715' : '\u2713';

    const content = document.createElement('div');
    content.className = 'toast-content';

    const titleEl = document.createElement('p');
    titleEl.className = 'toast-title';
    titleEl.textContent = title;

    const messageEl = document.createElement('p');
    messageEl.className = 'toast-message';
    messageEl.textContent = message;

    content.appendChild(titleEl);
    content.appendChild(messageEl);

    const closeBtn = document.createElement('button');
    closeBtn.className = 'toast-close';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.textContent = '\u00d7';

    toast.appendChild(icon);
    toast.appendChild(content);
    toast.appendChild(closeBtn);

    container.appendChild(toast);

    requestAnimationFrame(function() {
      toast.classList.add('show');
    });

    closeBtn.addEventListener('click', function() {
      removeToast(toast);
    });

    setTimeout(function() {
      removeToast(toast);
    }, 4000);
  }

  function removeToast(toast) {
    if (!toast) return;
    toast.classList.remove('show');
    setTimeout(function() {
      if (toast.parentNode) {
        toast.parentNode.removeChild(toast);
      }
    }, 300);
  }

  window.hnToast = showToast;

  /* ==============================================
     Header & Mobile Navigation
     ============================================== */

  const header = document.getElementById('header');
  const menuToggle = document.getElementById('menuToggle');
  const navClose = document.getElementById('navClose');
  const navMobile = document.getElementById('navMobile');
  var menuOverflow = '', menuBackground = [];
  function focusable(root) { return Array.from(root.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex="0"]')).filter(function (node) { return node.getClientRects().length && !node.closest('[inert]'); }); }

  if (header) {
    var previousScrollState=header.classList.contains('scrolled');
    window.addEventListener('scroll', function() {
      var scrolled=window.scrollY>50;
      if(scrolled===previousScrollState)return;
      previousScrollState=scrolled;header.classList.toggle('scrolled',scrolled);
    }, {passive:true});
  }

  document.body.setAttribute('data-menu-open', 'false');
  if (menuToggle) menuToggle.setAttribute('aria-controls', 'navMobile');
  if (menuToggle) menuToggle.setAttribute('aria-label', tr('mobileMenu'));
  if (navClose) navClose.setAttribute('aria-label', tr('mobileClose'));
  if (navMobile) { navMobile.inert = true; navMobile.setAttribute('aria-hidden','true'); navMobile.setAttribute('role','dialog'); navMobile.setAttribute('aria-modal','true'); navMobile.setAttribute('aria-label',tr('mobileMenu')); }

  function setMenuOpen(open) {
    var wasOpen = document.body.getAttribute('data-menu-open') === 'true';
    document.body.setAttribute('data-menu-open', open ? 'true' : 'false');
    if (menuToggle) menuToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (!navMobile) return;
    navMobile.inert = !open; navMobile.setAttribute('aria-hidden',open?'false':'true');
    if (open && !wasOpen) {
      menuOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden';
      menuBackground = Array.from(document.querySelectorAll('main,footer,#mobileBottomNav,#mobileProductBar,.hn-chat')).map(function (node) { var before=node.inert; node.inert=true; return {node:node,before:before}; });
      (navClose || focusable(navMobile)[0] || navMobile).focus();
    } else if (!open && wasOpen) {
      document.body.style.overflow = menuOverflow;
      menuBackground.forEach(function (item) { item.node.inert=item.before; }); menuBackground=[];
      if (menuToggle) menuToggle.focus();
    }
  }

  if (menuToggle && navMobile) {
    menuToggle.addEventListener('click', function() {
      setMenuOpen(document.body.getAttribute('data-menu-open') !== 'true');
    });
    document.addEventListener('keydown', function(e) {
      if (e.key === 'Tab' && document.body.getAttribute('data-menu-open') === 'true') {
        var list=focusable(navMobile), first=list[0], last=list[list.length-1];
        if (list.length && (e.shiftKey ? document.activeElement===first || !navMobile.contains(document.activeElement) : document.activeElement===last || !navMobile.contains(document.activeElement))) { e.preventDefault(); (e.shiftKey?last:first).focus(); }
      }
      if (e.key === 'Escape' && document.body.getAttribute('data-menu-open') === 'true') {
        setMenuOpen(false);
      }
    });
    var mediaDesktop = window.matchMedia('(min-width: 768px)');
    var onDesktopChange = function(e) {
      if (e.matches) setMenuOpen(false);
    };
    if (mediaDesktop.addEventListener) {
      mediaDesktop.addEventListener('change', onDesktopChange);
    } else {
      mediaDesktop.addListener(onDesktopChange);
    }
  }

  if (navClose && navMobile) {
    navClose.addEventListener('click', function() {
      setMenuOpen(false);
    });
  }

  if (navMobile) {
    injectNavMobileActions();

    navMobile.addEventListener('click', function(e) {
      const hit = e.target.closest('.nav-mobile-link, .nav-mobile-footer-link, .nav-mobile-action-btn');
      if (hit && !e.target.closest('.nav-mobile-action-lang')) {
        setMenuOpen(false);
      }
    });
  }

  function injectNavMobileActions() {
    if (!navMobile || navMobile.querySelector('.nav-mobile-actions')) return;
    var links = navMobile.querySelector('.nav-mobile-links');
    var bar = document.createElement('div');
    bar.className = 'nav-mobile-actions';
    bar.innerHTML =
      '<button type="button" class="nav-mobile-action-btn" data-search-open aria-label="Search">' +
        '<span class="nav-mobile-action-icon">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><path d="m21 21-4.35-4.35"></path></svg>' +
        '</span>' +
        '<span class="nav-mobile-action-label" data-i18n="menuSearch">Search</span>' +
      '</button>' +
      '<a href="' + window.HN.pageUrl('account.html') + '" class="nav-mobile-action-btn" aria-label="Account">' +
        '<span class="nav-mobile-action-icon">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>' +
        '</span>' +
        '<span class="nav-mobile-action-label" data-i18n="crumbAccount">Account</span>' +
      '</a>' +
      '<a href="' + window.HN.pageUrl('account.html') + '" class="nav-mobile-action-btn" aria-label="Wishlist">' +
        '<span class="nav-mobile-action-icon">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>' +
        '</span>' +
        '<span class="nav-mobile-action-label" data-i18n="navWishlist">Wishlist</span>' +
      '</a>' +
      '<a href="' + window.HN.pageUrl('cart.html') + '" class="nav-mobile-action-btn" aria-label="Cart">' +
        '<span class="nav-mobile-action-icon" style="position: relative; display: inline-flex;">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"></path><line x1="3" y1="6" x2="21" y2="6"></line><path d="M16 10a4 4 0 0 1-8 0"></path></svg>' +
          '<span class="cart-count nav-mobile-cart-count"></span>' +
        '</span>' +
        '<span class="nav-mobile-action-label" data-i18n="crumbCart">Cart</span>' +
      '</a>' +
      '<label class="nav-mobile-action-btn nav-mobile-action-lang">' +
        '<select class="lang-switcher" name="lang" aria-label="Language">' +
          '<option value="en">EN</option><option value="fr">FR</option><option value="ar">AR</option>' +
        '</select>' +
      '</label>';
    if (links) {
      navMobile.insertBefore(bar, links);
    } else {
      navMobile.appendChild(bar);
    }

    try {
      if (window.I18n && typeof window.I18n.lang === 'function') {
        var sel = bar.querySelector('.lang-switcher');
        if (sel) sel.value = window.I18n.lang();
      }
      if (window.I18n && typeof window.I18n.apply === 'function') {
        window.I18n.apply();
      }
      if (window.HN && typeof window.HN.refreshBadge === 'function') {
        window.HN.refreshBadge();
      }
    } catch (e) {}
  }

  /* ==============================================
     Newsletter Form -> real API
     ============================================== */

  const newsletterForm = document.getElementById('newsletterForm');
  if (newsletterForm) {
    newsletterForm.addEventListener('submit', function(e) {
      e.preventDefault();
      const input = this.querySelector('input[type="email"]');
      const email = input && input.value ? input.value.trim() : '';
      if (!email) return;

      const btn = this.querySelector('button[type="submit"]');
      const original = btn ? btn.textContent : null;
      if (btn) btn.disabled = true;

      fetch((window.HN ? window.HN.api('newsletter') : '/.netlify/functions/newsletter'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email, source: 'footer' })
      })
        .then(function(res) { return res.json(); })
        .then(function(data) {
          if (data.ok) {
            showToast(tr('newsletterOk'), tr('newsletterOkMsg'), 'success');
            newsletterForm.reset();
          } else {
            showToast(tr('newsletterError'), (data.error || tr('demoMsg')), 'error');
          }
        })
        .catch(function() {
          showToast(tr('newsletterError'), tr('demoMsg'), 'error');
        })
        .finally(function() {
          if (btn) { btn.disabled = false; if (original) btn.textContent = original; }
        });
    });
  }

  /* ==============================================
     Search modal (catalog-wide)
     ============================================== */

  function buildSearchModal() {
    if (document.getElementById('searchModal')) return;
    const modal = document.createElement('dialog');
    modal.className = 'search-overlay';
    modal.id = 'searchModal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label',tr('menuSearch'));
    modal.innerHTML =
      '<div class="search-box" role="search">' +
      '  <div class="search-box-header">' +
      '    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="search-icon" aria-hidden="true"><circle cx="11" cy="11" r="8"></circle><path d="m21 21-4.35-4.35"></path></svg>' +
       '    <input type="search" class="search-input" id="searchInput" autocomplete="off" spellcheck="false" aria-label="' + tr('menuSearch') + '">' +
      '    <button class="search-close" id="searchClose" aria-label="Close">\u00d7</button>' +
      '  </div>' +
      '  <div class="search-results" id="searchResults" aria-live="polite"></div>' +
      '</div>';
    document.body.appendChild(modal);
    return modal;
  }

  function foldSearch(value) {
    return String(value || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }
  function searchMatches(p, q) {
    const query = foldSearch(q).trim();
    if (!query) return false;
    const fields = [
      p.name_en, p.name_fr, p.name_ar, p.name,
      p.description_en, p.description_fr, p.description_ar,
      p.category
    ];
    return fields.some(function (f) {
      return f && foldSearch(f).indexOf(query) >= 0;
    }) || [].concat(p.colors || [], p.occasions || [], p.sizes || []).some(function (t) {
      return t && foldSearch(t).indexOf(query) >= 0;
    });
  }

  function escapeSearch(value) { return String(value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function renderSearchResults(list, q, box) {
    if (!box) return;
    if (list.length === 0) {
      box.innerHTML = '<p class="search-result-empty">' + tr('searchEmpty') + '</p>';
      return;
    }
    box.innerHTML = list.map(function (p) {
      const name = window.HN.productName(p);
      const url = window.HN && window.HN.productUrl ? window.HN.productUrl(p.slug) : 'product.html?slug=' + encodeURIComponent(p.slug);
      return '<a class="search-result" href="' + url + '">' +
        '  <img class="search-result-img" src="' + escapeSearch(window.HN.image(p.image || 'images/hero.jpg',160)) + '" alt="" loading="lazy" decoding="async">' +
        '  <div class="search-result-body">' +
        '    <p class="search-result-name">' + escapeSearch(name) + '</p>' +
        '    <p class="search-result-meta">' + window.HN.money(p.price_cents) + '</p>' +
        '  </div>' +
        '</a>';
    }).join('');
  }

  function initSearch() {
    const modal = buildSearchModal();
    if (!modal) return;
    const input = document.getElementById('searchInput');
    input.setAttribute('autofocus','');
    const results = document.getElementById('searchResults');
    const closeBtn = document.getElementById('searchClose');
    var searchOpener = null, searchOverflow = '';

    function setPlaceholder() {
      input.setAttribute('placeholder', tr('searchPlaceholder'));
      input.setAttribute('aria-label',tr('menuSearch')); closeBtn.setAttribute('aria-label',tr('mobileClose')); modal.setAttribute('aria-label',tr('menuSearch'));
    }

    function openSearch() {
      if (modal.open) return;
      searchOpener=document.activeElement;
      if (document.body.getAttribute('data-menu-open')==='true') { setMenuOpen(false); searchOpener=menuToggle; }
      setPlaceholder();
      modal.classList.add('active');
      if (typeof modal.showModal==='function') modal.showModal();
      searchOverflow=document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      requestAnimationFrame(function () { if (modal.open && modal.classList.contains('active')) input.focus(); });
      if (input.value.trim().length>=2) runSearch(input.value);
      else results.textContent=tr('mobileSearchHint');
    }

    function closeSearch() {
      searchRevision++; clearTimeout(debounceTimer);
      modal.classList.remove('active');
      if (modal.open) modal.close();
      document.body.style.overflow = searchOverflow;
      if (searchOpener && document.contains(searchOpener) && !searchOpener.closest('[inert]')) searchOpener.focus();
    }

    let searchRevision = 0;
    function runSearch(q) {
      const revision = ++searchRevision;
      const query = String(q || '').trim();
      if (query.length < 2 || !window.HN) {
        results.textContent=tr('mobileSearchHint');
        return;
      }
      results.textContent=tr('mobileSearching');
      var request = window.HN.request(window.HN.api('products') + '?q=' + encodeURIComponent(query) + '&limit=12')
        .then(function (data) {
          if (!data || !Array.isArray(data.products)) throw new Error('search unavailable');
          return data.products;
        });
      var bounded = Promise.race([request, new Promise(function (resolve, reject) {
        setTimeout(function () { reject(new Error('search timeout')); }, 6000);
      })]);
      bounded
        .then(function (products) { if (revision !== searchRevision) return; window.HN.rememberProducts(products); renderSearchResults(products, query, results); })
        .catch(function () { if (revision !== searchRevision) return; const all = window.HN.products() || []; renderSearchResults(all.filter(function (p) { return searchMatches(p, query); }).slice(0, 12), query, results); });
    }

    let debounceTimer;
    input.addEventListener('input', function () {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(function () {
        runSearch(input.value);
      }, 160);
    });

    input.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeSearch();
    });

    closeBtn.addEventListener('click', closeSearch);
    modal.addEventListener('cancel',function(event){event.preventDefault();closeSearch();});
    modal.addEventListener('click', function (e) {
      if (e.target === modal) closeSearch();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && modal.classList.contains('active')) closeSearch();
    });
    document.addEventListener('click', function (e) {
      const btn = e.target.closest('.header-action-btn[data-i18n-aria-label="menuSearch"], .header-action-btn[aria-label="Search"], [data-search-open]');
      if (btn) {
        e.preventDefault();
        openSearch();
      }
    });
    document.addEventListener('langchange', setPlaceholder);
  }

  /* ==============================================
     Wishlist toggle (persisted by store.js)
     ============================================== */

  // Header wishlist icon: favorites need an account, so it opens the login page.
  document.addEventListener('click', function(e) {
    const hb = e.target.closest('.header-action-btn[data-i18n-aria-label="navWishlist"], .header-action-btn[aria-label="Wishlist"]');
    if (hb && hb.tagName === 'BUTTON' && hb.classList.contains('header-action-btn') && !hb.closest('.product-wishlist')) {
      e.preventDefault();
      window.location.href = window.HN.pageUrl('account.html');
    }
  });

  document.addEventListener('click', function(e) {
    const wishlistBtn = e.target.closest('.product-wishlist');
    if (!wishlistBtn) return;
    e.preventDefault();

    // Favorites require an account: redirect guests to the login page.
    const authed = window.HN && typeof window.HN.isAuthed === 'function' ? window.HN.isAuthed() : false;
    if (!authed) {
      showToast(tr('wishlistLoginRequired'), tr('authLoginIntro'), 'info');
      window.location.href = window.HN.pageUrl('account.html#orders');
      return;
    }

    const card = wishlistBtn.closest('.product-card, [data-slug]');
    const slug = card ? card.getAttribute('data-slug') : null;

    if (slug) {
      const res = window.HN.wishlist.toggle(slug);
      wishlistBtn.classList.toggle('active', res.active);
      showToast(res.active ? tr('wishAdd') : tr('wishRemove'),
        card && (card.querySelector('.product-card-title') || card.querySelector('.product-title')) ? (card.querySelector('.product-card-title') || card.querySelector('.product-title')).textContent : tr('productFallback'),
        'success');
    } else {
      wishlistBtn.classList.toggle('active');
      showToast(wishlistBtn.classList.contains('active') ? tr('wishAdd') : tr('wishRemove'), tr('productFallback'), 'success');
    }
  });

  /* ==============================================
     Quick Add to Cart (persisted by store.js)
     ============================================== */

  document.addEventListener('click', function(e) {
    const quickAddBtn = e.target.closest('[data-add-to-cart], .product-card-quick-add .btn');
    if (!quickAddBtn) return;
    e.preventDefault();
    if (window.HN && window.HN.quickAdd) {
      window.HN.quickAdd(quickAddBtn);
    }
  });

  /* ==============================================
     Product Page: Image Gallery
     ============================================== */

  window.switchImage = function(el) {
    const mainImage = document.getElementById('mainImage');
    const thumbnails = document.querySelectorAll('.product-thumbnail');

    if (!mainImage || !el) return;

    const img = el.tagName === 'IMG' ? el : el.querySelector('img');
    if (!img) return;
    const wrapper = el.closest('.product-thumbnail');
    const source = (wrapper && wrapper.getAttribute('data-img')) || img.src;
    if (!source) return;
    // The thumbnail is deliberately only 160px wide. Its data-img points to
    // the full detail view; using img.src here enlarged the tiny preview.
    mainImage.removeAttribute('srcset');
    mainImage.removeAttribute('sizes');
    mainImage.src = source;
    mainImage.style.filter = img.style.filter || '';

    thumbnails.forEach(function(t) {
      t.classList.remove('active');
    });
    if (wrapper) wrapper.classList.add('active');
  };

  /* ==============================================
     Product Page: Color & Size Selection
     ============================================== */

  window.selectColor = function(el, name) {
    const options = el.parentElement.querySelectorAll('.color-option');
    options.forEach(function(o) {
      o.classList.remove('active');
    });
    el.classList.add('active');

    const label = document.getElementById('selectedColor');
    if (label) {
      const lang = (window.HN && window.HN.lang) ? window.HN.lang() : 'fr';
      const shown = (window.HN_COLORS && window.HN_COLORS.label) ? window.HN_COLORS.label(name, lang) : name;
      label.textContent = shown;
    }
  };

  function selectionLinks(){
    document.querySelectorAll('a[data-i18n="linkNewArrivals"],a[data-i18n="linkPromotions"]').forEach(function(link){
      var url='shop.html?collection='+(link.getAttribute('data-i18n')==='linkNewArrivals'?'new':'sale')+'#products';
      link.href=window.HN&&window.HN.pageUrl?window.HN.pageUrl(url):url;
    });
  }
  selectionLinks();document.addEventListener('langchange',selectionLinks);

  window.selectSize = function(el, size) {
    const options = el.parentElement.querySelectorAll('.size-option');
    options.forEach(function(o) {
      o.classList.remove('active');
    });
    el.classList.add('active');

    const label = document.getElementById('selectedSize');
    if (label) label.textContent = size;
  };

  /* ==============================================
     Product Page: Quantity Selector
     ============================================== */

  const qtyMinus = document.getElementById('qtyMinus');
  const qtyPlus = document.getElementById('qtyPlus');
  const quantityInput = document.getElementById('quantity');

  if (qtyMinus && quantityInput) {
    qtyMinus.addEventListener('click', function() {
      let val = parseInt(quantityInput.value, 10) || 1;
      if (val > 1) quantityInput.value = val - 1;
      quantityInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  if (qtyPlus && quantityInput) {
    qtyPlus.addEventListener('click', function() {
      let val = parseInt(quantityInput.value, 10) || 1;
      const max = quantityInput.max === '' ? 10 : Math.min(10, Math.max(0, Number(quantityInput.max)));
      if (val < max) quantityInput.value = val + 1;
      quantityInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  if (quantityInput) {
    quantityInput.addEventListener('change', function() {
      let val = parseInt(this.value, 10);
      if (isNaN(val) || val < 1) this.value = 1;
      const max = this.max === '' ? 10 : Math.min(10, Math.max(0, Number(this.max)));
      if (val > max) this.value = max;
      this.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  /* ==============================================
     Product Page: Tabs
     ============================================== */

  window.switchTab = function(tabId, btn) {
    const contents = document.querySelectorAll('.tab-content');
    contents.forEach(function(c) {
      c.classList.remove('active');
    });

    const target = document.getElementById('tab-' + tabId);
    if (target) target.classList.add('active');

    const buttons = document.querySelectorAll('.tab-btn');
    buttons.forEach(function(b) {
      b.classList.remove('active');
    });
    if (btn) btn.classList.add('active');
  };

  /* ==============================================
     Modals (Size Guide, etc.)
     ============================================== */

  function closeModal(modal) {
    if (!modal) return;
    modal.classList.remove('active');
    document.body.style.overflow = '';
  }

  function openModal(modal) {
    if (!modal) return;
    modal.classList.add('active');
    document.body.style.overflow = 'hidden';
  }

  const sizeGuideBtn = document.getElementById('sizeGuideBtn');
  const sizeGuideModal = document.getElementById('sizeGuideModal');
  const sizeGuideClose = document.getElementById('sizeGuideClose');

  if (sizeGuideBtn && sizeGuideModal) {
    sizeGuideBtn.addEventListener('click', function() {
      openModal(sizeGuideModal);
    });
  }

  if (sizeGuideClose && sizeGuideModal) {
    sizeGuideClose.addEventListener('click', function() {
      closeModal(sizeGuideModal);
    });
  }

  document.addEventListener('click', function(e) {
    if (e.target.classList.contains('modal-overlay')) {
      closeModal(e.target);
    }
  });

  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') {
      document.querySelectorAll('.modal-overlay.active').forEach(function(m) {
        closeModal(m);
      });
    }
  });

  /* ==============================================
     Product Page: Delegated Interactions
     ============================================== */

  document.addEventListener('click', function(e) {
    const thumb = e.target.closest('.product-thumbnail');
    if (thumb) window.switchImage(thumb);
  });

  document.addEventListener('click', function(e) {
    const color = e.target.closest('.color-option');
    if (color) {
      const name = color.getAttribute('data-color') || 'Gold';
      window.selectColor(color, name);
      document.querySelectorAll('.color-option').forEach(function (option) { option.setAttribute('aria-pressed',option===color?'true':'false'); });
    }
  });

  document.addEventListener('click', function(e) {
    const size = e.target.closest('.size-option');
    if (size) window.selectSize(size, size.textContent.trim());
  });

  document.addEventListener('click', function(e) {
    const tab = e.target.closest('.tab-btn, [data-tab]');
    if (tab) {
      window.switchTab(tab.getAttribute('data-tab'), tab);
      if (!tab.classList.contains('tab-btn')) e.preventDefault();
    }
  });

  /* ==============================================
     Scroll Animations
     ============================================== */

  const animatedElements = document.querySelectorAll('[data-animate]');

  if ('IntersectionObserver' in window && animatedElements.length) {
    const observer = new IntersectionObserver(function(entries) {
      entries.forEach(function(entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('animated');
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: 0.1 });

    animatedElements.forEach(function(el) {
      observer.observe(el);
    });
  }

  /* ==============================================
     Header Page Padding
     ============================================== */

  function addHeaderOffset() {
    if (header) {
      const headerHeight = header.offsetHeight;
      const pageHeader = document.querySelector('.page-header');
      if (pageHeader && !pageHeader.getAttribute('style')) {
        pageHeader.style.paddingTop = (headerHeight + 30) + 'px';
      }
    }
  }

  window.addEventListener('load', addHeaderOffset);

  /* ==============================================
     Cart badge sync (store.js keeps it fresh)
     ============================================== */

  if (window.HN) {
    window.HN.refreshBadge();
  }

  initSearch();

  /* ==============================================
     Scroll-to-top (footer du modèle) + footer trust
     ============================================== */

  document.addEventListener('click', function(e) {
    const btn = e.target.closest('[data-scroll-top]');
    if (!btn) return;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  if (window.HN && typeof window.HN.refreshFooterTrust === 'function') {
    window.HN.refreshFooterTrust();
    document.addEventListener('langchange', function () {
      window.HN.refreshFooterTrust();
    });
  }

  if (window.HN && window.HN.track) {
    window.HN.track('pageview');
  }

})();
