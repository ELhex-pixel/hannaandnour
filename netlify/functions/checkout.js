const { randomUUID, randomBytes } = require('crypto');
const Stripe = require('stripe');
const { json, getSupabase, isConfigured, readBody, requireUser, getBearer, rateLimit, siteUrl, CORS_HEADERS } = require('./shared');
const { quote, publicQuote, discountedLines } = require('./lib/commerce');
const { locale } = require('./lib/customer-email');

exports.handler = async function (event) {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: CORS_HEADERS };
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  if (!isConfigured()) return json(503, { error: 'temporarily_unavailable' });
  const sb = getSupabase();
  const body = readBody(event);
  if (body.action && !['quote', 'cancel'].includes(body.action)) return json(400, { error: 'Unknown action' });
  let orderId = null;
  let session = null;
  let stripe;
  let stripeAttempted = false;
  let cancelToken = null;
  try {
    const limited = await rateLimit(sb, event, body.action === 'quote' ? 'quote' : 'checkout', body.action === 'quote' ? 60 : 10, 600);
    if (limited) return limited;
    if (body.action === 'cancel') return await require('./lib/checkout-cancellation').cancelCheckout(sb, body);
    const value = await quote(sb, body);
    if (body.action === 'quote') return json(200, publicQuote(value));
    if (['eur', 'usd'].includes(value.currency.code) && value.totals.total > 0 && value.totals.total < 50) return json(400, { error: 'checkout_minimum', minimum_cents: 50 });
    if (body.expected_total_cents !== value.totals.total || body.expected_currency !== value.currency.code || body.expected_policy_version !== value.return_policy.version) {
      return json(409, { error: 'quote_changed', ...publicQuote(value) });
    }
    const fields = {};
    const lang = locale(body.lang);
    const pagePrefix = ['fr', 'en', 'ar'].includes(body.lang) ? '/' + lang : '';
    const limits = { email: 254, customer_name: 120, phone: 40, address1: 250, address2: 250, city: 120, state: 120, postal_code: 20, country: 2, pickup_point: 250 };
    for (const [name, limit] of Object.entries(limits)) {
      fields[name] = String(body[name] || '').trim();
      if (fields[name].length > limit) return json(400, { error: 'Invalid customer details' });
    }
    fields.email = fields.email.toLowerCase();
    fields.country = fields.country.toUpperCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email) || !fields.customer_name) return json(400, { error: 'Invalid customer details' });
    if (value.method !== 'pickup' && (!fields.address1 || !fields.city || !fields.postal_code || !/^[A-Za-z]{2}$/.test(fields.country))) return json(400, { error: 'Missing shipping details' });
    if(value.shipping&&value.method!=='pickup'){
      const postal=fields.country==='DZ'?(/^(?!00000)\d{5}$/.test(fields.postal_code)?fields.postal_code:''):require('../../public/js/pickup-points').postal(fields.country,fields.postal_code);
      if(fields.country!==value.shipping.country||!postal)return json(400,{error:'Shipping unavailable'});
      fields.postal_code=postal;
    }
    let userId = null;
    if (getBearer(event)) {
      const auth = await requireUser(sb, getBearer(event));
      if (!auth.ok) return json(401, { error: 'Not authenticated' });
      userId = auth.user.id;
    }
    if (value.promo && value.promo.max_uses_per_customer != null) {
      const limit = value.promo.max_uses_per_customer;
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000000) return json(503, { error: 'Checkout temporarily unavailable' });
      // Identity comes from the verified session and the validated order email,
      // never a customer ID or a usage counter supplied by the browser.
      const usage = await sb.rpc('promo_customer_can_use', { p_code: value.promo.code, p_user_id: userId, p_email: fields.email });
      if (usage.error || typeof usage.data !== 'boolean') return json(503, { error: 'Checkout temporarily unavailable' });
      if (!usage.data) return json(409, { error: 'promo_customer_limit' });
    }
    let pickupPoint = null;
    if (body.payment_method === 'ccp') {
      const transfer = require('./lib/transfer');
      const settings = await transfer.readSettings(sb).catch(() => null);
      if (!settings || !transfer.usable(settings)) return json(400, { error: 'transfer_unavailable' });
      if (value.currency.code !== 'dzd') return json(400, { error: 'transfer_currency' });
      if (value.method === 'pickup') return json(400, { error: 'transfer_unavailable' });
      const result = await transfer.createTransferOrder(sb, { fields: { ...fields, lang }, value, userId });
      return json(200, { ...result, transfer: transfer.clean(settings) });
    }
    if (value.currency.code === 'dzd') return json(400, { error: 'payment_method_required' });
    if (value.method === 'pickup') {
      if (!require('../../public/js/pickup-points').selection(body.pickup) || !fields.phone) return json(400, { error: 'pickup_invalid', code: 'pickup_invalid' });
      let checked;
      try { checked = await require('./lib/sendcloud').createClient().verifyCheckoutPoint(body.pickup); }
      catch { return json(503, { error: 'pickup_unavailable', code: 'pickup_unavailable' }); }
      if (checked.code) return json(checked.code === 'pickup_invalid' ? 400 : 409, { error: checked.code, code: checked.code });
      pickupPoint = checked.point;
      const address = pickupPoint.address;
      fields.pickup_point = (pickupPoint.name + ' — ' + require('../../public/js/pickup-points').address(pickupPoint)).slice(0, 250);
      fields.address1 = [address.house_number, address.street].filter(Boolean).join(' ');
      fields.address2 = ''; fields.city = address.city; fields.state = ''; fields.postal_code = address.postal_code; fields.country = address.country_code;
    } else fields.pickup_point = null;
    if (!process.env.STRIPE_SECRET_KEY) return json(503, { error: 'Stripe is not configured' });
    stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
    orderId = randomUUID();
    const nameParts = String(fields.customer_name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().match(/[A-Z]+/g) || [];
    const orderNumber = nameParts.length
      ? 'HN-' + nameParts[0][0] + (nameParts[1] ? nameParts[1][0] : (nameParts[0][1] || 'X')) + randomBytes(2).toString('hex').toUpperCase()
      : 'HN-' + randomBytes(4).toString('hex').toUpperCase();
    const t = value.totals;
    const allocation = discountedLines(value.items, t.discount);
    const restoreToken = randomBytes(24).toString('hex');
    cancelToken = require('./lib/checkout-cancellation').cancellationToken(orderId, restoreToken);
    const { error: orderError } = await sb.from('orders').insert({
      ...fields, id: orderId, order_number: orderNumber, cart_restore_token: restoreToken,
      shipping_method: value.method, delivery_type: value.method === 'pickup' ? 'pickup' : 'home', pickup_point_data: pickupPoint,
      subtotal_cents: t.subtotal, shipping_cents: t.shipping, tax_cents: t.tax, discount_cents: t.discount,
      total_cents: t.total, currency: value.currency.code, status: 'pending', promo_code: value.promo ? value.promo.code : null, user_id: userId, return_policy: value.return_policy,
      payment_flow: 'authorize_capture', checkout_lang: lang
    });
    if (orderError) throw orderError;
    const { error: itemsError } = await sb.from('order_items').insert(value.items.map(i => ({
      order_id: orderId, product_id: i.product.id, product_slug: i.slug, product_name: i.product['name_' + lang] || i.product.name_en,
      image: i.product.image, unit_price_cents: i.price_cents, net_total_cents: allocation.filter(line => line.item === i).reduce((sum, line) => sum + line.quantity * line.unit_amount, 0), quantity: i.qty, variant_id: i.variantId,
      variant: [i.color, i.size].filter(Boolean).join(' / ')
    })));
    if (itemsError) throw itemsError;
    const lineItems = allocation.map(line => ({
      quantity: line.quantity,
      price_data: { currency: value.currency.code, unit_amount: line.unit_amount,
        product_data: { name: (line.item.product['name_' + lang] || line.item.product.name_en) + (line.item.color || line.item.size ? ' - ' + [line.item.color, line.item.size].filter(Boolean).join(' / ') : '') }
      }
    }));
    if (t.tax) lineItems.push({ quantity: 1, price_data: { currency: value.currency.code, unit_amount: t.tax, product_data: { name: 'Tax' } } });
    if (lineItems.reduce((n, i) => n + i.quantity * i.price_data.unit_amount, 0) + t.shipping !== t.total) throw new Error('Invalid allocation');
    const { error: attemptError } = await sb.from('orders').update({ stripe_creation_started: true }).eq('id', orderId);
    if (attemptError) throw attemptError;
    stripeAttempted = true;
    session = await stripe.checkout.sessions.create({
      mode: 'payment', client_reference_id: orderId, customer_email: fields.email, line_items: lineItems,
      expires_at: Math.floor(Date.now() / 1000) + 1800,
      shipping_options: [{ shipping_rate_data: { type: 'fixed_amount', fixed_amount: { amount: t.shipping, currency: value.currency.code }, display_name: value.method } }],
      metadata: { order_id: orderId, lang }, payment_intent_data: { capture_method: 'manual', metadata: { order_id: orderId, lang } },
      locale: lang === 'ar' ? 'auto' : lang,
      success_url: `${siteUrl}${pagePrefix}/success.html?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${siteUrl}${pagePrefix}/cart.html?checkout_cancel=${orderId}&checkout_cancel_token=${cancelToken}`
    }, { idempotencyKey: 'checkout-' + orderId });
    const { error: bindError } = await sb.from('orders').update({ stripe_session_id: session.id }).eq('id', orderId);
    if (bindError) throw bindError;
    return json(200, { url: session.url, orderId, cancel_token: cancelToken, total_cents: t.total });
  } catch (err) {
    if (!stripeAttempted && /policy_changed/.test(err.message || '')) {
      orderId = null;
      try { return json(409, { error: 'quote_changed', ...publicQuote(await quote(sb, body)) }); }
      catch (error) { return json(503, { error: 'Checkout temporarily unavailable' }); }
    }
    if (orderId) {
      try {
        const refused = !session && [
          ['StripeInvalidRequestError', 400], ['StripeAuthenticationError', 401], ['StripePermissionError', 403]
        ].some(([type, status]) => err.type === type && err.statusCode === status) && !['idempotency_key_in_use', 'idempotency_error'].includes(err.code);
        if (stripeAttempted && !session && !refused) {
          console.error('Checkout session requires reconciliation', orderId);
          return json(503, { error: 'Checkout temporarily unavailable' });
        }
        if (session) {
          const cancellation = await require('./lib/checkout-cancellation').cancelCheckout(sb, { order_id: orderId, cancel_token: cancelToken }, undefined, session.id);
          if (cancellation.statusCode !== 200) console.error('Checkout recovery required');
          return json(503, { error: 'Checkout temporarily unavailable' });
        }
        if (refused) {
          const { error: clearError } = await sb.from('orders').update({ stripe_creation_started: false }).eq('id', orderId).is('stripe_session_id', null);
          if (clearError) throw clearError;
        }
        const { error } = await sb.rpc('release_order', { p_order_id: orderId, p_status: 'abandoned' });
        if (error) console.error('Checkout reservation release failed');
      } catch (releaseError) { console.error('Checkout recovery required', orderId); }
    }
    const invalid = /Invalid|unavailable|Pickup/.test(err.message || '') && !orderId;
    return json(invalid ? 400 : 500, { error: invalid ? err.message : 'Checkout temporarily unavailable' });
  }
};
