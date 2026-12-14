/**
 * Page de paiement CCP / BaridiMob.
 *
 * L'ordre est identifié par son numéro + le jeton privé remis à la création.
 * Aucun paiement n'est validé ici : le client envoie son reçu, l'admin vérifie
 * le virement. Les montants affichés viennent du serveur (jamais du panier).
 */
(function () {
  'use strict';

  var HN = window.HN;
  if (!HN) return;
  var tr = HN.tr;

  var params = new URLSearchParams(window.location.search);
  var state = {
    number: (params.get('order') || '').toUpperCase(),
    token: params.get('token') || '',
    order: null,
    items: [],
    transfer: null,
    hasReceipt: false,
    file: null,
    busy: false,
    timer: null,
    request: 0
  };

  if (!state.number) {
    try {
      var saved = String(window.localStorage.getItem('hn-transfer-link') || '');
      var parts = saved.split('|');
      if (parts.length === 2 && parts[0] && parts[1]) {
        state.number = parts[0].toUpperCase();
        state.token = parts[1];
        window.location.replace('transfer.html?order=' + encodeURIComponent(state.number) + '&token=' + encodeURIComponent(state.token));
        return;
      }
    } catch (e) {}
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function money(cents, currency) {
    var v = (parseInt(cents, 10) || 0) / 100;
    var code = String(currency || 'dzd').toLowerCase();
    if (code === 'dzd') {
      var parts = v.toFixed(2).split('.');
      return 'DA\u00A0' + parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0') + (parts[1] === '00' ? '' : ',' + parts[1]);
    }
    var symbol = code === 'eur' ? '\u20AC' : '$';
    return symbol + v.toFixed(2);
  }

  function token() {
    return window.HN_AUTH && HN_AUTH.isAuthed && HN_AUTH.isAuthed() ? HN_AUTH.token() : '';
  }

  function fetchAuth(url, options) {
    options = options || {};
    options.headers = Object.assign({}, options.headers || {});
    if (token()) options.headers['Authorization'] = 'Bearer ' + token();
    return fetch(url, options);
  }

  function show(id, visible) {
    var el = document.getElementById(id);
    if (el) el.hidden = !visible;
  }

  function showError(message) {
    show('transferLoading', false);
    show('transferRoot', false);
    var box = document.getElementById('transferError');
    var text = document.getElementById('transferErrorText');
    if (text) text.textContent = message || tr('transferNotFound');
    if (box) box.hidden = false;
  }

  function statusInfo(order) {
    if (order.status === 'cancelled') return { key: 'transferStatusCancelled', cls: 'is-cancelled' };
    if (order.status === 'paid' || order.status === 'refunded') return { key: 'transferStatusPaid', cls: 'is-paid' };
    if (order.transfer_reported_at) return { key: 'transferStatusReported', cls: 'is-reported' };
    return { key: 'transferStatusPending', cls: 'is-pending' };
  }

  function timelinePosition(order) {
    if (order.status === 'paid' || order.status === 'refunded') {
      if (order.shipping_status === 'delivered') return 6;
      if (order.shipping_status === 'shipped') return 4;
      return 2;
    }
    if (order.status === 'pending') return order.transfer_reported_at ? 1 : 1;
    return 0;
  }

  function renderTimeline(order) {
    var box = document.getElementById('transferTimeline');
    if (!box) return;
    var keys = ['transferTimelineOrdered', 'transferTimelineVerify', 'transferTimelinePurchase', 'transferTimelineTransit', 'transferTimelineAlgeria', 'transferTimelineDelivered'];
    var position = timelinePosition(order);
    box.innerHTML = keys.map(function (key, i) {
      var cls = order.status === 'cancelled' ? (i === 0 ? 'is-done' : '') : i < position ? 'is-done' : i === position ? 'is-current' : '';
      return '<li class="' + cls + '">' + esc(tr(key)) + '</li>';
    }).join('');
  }

  function renderCopyRow(label, value) {
    if (!value) return '';
    return '<div class="transfer-method-row"><span>' + esc(label) + '</span><strong>' + esc(value) + '</strong>' +
      '<button type="button" class="copy-btn" data-copy="' + esc(value) + '">' + esc(tr('transferCopy')) + '</button></div>';
  }

  function renderAccount() {
    var box = document.getElementById('transferAccount');
    var t = state.transfer || {};
    if (!box) return;
    box.innerHTML =
      (t.bank ? '<div class="transfer-account-row"><span>' + esc(tr('transferBank')) + '</span><strong>' + esc(t.bank) + '</strong></div>' : '') +
      (t.holder ? '<div class="transfer-account-row"><span>' + esc(tr('transferHolder')) + '</span><strong>' + esc(t.holder) + '</strong></div>' : '') +
      renderCopyRow('CCP', t.ccp) +
      renderCopyRow('RIP', t.rip) +
      '<div class="transfer-method-row"><span>' + esc(tr('transferReference')) + '</span><strong>' + esc(state.number) + '</strong>' +
      '<button type="button" class="copy-btn" data-copy="' + esc(state.number) + '">' + esc(tr('transferCopy')) + '</button></div>';
    box.querySelectorAll('[data-copy]').forEach(function (btn) {
      btn.addEventListener('click', function () { copy(btn); });
    });
  }

  function copy(btn) {
    var value = btn.getAttribute('data-copy') || '';
    function done() {
      btn.classList.add('copied');
      btn.textContent = tr('transferCopied');
      setTimeout(function () { btn.classList.remove('copied'); btn.textContent = tr('transferCopy'); }, 1600);
    }
    if (window.navigator && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(value).then(done).catch(function () { manualCopy(value, btn); });
    } else {
      manualCopy(value, btn);
    }
  }

  function manualCopy(value, btn) {
    try {
      var area = document.createElement('textarea');
      area.value = value;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(area);
      if (ok) {
        btn.classList.add('copied');
        btn.textContent = tr('transferCopied');
        setTimeout(function () { btn.classList.remove('copied'); btn.textContent = tr('transferCopy'); }, 1600);
      } else {
        window.hnToast && hnToast(tr('transferCopy'), tr('transferCopyFailed'), 'error');
      }
    } catch (e) {
      window.hnToast && hnToast(tr('transferCopy'), tr('transferCopyFailed'), 'error');
    }
  }

  function renderItems() {
    var box = document.getElementById('transferItems');
    if (!box) return;
    box.innerHTML = state.items.map(function (it) {
      var variant = it.variant ? '<p class="transfer-note">' + esc(it.variant) + '</p>' : '';
      return '<div class="transfer-method-row" style="align-items:flex-start;">' +
        '<div><p style="margin:0;font-weight:600;color:var(--color-charcoal);">' + esc(it.name) + ' \u00D7 ' + (it.quantity || 1) + '</p>' + variant + '</div>' +
        '<strong>' + esc(money((it.price_cents || 0) * (it.quantity || 1), state.order && state.order.currency)) + '</strong>' +
        '</div>';
    }).join('');
  }

  function renderSteps() {
    var box = document.getElementById('transferSteps');
    if (!box) return;
    var keys = ['transferPageStep1', 'transferPageStep2', 'transferPageStep3', 'transferPageStep4', 'transferPageStep5'];
    box.innerHTML = keys.map(function (key) {
      return '<li><span>' + tr(key).replace('{ref}', '<strong>' + esc(state.number) + '</strong>') + '</span></li>';
    }).join('');
  }

  function countryName(code) {
    var key = 'pickupCountry' + String(code || '').toUpperCase();
    var name = tr(key);
    return name && name !== key ? name : String(code || '');
  }

  function renderOrder() {
    var order = state.order;
    if (!order) return;
    var status = statusInfo(order);
    var badge = document.getElementById('transferStatus');
    if (badge) {
      badge.hidden = false;
      badge.className = 'transfer-status ' + status.cls;
      badge.textContent = tr(status.key);
    }
    var intro = document.getElementById('transferIntro');
    if (intro) intro.textContent = tr('transferIntro').replace('{ref}', order.order_number);
    document.getElementById('transferAmount').textContent = money(order.total_cents, order.currency);
    document.getElementById('transferTotal').textContent = money(order.total_cents, order.currency);
    var delivery = document.getElementById('transferDelivery');
    if (delivery) {
      delivery.textContent = [order.customer_name, order.city, order.state, countryName(order.country)].filter(Boolean).join(', ');
    }
    var help = document.getElementById('transferHelp');
    if (help) {
      help.textContent = order.status === 'paid' ? tr('transferPaidNote')
        : order.transfer_reported_at ? tr('transferReportedNote')
          : order.status === 'cancelled' ? tr('transferStatusCancelled')
            : tr('transferPendingHelp');
    }
    renderSteps();
    renderAccount();
    renderItems();
    renderTimeline(order);
    document.getElementById('transferLoading').hidden = true;
    document.getElementById('transferRoot').hidden = false;
    renderReceipt();
  }

  function renderReceipt() {
    var order = state.order;
    var card = document.getElementById('transferReceiptCard');
    if (!order || !card) return;
    var payable = order.status === 'pending';
    card.hidden = !payable;
    var note = document.getElementById('transferReceiptNote');
    var send = document.getElementById('transferSend');
    var cancel = document.getElementById('transferCancel');
    if (state.hasReceipt && note) note.textContent = tr('transferReceiptReady');
    if (send) {
      send.disabled = state.busy || !state.file || !payable;
      send.textContent = state.busy ? tr('transferSending') : tr('transferSendProof');
    }
    if (cancel) cancel.hidden = !payable || !!order.transfer_verified_at;
  }

  function load(silent) {
    var request = ++state.request;
    if (!silent) {
      show('transferLoading', true);
      show('transferRoot', false);
      show('transferError', false);
    }
    var url = HN.api('orders') + '?manual=' + encodeURIComponent(state.number) + '&token=' + encodeURIComponent(state.token);
    return fetchAuth(url)
      .then(function (res) { return res.json().then(function (data) { return { status: res.status, data: data }; }); })
      .then(function (out) {
        if (request !== state.request) return;
        if (out.status !== 200 || !out.data.order) {
          if (!silent) showError(tr('transferNotFound'));
          return;
        }
        state.order = out.data.order;
        state.items = out.data.items || [];
        state.transfer = out.data.transfer || state.transfer;
        state.hasReceipt = !!out.data.has_receipt;
        renderOrder();
      })
      .catch(function () {
        if (request !== state.request) return;
        if (!silent) showError(tr('transferError'));
      });
  }

  function schedule() {
    if (state.timer) window.clearInterval(state.timer);
    state.timer = window.setInterval(function () {
      if (document.hidden || state.busy) return;
      if (!state.order || state.order.status !== 'pending') return;
      load(true);
    }, 20000);
  }

  function wireReceipt() {
    var input = document.getElementById('transferReceipt');
    var label = document.getElementById('transferReceiptLabel');
    var send = document.getElementById('transferSend');
    var cancel = document.getElementById('transferCancel');

    if (input) {
      input.addEventListener('change', function () {
        var file = input.files && input.files[0];
        state.file = null;
        var note = document.getElementById('transferReceiptNote');
        if (!file) { if (send) send.disabled = true; return; }
        if (['image/png', 'image/jpeg', 'image/webp', 'application/pdf'].indexOf(file.type) < 0) {
          if (note) note.textContent = tr('transferFileTypes');
          input.value = '';
          if (send) send.disabled = true;
          return;
        }
        if (file.size > 3 * 1024 * 1024) {
          if (note) note.textContent = tr('transferFileTypes');
          input.value = '';
          if (send) send.disabled = true;
          return;
        }
        state.file = file;
        if (label) label.querySelector('span').textContent = file.name;
        if (note) note.textContent = tr('transferFileTypes');
        if (send) send.disabled = false;
      });
    }

    if (send) send.addEventListener('click', function () {
      if (state.busy) return;
      if (!state.file) {
        window.hnToast && hnToast(tr('transferError'), tr('transferChooseFirst'), 'error');
        return;
      }
      state.busy = true;
      renderReceipt();
      var progress = document.getElementById('transferProgress');
      if (progress) progress.hidden = false;
      readFile(state.file)
        .then(function (dataUrl) {
          return fetchAuth(HN.api('transfer'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'report',
              order_number: state.number,
              token: state.token,
              receipt: { name: state.file.name, type: state.file.type, data: dataUrl }
            })
          });
        })
        .then(function (res) { return res.json().then(function (data) { return { status: res.status, data: data }; }); })
        .then(function (out) {
          state.busy = false;
          if (progress) progress.hidden = true;
          if (out.status === 200) {
            state.hasReceipt = true;
            state.file = null;
            var inputEl = document.getElementById('transferReceipt');
            if (inputEl) inputEl.value = '';
            if (label) label.querySelector('span').textContent = tr('transferChooseFile');
            window.hnToast && hnToast(tr('transferReceiptTitle'), tr('transferSent'), 'success');
            load(true);
          } else {
            renderReceipt();
            window.hnToast && hnToast(tr('transferError'), out.data && out.data.error === 'invalid_receipt' ? tr('transferFileTypes') : tr('transferError'), 'error');
          }
        })
        .catch(function () {
          state.busy = false;
          if (progress) progress.hidden = true;
          renderReceipt();
          window.hnToast && hnToast(tr('transferError'), tr('transferError'), 'error');
        });
    });

    if (cancel) cancel.addEventListener('click', function () {
      if (state.busy) return;
      if (!window.confirm(tr('transferCancelConfirm'))) return;
      state.busy = true;
      fetchAuth(HN.api('transfer'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel', order_number: state.number, token: state.token })
      })
        .then(function (res) { return res.json().then(function (data) { return { status: res.status, data: data }; }); })
        .then(function (out) {
          state.busy = false;
          if (out.status === 200) {
            window.hnToast && hnToast(tr('transferCancel'), tr('transferCancelled'), 'success');
            load(true);
          } else {
            window.hnToast && hnToast(tr('transferError'), tr('transferError'), 'error');
          }
        })
        .catch(function () {
          state.busy = false;
          window.hnToast && hnToast(tr('transferError'), tr('transferError'), 'error');
        });
    });
  }

  function readFile(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || '')); };
      reader.onerror = function () { reject(new Error('read_failed')); };
      reader.readAsDataURL(file);
    });
  }

  function applyStaticText() {
    // I18n.apply() already translates data-i18n nodes; dynamic nodes are
    // rerendered by the language change listener below.
    if (window.I18n && I18n.apply) I18n.apply();
  }

  document.addEventListener('langchange', function () {
    applyStaticText();
    if (state.order) { renderOrder(); }
  });

  if (!state.number) {
    showError(tr('transferNotFound'));
    return;
  }

  Promise.resolve(window.HN_AUTH && HN_AUTH.ready).then(function () {
    if (!state.token && !token()) {
      showError(tr('transferNotFound'));
      return null;
    }
    wireReceipt();
    return load();
  }).then(function () {
    schedule();
  });
})();
