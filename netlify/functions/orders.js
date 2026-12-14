/**
 * GET /api/orders?session_id=...   -> single order (for the success/thank-you page)
 * GET /api/orders?cart_token=...   -> abandoned-cart items (restore link)
 *
 * NOTE: there is intentionally NO `?email=` lookup anymore. Orders belong to
 * the client's account (see /api/auth "orders") and exposing them by email on
 * an unauthenticated endpoint would leak PII (addresses, totals) to anyone.
 */
const { json, getSupabase, isConfigured, rateLimit, getBearer, requireUser, CORS_HEADERS } = require('./shared');
const transfer = require('./lib/transfer');

exports.handler = async function (event) {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: CORS_HEADERS };
  }

  if (event.httpMethod !== 'GET') {
    return json(405, { error: 'Method not allowed' });
  }

  try {
    if (!isConfigured()) {
      return json(503, { error: 'Supabase is not configured' });
    }

    const q = event.queryStringParameters || {};
    const sb = getSupabase();
    const limited = await rateLimit(sb, event, 'orders', 60, 600);
    if (limited) return limited;

    if (q.session_id) {
      const { data: orders, error } = await sb
        .from('orders')
        .select('order_number, status, total_cents, currency')
        .eq('stripe_session_id', q.session_id)
        .limit(1);
      if (error) throw error;
      return json(200, { order: orders && orders[0] ? orders[0] : null });
    }

    // Abandoned-cart recovery: `?cart_token=` restores the exact order items.
    // Only pending/abandoned orders can be restored (paid ones must not be
    // silently re-added to the cart, and `status` guards the token).
    if (q.cart_token) {
      if (!/^[a-f0-9]{48}$/.test(String(q.cart_token))) return json(404, { error: 'invalid_cart_token' });
      const { data: order, error } = await sb
        .from('orders')
        .select('id, order_number, order_items(product_slug, quantity, unit_price_cents, variant, variant_id)')
        .eq('cart_restore_token', String(q.cart_token))
        .in('status', ['pending', 'abandoned'])
        .gte('created_at', new Date(Date.now() - 72 * 3600000).toISOString())
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      if (!order) return json(404, { error: 'invalid_cart_token' });
      const items = (order.order_items || []).map((it) => ({
        slug: it.product_slug,
        qty: it.quantity,
        price_cents: it.unit_price_cents,
        variant: it.variant || '',
        variant_id: it.variant_id || null
      }));
      return json(200, { items });
    }

    // Commande par virement CCP / BaridiMob : accessible avec le jeton remis au
    // moment de la commande, ou avec la session du client propriétaire.
    if (q.manual) {
      const number = String(q.manual).trim().toUpperCase().slice(0, 40);
      if (!/^HN-[A-Z0-9-]{4,40}$/.test(number)) return json(404, { error: 'invalid_order' });
      const token = String(q.token || '').trim();
      let ownerId = null;
      if (getBearer(event)) {
        const auth = await requireUser(sb, getBearer(event));
        if (!auth.ok) return json(401, { error: 'Not authenticated' });
        ownerId = auth.user.id;
      } else if (!/^[a-f0-9]{48}$/.test(token)) {
        return json(404, { error: 'invalid_order' });
      }
      let query = sb
        .from('orders')
        .select('id, order_number, status, shipping_status, payment_flow, total_cents, currency, created_at, paid_at, customer_name, city, state, country, transfer_reported_at, transfer_verified_at, transfer_note, cart_restore_token, order_items(product_name, product_slug, quantity, unit_price_cents, variant, image)')
        .eq('order_number', number)
        .eq('payment_flow', 'ccp_transfer');
      query = ownerId ? query.eq('user_id', ownerId) : query.eq('cart_restore_token', token);
      const { data: order, error } = await query.limit(1).maybeSingle();
      if (error) throw error;
      if (!order) return json(404, { error: 'invalid_order' });
      return json(200, {
        order: { ...transfer.publicOrder(order), token: ownerId ? order.cart_restore_token : undefined },
        items: (order.order_items || []).map(it => ({
          name: it.product_name, slug: it.product_slug, quantity: it.quantity,
          price_cents: it.unit_price_cents, variant: it.variant || '', image: it.image || ''
        })),
        transfer: await transfer.readSettings(sb),
        has_receipt: await transfer.receiptReported(sb, order.id)
      });
    }

    return json(400, { error: 'Missing session_id or cart_token' });
  } catch (err) {
    console.error('Order lookup failed');
    return json(500, { error: 'Orders temporarily unavailable' });
  }
};
