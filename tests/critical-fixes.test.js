const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = file => fs.readFileSync(path.join('public', file), 'utf8');
const storefront = fs.readdirSync('public')
  .filter(file => file.endsWith('.html') && !['admin.html', 'stock.html', 'print.html'].includes(file));

test('la confidentialité est un vrai texte RGPD, sans mention de démonstration', () => {
  const privacy = read('privacy.html');
  assert.doesNotMatch(privacy, /demonstration store|test data only/i);
  for (const needle of ['Responsable du traitement', 'Stripe', 'Supabase', 'Netlify', 'Mondial Relay', 'Vos droits', 'id="cookies"', 'care@hannanour.com']) {
    assert(privacy.includes(needle), needle);
  }
});

test('mentions légales et CGV existent et sont liées depuis les footers', () => {
  for (const page of ['cgv.html', 'mentions-legales.html']) {
    assert(fs.existsSync(path.join('public', page)), page);
  }
  assert(read('cgv.html').includes('toutes taxes comprises'));
  assert(read('mentions-legales.html').includes('Netlify'));
  for (const file of storefront) {
    const html = read(file);
    if (!html.includes('footer-legal') && !html.includes('footer-links')) continue;
    if (file === 'transfer.html' || file === 'reset.html') continue;
    assert(html.includes('cgv.html'), file + ' lien CGV');
    assert(html.includes('mentions-legales.html'), file + ' lien mentions légales');
  }
  const toml = fs.readFileSync('netlify.toml', 'utf8');
  assert(toml.includes('from = "/cgv"'));
  assert(toml.includes('from = "/mentions-legales"'));
  assert(read('sitemap.xml').includes('cgv.html'));
  assert(read('sitemap.xml').includes('mentions-legales.html'));
});

test('aucun badge PayPal/Apple Pay, ville Nanterre, catégories réelles au footer', () => {
  for (const file of storefront) {
    const html = read(file);
    assert(!html.includes('<span>PayPal</span>'), file);
    assert(!html.includes('Apple&nbsp;Pay</span>'), file);
    assert(!html.includes('data-i18n="footerCity">Paris, France'), file);
    assert(!html.includes('data-i18n="linkHijabs"'), file);
  }
  const index = read('index.html');
  assert(index.includes('shop.html?category=set'));
  assert(index.includes('shop.html?category=dress'));
  assert(index.includes('shop.html?category=knitwear'));
  assert(!index.includes('collectionPrayer'));
});

test('cartes produits : badge épuisé / stock faible et quick-add désactivé', () => {
  const store = fs.readFileSync('public/js/store.js', 'utf8');
  assert(store.includes('function stockTotal(p)'));
  assert(store.includes("tr('stockOut')"));
  assert(store.includes("tr('stockLow'"));
  assert(store.includes('disabled aria-disabled="true"'));
  const dict = require('../public/js/i18n');
  assert.equal(dict.fr.stockLow, 'Plus que {n} disponibles');
  assert.equal(dict.fr.footerCity, 'Nanterre, France');
  assert.equal(dict.fr.searchEmpty, 'Aucun résultat pour cette recherche.');
  assert.equal(dict.fr.linkLegal, 'Mentions légales');
});

test('prix français et recherche bornée sans résultat propre', () => {
  const store = fs.readFileSync('public/js/store.js', 'utf8');
  assert(store.includes("currentLang() === 'fr'"));
  assert(store.includes("frWhole + ',' + frParts[1] + ' ' + CURRENCY_SYMBOL"));
  const main = fs.readFileSync('public/js/main.js', 'utf8');
  assert(main.includes('search timeout'));
  assert(main.includes('Array.isArray(data.products)'));
});

test('checkout FR : pas d’État/Province pour la France, placeholders français', () => {
  const html = read('checkout.html');
  assert(html.includes('id="stateGroup"'));
  assert(html.includes('placeholder="+33 6 12 34 56 78"'));
  assert(!html.includes('+1 555'));
  assert(!html.includes('Qty:'));
  const js = fs.readFileSync('public/js/checkout.js', 'utf8');
  assert(js.includes("state.country === 'FR'"));
});

test('témoignages masqués par défaut tant que show_demo n’est pas confirmé', () => {
  assert(read('index.html').includes('id="testimonialsSection" style="display: none;"'));
});
