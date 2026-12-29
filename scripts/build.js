const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const cheerio = require('cheerio');
const sharp = require('sharp');
const translations = require('../public/js/i18n');
const { preflight } = require('./preflight');
const { loadPublicContent, cleanPublicLinks, renderContent, staticMetadata } = require('./seo');
const content = require('../public/js/content');
const { compactAsset, optimizePage } = require('./performance');
const { buildBrandAssets, brandIcons } = require('./brand-assets');
const { loadReturnsPolicy, renderReturnsPage } = require('./returns-conditions');

function prepareNetlifyImages(source) {
  const section = source.match(/^\[images\]\s*\n([\s\S]*?)(?=^\[|$(?![\s\S]))/m);
  const match = section && section[1].match(/^\s*remote_images\s*=\s*(\[[^\r\n]*\])\s*$/m);
  if (!match) throw new Error('Configuration du CDN images absente');
  const remote_images = JSON.parse(match[1]);
  if (!Array.isArray(remote_images) || !remote_images.length || remote_images.some(pattern => typeof pattern !== 'string')) throw new Error('Configuration du CDN images invalide');
  remote_images.forEach(pattern => new RegExp(pattern));
  return { images: { remote_images } };
}

function prepareNetlifyRoutes(source) {
  const redirects = source.split(/\r?\n/).filter(line => line.trim() && !line.trim().startsWith('#')).map(line => {
    const fields = line.trim().split(/\s+/);
    if (fields.length !== 3 || !/^\/[\w/*.-]+$/.test(fields[0]) || !/^\/[\w/.-]+$/.test(fields[1]) || fields[2] !== '200' || fields[0] === '/*') throw new Error('Règle publique de routage invalide.');
    return { from: fields[0], to: fields[1], status: 200, force: false };
  });
  if (!redirects.length) throw new Error('Règles publiques de routage absentes.');
  // Framework API priority applies only to these specific new paths. No forced
  // rewrite: static snapshots still win and existing commerce routes stay intact.
  return { 'redirects!': redirects };
}

function prepareLivePage($, file) {
  if(file==='blog.html')$('.blog-grid').html('<p class="live-status" role="status" data-i18n="liveLoading">Chargement…</p>');
  if (!['index.html', 'collections.html', 'shop.html', 'product.html', 'cart.html', 'checkout.html'].includes(file)) return;
  $('body').attr('data-live-page', file);
  $('body').attr('data-image-cdn', '');
  $('script[src="js/product-media.js"]').remove();
  $('script[src="js/store.js"]').before('<script src="js/product-media.js"></script>');
  const skeleton = (layout, count) => '<span class="live-status" role="status" data-i18n="liveLoading">Chargement…</span>' + Array.from({ length: count }, () => '<div class="live-skeleton-' + layout + '" aria-hidden="true"><div class="live-skeleton-image"></div><div class="live-skeleton-copy"><div class="live-skeleton-line"></div><div class="live-skeleton-line live-skeleton-short"></div></div></div>').join('');
  const placeholder = (selector, layout, count) => $(selector).attr('aria-busy', 'true').html(skeleton(layout, count));
  const amounts = selector => $(selector).removeAttr('data-i18n').html('<span class="live-amount" aria-hidden="true"></span>');
  if (file === 'index.html' || file === 'collections.html') {
    placeholder('[data-feed="bestsellers"]', 'card', 4);
    placeholder('[data-feed="collections"]', 'card', 3);
    $('#testimonialsSection').css('display', 'none');
    $('[data-feed="testimonials"]').empty();
  }
  if (file === 'shop.html') {
    placeholder('#productsGrid', 'card', 8);
    $('.shop-results').empty();
    $('.filter-count').empty();
    $('#loadMore').attr('hidden', '').attr('disabled', '');
  }
  if (file === 'cart.html') {
    placeholder('.cart-items', 'row', 1);
    amounts('[id^="cartSummary"]');
    $('.cart-checkout a').attr('aria-disabled', 'true').attr('tabindex', '-1').css('pointer-events', 'none');
    $('#applyPromo').attr('disabled', '');
  }
  if (file === 'checkout.html') {
    placeholder('.checkout-items', 'row', 1);
    amounts('[id^="checkoutSummary"], .payment-method[data-method] strong');
    $('#placeOrderBtn, #applyDiscount').attr('disabled', '');
  }
  if (file === 'product.html') {
    $('.product-detail').first().before('<div id="productLoading" class="product-loading" aria-busy="true">' + skeleton('card', 1) + '<div class="live-skeleton-copy" aria-hidden="true"><div class="live-skeleton-line"></div><div class="live-skeleton-line live-skeleton-short"></div><div class="live-skeleton-line"></div></div></div>');
    $('.product-detail').first().attr('data-product-content', '').attr('hidden', '').attr('inert', '');
    $('.product-tabs').attr('data-product-content', '').attr('hidden', '').attr('inert', '');
    $('.product-info [data-i18n]').filter((_, node) => ['catHijabs', 'silkHijab', 'reviews128'].includes($(node).attr('data-i18n'))).removeAttr('data-i18n').empty();
    $('.product-price, .product-short-desc, .product-rating .stars, .product-rating .rating-count, .color-options-detail, .size-options, #selectedSize, #selectedColor, .product-gallery-thumbnails').empty();
    $('#mainImage').removeAttr('src').attr('alt', '');
    $('#addToCartBtn, #buyNowBtn').attr('disabled', '');
    $('.page-header-breadcrumb a').last().text('').attr('href', 'shop.html');
    $('.page-header-breadcrumb span').last().empty();
    $('#tab-description p, #tab-description ul, #tab-fabric p, #tab-fabric ul').removeAttr('data-i18n').empty();
    $('.reviews-number, .reviews-total, #reviewsStars, .review-bar-count').empty();
    $('.review-bar-fill').css('width', '0%');
    $('#demoReviews').empty();
    $('title').text('Hanna & Nour');
    $('meta[name="description"]').attr('content', 'Hanna & Nour');
  }
}

async function build() {
  const preview = process.env.CONTEXT === 'deploy-preview' || process.env.CONTEXT === 'branch-deploy';
  if (preview && process.env.STAGING_MODE !== 'true') throw new Error('Preview désactivée : configurez un environnement staging isolé avant de déployer.');
  if ((preview || process.env.STAGING_MODE === 'true') && (!process.env.EXPECTED_STAGING_SUPABASE_URL || !process.env.PRODUCTION_SUPABASE_URL || process.env.SUPABASE_URL === process.env.PRODUCTION_SUPABASE_URL || process.env.SUPABASE_URL !== process.env.EXPECTED_STAGING_SUPABASE_URL || !String(process.env.STRIPE_SECRET_KEY || '').startsWith('sk_test_'))) throw new Error('Le staging exige sa propre base Supabase, une PRODUCTION_SUPABASE_URL distincte et une clé Stripe test.');
  await preflight();
  const sb = process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY ? require('../netlify/functions/shared').getSupabase() : null;
  const [catalog, returnsPolicy] = await Promise.all([loadPublicContent(sb),loadReturnsPolicy(sb)]);
  const imageConfig = prepareNetlifyImages(await fs.readFile('netlify.toml', 'utf8'));
  const routeConfig = prepareNetlifyRoutes(await fs.readFile('public/_redirects', 'utf8'));
  await fs.mkdir('.netlify/v1', { recursive: true });
  await fs.writeFile('.netlify/v1/config.json', JSON.stringify({ ...imageConfig, ...routeConfig }));
  const origin = (preview ? process.env.DEPLOY_PRIME_URL : process.env.SITE_URL) || 'https://hannanour.com';
  await fs.mkdir('dist', { recursive: true });
  await fs.cp('public', 'dist', { recursive: true });
  await fs.mkdir('dist/assets', { recursive: true });
  const assets = {};
  for (const dir of ['js', 'css']) {
    const files = await fs.readdir(path.join('public', dir));
    for (const file of files.filter(file => /\.(js|css)$/.test(file))) {
      let content = await fs.readFile(path.join('public', dir, file));
      if (dir === 'js' && file === 'stock-codes-engine.js') {
        const bundle = await require('esbuild').build({entryPoints:[path.join('public',dir,file)],bundle:true,write:false,platform:'browser',target:'safari15',minify:true});
        content = Buffer.from(bundle.outputFiles[0].contents);
      } else content = await compactAsset(content,dir==='css'?'css':'js');
      const hash = crypto.createHash('sha256').update(content).digest('hex').slice(0, 12);
      const name = file.replace(/\.(js|css)$/, '.' + hash + '.$1');
      assets['/' + dir + '/' + file] = '/assets/' + name;
      await fs.writeFile(path.join('dist/assets', name), content);
    }
  }
  const images = await fs.readdir('public/images');
  const optimized = {};
  const responsiveImages = {};
  const fontCSS=await fs.readFile('public/fonts/fonts.css','utf8');
  const fontAsset=await compactAsset(fontCSS.replace(/^@import\s+url\(['"]?cairo\.css['"]?\);\s*/,'') ,'css');
  const fontName='fonts.'+crypto.createHash('sha256').update(fontAsset).digest('hex').slice(0,12)+'.css';
  assets['/fonts/fonts.css']='/fonts/'+fontName;
  await fs.writeFile('dist/fonts/fonts.css',fontAsset);
  await fs.writeFile(path.join('dist/fonts',fontName),fontAsset);
  for (const file of images.filter(file => /\.jpe?g$/i.test(file))) {
    const name = file.replace(/\.jpe?g$/i, '.webp');
    await sharp(path.join('public/images', file)).resize({ width: 1400, withoutEnlargement: true }).webp({ quality: 80 }).toFile(path.join('dist/images', name));
    await sharp(path.join('public/images', file)).resize({ width: 1400, withoutEnlargement: true }).jpeg({ quality: 80, mozjpeg: true }).toFile(path.join('dist/images', file));
    optimized['/images/' + file] = '/images/' + name;
    const metadata=await sharp(path.join('dist/images',name)).metadata();
    const sources=[];
    for(const width of [480,960]){
      if(width>=metadata.width)continue;
      const resized=name.replace(/\.webp$/,'.'+width+'.webp');
      await sharp(path.join('public/images',file)).resize({width,withoutEnlargement:true}).webp({quality:80}).toFile(path.join('dist/images',resized));
      sources.push({src:'/images/'+resized,width});
    }
    sources.push({src:'/images/'+name,width:metadata.width});
    responsiveImages['/images/'+name]={width:metadata.width,height:metadata.height,sources};
  }
  const files = (await fs.readdir('public')).filter(file => file.endsWith('.html'));
  for (const size of [192,512]) await sharp('public/images/stock-icon.svg').resize(size,size).png().toFile('dist/images/stock-icon-' + size + '.png');
  await buildBrandAssets('dist');
  const privatePages = new Set(['admin.html', 'print.html', 'account.html', 'cart.html', 'checkout.html', 'reset.html', 'review.html', 'success.html', '404.html', 'product.html', 'blog-post.html']);
  const urls = [];
  for (const file of files) {
    const source = await fs.readFile(path.join('public', file), 'utf8');
    for (const lang of (file === 'stock.html' ? [null] : [null, 'fr', 'en', 'ar'])) {
      const language = ['admin.html','stock.html'].includes(file) ? 'fr' : lang || 'fr';
      const $ = cheerio.load(source);
      if ($('script[src="js/i18n.js"]').length && !$('script[src="js/shipping-rules.js"]').length) $('script[src="js/i18n.js"]').before('<script src="js/shipping-rules.js"></script>');
      if ($('script[src="js/i18n.js"]').length && !$('script[src="js/shipping-country.js"]').length) $('script[src="js/shipping-rules.js"]').after('<script src="js/shipping-country.js"></script>');
      $('script[src="js/stock-codes.js"]').attr('data-engine-src',assets['/js/stock-codes-engine.js']);
      prepareLivePage($, file);
      if(['about.html','blog.html','blog-post.html','contact.html','privacy.html','terms.html','cgv.html','mentions-legales.html','size-guide.html','reset.html','success.html','404.html','account.html'].includes(file))$('body').attr('data-catalog-on-demand','');
      cleanPublicLinks($);
      brandIcons($);
      $('body').attr('data-site-origin', new URL(origin).origin);
      if (preview || process.env.STAGING_MODE === 'true') $('body').attr('data-preview', '');
      if ($('script[src="js/store.js"]').length && !$('script[src="js/content.js"]').length) $('script[src="js/store.js"]').before('<script src="js/content.js"></script>');
      if ($('script[src="js/store.js"]').length && !$('script[src="js/analytics-preferences.js"]').length) $('script[src="js/store.js"]').before('<script src="js/analytics-preferences.js"></script>');
      if ($('script[src="js/store.js"]').length && !$('script[src="js/categories.js"]').length) $('script[src="js/store.js"]').before('<script src="js/categories.js"></script>');
      if ($('script[src="js/store.js"]').length && !$('script[src="js/product-sizes.js"]').length) $('script[src="js/store.js"]').after('<script src="js/product-sizes.js"></script>');
      if ($('script[src="js/store.js"]').length && $('script[src="js/main.js"]').length && !$('script[src="js/quick-add.js"]').length) $('script[src="js/main.js"]').before('<script src="js/quick-add.js"></script>');
      if ($('script[src="js/main.js"]').length && !['admin.html','print.html','404.html'].includes(file) && !$('script[src="js/mobile-ui.js"]').length) $('script[src="js/main.js"]').after('<script src="js/mobile-ui.js"></script>');
      if ($('script[src="js/main.js"]').length && !['admin.html','print.html','404.html'].includes(file) && !$('link[href="css/mobile.css"]').length) $('head').append('<link rel="stylesheet" href="css/mobile.css">');
      $('base').remove();
      $('head').prepend('<base href="/">');
      if($('script[src="js/store.js"]').length)$('base').after('<script src="'+assets['/js/early-data.js']+'" data-page="'+file+'"></script>');
      $('html').attr('lang', language).attr('dir', language === 'ar' ? 'rtl' : 'ltr');
      if (file === 'terms.html') renderReturnsPage($, returnsPolicy, language);
      if (language === 'ar') $('.logo, .footer-logo').text(translations.ar.brandName);
      $('.lang-switcher').val(language).attr('aria-label', translations[language].languageLabel);
      $('[data-i18n]').each((_, node) => { const key = $(node).attr('data-i18n'); if (translations[language][key]) $(node).text(translations[language][key]); });
      if (file === 'blog.html' && sb) {
        $('.blog-grid').html(catalog.posts.slice(0, 6).map(post => content.postCardHTML(post, language, key => translations[language][key])).join(''));
        if (!catalog.posts.length) $('.blog-grid').append($('<p data-i18n="blogEmpty">').text(translations[language].blogEmpty));
        $('#blogMoreBtn').css('display', catalog.posts.length <= 6 ? 'none' : '');
      }
      for (const attribute of ['placeholder', 'aria-label']) $('[data-i18n-' + attribute + ']').each((_, node) => { const key = $(node).attr('data-i18n-' + attribute); if (translations[language][key]) $(node).attr(attribute, translations[language][key]); });
      $('[src], [href]').each((_, node) => {
        for (const attribute of ['src', 'href']) {
          const raw = $(node).attr(attribute);
          if (!raw || /^(https?:|data:|mailto:|tel:|#)/.test(raw)) continue;
          const absolute = raw.startsWith('/') ? raw : '/' + raw;
          if (/^\/stock\.html(?:[?#]|$)/.test(absolute)) $(node).attr(attribute, absolute);
          else if (/^\/[a-z0-9-]+\.html(?:[?#]|$)/.test(absolute)) $(node).attr(attribute, (lang ? '/' + lang : '') + absolute);
          else $(node).attr(attribute, assets[absolute] || optimized[absolute] || absolute);
        }
      });
      $('img').attr('decoding', 'async');
      optimizePage($,file,language,responsiveImages);
      $('head link[rel="canonical"], head link[rel="alternate"][hreflang]').remove();
      $('head').append('<link rel="canonical" href="' + origin + '/' + language + '/' + file + '">');
      if (preview || process.env.STAGING_MODE === 'true' || privatePages.has(file) || file === 'stock.html') $('meta[name="robots"]').remove(), $('head').append('<meta name="robots" content="noindex, nofollow">');
      else {
        for (const alternate of ['fr', 'en', 'ar']) $('head').append('<link rel="alternate" hreflang="' + alternate + '" href="' + origin + '/' + alternate + '/' + file + '">');
        $('head').append('<link rel="alternate" hreflang="x-default" href="' + origin + '/fr/' + file + '">');
        if (lang) urls.push(origin + '/' + lang + '/' + file);
      }
      const names = { en: translations.en.brandTitle, fr: translations.fr.brandTitle, ar: translations.ar.brandTitle };
      const brand = translations[language].brandName;
      if (file === 'index.html') $('title').text(brand + ' | ' + names[language]);
      const title = $('h1').first().text().trim();
      if (title && file !== 'index.html') $('title').text(title + ' | ' + brand);
      staticMetadata($, origin, file, language);
      $('meta[property="og:locale"]').attr('content', { fr: 'fr_FR', en: 'en_US', ar: 'ar_AR' }[language]);
      $('meta[property="og:url"]').attr('content', origin + '/' + language + '/' + file);
      $('meta[property="og:title"]').attr('content', $('title').text());
      const folder = path.join('dist', lang || '');
      await fs.mkdir(folder, { recursive: true });
      await fs.writeFile(path.join(folder, file), $.html());
    }
  }
  for (const lang of ['fr', 'en', 'ar']) {
    for (const [kind, rows, template, directory] of [['product', catalog.products, 'product.html', 'products'], ['post', catalog.posts, 'blog-post.html', 'articles']]) {
      const folder = path.join('dist', lang, directory);
      // These folders contain generated public snapshots only, never source data.
      await fs.rm(folder, { recursive: true, force: true });
      await fs.mkdir(folder, { recursive: true });
      const source = await fs.readFile(path.join('dist', lang, template), 'utf8');
      for (const row of rows) {
        const $ = cheerio.load(source);
        const url = renderContent($, origin, kind, row, lang);
        if (!preview && process.env.STAGING_MODE !== 'true') { $('meta[name="robots"]').attr('content', 'index, follow'); urls.push(url); }
        await fs.writeFile(path.join(folder, row.slug + '.html'), $.html());
      }
    }
  }
  await fs.writeFile('dist/sitemap.xml', '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + urls.map(url => '<url><loc>' + content.esc(url) + '</loc></url>').join('') + '</urlset>');
  await fs.writeFile('dist/robots.txt', preview || process.env.STAGING_MODE === 'true' ? 'User-agent: *\nDisallow: /\n' : 'User-agent: *\nAllow: /\nSitemap: ' + origin + '/sitemap.xml\n');
  let headers = await fs.readFile('public/_headers', 'utf8');
  if (process.env.SUPABASE_URL) headers = headers.replace(/img-src [^;]+;/, "img-src 'self' data: blob: " + new URL(process.env.SUPABASE_URL).origin + ';');
  await fs.writeFile('dist/_headers', headers + '\n/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n');
  console.log('Build terminé : pages FR/EN/AR, assets versionnés et images WebP dans dist/.');
  console.log(sb ? `Pré-rendu public : ${catalog.products.length} produits et ${catalog.posts.length} articles, en trois langues.` : 'Build local sans base : pré-rendu du catalogue disponible lors du build configuré.');
}
module.exports = { prepareLivePage, prepareNetlifyImages, prepareNetlifyRoutes };
if (require.main === module) build().catch(error => { console.error(error.message); process.exitCode = 1; });
