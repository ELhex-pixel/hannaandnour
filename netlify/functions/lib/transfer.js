/**
 * Virement CCP / BaridiMob (Algérie).
 *
 * Un virement n'est jamais considéré comme payé à la création : la commande
 * reste `pending`, le client envoie son reçu, puis le propriétaire vérifie le
 * virement depuis l'admin. La vérification réserve le stock et passe la
 * commande en `paid` de façon atomique (RPC `ccp_verify_transfer`).
 *
 * Aucune donnée Stripe n'est créée pour ce mode de paiement.
 */
const { randomUUID, randomBytes } = require('crypto');
const { discountedLines } = require('./commerce');

const DEFAULTS = { enabled: false, bank: '', holder: '', ccp: '', rip: '', whatsapp: '' };
const MAX_RECEIPT_BYTES = 3 * 1024 * 1024;
const RECEIPT_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'];

function orderNumber(customerName) {
  const parts = String(customerName || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().match(/[A-Z]+/g) || [];
  if (parts.length) {
    const a = parts[0][0];
    const b = parts[1] ? parts[1][0] : (parts[0][1] || 'X');
    return 'HN-' + a + b + randomBytes(2).toString('hex').toUpperCase();
  }
  return 'HN-' + randomBytes(4).toString('hex').toUpperCase();
}

function text(value, limit) {
  return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, limit);
}

function clean(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return {
    enabled: source.enabled === true,
    bank: text(source.bank, 120),
    holder: text(source.holder, 120),
    ccp: text(source.ccp, 40),
    rip: text(source.rip, 40),
    whatsapp: text(source.whatsapp, 40)
  };
}

/** Actif seulement si le propriétaire a activé le mode ET renseigné un compte. */
function usable(value) {
  const v = clean(value);
  return v.enabled && !!v.holder && (!!v.ccp || !!v.rip);
}

async function readSettings(sb) {
  const { data, error } = await sb.from('settings').select('value').eq('key', 'transfer').maybeSingle();
  if (error) throw error;
  return clean(data && data.value);
}

async function saveSettings(sb, value) {
  const cleaned = clean(value);
  const { error } = await sb.from('settings').upsert({ key: 'transfer', value: cleaned, updated_at: new Date().toISOString() });
  if (error) throw error;
  return cleaned;
}

async function createTransferOrder(sb, { fields, value, userId }) {
  const orderId = randomUUID();
  const number = orderNumber(fields.customer_name);
  const t = value.totals;
  const lang = fields.lang;
  const allocation = discountedLines(value.items, t.discount);
  const restoreToken = randomBytes(24).toString('hex');
  const { error: orderError } = await sb.from('orders').insert({
    ...fields, id: orderId, order_number: number, cart_restore_token: restoreToken,
    shipping_method: value.method, delivery_type: value.method === 'pickup' ? 'pickup' : 'home', pickup_point_data: null,
    subtotal_cents: t.subtotal, shipping_cents: t.shipping, tax_cents: t.tax, discount_cents: t.discount,
    total_cents: t.total, currency: value.currency.code, status: 'pending', promo_code: value.promo ? value.promo.code : null, user_id: userId, return_policy: value.return_policy,
    payment_flow: 'ccp_transfer', checkout_lang: lang
  });
  if (orderError) throw orderError;
  const { error: itemsError } = await sb.from('order_items').insert(value.items.map(i => ({
    order_id: orderId, product_id: i.product.id, product_slug: i.slug, product_name: i.product['name_' + lang] || i.product.name_en,
    image: i.product.image, unit_price_cents: i.price_cents, net_total_cents: allocation.filter(line => line.item === i).reduce((sum, line) => sum + line.quantity * line.unit_amount, 0), quantity: i.qty, variant_id: i.variantId,
    variant: [i.color, i.size].filter(Boolean).join(' / ')
  })));
  if (itemsError) throw itemsError;
  return {
    orderId,
    order_number: number,
    token: restoreToken,
    total_cents: t.total,
    currency: value.currency.code,
    redirect: '/transfer.html?order=' + encodeURIComponent(number) + '&token=' + restoreToken
  };
}

/** Champs exposés publiquement (le reçu et l'e-mail ne le sont jamais). */
function publicOrder(order) {
  return {
    order_number: order.order_number,
    status: order.status,
    shipping_status: order.shipping_status,
    payment_flow: order.payment_flow,
    total_cents: order.total_cents,
    currency: order.currency,
    created_at: order.created_at,
    paid_at: order.paid_at,
    customer_name: order.customer_name,
    city: order.city,
    state: order.state,
    country: order.country,
    transfer_reported_at: order.transfer_reported_at || null,
    transfer_verified_at: order.transfer_verified_at || null,
    transfer_note: order.transfer_note || null
  };
}

async function receiptReported(sb, orderId) {
  const { data, error } = await sb.from('order_transfer_receipts').select('id').eq('order_id', orderId).limit(1);
  if (error) throw error;
  return Array.isArray(data) && data.length > 0;
}

async function saveReceipt(sb, orderId, file) {
  const mime = text(file && file.type, 80).toLowerCase();
  const dataUrl = String((file && file.data) || '');
  if (RECEIPT_TYPES.indexOf(mime) < 0) throw new Error('Invalid receipt type');
  const prefix = 'data:' + mime + ';base64,';
  if (dataUrl.indexOf(prefix) !== 0) throw new Error('Invalid receipt');
  const payload = dataUrl.slice(prefix.length);
  if (!/^[A-Za-z0-9+/=\s]+$/.test(payload)) throw new Error('Invalid receipt');
  const bytes = Math.floor(payload.replace(/\s/g, '').length * 3 / 4);
  if (!bytes || bytes > MAX_RECEIPT_BYTES) throw new Error('Receipt too large');
  const { error } = await sb.from('order_transfer_receipts').insert({
    order_id: orderId,
    file_name: text(file && file.name, 160),
    mime_type: mime,
    size_bytes: bytes,
    data_url: dataUrl
  });
  if (error) throw error;
}

async function reportTransfer(sb, orderId, token, file) {
  const { data, error } = await sb.rpc('ccp_report_transfer', { p_order_id: orderId, p_token: token });
  if (error) throw error;
  if (!data) throw new Error('Transfer unavailable');
  await saveReceipt(sb, orderId, file);
  return true;
}

async function cancelTransfer(sb, orderId, token) {
  const { data, error } = await sb.rpc('ccp_cancel_order', { p_order_id: orderId, p_token: token });
  if (error) throw error;
  if (!data) throw new Error('Transfer unavailable');
  return true;
}

async function verifyTransfer(sb, orderId, adminLabel) {
  const { data, error } = await sb.rpc('ccp_verify_transfer', { p_order_id: orderId, p_admin: text(adminLabel, 120) || 'admin' });
  if (error) throw error;
  return data;
}

async function receipt(sb, orderId) {
  const { data, error } = await sb.from('order_transfer_receipts').select('file_name, mime_type, size_bytes, data_url, created_at').eq('order_id', orderId).order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw error;
  return data;
}

module.exports = {
  DEFAULTS, MAX_RECEIPT_BYTES, RECEIPT_TYPES,
  clean, usable, readSettings, saveSettings,
  createTransferOrder, publicOrder, receiptReported, reportTransfer, cancelTransfer, verifyTransfer, receipt
};
