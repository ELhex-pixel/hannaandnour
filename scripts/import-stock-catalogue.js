const fs=require('node:fs/promises');
const path=require('node:path');
const readline=require('node:readline');
const {Writable}=require('node:stream');
const {createHash}=require('node:crypto');
const media=require('../public/js/product-media');
const definitions=require('../catalogue-stock/models');
const folder=path.resolve(__dirname,'../catalogue-stock');
const endpoint='https://hannanour.com/.netlify/functions/admin';
const checkpointFile=path.join(folder,'import-checkpoint.json');
const progressFile=path.join(folder,'import-progress.json');
let token='',password='',checkpoint={version:1,uploads:{},products:{}};
const allowedFields=['sku','slug','category','price_cents','compare_at_price_cents','colors','sizes','fabrics','occasions','image','gallery','active','is_featured','is_bestseller','badge','opacity','video_url','name_fr','name_en','name_ar','description_fr','description_en','description_ar','features_fr','features_en','features_ar','fabric_comp_fr','fabric_comp_en','fabric_comp_ar','care_fr','care_en','care_ar','fit_fr','fit_en','fit_ar','measurements_fr','measurements_en','measurements_ar'];
async function progress(state,details={}){await fs.writeFile(progressFile,JSON.stringify({state,updated_at:new Date().toISOString(),...details},null,2));}
async function persist(){await fs.writeFile(checkpointFile,JSON.stringify(checkpoint,null,2));}
function promptPassword(){
  if(!process.stdin.isTTY)throw new Error('Lancez importer.cmd dans une console locale pour saisir le mot de passe.');
  const output=new Writable({write(chunk,encoding,done){done();}});
  const rl=readline.createInterface({input:process.stdin,output,terminal:true});
  process.stdout.write('Mot de passe de votre admin (saisie masquee) : ');
  return new Promise((resolve,reject)=>{let answered=false;rl.question('',answer=>{answered=true;rl.close();process.stdout.write('\n');resolve(answer);});rl.on('close',()=>{if(!answered)reject(new Error('Saisie interrompue.'));});});
}
async function call(action,data={}){
  const headers={'Content-Type':'application/json'};if(token)headers.Authorization='Bearer '+token;
  const response=await fetch(endpoint,{method:'POST',headers,redirect:'error',body:JSON.stringify({...data,action}),signal:AbortSignal.timeout(30000)});
  const result=await response.json();
  if(!response.ok){if(response.status===429)throw new Error('Quota atteint. Reprenez le meme fichier apres le delai du quota (10 minutes). Les succes sont conserves.');if(response.status===401)throw new Error('Connexion admin refusee ou expiree. Reprenez avec le bon mot de passe.');throw new Error('Enregistrement non confirme (HTTP '+response.status+'). Reprenez le meme lot pour verifier les fiches.');}
  return result;
}
function validate(manifest){
  if(manifest.version!==1||manifest.currency!=='eur'||manifest.drafts!==true||!Array.isArray(manifest.products)||manifest.products.length!==definitions.length||!Array.isArray(manifest.photos))throw new Error('Manifest d’import invalide.');
  const photoKeys=new Set(),skus=new Set();
  for(const photo of manifest.photos){if(!/^photos\/[a-z0-9-]+\.webp$/.test(photo.file)||!/^[a-f0-9]{64}$/.test(photo.sha256)||photoKeys.has(photo.file))throw new Error('Photo invalide ou en double.');photoKeys.add(photo.file);}
  for(const product of manifest.products){
    const expected=definitions.find(model=>model.sku===product.sku);
    if(!expected||skus.has(product.sku)||product.slug!==expected.slug||product.category!==expected.category||product.active!==false||!Number.isSafeInteger(product.price_cents)||product.price_cents<100||product.price_cents>100000000||JSON.stringify(product.sizes)!==JSON.stringify(['Taille unique'])||!Array.isArray(product.variants)||product.variants.length!==product.colors.length)throw new Error('Fiche ou prix invalide : '+product.sku);
    skus.add(product.sku);
    const combinations=new Set();
    for(const variant of product.variants){if(!product.colors.includes(variant.color)||variant.size!=='Taille unique'||!Number.isSafeInteger(variant.stock)||variant.stock<0||variant.stock>9999||combinations.has(variant.color))throw new Error('Variante invalide : '+product.sku);combinations.add(variant.color);}
    for(const lang of ['fr','en','ar'])if(!product['name_'+lang]||!product['description_'+lang]||!product['fit_'+lang])throw new Error('Texte manquant : '+product.sku);
    if(!photoKeys.has(product.image)||product.gallery.some(photo=>!photoKeys.has(photo.src)||!manifest.photos.some(entry=>entry.file===photo.src&&entry.sku===product.sku&&entry.color===photo.color)))throw new Error('Association photo/coloris invalide : '+product.sku);
    media.clean(product.gallery.map(photo=>({src:'images/'+photo.src,color:photo.color})),product.colors,'images/'+product.image);
  }
}
function completed(existing,product){
  return product.colors.every(color=>(existing.variants||existing.product_variants||[]).some(v=>v.color===color&&v.size==='Taille unique'&&v.active!==false))&&product.colors.every(color=>(existing.gallery||[]).some(photo=>photo&&photo.color===color&&media.validUrl(photo.src)));
}
function storedUrl(value){try{const url=new URL(value);return url.protocol==='https:'&&url.hostname==='rqgoawbzbgzuvpxnzxsu.supabase.co'&&url.pathname.startsWith('/storage/v1/object/public/product-images/')&&!url.search&&!url.hash;}catch(error){return false;}}
async function main(){
  const manifest=JSON.parse(await fs.readFile(path.join(folder,'catalogue.json'),'utf8'));validate(manifest);
  try{const previous=JSON.parse(await fs.readFile(checkpointFile,'utf8'));if(previous.version===1)checkpoint=previous;}catch(error){if(error.code!=='ENOENT')throw new Error('Point de reprise illisible.');}
  const buffers=new Map();
  for(const photo of manifest.photos){const bytes=await fs.readFile(path.join(folder,photo.file));if(bytes.length>4*1024*1024||bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WEBP'||createHash('sha256').update(bytes).digest('hex')!==photo.sha256)throw new Error('La copie de photo a change : '+photo.file);buffers.set(photo.file,bytes);}
  console.log('\nHanna & Nour — import du catalogue photo');
  console.log(manifest.products.length+' fiches, '+manifest.products.reduce((n,p)=>n+p.variants.length,0)+' coloris, '+manifest.photos.length+' photos.');
  console.log('Creation en BROUILLON. Prix et stocks provisoires. Taille unique : du 36 au 46.\n');
  await progress('awaiting_auth');password=await promptPassword();
  const login=await call('login',{password});password='';if(!login.token)throw new Error('Session admin manquante.');token=login.token;
  const config=await fetch('https://hannanour.com/api/config',{signal:AbortSignal.timeout(15000)}).then(async response=>{if(!response.ok)throw new Error('Configuration du site indisponible.');return response.json();});
  if(config.currency?.code!=='eur')throw new Error('La devise doit etre EUR pour ces prix provisoires.');
  const listed=await call('listProducts'),existing=listed.products||[];
  for(const product of manifest.products){const collision=existing.find(row=>row.slug===product.slug&&row.sku!==product.sku);if(collision)throw new Error('Le lien produit existe deja avec une autre reference : '+product.slug);}
  const report=[];
  for(const [position,product] of manifest.products.entries()){
    const previous=existing.find(row=>row.sku===product.sku);
    if(previous&&completed(previous,product)){console.log('Deja complete : '+product.name_fr);report.push({sku:product.sku,id:previous.id,status:'already_present',name:previous.name_fr});continue;}
    if(previous&&(previous.active!==false||previous.name_fr!==product.name_fr||previous.price_cents!==product.price_cents))throw new Error('Fiche personnalisee ou publiee : verification manuelle requise pour '+product.sku);
    console.log('\n['+(position+1)+'/'+manifest.products.length+'] '+product.name_fr);
    await progress('importing',{model:product.name_fr,completed:report.length,total:manifest.products.length});
    const chosen=manifest.photos.filter(photo=>photo.sku===product.sku),urls=new Map();
    for(const photo of chosen){
      const cached=checkpoint.uploads[photo.sha256];
      if(cached&&storedUrl(cached.url))urls.set(photo.file,cached.url);
      else{
        console.log('Photo : '+photo.color+' — '+path.basename(photo.file));
        const result=await call('uploadImage',{name:path.basename(photo.file),mime:'image/webp',data_base64:buffers.get(photo.file).toString('base64')});
        if(!storedUrl(result.url))throw new Error('URL de photo non confirmee.');urls.set(photo.file,result.url);checkpoint.uploads[photo.sha256]={url:result.url,file:photo.file};await persist();
      }
    }
    const body=Object.fromEntries(allowedFields.filter(key=>Object.hasOwn(product,key)).map(key=>[key,product[key]]));
    body.image=urls.get(product.image);body.gallery=product.gallery.map(photo=>({src:urls.get(photo.src),color:photo.color}));body.active=false;
    body.variants=product.variants.map(variant=>({...variant}));
    if(previous){
      body.id=previous.id;
      const oldVariants=previous.variants||previous.product_variants||[];
      for(const old of oldVariants){const match=body.variants.find(v=>v.color===old.color&&v.size===old.size);if(match)Object.assign(match,{stock:old.stock,expected_stock:old.stock,barcode:old.barcode,active:old.active});else body.variants.push({color:old.color,size:old.size,stock:old.stock,expected_stock:old.stock,barcode:old.barcode,active:old.active});}
      body.colors=Array.from(new Set(body.colors.concat(oldVariants.map(v=>v.color))));body.sizes=Array.from(new Set(body.sizes.concat(oldVariants.map(v=>v.size))));
    }
    const result=await call('saveProduct',body),saved=result.product;
    if(!saved||saved.sku!==product.sku||saved.active!==false||!completed(saved,product))throw new Error('Fiche incomplete : reprenez le meme lot.');
    checkpoint.products[product.sku]={id:saved.id,slug:saved.slug};await persist();
    report.push({sku:product.sku,id:saved.id,slug:saved.slug,name:saved.name_fr,status:'draft_created',price_cents:saved.price_cents,variants:saved.variants.map(v=>({id:v.id,color:v.color,size:v.size,stock:v.stock,barcode:v.barcode})),photos:saved.gallery.length});
    console.log('Fiche enregistree en brouillon : '+saved.name_fr+' — '+(saved.price_cents/100).toFixed(2)+' EUR');
  }
  const checked=await call('listProducts');
  for(const product of manifest.products){const saved=(checked.products||[]).find(row=>row.sku===product.sku);if(!saved||!completed(saved,product))throw new Error('Verification finale incomplete : '+product.sku);}
  await fs.writeFile(path.join(folder,'import-result.json'),JSON.stringify({completed_at:new Date().toISOString(),models:report},null,2));
  await progress('completed',{completed:report.length,total:manifest.products.length,models:report.map(row=>({sku:row.sku,id:row.id,name:row.name}))});
  console.log('\nIMPORT TERMINE : '+report.length+' fiches verifiees. Ouvrez Admin > Produits pour modifier les prix et les fiches. Les quantites se corrigent dans Stock.');
}
if(require.main===module)main().catch(async error=>{password='';token='';console.error('\nImport interrompu : '+error.message);try{await progress('interrupted',{error:error.message});}catch(ignored){}process.exitCode=1;}).finally(()=>{password='';token='';});
module.exports={validate,completed};
