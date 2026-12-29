/**
 * Checkout page: builds the cart summary, collects shipping details and
 * redirects to the Stripe Checkout Session created by /api/checkout.
 * Shipping rates / tax / free threshold come from /api/config (admin-editable),
 * falling back to local defaults offline.
 */
(function () {
  'use strict';

  var HN = window.HN;
  if (!HN) return;
  var tr = HN.tr;

  var DEFAULTS = {
    standard_cents: 699, express_cents: 1200, nextday_cents: 2500, pickup_cents: 0,
    free_threshold_cents: 7500, tax_rate: 0.07, pickup_enabled: true
  };
  var PROMO_LOCAL = { WELCOME15: 0.15 };

  var state = { method: 'standard', country: 'FR', settings: DEFAULTS, loaded: false, quote: null, revision: 0, configRevision: 0, paying: false, payment: 'card', transfer: null, currency: null };
  if(window.HN_SHIPPING_COUNTRY)state.country=window.HN_SHIPPING_COUNTRY.current()||'';
  try{var choice=JSON.parse(window.sessionStorage.getItem('hn-shipping-choice')||'null');if(choice){state.country=choice.country;state.method=choice.method;}}catch(e){}
  function methodAvailable(method){return state.settings.shipping_rules ? window.HN_SHIPPING.enabled(state.settings.shipping_rules,state.country,method) : method!=='pickup'||state.settings.pickup_enabled;}
  function configureCountry(){
    if(!state.settings.shipping_rules)return;
    var select=document.getElementById('country'),R=window.HN_SHIPPING;
    select.innerHTML='<option value="">'+esc(tr('shippingChooseCountry'))+'</option>'+R.destinations(state.settings.shipping_rules).map(function(c){return '<option value="'+c+'">'+esc(tr('pickupCountry'+c))+'</option>';}).join('');
    select.value=state.country;state.country=select.value;
    if(!methodAvailable(state.method))state.method='';
  }

  function getPromo() {
    try { return window.sessionStorage.getItem('hn-promo') || ''; } catch (e) { return ''; }
  }
  function setPromo(code) {
    try { window.sessionStorage.setItem('hn-promo', code || ''); } catch (e) {}
  }
  function promoRate() {
    var code = getPromo();
    if (!code) return 0;
    return window.HN && typeof window.HN.promoRate === 'function' ? window.HN.promoRate(code) : (PROMO_LOCAL[code] || 0);
  }

  function localizedName(item) {
    var p = HN.getProduct(item.slug);
    return p ? HN.productName(p) : (item.name || item.slug);
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function totals() {
    if (state.quote) return state.quote.totals;
    return { subtotal: 0, shipping: 0, discount: 0, tax: 0, total: 0 };
  }

  function acceptQuote(data) {
    if (!data.return_policy || typeof data.return_policy.version !== 'string' || !Number.isInteger(data.return_policy.days) || !['customer','store'].includes(data.return_policy.withdrawal_payer)) throw new Error(tr('quoteUnavailable'));
    if(data.shipping&&(data.shipping.country!==state.country||data.shipping.method!==state.method))throw new Error(tr('quoteUnavailable'));
    state.quote = data;
    renderReturnPolicy();
    HN.rememberProducts(data.items);
    HN.cart.replace(data.items.map(function (item) { return Object.assign({}, item, { priceCents: item.price_cents }); }));
    renderItems();
    renderSummary();
    renderShippingMethodPrices();
    HN.loaded(document.querySelector('.checkout-items'));
    var apply = document.getElementById('applyDiscount'); if (apply) apply.disabled = false;
    var btn = document.getElementById('placeOrderBtn');
    if (btn) { btn.disabled = false; btn.textContent = orderLabel(data.totals.total); }
    syncPickupButton();
    syncPaymentUI();
  }

  function formatMoney(cents, currency) {
    var cur = currency || (state.quote && state.quote.currency) || state.currency;
    if (!cur) return HN.money(cents);
    var v = (parseInt(cents, 10) || 0) / 100;
    if (cur.code === 'dzd') {
      try {
        return cur.symbol + ' ' + new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(v);
      } catch (e) {
        return cur.symbol + ' ' + v;
      }
    }
    if (HN.lang && HN.lang() === 'fr') {
      var parts = v.toFixed(2).split('.');
      return parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0') + ',' + parts[1] + ' ' + cur.symbol;
    }
    return cur.symbol + v.toFixed(2);
  }

  function orderLabel(total) {
    return (state.payment === 'ccp' ? tr('placeOrderTransfer') : tr('placeOrder')) + ' \u2022 ' + formatMoney(total === undefined ? totals().total : total);
  }

  function transferReady() {
    var t = state.transfer;
    return !!(t && t.enabled && t.holder && (t.ccp || t.rip));
  }

  function dzd() {
    return !!(state.quote && state.quote.currency.code === 'dzd') || !!(state.currency && state.currency.code === 'dzd');
  }

  function renderReturnPolicy() {
    var policy = state.quote && state.quote.return_policy, box = document.getElementById('checkoutReturnPolicy');
    if (box && policy) box.textContent = tr('returnPolicyWindow').replace('{days}', policy.days) + ' ' + tr(policy.withdrawal_payer === 'store' ? 'returnPolicyStore' : 'returnPolicyCustomer') + ' ' + tr('returnPolicyFault');
    var transferBox = document.getElementById('transferReturnPolicy');
    if (transferBox && state.payment === 'ccp') transferBox.textContent = tr('transferPolicyNote');
  }

  function refreshQuote() {
    if (state.paying) return Promise.resolve();
    var revision = ++state.revision;
    state.quote = null;
    showPendingQuote();
    var btn = document.getElementById('placeOrderBtn');
    if (btn) { btn.disabled = true; btn.textContent = tr('processing'); }
    return Promise.resolve(state.configuration).then(function(){
      if(revision!==state.revision)return null;
      if(state.settings.shipping_rules&&(!state.country||!state.method||!methodAvailable(state.method)))throw new Error(tr(state.country?'shippingChooseMethod':'shippingChooseCountry'));
      return HN.request(HN.api('checkout'), {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'quote',items:HN.cart.list(),shipping_method:state.method,country:state.country,promo:getPromo()})});
    }).then(function (data) { if (revision === state.revision) acceptQuote(data); })
      .catch(function (err) {
        if (revision !== state.revision) return;
        if (btn) { btn.textContent = tr('quoteUnavailable'); btn.disabled = true; }
        HN.loadError(document.querySelector('.checkout-items'), state.loaded ? refreshQuote : function () { init(true); }, 'quoteUnavailable');
        var apply = document.getElementById('applyDiscount'); if (apply) apply.disabled = !state.loaded;
        window.hnToast && hnToast(tr('checkoutError'), err.message || tr('quoteUnavailable'), 'error');
      });
  }

  function renderSummary() {
    if (!state.quote) return;
    var items = HN.cart.list();
    var t = totals();
    var count = items.reduce(function (n, it) { return n + (it.qty || 1); }, 0);

    var subEl = document.getElementById('checkoutSummarySubtotal');
    var shipEl = document.getElementById('checkoutSummaryShipping');
    var taxEl = document.getElementById('checkoutSummaryTax');
    var discEl = document.getElementById('checkoutSummaryDiscount');
    var discRow = document.getElementById('checkoutDiscountRow');
    var totalEl = document.getElementById('checkoutSummaryTotal');
    var labelEl = document.getElementById('sumSubtotalLabel');

    if (labelEl) labelEl.textContent = tr('sumSubtotal') + (count ? ' (' + count + ')' : '');
    if (subEl) subEl.textContent = formatMoney(t.subtotal);
    if (shipEl) shipEl.textContent = t.shipping === 0 && t.subtotal > 0 ? tr('free') : formatMoney(t.shipping);
    if (taxEl) taxEl.textContent = formatMoney(t.tax);
    if (discRow) discRow.style.display = t.discount > 0 ? '' : 'none';
    if (discEl) discEl.textContent = '-' + formatMoney(t.discount);
    HN.renderCartOffer('checkout', state.quote.discount, t, formatMoney);
    if (totalEl) totalEl.textContent = formatMoney(t.total);

    var btn = document.getElementById('placeOrderBtn');
    if (btn && !btn.disabled) btn.textContent = (state.payment === 'ccp' ? tr('placeOrderTransfer') : tr('placeOrder')) + ' \u2022 ' + formatMoney(t.total);
  }

  function setEmptyCartButton() {
    var btn = document.getElementById('placeOrderBtn');
    if (!btn) return;
    btn.disabled = true;
    btn.textContent = tr('placeOrder');
  }

  function renderItems() {
    if (!state.quote) return;
    var box = document.querySelector('.cart-summary');
    if (!box) return;
    var items = HN.cart.list();
    var holder = box.querySelector('.checkout-items');
    if (!holder) return;

    var html = '';
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var variant = [it.color, it.size].filter(Boolean).join(' \u2022 ');
      html += '<div style="display: flex; gap: var(--spacing-md); align-items: center;">' +
        '<img src="' + esc(HN.image(it.image || 'images/hero.jpg', 160)) + '" alt="" decoding="async" style="width: 60px; height: 80px; object-fit: cover; border-radius: var(--radius-sm);">' +
        '<div style="flex: 1;"><p style="font-size: 0.9375rem; font-weight: 600;">' + esc(localizedName(it)) + '</p>' +
        (variant ? '<p style="font-size: 0.875rem; color: var(--color-gray);">' + esc(variant) + ' \u2022 ' + tr('qtyShort') + ' : ' + (it.qty || 1) + '</p>' : '') +
        '</div><span>' + formatMoney(it.priceCents) + '</span></div>';
    }
    holder.innerHTML = html;
  }

  function renderShippingMethodPrices() {
    if(state.settings.shipping_rules){
      document.querySelectorAll('.payment-method[data-method]').forEach(function(node){var method=node.getAttribute('data-method'),enabled=methodAvailable(method),price=state.quote&&state.quote.shipping?state.quote.shipping.methods[method]:null;
        node.hidden=!enabled;node.setAttribute('aria-disabled',enabled?'false':'true');node.classList.toggle('selected',state.method===method&&enabled);node.setAttribute('aria-pressed',state.method===method&&enabled?'true':'false');
        var strong=node.querySelector('strong');if(strong)strong.textContent=price===null?'…':price===0?tr('free'):formatMoney(price);
      });return;
    }
    var s = state.settings || DEFAULTS;
    var rates = {
      standard: s.standard_cents || 0,
      express: s.express_cents || 0,
      next_day: s.nextday_cents || 0,
      pickup: s.pickup_cents || 0
    };
    var subtotal = 0;
    var items = HN.cart.list();
    for (var i = 0; i < items.length; i++) subtotal += (items[i].priceCents || 0) * (items[i].qty || 1);
    document.querySelectorAll('.payment-method[data-method]').forEach(function (m) {
      var method = m.getAttribute('data-method');
      var strong = m.querySelector('strong');
      if (!strong) return;
      if (method === 'standard' && subtotal >= (s.free_threshold_cents || 0)) {
        strong.textContent = tr('free');
      } else {
        strong.textContent = HN.money(rates[method] || 0);
      }
    });
  }

  function injectPickupMethod() {
    if (!state.settings.shipping_rules && !state.settings.pickup_enabled) return;
    var container = document.querySelector('.payment-methods');
    if (!container) return;
    if (document.querySelector('.payment-method[data-method="pickup"]')) return;
    var fee = state.settings.pickup_cents || 0;
    var div = document.createElement('div');
    div.className = 'payment-method';
    div.setAttribute('data-method', 'pickup');
    div.innerHTML =
      '<span class="payment-radio"></span>' +
      '<div class="payment-details">' +
      '<p class="payment-name">' + tr('shipPickup') + '</p>' +
      '<p class="payment-desc">' + tr('shipPickupD') + '</p>' +
      '</div>' +
      '<strong>' + (fee === 0 ? tr('free') : HN.money(fee)) + '</strong>';
    container.appendChild(div);
  }

  function ensurePickupField() {
    var box = document.getElementById('pickupField');
    if (box) return box;
    var step2 = document.querySelector('.checkout-section .payment-methods');
    var shipSection = step2 ? step2.closest('.checkout-section') : null;
    if (!shipSection) return null;
    var wrap = document.createElement('div');
    wrap.id = 'pickupField';
    wrap.hidden = true;
    shipSection.appendChild(wrap);
    if (window.HN_PICKUP_SELECTOR) state.pickupSelector = window.HN_PICKUP_SELECTOR(wrap, syncPickupButton);
    else wrap.textContent = tr('pickupUnavailable');
    return wrap;
  }

  function termsAccepted() {
    var terms = document.getElementById('checkoutTerms');
    return !!(terms && terms.checked);
  }

  function paymentChosen() {
    if (state.payment === 'ccp') return transferReady();
    if (state.payment === 'card') return !dzd();
    return false;
  }

  function syncPickupButton() {
    var button = document.getElementById('placeOrderBtn');
    if (!button) return;
    button.disabled = state.paying || !state.quote || !methodAvailable(state.method) || !paymentChosen() || !termsAccepted() || (window.HN_CHECKOUT_CANCEL && HN_CHECKOUT_CANCEL.pending()) || (state.method === 'pickup' && (!state.pickupSelector || !state.pickupSelector.value() || (state.settings.shipping_rules && state.pickupSelector.value().country_code!==state.country)));
    if (!button.disabled) button.textContent = orderLabel();
  }

  /* ---------- Paiement : carte (Stripe) ou virement CCP / BaridiMob ---------- */

  function paymentAvailable(method) {
    if (method === 'ccp') return transferReady() && dzd();
    if (method === 'card') return !dzd();
    return false;
  }

  function configurePayment() {
    var ccp = transferReady() && dzd(), card = !dzd();
    if (state.payment === 'ccp' && !ccp) state.payment = '';
    if (state.payment === 'card' && !card) state.payment = '';
    if (!state.payment) state.payment = state.country === 'DZ' && ccp ? 'ccp' : card ? 'card' : ccp ? 'ccp' : '';
    if (state.country === 'DZ' && ccp) state.payment = 'ccp';
    syncPaymentUI();
  }

  function syncPaymentUI() {
    var nodes = document.querySelectorAll('.payment-method[data-pay]');
    nodes.forEach(function (n) {
      var p = n.getAttribute('data-pay'), ok = paymentAvailable(p), chosen = ok && state.payment === p;
      n.hidden = !ok;
      n.classList.toggle('selected', chosen);
      n.setAttribute('aria-pressed', chosen ? 'true' : 'false');
    });
    var cardNode = document.querySelector('.payment-method[data-pay="card"]');
    if (cardNode && dzd()) cardNode.hidden = true;
    var cardNote = document.getElementById('cardNote');
    if (cardNote) cardNote.hidden = state.payment !== 'card';
    var panel = document.getElementById('transferPanel');
    if (panel) panel.hidden = state.payment !== 'ccp';
    var secure = document.getElementById('secureNote');
    if (secure) secure.textContent = tr(state.payment === 'ccp' ? 'secureTransfer' : 'secureStripe');
    var missing = document.getElementById('paymentUnavailableNote');
    if (missing) {
      var none = !paymentAvailable('card') && !paymentAvailable('ccp');
      missing.hidden = !none;
      if (none) missing.textContent = tr(dzd() ? 'transferUnavailable' : 'paymentUnavailable');
    }
    renderTransferPreview();
    syncPickupButton();
  }

  function renderTransferPreview() {
    var box = document.getElementById('transferAccountPreview');
    if (!box) return;
    var t = state.transfer;
    if (!transferReady()) { box.innerHTML = ''; return; }
    var rows = [];
    if (t.bank) rows.push('<div class="transfer-account-row"><span>' + esc(tr('transferBank')) + '</span><strong>' + esc(t.bank) + '</strong></div>');
    if (t.holder) rows.push('<div class="transfer-account-row"><span>' + esc(tr('transferHolder')) + '</span><strong>' + esc(t.holder) + '</strong></div>');
    if (t.ccp) rows.push('<div class="transfer-account-row"><span>CCP</span><strong>' + esc(t.ccp) + '</strong></div>');
    if (t.rip) rows.push('<div class="transfer-account-row"><span>RIP</span><strong>' + esc(t.rip) + '</strong></div>');
    box.innerHTML = rows.join('');
    var policy = document.getElementById('transferReturnPolicy');
    if (policy && state.quote) policy.textContent = tr('transferPolicyNote');
  }

  function wirePaymentMethods() {
    document.querySelectorAll('.payment-method[data-pay]').forEach(function (n) {
      n.addEventListener('click', function () {
        if (state.paying) return;
        var p = n.getAttribute('data-pay');
        if (!paymentAvailable(p)) return;
        state.payment = p;
        syncPaymentUI();
      });
      n.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); n.click(); }
      });
    });
    var terms = document.getElementById('checkoutTerms');
    if (terms) terms.addEventListener('change', syncPickupButton);
  }

  /* ---------- Adresses en Algérie : wilaya / daïra / commune ---------- */

  function dzMode() { return state.country === 'DZ'; }

  function fillWilayas() {
    var select = document.getElementById('dzWilaya');
    if (!select || !window.HN_ALGERIA || select.options.length) return;
    select.innerHTML = '<option value="" data-i18n="dzChooseWilaya">' + esc(tr('dzChooseWilaya')) + '</option>' +
      window.HN_ALGERIA.wilayas.map(function (w) {
        return '<option value="' + w.code + '">' + w.code + ' \u2014 ' + esc(w.name) + '</option>';
      }).join('');
  }

  function fillDairas(keep) {
    var w = document.getElementById('dzWilaya'), d = document.getElementById('dzDaira');
    if (!w || !d) return;
    var list = w.value && window.HN_ALGERIA ? window.HN_ALGERIA.dairas(w.value) : [];
    d.innerHTML = '<option value="" data-i18n="dzChooseDaira">' + esc(tr('dzChooseDaira')) + '</option>' +
      list.map(function (x) { return '<option value="' + esc(x.name) + '">' + esc(x.name) + '</option>'; }).join('');
    d.value = keep && list.some(function (x) { return x.name === keep; }) ? keep : '';
    fillCommunes('');
  }

  function fillCommunes(keep) {
    var w = document.getElementById('dzWilaya'), d = document.getElementById('dzDaira'), c = document.getElementById('dzCommune');
    if (!w || !d || !c) return;
    var list = w.value && d.value && window.HN_ALGERIA ? window.HN_ALGERIA.communes(w.value, d.value) : [];
    c.innerHTML = '<option value="" data-i18n="dzChooseCommune">' + esc(tr('dzChooseCommune')) + '</option>' +
      list.map(function (x) { return '<option value="' + esc(x.name) + '">' + esc(x.name) + '</option>'; }).join('');
    c.value = keep && list.some(function (x) { return x.name === keep; }) ? keep : '';
    syncDzMirror();
  }

  function syncDzMirror() {
    if (!dzMode()) return;
    var w = document.getElementById('dzWilaya'), d = document.getElementById('dzDaira'), c = document.getElementById('dzCommune');
    var wil = w && window.HN_ALGERIA ? window.HN_ALGERIA.wilaya(w.value) : null;
    var comm = w && d && c && window.HN_ALGERIA ? window.HN_ALGERIA.commune(w.value, d.value, c.value) : null;
    var city = document.getElementById('city'), stateEl = document.getElementById('state'), postal = document.getElementById('postalCode');
    if (city) city.value = c ? c.value : '';
    if (stateEl) stateEl.value = wil ? wil.name : '';
    if (postal) postal.value = comm ? comm.postal : '';
  }

  function syncAlgeriaUI() {
    var isDz = dzMode();
    var stateGroup = document.getElementById('stateGroup');
    if (stateGroup) {
      var hideState = isDz || state.country === 'FR';
      stateGroup.hidden = hideState;
      if (hideState && !isDz) { var stateInput = document.getElementById('state'); if (stateInput) stateInput.value = ''; }
    }
    var dz = document.getElementById('dzAddress');
    if (dz) dz.hidden = !isDz;
    ['intlAddress', 'addressGroup', 'address2Group', 'postalGroup'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.hidden = isDz;
    });
    if (isDz) {
      fillWilayas();
      var dairas = document.getElementById('dzDaira');
      var communes = document.getElementById('dzCommune');
      var keepDaira = dairas ? dairas.value : '';
      var keepCommune = communes ? communes.value : '';
      fillDairas(keepDaira);
      if (keepCommune) fillCommunes(keepCommune);
      syncDzMirror();
    }
  }

  function wireAlgeria() {
    fillWilayas();
    var w = document.getElementById('dzWilaya'), d = document.getElementById('dzDaira'), c = document.getElementById('dzCommune'), detail = document.getElementById('dzDetail');
    if (w) w.addEventListener('change', function () { fillDairas(''); });
    if (d) d.addEventListener('change', function () { fillCommunes(''); });
    if (c) c.addEventListener('change', syncDzMirror);
    if (detail) detail.addEventListener('input', function () { syncDzMirror(); });
    syncAlgeriaUI();
  }

  function algeriaComplete() {
    var w = document.getElementById('dzWilaya'), d = document.getElementById('dzDaira'), c = document.getElementById('dzCommune'), detail = document.getElementById('dzDetail');
    return !!(w && w.value && d && d.value && c && c.value && detail && detail.value.trim());
  }

  function wireShippingMethods() {
    injectPickupMethod();
    var methods = document.querySelectorAll('.payment-method[data-method]');
    methods.forEach(function (m) {
      m.setAttribute('role', 'button'); m.tabIndex = 0;
      m.setAttribute('aria-pressed', m.classList.contains('selected') ? 'true' : 'false');
      m.addEventListener('keydown', function (event) { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); m.click(); } });
      m.addEventListener('click', function () {
        if (state.paying || !methodAvailable(m.getAttribute('data-method'))) return;
        methods.forEach(function (x) { x.classList.remove('selected'); x.setAttribute('aria-pressed', 'false'); });
        m.classList.add('selected');
        m.setAttribute('aria-pressed', 'true');
        state.method = m.getAttribute('data-method');
        updateDeliveryUI();
        refreshQuote();
      });
    });
    var country=document.getElementById('country');
    if(country)country.addEventListener('change',function(){if(state.paying)return;state.country=country.value;state.quote=null;try{window.sessionStorage.setItem('hn-shipping-choice',JSON.stringify({country:state.country,method:state.method}));}catch(e){}if(window.HN_SHIPPING_COUNTRY)window.HN_SHIPPING_COUNTRY.choose(state.country);init(true);});
  }

  function updateDeliveryUI() {
    var box = ensurePickupField();
    if (!box) return;
    if (state.pickupSelector) { if(state.settings.shipping_rules&&state.pickupSelector.setCountry)state.pickupSelector.setCountry(state.country);state.pickupSelector.setActive(state.method === 'pickup'); }
    else box.hidden = state.method !== 'pickup';
    syncPickupButton();
  }

  function wirePromo() {
    var applyBtn = document.getElementById('applyDiscount');
    var input = document.getElementById('discountInput');
    if (applyBtn && input) {
      applyBtn.addEventListener('click', function () {
        if (state.paying) return;
        var code = input.value.trim().toUpperCase();
        if (!code) { setPromo(''); refreshQuote(); return; }
        var rate = window.HN && typeof window.HN.promoRate === 'function'
          ? window.HN.promoRate(code)
          : (PROMO_LOCAL[code] || 0);
        if (rate > 0) {
          setPromo(code);
        } else {
          setPromo('');
          window.hnToast && hnToast(tr('invalidCode'), tr('invalidCodeMsg'), 'error');
        }
        refreshQuote();
      });
    }
  }

  function val(id) {
    var el = document.getElementById(id);
    return el ? el.value.trim() : '';
  }

  function wirePlaceOrder() {
    var btn = document.getElementById('placeOrderBtn');
    if (!btn) return;

    btn.addEventListener('click', function () {
      if (!state.quote || state.paying) return;
      var items = HN.cart.list();
      if (!items.length) {
        window.location.href = HN.pageUrl('cart.html');
        return;
      }

      var email = val('contactEmail');
      var name = val('fullName');
      var isPickup = state.method === 'pickup';
      var pickup = isPickup && state.pickupSelector ? state.pickupSelector.value() : null;
      var isDz = dzMode() && !isPickup;
      var dzDetail = val('dzDetail');

      var payload = {
        lang: HN.lang(),
        items: items.map(function (it) {
          return {
            slug: it.slug,
            qty: it.qty || 1,
            color: it.color || '',
            size: it.size || '',
            variantId: it.variantId || null
          };
        }),
        email: email,
        customer_name: name,
        phone: val('contactPhone'),
        address1: isPickup ? 'Retrait' : isDz ? dzDetail : val('address1'),
        address2: isPickup ? '' : isDz ? [val('dzWilaya') ? window.HN_ALGERIA.wilaya(val('dzWilaya')).name : '', val('dzDaira')].filter(Boolean).join(' / ') : val('address2'),
        city: isPickup ? 'Retrait' : val('city'),
        state: isPickup ? '' : val('state'),
        postal_code: isPickup ? '' : val('postalCode'),
        country: state.settings.shipping_rules ? state.country : isPickup ? 'FR' : val('country'),
        shipping_method: isPickup ? 'pickup' : state.method,
        pickup: pickup,
        delivery_type: isPickup ? 'pickup' : 'home',
        payment_method: state.payment,
        promo: getPromo(),
        expected_total_cents: state.quote.totals.total,
        expected_currency: state.quote.currency.code,
        expected_policy_version: state.quote.return_policy.version
      };

      if (!termsAccepted()) {
        window.hnToast && hnToast(tr('checkoutError'), tr('termsRequired'), 'error');
        return;
      }
      if (!paymentChosen()) {
        window.hnToast && hnToast(tr('checkoutError'), tr(state.payment === 'ccp' ? 'transferUnavailable' : 'paymentUnavailable'), 'error');
        return;
      }
      if (!email || !name) {
        window.hnToast && hnToast(tr('checkoutError'), tr('checkoutErrorMsg'), 'error');
        return;
      }
      if (isPickup) {
        if (!pickup || !payload.phone) {
          window.hnToast && hnToast(tr('checkoutError'), tr(pickup ? 'phoneLabel' : 'pickupChoose') + ' *', 'error');
          if (state.pickupSelector && !pickup) state.pickupSelector.focus();
          return;
        }
      } else if (isDz && !algeriaComplete()) {
        window.hnToast && hnToast(tr('checkoutError'), tr('dzIncomplete'), 'error');
        return;
      } else if (!payload.address1 || !payload.city || !payload.postal_code) {
        window.hnToast && hnToast(tr('checkoutError'), tr('checkoutErrorMsg'), 'error');
        return;
      }

      state.paying = true;
      if (state.pickupSelector) state.pickupSelector.lock(true);
      btn.disabled = true;
      btn.textContent = tr('processing');

      if (HN.track) HN.track('checkout_attempt');

      fetch(HN.api('checkout'), {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, window.HN_AUTH && HN_AUTH.isAuthed() ? { 'Authorization': 'Bearer ' + HN_AUTH.token() } : {}),
        body: JSON.stringify(payload)
      })
        .then(function (res) { return res.json().then(function (data) { return { status: res.status, data: data }; }); })
        .then(function (out) {
          if (out.status === 200 && out.data.redirect) {
            try { window.localStorage.setItem('hn-transfer-link', out.data.order_number + '|' + out.data.token); } catch (e) {}
            var target = out.data.redirect;
            try {
              var redirectUrl = new URL(target, window.location.href);
              target = HN.pageUrl('transfer.html') + redirectUrl.search;
            } catch (e) {}
            window.location.href = target;
          } else if (out.status === 200 && out.data.url) {
            if (window.HN_CHECKOUT_CANCEL) HN_CHECKOUT_CANCEL.remember(out.data.orderId, out.data.cancel_token);
            window.location.href = out.data.url;
          } else if (out.status === 409 && out.data.totals) {
            state.paying = false;
            if (state.pickupSelector) state.pickupSelector.lock(false);
            acceptQuote(out.data);
            window.hnToast && hnToast(tr('checkoutError'), tr('quoteChanged'), 'error');
          } else if (/^pickup_/.test(out.data.code || '')) {
            var error = new Error(tr(out.data.code === 'pickup_changed' ? 'pickupChanged' : 'pickupUnavailable'));
            error.pickup = true; throw error;
          } else {
            throw new Error(
              out.data.error === 'Shipping unavailable' ? tr('shippingUnavailable')
                : out.data.error === 'promo_customer_limit' ? tr('promoCustomerLimit')
                  : out.data.error === 'checkout_minimum' ? tr('checkoutMinimum')
                    : /^transfer_/.test(out.data.error || '') ? tr('transferUnavailable')
                      : out.data.error === 'payment_method_required' ? tr('paymentUnavailable')
                        : tr('checkoutUnavailable'));
          }
        })
        .catch(function (err) {
          state.paying = false;
          if (state.pickupSelector) {
            state.pickupSelector.lock(false);
            if (err.pickup) state.pickupSelector.invalidate('pickupUnavailable');
          }
          btn.disabled = false;
          syncPickupButton();
          window.hnToast && hnToast(tr('checkoutError'), err.message || tr('demoMsg'), 'error');
        });
    });
  }

  function showPendingQuote() {
    HN.loading(document.querySelector('.checkout-items'), 'row', Math.max(1, HN.cart.list().length));
    document.querySelectorAll('[id^="checkoutSummary"]').forEach(function (el) { el.innerHTML = '<span class="live-amount" aria-hidden="true"></span>'; });
    var policy = document.getElementById('checkoutReturnPolicy'); if (policy) policy.textContent = '';
    var discount = document.getElementById('checkoutDiscountRow'); if (discount) discount.style.display = 'none';
    var notice = document.getElementById('checkoutOfferNotice'); if (notice) { notice.hidden = true; notice.textContent = ''; }
    var apply = document.getElementById('applyDiscount'); if (apply) apply.disabled = true;
  }

  function init(force) {
    var configRequest=++state.configRevision;
    var items = HN.cart.list();
    if (!items.length) {
      setEmptyCartButton();
      window.location.href = HN.pageUrl('cart.html');
      return;
    }

    showPendingQuote();
    state.loaded = false;
    var button = document.getElementById('placeOrderBtn'); if (button) button.disabled = true;
    state.configuration = Promise.all([HN.requireConfig(force),window.HN_SHIPPING_COUNTRY?window.HN_SHIPPING_COUNTRY.ready:Promise.resolve()])
      .then(function (results) {
        var data=results[0];
        if(configRequest!==state.configRevision)return;
        if (data && data.settings) {
          state.settings = {};
          Object.keys(DEFAULTS).forEach(function (k) {
            state.settings[k] = data.settings[k] !== undefined ? data.settings[k] : DEFAULTS[k];
          });
          if(data.settings.shipping_rules)state.settings.shipping_rules=window.HN_SHIPPING.clean(data.settings.shipping_rules);
        } else {
          state.settings = DEFAULTS;
        }
        if (data) {
          if (data.transfer) state.transfer = data.transfer;
          if (data.currency) state.currency = data.currency;
        }
      })
      .then(function () {
        if(configRequest!==state.configRevision)return;
        configureCountry();
        state.loaded = true;
        if (!state.wired) {
          wireShippingMethods();
          wirePaymentMethods();
          wireAlgeria();
          wirePromo();
          wirePlaceOrder();
          state.wired = true;
        }
        configurePayment();
        syncAlgeriaUI();
        renderShippingMethodPrices();
        updateDeliveryUI();
      });
    refreshQuote();
  }

  document.addEventListener('langchange', function () { if (state.loaded) { configureCountry();renderShippingMethodPrices(); } renderSummary(); renderReturnPolicy(); syncPaymentUI(); syncAlgeriaUI(); syncPickupButton(); });
  document.addEventListener('hn:config', function () { if (state.loaded && !state.paying) init(true); });
  if(typeof window.setInterval==='function')window.setInterval(function(){if(!document.hidden&&state.loaded&&!state.paying)init(true);},30000);
  document.addEventListener('visibilitychange',function(){if(!document.hidden&&state.loaded&&!state.paying)init(true);});
  document.addEventListener('hn:shipping-country',function(){if(state.paying||!window.HN_SHIPPING_COUNTRY)return;var next=window.HN_SHIPPING_COUNTRY.current()||'';if(next!==state.country){state.country=next;if(state.loaded)init(true);}});
  Promise.resolve(window.HN_CHECKOUT_CANCEL && HN_CHECKOUT_CANCEL.ready).then(function () { init(); });
  document.addEventListener('hn:checkout-cancelled', function () { if (state.loaded && !state.paying) init(true); });
  window.addEventListener('pageshow', function (event) {
    if (event.persisted) Promise.resolve(window.HN_CHECKOUT_CANCEL && HN_CHECKOUT_CANCEL.run()).then(function () { state.paying = false; if (state.pickupSelector) state.pickupSelector.lock(false); init(true); });
  });
})();
