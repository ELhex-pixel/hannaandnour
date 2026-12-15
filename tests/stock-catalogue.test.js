const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {validate,completed}=require('../scripts/import-stock-catalogue');
test('le lot photo contient les variantes confirmées et toutes les photos sont liées au bon coloris',()=>{
  const manifest=JSON.parse(fs.readFileSync('catalogue-stock/catalogue.json','utf8'));
  validate(manifest);
  assert.equal(manifest.products.length,8);assert.equal(manifest.photos.length,53);
  assert.equal(manifest.products.reduce((sum,p)=>sum+p.variants.length,0),28);
  for(const product of manifest.products){assert.equal(product.active,false);assert.deepEqual(product.sizes,['Taille unique']);assert(product.fit_fr.includes('36 au 46'));for(const lang of ['fr','en','ar']){assert(product['description_'+lang]);assert.equal(product['fabric_comp_'+lang],'');assert.equal(product['measurements_'+lang],'');}}
});
test('un lot publié, une taille inventée ou une photo hors du lot est refusé avant l’authentification',()=>{
  const original=JSON.parse(fs.readFileSync('catalogue-stock/catalogue.json','utf8'));
  for(const mutate of [p=>{p.active=true;},p=>{p.variants[0].size='M';},p=>{p.gallery[0].src='../private.png';},p=>{p.variants[0].stock=1.5;}]){
    const data=structuredClone(original);mutate(data.products[0]);assert.throws(()=>validate(data));
  }
});
test('une fiche complète personnalisée conserve ses valeurs lors d’une relance',()=>{
  const product=JSON.parse(fs.readFileSync('catalogue-stock/catalogue.json','utf8')).products[0];
  const existing={...product,active:true,price_cents:1234,variants:product.variants.map(v=>({...v,stock:3})),gallery:product.gallery.map(p=>({...p,src:'https://example.test/image.webp'}))};
  assert.equal(completed(existing,product),true);assert.equal(existing.price_cents,1234);assert.equal(existing.variants[0].stock,3);
  assert.equal(completed({...existing,variants:[]},product),false);
});
