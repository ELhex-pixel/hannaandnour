const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const folder=path.resolve(__dirname,'../catalogue-stock');
async function main(){
  const manifest=JSON.parse(await fs.readFile(path.join(folder,'catalogue.json'),'utf8'));
  const report=JSON.parse(await fs.readFile(path.join(folder,'import-result.json'),'utf8'));
  const checkpoint=JSON.parse(await fs.readFile(path.join(folder,'import-checkpoint.json'),'utf8'));
  if(report.models.length!==manifest.products.length)throw new Error('Nombre de fiches incomplet.');
  let variants=0,photos=0;
  for(const product of manifest.products){
    const saved=report.models.find(row=>row.sku===product.sku);
    if(!saved||saved.status!=='draft_created'||saved.price_cents!==product.price_cents||saved.variants.length!==product.variants.length||saved.photos!==product.gallery.length)throw new Error('Fiche incoherente : '+product.sku);
    for(const variant of product.variants){const actual=saved.variants.find(row=>row.color===variant.color&&row.size===variant.size);if(!actual||actual.stock!==variant.stock||!actual.id||!actual.barcode)throw new Error('Variante incoherente : '+product.sku+' '+variant.color);}
    variants+=saved.variants.length;photos+=saved.photos;
    const primary=manifest.photos.find(photo=>photo.file===product.image),upload=checkpoint.uploads[primary.sha256];
    if(!upload||!/^https:\/\/rqgoawbzbgzuvpxnzxsu\.supabase\.co\/storage\/v1\/object\/public\/product-images\//.test(upload.url))throw new Error('Photo principale manquante.');
    const response=await fetch(upload.url,{signal:AbortSignal.timeout(20000)});
    if(!response.ok)throw new Error('Photo upload inaccessible : '+product.sku);
    const bytes=Buffer.from(await response.arrayBuffer());
    if(createHash('sha256').update(bytes).digest('hex')!==primary.sha256)throw new Error('Photo principale differente de la selection.');
    console.log('VERIFIED '+product.name_fr+' — '+saved.variants.length+' coloris, '+saved.photos+' photos');
  }
  console.log('IMPORT_VERIFIED '+report.models.length+' models, '+variants+' variants, '+photos+' photos');
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
