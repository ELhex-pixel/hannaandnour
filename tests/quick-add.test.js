const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const translations = require('../public/js/i18n');
const clone = value => JSON.parse(JSON.stringify(value));
const settle = () => new Promise(resolve => setImmediate(resolve));

function setup(variants = [], options = {}) {
  const cache = new Map(), nodes = [], events = {}, windowEvents = {}, pollTimers = new Map();
  let timerId = 0;
  const state = { lang: options.lang || 'fr', calls: [], messages: [], product: { id: randomUUID(), slug: 'veste-test', name_fr: 'Veste test', name_en: 'Test jacket', name_ar: 'سترة اختبار', price_cents: 2000, active: true, catalog_deleted_at: null, colors: [], sizes: [], variants }, config: { currency: { code: 'eur', symbol: '€' }, settings: { tax_rate: 0.2 }, return_policy: { days: 14 } }, failed: false, gates: [] };
  function element(tag) {
    const node = { tag, children: [], handlers: {}, disabled: false, hidden: false, open: false, _value: '', _text: '', attrs: {},
      addEventListener(type, handler) { this.handlers[type] = handler; }, appendChild(child) { this.children.push(child); }, setAttribute(key, value) { this.attrs[key] = value; },
      focus() {}, showModal() { this.open = true; }, close() { this.open = false; },
      get textContent() { return this._text + this.children.map(child => child.textContent).join(' '); }, set textContent(value) { this._text = String(value); this.children = []; this._value = ''; },
      get value() { return this._value; }, set value(value) { const text = String(value); this._value = tag === 'select' && !this.children.some(child => child.value === text) ? '' : text; }
    }; nodes.push(node); return node;
  }
  const document = { readyState: 'loading', body: element('body'), contains: () => true, createElement: element, getElementById: id => nodes.find(node => node.id === id) || null, querySelectorAll: () => [], addEventListener(type, handler) { (events[type] || (events[type] = [])).push(handler); }, dispatchEvent(event) { (events[event.type] || []).forEach(handler => handler(event)); } };
  const context = { window: { HN_CONFIG: { API_BASE: '/api' }, location: { href: '' }, localStorage: { getItem: key => cache.get(key) || null, setItem: (key, value) => cache.set(key, value) }, I18n: { lang: () => state.lang, t: (key, params = {}) => (translations[state.lang][key] || key).replace(/\{(\w+)\}/g, (_, name) => params[name]) }, hnToast: (title, message, type) => state.messages.push({ title, message, type }) }, document, CustomEvent: class { constructor(type) { this.type = type; } }, AbortController, URLSearchParams, setTimeout, clearTimeout,
    fetch: async (url, options) => {
      state.calls.push({ url, options });
      if (state.failed) throw new Error('Local network failure');
      if (url.includes('/products') && state.wait) await new Promise(resolve => state.gates.push(resolve));
      return { ok: true, json: async () => url.endsWith('/config') ? clone(state.config) : url.includes('/products') ? { products: state.product ? [clone(state.product)] : [] } : {} };
    }
  };
  context.setTimeout = (fn, ms) => { if (ms === 15000) { const id = 'poll-' + (++timerId); pollTimers.set(id, fn); return id; } return setTimeout(fn, ms); };
  context.clearTimeout = id => { if (pollTimers.has(id)) pollTimers.delete(id); else clearTimeout(id); };
  context.window.addEventListener = (type, handler) => { windowEvents[type] = handler; };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('public/js/store.js', 'utf8'), context);
  vm.runInContext(fs.readFileSync('public/js/product-sizes.js', 'utf8'), context);
  vm.runInContext(fs.readFileSync('public/js/quick-add.js', 'utf8'), context);
  const button = element('button'); button.closest = () => ({ getAttribute: () => 'veste-test' });
  const HN = context.window.HN;
  return { state, cache, context, nodes, HN, button, pollTimers, windowEvents, node: document.getElementById, dialog: () => nodes.find(node => node.tag === 'dialog'), add: () => HN.quickAdd(button), refresh: () => document.getElementById('quickAddRefresh').handlers.click(), async poll() { const [id, fn] = pollTimers.entries().next().value; pollTimers.delete(id); await fn(); }, choose(id) { const select = document.getElementById('quickAddVariant'); select.value = id; select.handlers.change(); }, submit() { nodes.find(node => node.tag === 'form').handlers.submit({ preventDefault() {} }); return settle(); } };
}
const variant = (color, stock, active = true) => ({ id: randomUUID(), color, size: 'Unique', stock, active });

test('Ajout rapide ajoute la seule variante réelle avec son prix frais et sans navigation', async () => {
  const v = variant('Vin', 3), mock = setup([v]);
  mock.cache.set('hn-products', JSON.stringify([{ slug: 'veste-test', price_cents: 1 }]));
  await mock.add();
  const item = mock.HN.cart.list()[0];
  assert.equal(item.priceCents, 2000); assert.equal(item.variantId, v.id); assert.equal(item.color, 'Vin'); assert.equal(item.size, 'Unique'); assert.equal(item.qty, 1);
  assert.equal(mock.context.window.location.href, ''); assert.equal(mock.dialog(), undefined);
  assert.equal(mock.state.messages.at(-1).type, 'success');
});

test('plusieurs variantes exigent un choix explicite ; les options désactivées ou épuisées ne sont pas ajoutées', async () => {
  const good = variant('Vin', 2), empty = variant('Noir', 0), disabled = variant('Bleu', 30, false);
  const mock = setup([good, empty, disabled]); await mock.add();
  assert.equal(mock.dialog().open, true); assert.equal(mock.HN.cart.list().length, 0); assert.equal(mock.node('quickAddConfirm').disabled, true);
  for (const v of [empty, disabled]) { mock.choose(v.id); await mock.submit(); assert.equal(mock.HN.cart.list().length, 0); }
  mock.choose(good.id); await mock.submit();
  assert.equal(mock.HN.cart.list()[0].variantId, good.id); assert.equal(mock.dialog().open, false);
});

test('le stock et les quantités déjà dans le panier sont revérifiés avant chaque ajout', async () => {
  const a = variant('Vin', 2), b = variant('Noir', 3), mock = setup([a, b]);
  await mock.add(); mock.choose(a.id); await mock.submit();
  await mock.add(); mock.choose(a.id); await mock.submit();
  await mock.add(); mock.choose(a.id); await mock.submit();
  assert.equal(mock.HN.cart.list()[0].qty, 2);
  assert(mock.state.messages.at(-1).message.includes(translations.fr.quickAddLimit));
  mock.context.window.HN_QUICK_ADD.close();
  mock.state.product.variants[0].stock = 5;
  await mock.add(); mock.choose(a.id); await mock.submit();
  assert.equal(mock.HN.cart.list()[0].qty, 3); assert.equal(mock.HN.cart.list()[0].maxQty, 5);
  await mock.add(); mock.choose(b.id); mock.state.product.variants[1].stock = 0; await mock.submit();
  assert.equal(mock.HN.cart.list().length, 1); assert.equal(mock.node('quickAddConfirm').disabled, true);
});

test('un prix ou une devise modifiés sont montrés et exigent une nouvelle confirmation', async () => {
  for (const change of ['price', 'currency']) {
    const a = variant('Vin', 5), mock = setup([a, variant('Noir', 5)]);
    await mock.add(); mock.choose(a.id);
    if (change === 'price') mock.state.product.price_cents = 2400;
    else mock.state.config.currency = { code: 'usd', symbol: '$' };
    await mock.submit();
    assert.equal(mock.HN.cart.list().length, 0);
    assert.equal(mock.node('quickAddStatus').textContent, translations.fr.quickAddPriceChanged);
    await mock.submit();
    assert.equal(mock.HN.cart.list()[0].priceCents, change === 'price' ? 2400 : 2000);
  }
});

test('un produit retiré, un stock inconnu ou un échec réseau ne deviennent jamais un ajout fictif', async () => {
  for (const mode of ['deleted','inactive','unknown','network']) {
    const mock = setup([variant('Vin', mode === 'unknown' ? null : 5)]);
    if (mode === 'deleted') mock.state.product.catalog_deleted_at = '2026-10-11T12:00:00Z';
    if (mode === 'inactive') mock.state.product.active = false;
    if (mode === 'network') mock.state.failed = true;
    await mock.add();
    if (mode === 'unknown') { assert.equal(mock.node('quickAddConfirm').disabled, true); await mock.submit(); }
    assert.equal(mock.HN.cart.list().length, 0); assert(!mock.state.messages.some(message => message.type === 'success'));
  }
});

test('les doubles clics et les réponses arrivées après fermeture ne dupliquent pas le panier', async () => {
  const mock = setup([variant('Vin', 5)]); mock.state.wait = true;
  const first = mock.add(); await mock.add(); await settle();
  assert.equal(mock.state.calls.filter(call => call.url.includes('/products')).length, 1);
  mock.state.gates[0](); await first; assert.equal(mock.HN.cart.list()[0].qty, 1);
  const a = variant('Vin', 5), dialog = setup([a, variant('Noir', 5)]);
  await dialog.add(); dialog.choose(a.id); dialog.state.wait = true; await dialog.submit();
  dialog.context.window.HN_QUICK_ADD.close(); dialog.state.gates[0](); await settle();
  assert.equal(dialog.HN.cart.list().length, 0); assert.equal(dialog.dialog().open, false);
});

test('les options et le bouton de confirmation sont traduits FR/EN/AR et les choix sont conservés', async () => {
  for (const lang of ['fr','en','ar']) {
    const a = variant('Vin', 5), mock = setup([a, variant('Noir', 5)], { lang });
    await mock.add(); mock.choose(a.id);
    assert.equal(mock.node('quickAddConfirm').textContent, translations[lang].quickAddConfirm);
    assert.equal(mock.node('quickAddStatus').textContent, translations[lang].quickAddStock.replace('{n}', '5'));
    await mock.submit(); assert.equal(mock.HN.cart.list()[0].color, 'Vin');
  }
});
test('ajouter depuis les favoris utilise aussi le sélecteur de variantes, sans ajout direct incomplet',()=>{
  let click,chosen=null;
  const button={kind:'add'},card={getAttribute:()=> 'veste-test'};
  const context={document:{getElementById:()=>({addEventListener:(type,fn)=>{click=fn;}})},HN:{quickAdd:btn=>{chosen=btn;},cart:{add(){throw new Error('Unselected variant must not be added');}}}};
  const source=fs.readFileSync('public/js/account.js','utf8');
  vm.runInNewContext(source.slice(source.indexOf('  function wireWishlistGrid()'),source.indexOf('  function renderWishlist()'))+';wireWishlistGrid();',context);
  click({target:{closest:selector=>selector==='.wishlist-add'?button:selector==='.product-card'?card:null}});
  assert.equal(chosen,button);
});
test('la fenêtre ouverte synchronise les prix et variantes admin toutes les 15 secondes sans ajouter au panier', async () => {
  const a = variant('Vin', 5), b = variant('Noir', 3), mock = setup([a, b]);
  await mock.add(); mock.choose(a.id);
  assert.equal(mock.pollTimers.size, 1);
  mock.state.product.name_fr = 'Cape mise à jour';
  mock.state.product.price_cents = 2500;
  mock.state.product.variants[0].stock = 8;
  const added = variant('Taupe', 12); mock.state.product.variants.push(added);
  await mock.poll();
  assert.equal(mock.node('quickAddTitle').textContent, 'Cape mise à jour');
  const price = mock.nodes.find(node => node.className === 'quick-add-price');
  assert.equal(price.textContent, '25,00 €');
  assert.equal(mock.node('quickAddVariant').value, a.id);
  assert(mock.node('quickAddVariant').children.some(option => option.value === added.id && option.textContent.includes('12')));
  assert.equal(mock.node('quickAddStatus').textContent, translations.fr.quickAddPriceChanged);
  assert.equal(mock.node('quickAddSyncStatus').textContent, translations.fr.quickAddUpdated);
  assert.equal(mock.HN.cart.list().length, 0);
  assert.equal(mock.pollTimers.size, 1);
  assert(mock.state.calls.filter(call => call.url.includes('/products')).every(call => call.options.cache === 'no-store'));
  mock.context.window.HN_QUICK_ADD.close(); assert.equal(mock.pollTimers.size, 0);
});

test('aucune nouvelle option n’est choisie automatiquement si l’admin retire ou désactive la sélection', async () => {
  for (const mode of ['removed','disabled','empty','unselected']) {
    const a = variant('Vin', 5), b = variant('Noir', 3), mock = setup([a, b]);
    await mock.add(); if (mode !== 'unselected') mock.choose(a.id);
    if (mode === 'removed') mock.state.product.variants = [b];
    if (mode === 'unselected') mock.state.product.variants = [a];
    if (mode === 'disabled') mock.state.product.variants[0].active = false;
    if (mode === 'empty') mock.state.product.variants[0].stock = 0;
    await mock.poll();
    assert.equal(mock.node('quickAddConfirm').disabled, true);
    assert.notEqual(mock.node('quickAddVariant').value, b.id);
    if (mode === 'removed' || mode === 'unselected') assert.equal(mock.node('quickAddVariant').value, '');
    await mock.submit(); assert.equal(mock.HN.cart.list().length, 0);
  }
});

test('une panne de synchronisation ou un produit retiré bloque l’ajout jusqu’à confirmation de données fraîches', async () => {
  for (const mode of ['network','deleted']) {
    const a = variant('Vin', 5), mock = setup([a, variant('Noir', 3)]);
    await mock.add(); mock.choose(a.id);
    if (mode === 'network') mock.state.failed = true; else mock.state.product.catalog_deleted_at = '2026-10-11T12:00:00Z';
    await mock.refresh();
    assert.equal(mock.node('quickAddConfirm').disabled, true);
    assert.equal(mock.node('quickAddSyncStatus').textContent, translations.fr.quickAddSyncFailed);
    await mock.submit(); assert.equal(mock.HN.cart.list().length, 0);
    mock.state.failed = false; mock.state.product.catalog_deleted_at = null;
    await mock.refresh();
    assert.equal(mock.node('quickAddConfirm').disabled, false);
    assert.equal(mock.node('quickAddVariant').value, a.id);
  }
});

test('la synchronisation ne tourne pas en arrière-plan et relit les données au retour sur la page', async () => {
  const mock = setup([variant('Vin', 5), variant('Noir', 3)]);
  await mock.add();
  mock.context.document.hidden = true; mock.context.document.dispatchEvent({ type: 'visibilitychange' });
  assert.equal(mock.pollTimers.size, 0);
  const before = mock.state.calls.length;
  mock.windowEvents.focus(); await settle(); assert.equal(mock.state.calls.length, before);
  mock.state.product.price_cents = 3000;
  mock.context.document.hidden = false; mock.context.document.dispatchEvent({ type: 'visibilitychange' }); await settle();
  assert.equal(mock.nodes.find(node => node.className === 'quick-add-price').textContent, '30,00 €');
  assert.equal(mock.pollTimers.size, 1);
  mock.context.window.HN_QUICK_ADD.close(); const closedCalls = mock.state.calls.length;
  mock.windowEvents.pageshow({ persisted: true }); await settle(); assert.equal(mock.state.calls.length, closedCalls);
});

test('une lecture de synchronisation coalesce les clics et ignore les réponses après fermeture', async () => {
  const a = variant('Vin', 5), mock = setup([a, variant('Noir', 3)]);
  await mock.add(); mock.choose(a.id); mock.state.wait = true;
  const refresh = mock.refresh(); mock.refresh(); mock.windowEvents.focus(); await mock.submit(); await settle();
  assert.equal(mock.state.gates.length, 1);
  assert.equal(mock.HN.cart.list().length, 0);
  mock.context.window.HN_QUICK_ADD.close(); mock.state.gates[0](); await refresh;
  assert.equal(mock.dialog().open, false); assert.equal(mock.pollTimers.size, 0);
  assert.equal(mock.HN.cart.list().length, 0);
});

test('la sélection modifiée pendant la lecture est conservée et les prix affichés suivent la devise admin', async () => {
  const a = variant('Vin', 5), b = variant('Noir', 3), mock = setup([a, b]);
  await mock.add(); mock.choose(a.id); mock.state.wait = true;
  const refresh = mock.refresh(); await settle(); mock.choose(b.id);
  mock.state.product.variants[1].stock = 7; mock.state.config.currency = { code: 'usd', symbol: '$' };
  // The config request is already complete: the next sync confirms the new currency.
  mock.state.gates[0](); await refresh; assert.equal(mock.node('quickAddVariant').value, b.id);
  mock.state.wait = false; await mock.refresh();
  assert.equal(mock.nodes.find(node => node.className === 'quick-add-price').textContent, '20,00 $');
  assert.equal(mock.node('quickAddVariant').value, b.id);
  assert.equal(mock.HN.cart.list().length, 0);
});
test('les trois anciennes variantes Taille unique désactivées ne doublonnent plus les variantes One Size actives', async () => {
  const colors = ['Gris clair','Noir','Gris'];
  const old = colors.map(color => ({ ...variant(color, 0, false), size: 'Taille unique' }));
  const current = colors.map((color, index) => ({ ...variant(color, [2,8,2][index]), size: 'One Size' }));
  const rows = old.concat(current), before = clone(rows), mock = setup(rows);
  await mock.add();
  const options = mock.node('quickAddVariant').children.filter(option => option.value);
  assert.equal(options.length, 3);
  assert.deepEqual(options.map(option => option.value), current.map(v => v.id));
  assert(options.every(option => option.textContent.includes('Taille unique') && !option.disabled));
  assert(!options.some(option => option.textContent.includes('Indisponible')));
  mock.choose(current[1].id); await mock.submit();
  assert.equal(mock.HN.cart.list()[0].size, 'One Size');
  assert.equal(mock.HN.cart.list()[0].variantId, current[1].id);
  assert.deepEqual(rows, before);
});

test('les tailles affichées sont traduites sans modifier les identifiants ni les tailles réelles', async () => {
  for (const lang of ['fr','en','ar']) {
    const one = { ...variant('Noir', 2), size: 'One Size' }, named = { ...variant('Vin', 3), size: '38/40' };
    const mock = setup([one, named], { lang }); await mock.add();
    const options = mock.node('quickAddVariant').children;
    assert(options.find(option => option.value === one.id).textContent.includes(translations[lang].sizeOne));
    assert(options.find(option => option.value === named.id).textContent.includes('38/40'));
    mock.context.window.HN_QUICK_ADD.close();
  }
});

test('les variantes désactivées restent masquées lors de la synchronisation sans inventer un stock illimité', async () => {
  const a = variant('Vin', 2), b = variant('Noir', 3), mock = setup([a,b]);
  await mock.add(); mock.choose(a.id);
  mock.state.product.variants[0].active = false; await mock.refresh();
  assert(!mock.node('quickAddVariant').children.some(option => option.value === a.id));
  assert.equal(mock.node('quickAddVariant').value, '');
  assert.equal(mock.node('quickAddConfirm').disabled, true);
  mock.state.product.variants[1].active = false; await mock.refresh();
  assert.equal(mock.node('quickAddVariant').children.length, 1);
  assert.equal(mock.node('quickAddConfirm').disabled, true);
  await mock.submit(); assert.equal(mock.HN.cart.list().length, 0);
});
