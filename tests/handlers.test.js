const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const crypto = require('node:crypto');

function checkout(overrides = {}, stripeError = false, pickupCheck = async () => ({ code: 'pickup_not_available' })) {
  const exports = {};
  const state = { inserted: 0, stripe: 0, releases: 0, reserves: 0, rows: [], pickupChecks: 0 };
  const value = { return_policy:{ version:'initial',days:30,withdrawal_payer:'customer',fault_payer:'store' }, items: [{ slug: 'veste', qty: 2, price_cents: 1000, color: '', size: '', variantId: null, product: { id: 'product', name_en: 'Jacket', image: 'images/hero.jpg' } }], totals: { subtotal: 2000, discount: 0, tax: 140, shipping: 699, total: 2839 }, currency: { code: 'eur', symbol: '€' }, method: 'standard', promo: null };
  const query = { insert(row) { state.inserted++; state.rows.push(row); return Promise.resolve({ error: null }); }, update() { return this; }, delete() { return this; }, eq() { return this; }, is() { return this; }, then(resolve) { return Promise.resolve({ error: null }).then(resolve); } };
  const shared = {
    json: (statusCode, body) => ({ statusCode, body: JSON.stringify(body) }), getSupabase: () => ({ from: () => query, rpc: async name => { if (name === 'release_order') state.releases++; if (name === 'reserve_order') state.reserves++; return { data: true }; } }), isConfigured: () => true,
    readBody: event => JSON.parse(event.body || '{}'), requireUser: async () => ({ ok: true, user: { id: 'user' } }), getBearer: () => '', rateLimit: async () => null, siteUrl: 'https://example.test', CORS_HEADERS: {}, ...overrides
  };
  class Stripe {
    constructor() { this.checkout = { sessions: { create: async payload => { state.stripe++; state.payload = payload; if (stripeError) throw stripeError === true ? new Error('Network timeout') : stripeError; return { id: 'cs_test', url: 'https://checkout.stripe.com/test' }; }, expire: async () => {} } }; }
  }
  vm.runInNewContext(fs.readFileSync('netlify/functions/checkout.js', 'utf8'), { exports, process: { env: { STRIPE_SECRET_KEY: 'test-key-not-a-secret' } }, require: name => name === 'crypto' ? crypto : name === 'stripe' ? Stripe : name === './shared' ? shared : name === './lib/checkout-cancellation' ? require('../netlify/functions/lib/checkout-cancellation') : name === './lib/sendcloud' ? {createClient:()=>({verifyCheckoutPoint:async selection=>{state.pickupChecks++;return pickupCheck(selection);}})} : name === '../../public/js/pickup-points' ? require('../public/js/pickup-points') : name === './lib/customer-email' ? require('../netlify/functions/lib/customer-email') : { ...require('../public/js/commerce'), quote: async () => value, publicQuote: data => data } });
  return { handler: exports.handler, state, value };
}
const event = payload => ({ httpMethod: 'POST', body: JSON.stringify(payload), headers: {} });
const customer = { email: 'customer@example.test', customer_name: 'Test', address1: 'Rue Test', city: 'Paris', postal_code: '75000', country: 'FR', expected_total_cents: 2839, expected_currency: 'eur', expected_policy_version:'initial' };

test('un devis ne crée ni commande ni session Stripe', async () => {
  const mock = checkout();
  assert.equal((await mock.handler(event({ action: 'quote' }))).statusCode, 200);
  assert.equal(mock.state.inserted, 0);
  assert.equal(mock.state.stripe, 0);
});
test('un prix changé exige une nouvelle confirmation', async () => {
  const mock = checkout();
  const response = await mock.handler(event({ ...customer, expected_total_cents: 1 }));
  assert.equal(response.statusCode, 409);
  assert.equal(JSON.parse(response.body).error, 'quote_changed');
  assert.equal(mock.state.stripe, 0);
});
test('un changement de devise ne peut pas être accepté silencieusement', async () => {
  const mock = checkout();
  assert.equal((await mock.handler(event({ ...customer, expected_currency: 'usd' }))).statusCode, 409);
  assert.equal(mock.state.inserted, 0);
});
test('un changement des conditions de retour exige une nouvelle confirmation avant paiement',async () => {
  const mock = checkout();
  assert.equal((await mock.handler(event({ ...customer,expected_policy_version:'old' }))).statusCode,409);
  assert.equal(mock.state.inserted,0);
  assert.equal(mock.state.stripe,0);
});
test('la limite de débit arrête le checkout avant tout effet externe', async () => {
  const mock = checkout({ rateLimit: async () => ({ statusCode: 429 }) });
  assert.equal((await mock.handler(event(customer))).statusCode, 429);
  assert.equal(mock.state.stripe, 0);
});
test('les champs d’adresse sont bornés', async () => {
  const mock = checkout();
  assert.equal((await mock.handler(event({ ...customer, address1: 'x'.repeat(251) }))).statusCode, 400);
  assert.equal(mock.state.inserted, 0);
});
test('le montant des lignes Stripe et du port égale le devis', async () => {
  const mock = checkout();
  assert.equal((await mock.handler(event(customer))).statusCode, 200);
  const payload = mock.state.payload;
  assert.equal(payload.line_items.reduce((sum, line) => sum + line.quantity * line.price_data.unit_amount, 0) + payload.shipping_options[0].shipping_rate_data.fixed_amount.amount, mock.value.totals.total);
  assert.equal(mock.state.reserves, 0);
  assert.equal(mock.state.rows[0].payment_flow, 'authorize_capture');
  assert.equal(payload.payment_intent_data.capture_method, 'manual');
});

test('une réponse Stripe perdue ne libère pas aveuglément la réservation', async () => {
  const mock = checkout({}, true);
  assert.equal((await mock.handler(event(customer))).statusCode, 503);
  assert.equal(mock.state.releases, 0);
});

test('les petits montants sont refusés avant toute commande ou réservation, mais les devis restent lisibles', async () => {
  for (const amount of [10, 25, 49]) {
    const mock = checkout(); mock.value.totals.total = amount;
    assert.equal((await mock.handler(event({ action: 'quote' }))).statusCode, 200);
    const response = await mock.handler(event({ ...customer, expected_total_cents: amount }));
    assert.equal(response.statusCode, 400); assert.equal(JSON.parse(response.body).error, 'checkout_minimum');
    assert.equal(mock.state.inserted, 0); assert.equal(mock.state.stripe, 0); assert.equal(mock.state.releases, 0);
  }
  const boundary = checkout();
  boundary.value.items[0].qty = 1; boundary.value.items[0].price_cents = 50;
  boundary.value.totals = { subtotal: 50, shipping: 0, discount: 0, tax: 0, total: 50 };
  assert.equal((await boundary.handler(event({ ...customer, expected_total_cents: 50 }))).statusCode, 200);
});

test('un refus Stripe certain libère la réservation, jamais une erreur serveur ou une réponse inconnue', async () => {
  for (const [type, statusCode] of [['StripeInvalidRequestError',400], ['StripeAuthenticationError',401], ['StripePermissionError',403]]) {
    const mock = checkout({}, Object.assign(new Error('private supplier detail'), { type, statusCode }));
    const response = await mock.handler(event(customer));
    assert.equal(response.statusCode, 500); assert.equal(mock.state.releases, 1); assert(!response.body.includes('private supplier detail'));
  }
  for (const error of [new Error('timeout'), Object.assign(new Error('server'), { type:'StripeAPIError',statusCode:500 }), Object.assign(new Error('in flight'), { type:'StripeInvalidRequestError',statusCode:400,code:'idempotency_key_in_use' })]) {
    const mock = checkout({}, error); assert.equal((await mock.handler(event(customer))).statusCode,503); assert.equal(mock.state.releases,0);
  }
});

test('le checkout garde la langue Stripe et les retours localisés sans changer les montants', async () => {
  for (const lang of ['fr','en','ar']) {
    const mock = checkout();
    mock.value.items[0].product.name_ar = 'سترة';
    mock.value.items[0].product.name_fr = 'Veste';
    assert.equal((await mock.handler(event({ ...customer, lang }))).statusCode, 200);
    const payload = mock.state.payload;
    assert.equal(payload.metadata.lang, lang);
    assert.equal(payload.payment_intent_data.metadata.lang, lang);
    assert.equal(payload.metadata.order_id, payload.client_reference_id);
    const cancel = new URL(payload.cancel_url);
    assert.equal(cancel.origin + cancel.pathname, 'https://example.test/' + lang + '/cart.html');
    assert.equal(cancel.searchParams.get('checkout_cancel'), payload.client_reference_id);
    assert.equal(cancel.searchParams.get('checkout_cancel_token'), require('../netlify/functions/lib/checkout-cancellation').cancellationToken(mock.state.rows[0].id, mock.state.rows[0].cart_restore_token));
    assert.equal(payload.success_url, 'https://example.test/' + lang + '/success.html?session_id={CHECKOUT_SESSION_ID}');
    assert.equal(payload.line_items[0].price_data.product_data.name, mock.value.items[0].product['name_' + lang]);
    assert.equal(payload.line_items.reduce((sum, line) => sum + line.quantity * line.price_data.unit_amount, 0) + payload.shipping_options[0].shipping_rate_data.fixed_amount.amount, mock.value.totals.total);
  }
});

const pickupSelection={id:1000001,country_code:'NL',fingerprint:'a'.repeat(64)};
const pickupPoint={id:1000001,carrier:'mondial_relay',carrier_service_point_id:'NL-001',name:'Relais vérifié',type:'servicepoint',fingerprint:'a'.repeat(64),address:{house_number:'1',street:'Rue réelle',city:'Amsterdam',postal_code:'1234 AB',country_code:'NL'},availability_checked_at:'2026-10-20T12:00:00.000Z'};
test('le checkout conserve le vrai relais et son pays, ignore les coordonnées et frais forgés et garde les montants exacts',async()=>{
  const mock=checkout({},false,async()=>({point:pickupPoint}));mock.value.method='pickup';mock.value.totals.shipping=599;mock.value.totals.total=2739;
  const response=await mock.handler(event({...customer,phone:'+33000000000',pickup:pickupSelection,pickup_point:'Adresse inventée',country:'US',shipping_cents:0,expected_total_cents:2739}));
  assert.equal(response.statusCode,200);assert.equal(mock.state.pickupChecks,1);
  const order=mock.state.rows[0];assert.equal(order.country,'NL');assert.equal(order.address1,'1 Rue réelle');assert.equal(order.city,'Amsterdam');assert.equal(order.postal_code,'1234 AB');assert.match(order.pickup_point,/Relais vérifié/);assert.doesNotMatch(order.pickup_point,/inventée/);
  assert.deepEqual(order.pickup_point_data,pickupPoint);assert.equal(order.shipping_cents,599);assert.equal(order.total_cents,2739);
  assert.equal(mock.state.payload.shipping_options[0].shipping_rate_data.fixed_amount.amount,599);
});
test('aucun texte libre, absence de téléphone, pays inconnu, panne ou relais changé ne réserve ni ne crée de paiement',async()=>{
  for(const body of [{pickup_point:'Relais libre'},{pickup:{...pickupSelection,id:'1000001'}},{pickup:{...pickupSelection,country_code:'US'}},{pickup:pickupSelection,phone:''}]){
    const mock=checkout();mock.value.method='pickup';const response=await mock.handler(event({...customer,phone:'0000',...body}));assert.equal(response.statusCode,400);assert.equal(mock.state.inserted,0);assert.equal(mock.state.stripe,0);assert.equal(mock.state.pickupChecks,0);
  }
  for(const failure of ['pickup_changed','pickup_not_available','network']){
    const mock=checkout({},false,async()=>{if(failure==='network')throw new Error('private-key');return{code:failure};});mock.value.method='pickup';
    const response=await mock.handler(event({...customer,phone:'0000',pickup:pickupSelection}));assert.equal(response.statusCode,failure==='network'?503:409);assert.equal(mock.state.inserted,0);assert.equal(mock.state.stripe,0);assert(!response.body.includes('private-key'));
  }
  const quote=checkout();quote.value.method='pickup';assert.equal((await quote.handler(event({action:'quote'}))).statusCode,200);assert.equal(quote.state.pickupChecks,0);
});

function webhook(type, overrides = {}) {
  const exports = {};
  const state = { rpc: [], raw: null, mail: 0 };
  const object = type === 'charge.refunded' ? { payment_intent: 'pi_test', amount: 2839, currency: 'eur', amount_refunded: 2839 } : { id: 'cs_test', client_reference_id: 'order', payment_status: 'paid', amount_total: 2839, currency: 'eur', payment_intent: 'pi_test' };
  const query = { select() { return this; }, eq() { return this; }, update() { return this; }, is() { return this; }, then(resolve) { return Promise.resolve({ data: [], error: null }).then(resolve); } };
  const sb = { from: () => query, rpc: async (name, args) => { state.rpc.push({ name, args }); return { data: { changed: false }, error: null }; }, ...overrides };
  const shared = { json: (statusCode, body) => ({ statusCode, body: JSON.stringify(body) }), isConfigured: () => true, getSupabase: () => sb, siteUrl: 'https://example.test', sendEmail: async () => { state.mail++; } };
  class Stripe {
    constructor() {
      this.webhooks = { constructEvent(raw, signature) { if (signature !== 'valid-test-signature') throw new Error('Invalid signature'); state.raw = raw; return { type, data: { object } }; } };
      this.paymentIntents = { retrieve: async () => ({ metadata: { order_id: 'order' } }) };
    }
  }
  vm.runInNewContext(fs.readFileSync('netlify/functions/stripe-webhook.js', 'utf8'), { exports, Buffer, console: { error() {} }, process: { env: { STRIPE_WEBHOOK_SECRET: 'test-only', STRIPE_SECRET_KEY: 'test-only' } }, require: name => name === 'stripe' ? Stripe : name === './lib/authorized-checkout' ? {settleCheckout:(sb,session,notify)=>notify(session,sb)} : name === './lib/customer-email' ? require('../netlify/functions/lib/customer-email') : shared });
  return { handler: exports.handler, state };
}

test('un webhook sans signature valide ne touche pas la base', async () => {
  const mock = webhook('checkout.session.completed');
  assert.equal((await mock.handler(event({}))).statusCode, 400);
  assert.equal(mock.state.rpc.length, 0);
});
test('le webhook conserve les octets du corps encodé en base64', async () => {
  const mock = webhook('checkout.session.completed');
  const raw = '{"id":"evt_test"}';
  assert.equal((await mock.handler({ httpMethod: 'POST', headers: { 'stripe-signature': 'valid-test-signature' }, body: Buffer.from(raw).toString('base64'), isBase64Encoded: true })).statusCode, 200);
  assert.equal(mock.state.raw.toString(), raw);
  assert.equal(mock.state.mail, 0);
});
test('une erreur de finalisation demande une nouvelle livraison Stripe', async () => {
  const mock = webhook('checkout.session.completed', { rpc: async () => ({ error: new Error('Database unavailable') }) });
  assert.equal((await mock.handler({ httpMethod: 'POST', headers: { 'stripe-signature': 'valid-test-signature' }, body: '{}' })).statusCode, 500);
});
test('un remboursement arrivé avant le paiement retrouve la commande via les métadonnées Stripe', async () => {
  const mock = webhook('charge.refunded');
  assert.equal((await mock.handler({ httpMethod: 'POST', headers: { 'stripe-signature': 'valid-test-signature' }, body: '{}' })).statusCode, 200);
  assert.equal(mock.state.rpc[0].name, 'reconcile_order_refund');
  assert.equal(mock.state.rpc[0].args.p_order_id, 'order');
});

function archiveAdmin(overrides = {}, databaseError = false, returnedIds = null) {
  const exports = {};
  const state = { writes: [], ids: [], tables: [], limits: 0, inventory: [] };
  const query = {
    upsert(row) { assert(state.tables.includes('settings')); state.writes.push(row); return Promise.resolve({ error: databaseError ? new Error('Database unavailable') : null }); },
    update(fields) { state.writes.push(fields); return this; },
    is(field, value) { assert.equal(field, 'catalog_deleted_at'); assert.equal(value, null); return this; },
    in(field, ids) { assert.equal(field, 'id'); state.ids = Array.from(ids); return this; },
    select(fields) { assert.equal(fields, 'id'); return Promise.resolve({ data: (returnedIds || state.ids).map(id => ({ id })), error: databaseError ? new Error('Database unavailable') : null }); }
  };
  const shared = {
    json: (statusCode, body) => ({ statusCode, body: JSON.stringify(body) }), isConfigured: () => true,
    getSupabase: () => ({ from(table) { state.tables.push(table); return query; } }),
    readBody: event => JSON.parse(event.body), requireAdmin: async () => ({ ok: true }),
    rateLimit: async () => { state.limits++; return null; }, ...overrides
  };
  vm.runInNewContext(fs.readFileSync('netlify/functions/admin.js', 'utf8'), {
    exports, process: { env: {} }, Buffer, console: { error() {} },
    require: name => name === '../../public/js/product-sizes' ? require('../public/js/product-sizes') : name === './lib/variant-sizes' ? require('../netlify/functions/lib/variant-sizes') : name === './shared' ? shared : name === './lib/product-deletion-info' ? { adminProductDeletionInfo: async () => { state.inventory.push('getProductDeletionInfo'); return shared.json(200, {}); } } : name === './lib/return-policy' ? require('../netlify/functions/lib/return-policy') : name === '../../public/js/product-media' ? require('../public/js/product-media') : name === './lib/product-assistant' ? {categories:require('../public/js/categories').codes} : name === '../../public/js/colors' ? require('../public/js/colors') : name === 'crypto' ? crypto : ['./lib/admin-inventory','./lib/returns','./lib/admin-operations','./lib/admin-sales','./lib/admin-refunds','./lib/cart-offer'].includes(name) ? Object.fromEntries(['adminInventory','adminReturns','adminOperations','adminSales','adminRefunds','adminCartOffer'].map(key => [key,async (sb,action) => { state.inventory.push(action); return shared.json(200,{ ok:true }); }])) : class Stripe { constructor() { throw new Error('No payment expected'); } }
  });
  return { handler: exports.handler, state };
}
const archiveId = '11111111-1111-4111-8111-111111111111';
test('le choix d’affichage TVA est sauvegardé sans changer son taux et conservé par les anciens formulaires', async () => {
  const initial = { tax_rate: 0.2, show_tax: false, standard_cents: 299, express_cents: 700, nextday_cents: 1200, pickup_cents: 0, free_threshold_cents: 7500, pickup_enabled: true, returns_days: 30 };
  for (const choice of [false, true, undefined]) {
    const mock = archiveAdmin({ getSetting: async () => initial });
    const shipping = { ...initial }; delete shipping.show_tax;
    if (choice !== undefined) shipping.show_tax = choice;
    const response = await mock.handler(event({ action: 'saveSettings', shipping }));
    assert.equal(response.statusCode, 200);
    assert.equal(mock.state.writes.length, 1);
    assert.equal(mock.state.writes[0].key, 'shipping');
    assert.equal(mock.state.writes[0].value.show_tax, choice === undefined ? false : choice);
    assert.equal(mock.state.writes[0].value.tax_rate, 0.2);
    assert.equal(JSON.parse(response.body).settings.show_tax, choice === undefined ? false : choice);
  }
  for (const choice of ['false', 0, null]) {
    const mock = archiveAdmin();
    assert.equal((await mock.handler(event({ action: 'saveSettings', shipping: { show_tax: choice } }))).statusCode, 400);
    assert.equal(mock.state.writes.length, 0);
  }
  const denied = archiveAdmin({ requireAdmin: async () => ({ ok: false }) });
  assert.equal((await denied.handler(event({ action: 'saveSettings', shipping: { show_tax: false } }))).statusCode, 401);
  assert.equal(denied.state.writes.length, 0);
});
test('une association photo/coloris invalide ne modifie pas le produit et exige la session admin', async () => {
  const mock=archiveAdmin();
  for (const gallery of [[{src:'images/vin.jpg',color:'Autre'}],['javascript:alert(1)'],Array(101).fill('images/test.jpg')]) {
    const response=await mock.handler(event({action:'saveProduct',id:archiveId,name_en:'Local',category:'top',colors:['Vin'],image:'images/test.jpg',gallery}));
    assert.equal(response.statusCode,400);
    assert.match(response.body,/Photos invalides/);
  }
  assert.equal(mock.state.writes.length,0);
  const denied=archiveAdmin({requireAdmin:async()=>({ok:false})});
  assert.equal((await denied.handler(event({action:'saveProduct',gallery:[]}))).statusCode,401);
});
test('la suppression exige session, sélection, confirmation et quota avant une seule RPC privée', async () => {
  const calls=[];
  const sb={ rpc:async (name,body)=>{ calls.push({name,body}); return { data:{ deleted_ids:body.p_ids,missing_ids:[] } }; } };
  const mock=archiveAdmin({ getSupabase:()=>sb });
  for (const body of [{ ids:[archiveId] },{ ids:[],confirmation:'SUPPRIMER' },{ ids:['invalid'],confirmation:'SUPPRIMER' },{ ids:Array(101).fill(archiveId),confirmation:'SUPPRIMER' }]) assert.equal((await mock.handler(event({ action:'purgeProducts',...body }))).statusCode,400);
  assert.equal(calls.length,0);
  const denied=archiveAdmin({ getSupabase:()=>sb,requireAdmin:async()=>({ok:false}) });
  assert.equal((await denied.handler(event({action:'purgeProducts',ids:[archiveId],confirmation:'SUPPRIMER'}))).statusCode,401);
  const limited=archiveAdmin({ getSupabase:()=>sb,rateLimit:async()=>({statusCode:429}) });
  assert.equal((await limited.handler(event({action:'purgeProducts',ids:[archiveId],confirmation:'SUPPRIMER'}))).statusCode,429);
  assert.equal(calls.length,0);
  assert.equal((await mock.handler(event({action:'purgeProducts',ids:[archiveId,archiveId],confirmation:'SUPPRIMER'}))).statusCode,200);
  assert.equal(calls.length,1);
  assert.equal(calls[0].name,'purge_unused_products');
  assert.deepEqual(Array.from(calls[0].body.p_ids),[archiveId]);
  assert.equal(mock.state.limits,1);
});
test('la suppression protégée distingue les refus sans divulguer les erreurs SQL privées', async () => {
  for (const message of ['product_delete_active','product_delete_stock','product_delete_history','private-fixture-error']) {
    const mock=archiveAdmin({ getSupabase:()=>({rpc:async()=>({error:{message}})}) });
    const response=await mock.handler(event({action:'purgeProducts',ids:[archiveId],confirmation:'SUPPRIMER'}));
    assert.equal(response.statusCode,message==='private-fixture-error'?503:409);
    assert.equal(JSON.parse(response.body).code, message === 'private-fixture-error' ? 'product_delete_unconfirmed' : message);
    assert(!response.body.includes('private-fixture-error'));
  }
});
test('le diagnostic des liens exige la session admin et le quota avant les lectures', async () => {
  const denied = archiveAdmin({ requireAdmin: async () => ({ ok: false }) });
  assert.equal((await denied.handler(event({ action: 'getProductDeletionInfo', id: archiveId }))).statusCode, 401);
  assert.equal(denied.state.inventory.length, 0);
  const limited = archiveAdmin({ rateLimit: async () => ({ statusCode: 429 }) });
  assert.equal((await limited.handler(event({ action: 'getProductDeletionInfo', id: archiveId }))).statusCode, 429);
  assert.equal(limited.state.inventory.length, 0);
  const allowed = archiveAdmin();
  assert.equal((await allowed.handler(event({ action: 'getProductDeletionInfo', id: archiveId }))).statusCode, 200);
  assert.deepEqual(allowed.state.inventory, ['getProductDeletionInfo']);
  assert.equal(allowed.state.writes.length, 0);
});
test('les réglages admin affichent la politique actuelle, pas l’ancien délai de livraison', async () => {
  const mock = archiveAdmin({
    getSetting: async (sb, key, fallback) => key === 'shipping' ? { returns_days: 30 } : key === 'return_policy' ? { version: 'current', days: 37, withdrawal_payer: 'customer' } : fallback,
    defaultCatalog: () => ({ colors: [] }),
    loadColorSwatches: async () => []
  });
  const response = await mock.handler(event({ action: 'getSettings' }));
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.settings.returns_days, 37);
  assert.equal(body.return_policy.days, 37);
  assert.equal(mock.state.writes.length, 0);
});
test('la teinte personnalisée exige une session admin et une limite avant toute écriture', async () => {
  const denied = archiveAdmin({ requireAdmin: async () => ({ ok: false }) });
  assert.equal((await denied.handler(event({ action: 'saveColorSwatch', name: 'Gris maison', hex: '#C0C0C0' }))).statusCode, 401);
  assert.equal(denied.state.writes.length, 0);
  assert.equal(denied.state.limits, 0);
  const limited = archiveAdmin({ rateLimit: async () => ({ statusCode: 429 }) });
  assert.equal((await limited.handler(event({ action: 'saveColorSwatch', name: 'Gris maison', hex: '#C0C0C0' }))).statusCode, 429);
  assert.equal(limited.state.writes.length, 0);
});
test('une teinte est enregistrée atomiquement par nom sans modifier produit, variante, stock ou autres réglages', async () => {
  const mock = archiveAdmin({ saveSetting: require('../netlify/functions/shared').saveSetting });
  for (const name of ['Gris maison', 'Bleu maison', 'Gris maison']) {
    const response = await mock.handler(event({ action: 'saveColorSwatch', name, hex: '#c0c0c0', stock: 999, active: true }));
    assert.equal(response.statusCode, 200);
    assert.deepEqual(JSON.parse(response.body), { swatch: { name: name.toLowerCase(), hex: '#C0C0C0' } });
  }
  assert.deepEqual(mock.state.tables, ['settings', 'settings', 'settings']);
  assert.deepEqual(mock.state.writes.map(row => row.key), ['product-color:gris maison', 'product-color:bleu maison', 'product-color:gris maison']);
  assert.deepEqual(mock.state.writes.map(row => Object.keys(row).sort()), Array(3).fill(['key', 'updated_at', 'value']));
});
test('nom et teinte invalides ou erreur SQL ne deviennent jamais un faux succès', async () => {
  for (const [name, hex] of [['', '#112233'], ['x'.repeat(81), '#112233'], ['Deux,couleurs', '#112233'], ['__proto__', '#112233'], ['Gris', 'url(https://example.test)'], ['Gris', '#123'], ['Gris', '#112233; color:red']]) {
    const mock = archiveAdmin();
    assert.equal((await mock.handler(event({ action: 'saveColorSwatch', name, hex }))).statusCode, 400);
    assert.equal(mock.state.writes.length, 0);
    assert.equal(mock.state.limits, 0);
  }
  const failed = archiveAdmin({ saveSetting: async () => { throw new Error('private provider details'); } });
  const result = await failed.handler(event({ action: 'saveColorSwatch', name: 'Gris', hex: '#112233' }));
  assert.equal(result.statusCode, 503);
  assert(!result.body.includes('private provider details'));
});
test('l’archivage en lot exige la session admin avant toute écriture', async () => {
  const mock = archiveAdmin({ requireAdmin: async () => ({ ok: false }) });
  assert.equal((await mock.handler(event({ action: 'archiveProducts', ids: [archiveId] }))).statusCode, 401);
  assert.equal(mock.state.writes.length, 0);
});
test('l’archivage refuse une sélection vide, trop longue ou mal formée', async () => {
  for (const ids of [[], ['invalid'], [null], Array(101).fill(archiveId), 'not-an-array']) {
    const mock = archiveAdmin();
    assert.equal((await mock.handler(event({ action: 'archiveProducts', ids }))).statusCode, 400);
    assert.equal(mock.state.writes.length, 0);
  }
});
test('l’archivage modifie seulement la visibilité en une requête, sans stock ni suppression', async () => {
  const mock = archiveAdmin();
  const response = await mock.handler(event({ action: 'archiveProducts', ids: [archiveId, archiveId] }));
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body).archived_ids, [archiveId]);
  assert.deepEqual(JSON.parse(JSON.stringify(mock.state.writes)), [{ active: false }]);
  assert.deepEqual(mock.state.ids, [archiveId]);
  assert.deepEqual(mock.state.tables, ['products']);
  assert.equal(mock.state.limits, 1);
});
test('la limite de débit et les erreurs de base ne produisent pas de faux succès d’archivage', async () => {
  const limited = archiveAdmin({ rateLimit: async () => ({ statusCode: 429 }) });
  assert.equal((await limited.handler(event({ action: 'archiveProducts', ids: [archiveId] }))).statusCode, 429);
  assert.equal(limited.state.writes.length, 0);
  const failed = archiveAdmin({}, true);
  assert.equal((await failed.handler(event({ action: 'archiveProducts', ids: [archiveId] }))).statusCode, 500);
});
test('l’activation en lot exige la session admin avant toute écriture ou limite', async () => {
  const mock = archiveAdmin({ requireAdmin: async () => ({ ok: false }) });
  assert.equal((await mock.handler(event({ action: 'activateProducts', ids: [archiveId] }))).statusCode, 401);
  assert.equal(mock.state.writes.length, 0);
  assert.equal(mock.state.limits, 0);
});
test('l’activation refuse une sélection vide, trop longue ou mal formée', async () => {
  for (const ids of [undefined, [], ['invalid'], [null], [1], Array(101).fill(archiveId), 'not-an-array']) {
    const mock = archiveAdmin();
    assert.equal((await mock.handler(event({ action: 'activateProducts', ids }))).statusCode, 400);
    assert.equal(mock.state.writes.length, 0);
  }
});
test('l’activation force uniquement la visibilité et déduplique les identifiants sans stock ni paiement', async () => {
  const mock = archiveAdmin();
  const response = await mock.handler(event({ action: 'activateProducts', ids: [archiveId, archiveId], active: false, stock: 999, price_cents: 1 }));
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), { activated_ids: [archiveId] });
  assert.deepEqual(JSON.parse(JSON.stringify(mock.state.writes)), [{ active: true }]);
  assert.deepEqual(mock.state.ids, [archiveId]);
  assert.deepEqual(mock.state.tables, ['products']);
  assert.equal(mock.state.limits, 1);
});
test('la limite de débit et les erreurs de base empêchent un faux succès d’activation', async () => {
  const limited = archiveAdmin({ rateLimit: async () => ({ statusCode: 429 }) });
  assert.equal((await limited.handler(event({ action: 'activateProducts', ids: [archiveId] }))).statusCode, 429);
  assert.equal(limited.state.writes.length, 0);
  const failed = archiveAdmin({}, true);
  assert.equal((await failed.handler(event({ action: 'activateProducts', ids: [archiveId] }))).statusCode, 500);
});
test('l’activation ne déclare que les produits retrouvés, y compris une sélection disparue', async () => {
  const otherId = '22222222-2222-4222-8222-222222222222';
  for (const returned of [[archiveId], []]) {
    const mock = archiveAdmin({}, false, returned);
    const response = await mock.handler(event({ action: 'activateProducts', ids: [archiveId, otherId] }));
    assert.equal(response.statusCode, 200);
    assert.deepEqual(JSON.parse(response.body).activated_ids, returned);
  }
});
test('réessayer une activation conserve la même visibilité sans mouvement de stock', async () => {
  const mock = archiveAdmin();
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal((await mock.handler(event({ action: 'activateProducts', ids: [archiveId] }))).statusCode, 200);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(mock.state.writes)), [{ active: true }, { active: true }]);
  assert.deepEqual(mock.state.tables, ['products', 'products']);
});
test('l’upload de photos exige une session et respecte le débit avant tout accès Storage', async () => {
  const denied = archiveAdmin({ requireAdmin: async () => ({ ok: false }) });
  assert.equal((await denied.handler(event({ action: 'uploadImage' }))).statusCode, 401);
  const limited = archiveAdmin({ rateLimit: async () => ({ statusCode: 429 }) });
  assert.equal((await limited.handler(event({ action: 'uploadImage' }))).statusCode, 429);
  assert.equal(limited.state.tables.length, 0);
});
test('la limite serveur reste de 4 Mo et le MIME déclaré ne remplace jamais la signature de la photo', async () => {
  const oversized = Buffer.alloc(4 * 1024 * 1024 + 1);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(oversized);
  for (const body of [
    { mime: 'image/png', data_base64: oversized.toString('base64') },
    { mime: 'image/webp', data_base64: Buffer.from('<svg>not an image</svg>').toString('base64') },
    { mime: 'image/jpeg', data_base64: Buffer.from('89504e470d0a1a0a00000000', 'hex').toString('base64') }
  ]) {
    const mock = archiveAdmin();
    assert.equal((await mock.handler(event({ action: 'uploadImage', name: 'copie.webp', ...body }))).statusCode, 400);
    assert.equal(mock.state.tables.length, 0);
    assert.equal(mock.state.writes.length, 0);
  }
});
test('toutes les actions stock/préparation exigent la session et le débit avant le module', async () => {
  for (const action of ['adjustInventory', 'listInventoryAdjustments', 'resetInventoryJournal', 'scanSetStock', 'setPreparationQuantity', 'completePreparation']) {
    const denied = archiveAdmin({ requireAdmin: async () => ({ ok: false }) });
    assert.equal((await denied.handler(event({ action }))).statusCode, 401);
    assert.equal(denied.state.inventory.length, 0);
    const limited = archiveAdmin({ rateLimit: async () => ({ statusCode: 429 }) });
    assert.equal((await limited.handler(event({ action }))).statusCode, 429);
    assert.equal(limited.state.inventory.length, 0);
    const allowed = archiveAdmin();
    assert.equal((await allowed.handler(event({ action }))).statusCode, 200);
    assert.deepEqual(allowed.state.inventory, [action]);
  }
});
test('les retours, coûts, politique et rapports exigent la session et le débit avant tout module',async () => {
  for (const action of ['recordReturn','listReturnRequests','updateReturnRequest','hideCompletedReturn','getReturnPolicy','saveReturnPolicy','listVariantCosts','saveVariantCost','saleStats']) {
    const denied = archiveAdmin({ requireAdmin:async () => ({ ok:false }) });
    assert.equal((await denied.handler(event({ action }))).statusCode,401);
    assert.equal(denied.state.inventory.length,0);
    const limited = archiveAdmin({ rateLimit:async () => ({ statusCode:429 }) });
    assert.equal((await limited.handler(event({ action }))).statusCode,429);
    assert.equal(limited.state.inventory.length,0);
    const allowed = archiveAdmin();
    assert.equal((await allowed.handler(event({ action }))).statusCode,200);
    assert.equal(allowed.state.inventory.length,1);
  }
});
test('les anciennes ventes et remises à zéro sont suspendues sans accès au stock',async () => {
  for (const action of ['scanSale','resetAll','resetStock']) {
    const mock = archiveAdmin();
    assert.equal((await mock.handler(event({ action }))).statusCode,409);
    assert.equal(mock.state.tables.length,0);
    assert.equal(mock.state.inventory.length,0);
  }
});
test('toutes les actions de remboursement exigent la session et la limite avant le module financier',async()=>{
  for(const action of ['getOrderRefunds','quoteOrderRefund','refundOrderPartial','resumeOrderRefund','refundOrder']){
    const denied=archiveAdmin({requireAdmin:async()=>({ok:false})});assert.equal((await denied.handler(event({action}))).statusCode,401);assert.equal(denied.state.inventory.length,0);
    const limited=archiveAdmin({rateLimit:async()=>({statusCode:429})});assert.equal((await limited.handler(event({action}))).statusCode,429);assert.equal(limited.state.inventory.length,0);
    const allowed=archiveAdmin();assert.equal((await allowed.handler(event({action}))).statusCode,200);assert.deepEqual(allowed.state.inventory,[action]);assert.equal(allowed.state.limits,1);
  }
});
test('les réglages de promotion surprise exigent la session admin et le quota avant tout accès', async () => {
  for (const action of ['getCartOffer', 'saveCartOffer']) {
    const denied = archiveAdmin({ requireAdmin: async () => ({ ok: false }) });
    assert.equal((await denied.handler(event({ action }))).statusCode, 401); assert.equal(denied.state.inventory.length, 0);
    const limited = archiveAdmin({ rateLimit: async () => ({ statusCode: 429 }) });
    assert.equal((await limited.handler(event({ action }))).statusCode, 429); assert.equal(limited.state.inventory.length, 0);
    const allowed = archiveAdmin(); assert.equal((await allowed.handler(event({ action }))).statusCode, 200); assert.deepEqual(allowed.state.inventory, [action]);
  }
});

function publicConfig(rows, fail = '', optionalDemoError = false) {
  const exports = {}, state = { reads: [], release: null }, gate = new Promise(resolve => { state.release = resolve; });
  const sb = { from(table) {
    const query = {
      select(fields) { state.reads.push({ table, fields }); return this; },
      in(field, keys) { assert.equal(field,'key'); state.keys=Array.from(keys); return this; },
      eq(field,value) { assert.equal(field,'active'); assert.equal(value,true); return this; },
      abortSignal() { return this; },
      then(resolve,reject) { return gate.then(() => ({ data: table==='settings'?rows:[{rating:5},{rating:4}], error: fail===table||table==='demo_reviews'&&optionalDemoError ? new Error('must-not-expose-private-diagnostics') : null })).then(resolve,reject); }
    };
    return query;
  } };
  const shared = { json:require('../netlify/functions/shared').json, getSupabase:()=>sb, isConfigured:()=>true, defaultCatalog:()=>({colors:[]}), loadColorSwatches:async()=> { state.reads.push({table:'swatches'});await gate;if(fail==='swatches')throw new Error('must-not-expose-private-diagnostics');return [{name:'Beige maison',hex:'#ABCDEF'}]; } };
  vm.runInNewContext(fs.readFileSync('netlify/functions/config.js','utf8'), { exports, console: { warn() {} }, require:name=>name==='./shared'?shared:require('../netlify/functions/'+name) });
  return { handler:exports.handler, state, sb };
}
test('la configuration lit trois sources en parallèle, sans double lecture monétaire ni paramètres privés',async () => {
  const rows=[
    {key:'shipping',value:{standard_cents:299,express_cents:700,tax_rate:0,returns_days:30,pickup_enabled:false}},
    {key:'currency',value:{code:'eur'}},
    {key:'return_policy',value:{version:'fixture',days:14,withdrawal_payer:'customer'}},
    {key:'catalog',value:{colors:['Beige']}}, {key:'reviews',value:{show_demo:false}},
    {key:'home',value:{bestsellers:['reel']}}, {key:'story',value:{title:'Histoire locale'}}
  ];
  const mock=publicConfig(rows), promise=mock.handler({httpMethod:'GET'});
  await Promise.resolve();await Promise.resolve();
  assert.equal(mock.state.reads.length,3);
  assert.deepEqual(mock.state.keys,['shipping','shipping_rules','currency','return_policy','catalog','reviews','home','story','cart_offer','transfer']);
  mock.state.release();const response=await promise, body=JSON.parse(response.body);
  assert.equal(response.statusCode,200);assert.equal(response.headers['Cache-Control'],'no-store');
  const authoritative=await require('../netlify/functions/lib/commerce').settings({from(){throw new Error('Une quatrième lecture est interdite');}},rows);
  assert.deepEqual(body.currency,authoritative.currency);
  assert.deepEqual(body.cart_offer, { enabled: false, percent_off: 0 });
  assert.deepEqual(body.settings,{...authoritative.shipping,returns_days:14});
  assert.deepEqual(body.return_policy,authoritative.return_policy);
  assert.deepEqual(body.reviews,{show_demo:false,demo:{count:2,sum:9}});
  assert.deepEqual(body.home,{bestsellers:['reel']});assert.deepEqual(body.catalog,{colors:['Beige']});
  assert.equal(mock.state.reads.length,3);
});
test('les pannes de configuration ou de teintes échouent sans fuite, les avis facultatifs gardent leur repli',async () => {
  for(const fail of ['settings','swatches']) {
    const mock=publicConfig([],fail);mock.state.release();const response=await mock.handler({httpMethod:'GET'});
    assert.equal(response.statusCode,500);assert.doesNotMatch(response.body,/private|diagnostics/);
  }
  const mock=publicConfig([], '', true);mock.state.release();const response=await mock.handler({httpMethod:'GET'});
  assert.equal(response.statusCode,200);assert.deepEqual(JSON.parse(response.body).reviews,{show_demo:false,demo:{count:0,sum:0}});
});
test('la configuration publique expose le choix TVA enregistré et affiche par défaut pour les anciens réglages', async () => {
  for (const choice of [true, false, undefined]) {
    const shipping = { tax_rate: 0.2 };
    if (choice !== undefined) shipping.show_tax = choice;
    const mock = publicConfig([{ key: 'shipping', value: shipping }]);
    mock.state.release();
    const response = await mock.handler({ httpMethod: 'GET' });
    assert.equal(response.statusCode, 200);
    const settings = JSON.parse(response.body).settings;
    assert.equal(settings.show_tax, choice !== false);
    assert.equal(settings.tax_rate, 0.2);
  }
});
