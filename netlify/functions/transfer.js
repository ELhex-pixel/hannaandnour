/**
 * POST /api/transfer
 *   { action: 'report', order_number, token?, receipt: { name, type, data } }
 *   { action: 'cancel', order_number, token? }
 *
 * Virement CCP / BaridiMob uniquement. Le reçu (image ou PDF, ≤ 3 Mo) est privé :
 * il n'est lisible que par l'admin authentifié. Aucun paiement n'est considéré
 * comme reçu ici ; seul l'admin peut valider le virement.
 */
const { json, getSupabase, isConfigured, readBody, getBearer, requireUser, rateLimit, CORS_HEADERS } = require('./shared');
const transfer = require('./lib/transfer');

function same(a, b) {
  const x = String(a || '');
  const y = String(b || '');
  if (!x || x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

exports.handler = async function (event) {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: CORS_HEADERS };
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  if (!isConfigured()) return json(503, { error: 'temporarily_unavailable' });

  const sb = getSupabase();
  const body = readBody(event);
  if (!['report', 'cancel'].includes(body.action)) return json(400, { error: 'Unknown action' });

  try {
    const limited = await rateLimit(sb, event, 'transfer', 20, 600);
    if (limited) return limited;

    const number = String(body.order_number || '').trim().toUpperCase().slice(0, 40);
    if (!/^HN-[A-Z0-9-]{4,40}$/.test(number)) return json(404, { error: 'invalid_order' });

    const { data: order, error } = await sb
      .from('orders')
      .select('id, order_number, status, payment_flow, user_id, cart_restore_token, transfer_reported_at')
      .eq('order_number', number)
      .eq('payment_flow', 'ccp_transfer')
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    if (!order) return json(404, { error: 'invalid_order' });

    let allowed = false;
    if (getBearer(event)) {
      const auth = await requireUser(sb, getBearer(event));
      if (!auth.ok) return json(401, { error: 'Not authenticated' });
      allowed = !!order.user_id && order.user_id === auth.user.id;
    } else {
      allowed = same(order.cart_restore_token, body.token);
    }
    if (!allowed) return json(404, { error: 'invalid_order' });

    if (order.status !== 'pending') return json(409, { error: 'order_not_payable' });

    if (body.action === 'cancel') {
      await transfer.cancelTransfer(sb, order.id, order.cart_restore_token);
      return json(200, { ok: true, status: 'cancelled' });
    }

    await transfer.reportTransfer(sb, order.id, order.cart_restore_token, body.receipt);
    return json(200, { ok: true, status: 'reported' });
  } catch (err) {
    if (/receipt|Invalid/i.test(err.message || '')) return json(400, { error: 'invalid_receipt' });
    console.error('Transfer action failed', err.message);
    return json(503, { error: 'transfer_unavailable' });
  }
};
