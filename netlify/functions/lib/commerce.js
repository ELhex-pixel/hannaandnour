const rules = require('../../../public/js/commerce');
const { intEnv, floatEnv } = require('../shared');
const { returnPolicy } = require('./return-policy');
const sizes = require('../../../public/js/product-sizes');
const shippingRules = require('../../../public/js/shipping-rules');

async function settings(sb, rows) {
  let data = rows;
  if (data === undefined) {
    const response = await sb.from('settings').select('key, value').in('key', ['shipping', 'shipping_rules', 'currency', 'return_policy', 'cart_offer']);
    if (response.error) throw response.error;
    data = response.data;
  }
  const shipping = (data || []).find(row => row.key === 'shipping')?.value || {};
  const currency = (data || []).find(row => row.key === 'currency')?.value || {};
  const code = ['eur', 'usd', 'dzd'].includes(currency.code) ? currency.code : process.env.STRIPE_PRICE_CURRENCY === 'eur' ? 'eur' : 'usd';
  const shippingBase = Object.assign({}, rules.defaults, {
    standard_cents: intEnv('SHIPPING_STANDARD_CENTS', 699), express_cents: intEnv('SHIPPING_EXPRESS_CENTS', 1200),
    nextday_cents: intEnv('SHIPPING_NEXTDAY_CENTS', 2500), free_threshold_cents: intEnv('FREE_SHIPPING_THRESHOLD_CENTS', 7500), tax_rate: floatEnv('TAX_RATE', 0.07)
  }, shipping);
  return {
    shipping: { ...shippingBase, shipping_rules: shippingRules.resolve((data || []).find(row => row.key === 'shipping_rules')?.value, shippingBase) },
    currency: { code, symbol: code === 'eur' ? '€' : code === 'dzd' ? 'DA' : '$' },
    cart_offer: rules.cartOffer((data || []).find(row => row.key === 'cart_offer')?.value),
    return_policy: returnPolicy((data || []).find(row => row.key === 'return_policy')?.value, shipping)
  };
}

async function quote(sb, body) {
  const items = rules.normalize(body.items);
  const config = await settings(sb);
  const { data: products, error } = await sb.from('products').select('id, slug, name_en, name_fr, name_ar, image, price_cents, active').in('slug', items.map(i => i.slug)).eq('active', true);
  if (error) throw error;
  const { data: variants, error: vErr } = await sb.from('product_variants').select('id, product_id, color, size, stock, active').in('product_id', (products || []).map(p => p.id));
  if (vErr) throw vErr;
  const resolved = items.map(item => {
    const product = (products || []).find(p => p.slug === item.slug);
    if (!product) throw new Error('Product unavailable');
    const managed = (variants || []).filter(v => v.product_id === product.id);
    const variant = sizes.find(managed, item.color, item.size);
    if (managed.length && (!variant || !variant.active || variant.stock < item.qty)) throw new Error('Stock unavailable');
    return { ...item, color: variant ? variant.color : item.color, size: variant ? variant.size : item.size, product, variantId: variant ? variant.id : null, price_cents: product.price_cents };
  });
  let promo = null;
  if (body.promo) {
    const { data, error: pErr } = await sb.from('promo_codes').select('code, percent_off, active, expires_at, single_use, used_count, max_uses_per_customer').eq('code', String(body.promo).trim().toUpperCase().slice(0, 60)).maybeSingle();
    if (pErr) throw pErr;
    if (!data || !data.active || (data.expires_at && new Date(data.expires_at) <= new Date()) || (data.single_use && data.used_count > 0)) throw new Error('Invalid promo code');
    promo = data;
  }
  const method = body.shipping_method || 'standard';
  const country = shippingRules.country(method === 'pickup' ? body.pickup?.country_code || body.country || 'FR' : body.country || 'FR');
  if(method==='pickup'&&body.pickup&&body.country&&country!==shippingRules.country(body.country))throw new Error('Shipping unavailable');
  const discount = rules.chooseDiscount(config.cart_offer, promo ? promo.percent_off : 0);
  const totals = rules.calculate(resolved, config.shipping, method, discount.percent_off, country);
  const methods = Object.fromEntries(shippingRules.methods.map(m => [m, shippingRules.enabled(config.shipping.shipping_rules,country,m) ? shippingRules.price(config.shipping.shipping_rules,country,m,totals.subtotal) : null]));
  return { items: resolved, totals, currency: config.currency, return_policy: config.return_policy, discount, promo: discount.kind === 'code' ? promo : null, method, shipping: { country, method, methods } };
}

function publicQuote(value) {
  return { totals: value.totals, currency: value.currency, return_policy: value.return_policy, discount: value.discount, shipping: value.shipping, items: value.items.map(i => ({ slug: i.slug, color: i.color, size: i.size, qty: i.qty, price_cents: i.price_cents, image: i.product.image, name: i.product.name_en, name_en: i.product.name_en, name_fr: i.product.name_fr, name_ar: i.product.name_ar, variantId: i.variantId })) };
}

module.exports = { ...rules, settings, quote, publicQuote };
