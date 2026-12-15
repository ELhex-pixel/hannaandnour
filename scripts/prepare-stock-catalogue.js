const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const sharp=require('sharp');
const models=require('../catalogue-stock/models');
const media=require('../public/js/product-media');
const source='C:/Users/yassi/.codex/generated_images/01a0f803-405b-7021-9e33-fe10ec862110';
const directory=path.resolve(__dirname,'../catalogue-stock');
const safe=value=>value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
const number=value=>createHash('sha256').update(value).digest().readUInt32BE(0);
async function main(){
  const files=await fs.readdir(source), plan=[];
  for(const model of models)for(const color of model.colors)for(const [i,prefix] of color.photos.entries()){
    const matches=files.filter(file=>file.startsWith('exec-'+prefix+'-')&&file.endsWith('.png'));
    if(matches.length!==1)throw new Error('Photo manquante ou ambiguë : '+prefix);
    plan.push({model,color,index:i,source:matches[0],output:model.slug+'--'+safe(color.name)+'--'+(i+1)+'.webp'});
  }
  await fs.mkdir(path.join(directory,'photos'),{recursive:true});
  const prepared=[];
  for(const photo of plan){
    const original=path.join(source,photo.source), target=path.join(directory,'photos',photo.output);
    await sharp(original).rotate().resize({width:1400,withoutEnlargement:true}).webp({quality:90}).toFile(target);
    const bytes=await fs.readFile(target), metadata=await sharp(target).metadata();
    if(bytes.length>4*1024*1024||metadata.format!=='webp')throw new Error('Copie trop lourde ou invalide : '+photo.output);
    prepared.push({sku:photo.model.sku,color:photo.color.name,file:'photos/'+photo.output,source_file:photo.source,sha256:createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length,width:metadata.width,height:metadata.height});
  }
  const products=models.map(model=>{
    const selected=prepared.filter(photo=>photo.sku===model.sku);
    const product={sku:model.sku,slug:model.slug,category:model.category,price_cents:model.prices[number(model.sku+':price')%model.prices.length],compare_at_price_cents:null,colors:model.colors.map(color=>color.name),sizes:['Taille unique'],fabrics:[],occasions:[],image:selected[0].file,gallery:selected.map(photo=>({src:photo.file,color:photo.color})),active:false,is_featured:false,is_bestseller:false,badge:null,opacity:'unspecified',video_url:'',variants:model.colors.map(color=>({color:color.name,size:'Taille unique',stock:12+number(model.sku+':'+color.name)%14,active:true}))};
    for(const lang of ['fr','en','ar']){product['name_'+lang]=model.names[lang];product['description_'+lang]=model.descriptions[lang];product['features_'+lang]=model.features[lang];product['fabric_comp_'+lang]='';product['care_'+lang]=[];product['measurements_'+lang]='';}
    product.fit_fr='Taille unique : du 36 au 46.';product.fit_en='One size: EU 36 to 46.';product.fit_ar='مقاس واحد: من 36 إلى 46 بالمقاسات الأوروبية.';
    media.clean(product.gallery.map(photo=>({src:'images/'+photo.src,color:photo.color})),product.colors,'images/'+product.image);
    return product;
  });
  const manifest={version:1,currency:'eur',drafts:true,provisional_prices_and_stock:true,size:'Taille unique',fit:'36–46',photos:prepared,products};
  await fs.writeFile(path.join(directory,'catalogue.json'),JSON.stringify(manifest,null,2));
  const csv=['Modèle;Référence;Coloris;Taille;Conseil de taille;Prix provisoire EUR;Stock provisoire;Photos'];
  const cell=value=>'"'+String(value).replace(/"/g,'""')+'"';
  for(const product of products)for(const variant of product.variants)csv.push([product.name_fr,product.sku,variant.color,variant.size,'36 à 46',(product.price_cents/100).toFixed(2).replace('.',','),variant.stock,product.gallery.filter(photo=>photo.color===variant.color).map(photo=>photo.src).join(' | ')].map(cell).join(';'));
  await fs.writeFile(path.join(directory,'recapitulatif.csv'),'\ufeff'+csv.join('\r\n'));
  const rows=products.map(product=>'<tr><td>'+product.name_fr+'</td><td>'+product.colors.join(', ')+'</td><td>'+(product.price_cents/100).toFixed(2)+' €</td><td>'+product.variants.map(v=>v.color+' : '+v.stock).join('<br>')+'</td></tr>').join('');
  const cards=prepared.map(photo=>'<figure><img src="'+photo.file+'" loading="lazy"><figcaption>'+photo.sku+' — '+photo.color+'<br>'+photo.source_file+'</figcaption></figure>').join('');
  await fs.writeFile(path.join(directory,'apercu.html'),'<!doctype html><html lang="fr"><meta charset="utf-8"><title>Catalogue photo — aperçu</title><style>body{font:15px Arial;margin:28px;color:#222}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ddd;padding:12px;vertical-align:top}.photos{display:grid;grid-template-columns:repeat(4,1fr);gap:14px}figure{margin:0}img{width:100%}figcaption{font-size:10px;overflow-wrap:anywhere;padding:6px}h1{font-size:26px}</style><h1>Catalogue photo — '+products.length+' modèles</h1><p>Prix et quantités provisoires. Taille unique, du 36 au 46. Les fiches seront créées en brouillon.</p><table><tr><th>Modèle</th><th>Coloris</th><th>Prix initial</th><th>Quantités initiales</th></tr>'+rows+'</table><h2>Photos sélectionnées</h2><div class="photos">'+cards+'</div></html>');
  console.log('PREPARED '+products.length+' models, '+products.reduce((sum,p)=>sum+p.variants.length,0)+' color variants, '+prepared.length+' photos');
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
