document.getElementById('root').append(document.getElementById('tpl').content.cloneNode(true));
const $id=i=>document.getElementById(i);

const D=window.__SCIA_DATA__;if(!D||typeof D!=="object"||!Array.isArray(D.p)){const r=document.getElementById("root");if(r){r.innerHTML='<div style="padding:24px;font:16px/1.5 system-ui;color:#900">Erro: dados do catálogo não carregaram (products-data.js). Recarregue a página.</div>'}throw new Error("SCIA: dados não carregaram (window.__SCIA_DATA__)");}
const WHATSAPP=D.zap;let editing=false,artifact=null;
const MARK=document.querySelector('header img').src;
const CATS=D.cats||["Sale","Calçados","Moletons","Camisetas","Bermudas","Acessórios"];
const P=D.p;
const $=s=>document.querySelector(s),brl=v=>v.toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
let cat="Início",onlyNew=false,onlyFav=false;const fav=new Set(),bag=[];
function el(t,txt,cls){const e=document.createElement(t);if(txt)e.textContent=txt;if(cls)e.className=cls;return e}
function setCat(c){cat=c;render()}
["Início",...CATS].forEach(c=>{const b=el('button',c);b.onclick=()=>setCat(c);$('#nav').append(b)});
CATS.forEach(c=>{const b=el('button'),i=el('img');i.src=MARK;i.alt='';b.append(i,c);b.onclick=()=>{setCat(c);$('.bar').scrollIntoView()};$('#circles').append(b)});
function render(){
 [...$('#nav').children].forEach(b=>b.setAttribute('aria-pressed',b.textContent===cat));
 const q=$('#q').value.toLowerCase();
 let L=P.map((p,i)=>[p,i]).filter(([p,i])=>(cat==="Início"||p[1]===cat)&&p[0].toLowerCase().includes(q)&&(!onlyNew||p[3])&&(!onlyFav||fav.has(i)));
 const s=$('#sort').value;if(s)L.sort((a,b)=>(a[0][2]-b[0][2])*(s==='a'?1:-1));
 $('#count').textContent=L.length+(L.length===1?' peça':' peças');$('#empty').hidden=!!L.length;
 $('#grid').replaceChildren(...L.map(([p,i])=>{const a=el('article'),ph=el('div','',"ph"),h=el('button','♡',"fav");
  if(p[4]){const m=el('img');m.loading='lazy';m.decoding='async';m.src=p[4];m.alt=p[0];m.onerror=()=>{m.remove();if(!ph.querySelector('img'))ph.insertBefore(el('span','Sua foto aqui'),ph.firstChild)};ph.append(m)}else ph.append('Sua foto aqui');
  if(p[3])ph.append(el('span','Novo','new'));h.setAttribute('aria-label','Favoritar');h.setAttribute('aria-pressed',fav.has(i));
  h.onclick=()=>{fav.has(i)?fav.delete(i):fav.add(i);render()};ph.append(h);ph.tabIndex=0;ph.onclick=e=>{if(e.target!==h)view(i)};ph.onkeydown=e=>{if(e.key==='Enter'&&e.target===ph)view(i)};
  const add=el('button','Adicionar','add');add.onclick=()=>{bag.push(i);$('#n').textContent=bag.length};
  a.append(ph,el('h3',p[0]),el('div',brl(p[2])),add);if(editing){const b=el('button','✎ Editar','edit');b.onclick=()=>openEd(i);a.append(b)}return a}))}
function showBag(){
 $('#items').replaceChildren(...bag.map((i,k)=>{const li=el('li',P[i][0]+' · '+brl(P[i][2])),x=el('button','Remover');x.onclick=()=>{bag.splice(k,1);$('#n').textContent=bag.length;showBag()};li.append(x);return li}));
 const t=bag.reduce((s,i)=>s+P[i][2],0);$('#total').textContent=bag.length?'Total: '+brl(t):'Sua sacola está vazia.';
 $('#msg').value=bag.length?'Olá! Quero pedir:\n'+bag.map(i=>'- '+P[i][0]).join('\n')+'\nTotal: '+brl(t):'';
 $('#send').textContent=WHATSAPP?'Enviar pelo WhatsApp':'Copiar pedido'}
$('#bag').onclick=()=>{showBag();$('#dlg').showModal()};$('#close').onclick=()=>$('#dlg').close();
$('#send').onclick=()=>{if(!bag.length)return;if(WHATSAPP)return window.open('https://wa.me/'+WHATSAPP+'?text='+encodeURIComponent($('#msg').value));
 const fb=()=>$('#msg').select();navigator.clipboard?navigator.clipboard.writeText($('#msg').value).then(()=>$('#send').textContent='Copiado',fb):fb()};
$('#q').oninput=render;$('#sort').onchange=render;
$('#new').onclick=e=>{onlyNew=!onlyNew;e.target.setAttribute('aria-pressed',onlyNew);render()};
$('#favs').onclick=e=>{onlyFav=!onlyFav;e.currentTarget.setAttribute('aria-pressed',onlyFav);e.currentTarget.textContent=onlyFav?'♥':'♡';render()};
render();

let cur=-1,busy=false;
CATS.forEach(c=>$('#fc').append(el('option',c)));
async function doc(data){
 const reset=":root{color-scheme:light;padding:env(safe-area-inset-top,0px) 0 env(safe-area-inset-bottom,0px)}body{margin:0;font:14px system-ui}img{max-width:100%}[hidden]{display:none!important}";
 const end="</"+"script>";
 const copy=JSON.parse(JSON.stringify(data));
 const tpl=document.createElement("template");tpl.innerHTML=$id("tpl").innerHTML;
 const tplImages=[...tpl.content.querySelectorAll("img[src]")];
 const refs=new Set();
 const add=u=>{if(typeof u==="string"&&u.startsWith("./assets/img/"))refs.add(u)};
 for(const p of copy.p||[]){add(p[4]);for(const u of p[5]||[])add(u)}
 add(copy.banner&&copy.banner.img);
 tplImages.forEach(i=>add(i.getAttribute("src")));
 const cache=new Map(),list=[...refs];let cursor=0;
 async function inline(u){if(u.startsWith("data:"))return u;if(cache.has(u))return cache.get(u);const task=(async()=>{try{if(location.protocol==="file:")throw new Error("a geração autossuficiente para publicação exige HTTP; leitura local bloqueada");const url=new URL(u,location.href);if(url.origin!==location.origin||!url.pathname.includes("/assets/img/"))throw new Error("caminho de imagem fora de assets/img");const r=await fetch(url.href,{cache:"no-store"});if(!r.ok)throw new Error("HTTP "+r.status);const bytes=new Uint8Array(await r.arrayBuffer());if(bytes[0]!==255||bytes[1]!==216||bytes[bytes.length-2]!==255||bytes[bytes.length-1]!==217)throw new Error("arquivo não é um JPEG íntegro");const blob=new Blob([bytes],{type:"image/jpeg"});return await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error("não foi possível converter o JPEG"));reader.readAsDataURL(blob)})}catch(e){throw new Error("Falha ao incorporar "+u+": "+(e&&e.message||"erro de leitura"))}})();cache.set(u,task);return task}
 async function worker(){while(true){const i=cursor++;if(i>=list.length)return;await inline(list[i])}}
 await Promise.all(Array.from({length:Math.min(6,list.length)},worker));
 const setImage=async u=>u&&u.startsWith("./assets/img/")?await inline(u):u;
 for(const p of copy.p||[]){p[4]=await setImage(p[4]);if(Array.isArray(p[5]))p[5]=await Promise.all(p[5].map(setImage))}
 if(copy.banner)copy.banner.img=await setImage(copy.banner.img);
 for(const i of tplImages)i.setAttribute("src",await setImage(i.getAttribute("src")));
 const json=JSON.stringify(copy).replace(/</g,"\\u003c"),tplHTML=tpl.innerHTML;
 let css="";
 try{const sh=[...document.styleSheets].find(s=>s.ownerNode&&s.ownerNode.id==="css-link");if(sh)css=[...sh.cssRules].map(r=>r.cssText).join("\n")}catch(_){ }
 if(!css)throw new Error("Não foi possível ler o CSS para publicar. Recarregue a página e tente novamente.");
 let js="";
 try{const a=$id("app"),src=a&&a.getAttribute("src");if(src){const r=await fetch(src,{cache:"no-store"});if(!r.ok)throw new Error("HTTP "+r.status);js=await r.text()}else if(a)js=a.textContent||""}catch(_){js=""}
 if(!js){if(location.protocol==="file:")throw new Error("A geração autossuficiente para publicação exige HTTP: o navegador bloqueou a leitura de assets/js/app.js.");throw new Error("Não foi possível ler assets/js/app.js para publicar. Verifique a conexão e tente novamente.")}
 return '<!doctype html><html lang="pt-BR"><head><meta charset="UTF-8"><meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover"><style>'+reset+'</style></head><body>'+$id('head').innerHTML+'<style id="css">'+css+'</style><template id="head">'+$id('head').innerHTML+'</template><template id="tpl">'+tplHTML+'</template><div id="root"></div><script id="data-script">window.__SCIA_DATA__='+json+';'+end+'<script id="app">'+js+end+'</body></html>'}
async function save(data,out){
 if(busy)return;
 busy=true;out.textContent='Salvando...';
 try{
  const html=await doc(data);
  if(html.length>15e6){out.textContent='Loja cheia: use fotos menores ou exclua produtos.';return}
  await artifact.publish(html);out.textContent='Salvo.';
 }
 catch(e){out.textContent=e&&e.message?e.message:('Não foi salvo ('+(e&&e.code||'erro')+'). Recarregue e tente de novo.');}
 finally{busy=false}
}
function openEd(i){cur=i;extra=i<0?[]:(P[i][5]||[]).slice();$('#fm').value='';thumbs();const p=i<0?["",CATS.includes("Calçados")?"Calçados":CATS[0],"",1]:P[i];$('#fn').value=p[0];$('#fc').value=p[1];$('#fp').value=p[2];$('#fd').checked=!!p[3];$('#ff').value='';$('#ferr').textContent='';$('#fdel').hidden=i<0;$('#fdel').textContent='Excluir produto';$('#ed').showModal()}
let extra=[],seen=0;
function thumbs(){$('#thumbs').replaceChildren(...extra.map((u,k)=>{const b=el('button'),m=el('img');b.type='button';b.setAttribute('aria-label','Remover foto '+(k+1));m.src=u;m.alt='';b.append(m);b.onclick=()=>{extra.splice(k,1);thumbs()};return b}))}
function view(i){seen=i;const p=P[i],all=[p[4],...(p[5]||[])].filter(Boolean);$('#vn').textContent=p[0];$('#vp').textContent=brl(p[2]);
 $('#gal').replaceChildren(...all.map(u=>{const m=el('img');m.src=u;m.alt=p[0];return m}));if(!all.length)$('#gal').textContent='Fotos em breve.';
 $('#gp').hidden=$('#gx').hidden=all.length<2;$('#vw').showModal();$('#gal').scrollLeft=0;count()}
function count(){const g=$('#gal'),n=g.children.length;$('#gc').textContent=n>1?(Math.round(g.scrollLeft/(g.clientWidth+8))+1)+' / '+n:''}
function step(d){const g=$('#gal');g.scrollBy({left:d*(g.clientWidth+8),behavior:'smooth'})}
$('#gal').onscroll=count;$('#gp').onclick=()=>step(-1);$('#gx').onclick=()=>step(1);$('#vc').onclick=()=>$('#vw').close();
$('#va').onclick=()=>{bag.push(seen);$('#n').textContent=bag.length;$('#vw').close()};
async function shrink(f){const u=URL.createObjectURL(f),m=new Image();m.src=u;await m.decode();const k=Math.min(1,800/Math.max(m.width,m.height)),c=document.createElement('canvas');c.width=m.width*k;c.height=m.height*k;c.getContext('2d').drawImage(m,0,0,c.width,c.height);URL.revokeObjectURL(u);return c.toDataURL('image/jpeg',.75)}
$('#form').onsubmit=async e=>{e.preventDefault();let photo=cur<0?'':P[cur][4]||'';
 try{if($('#ff').files[0])photo=await shrink($('#ff').files[0])}catch{$('#ferr').textContent='Não consegui abrir essa foto. Use JPG ou PNG.';return}
 const item=[$('#fn').value.trim(),$('#fc').value,+$('#fp').value,$('#fd').checked?1:0,photo],list=P.slice();try{for(const f of $('#fm').files)extra.push(await shrink(f))}catch{$('#ferr').textContent='Não consegui abrir uma das fotos. Use JPG ou PNG.';return}$('#fm').value='';thumbs();item.push(extra);cur<0?list.unshift(item):list[cur]=item;save({...D,p:list},$('#ferr'))};
$('#fdel').onclick=e=>{if(e.target.textContent!=='Toque de novo para excluir'){e.target.textContent='Toque de novo para excluir';return}save({...D,p:P.filter((_,k)=>k!==cur)},$('#ferr'))};
$('#fx').onclick=()=>$('#ed').close();$('#novo').onclick=()=>openEd(-1);
$('#cfg').onclick=()=>{$('#zap').value=D.zap;$('#zerr').textContent='';$('#wz').showModal()};$('#zx').onclick=()=>$('#wz').close();
$('#zs').onclick=()=>save({...D,zap:$('#zap').value.replace(/\D/g,'')},$('#zerr'));
function setMode(v){editing=v;$('#novo').hidden=$('#cfg').hidden=$('#ban').hidden=$('#txb').hidden=$('#ctb').hidden=!v;$('#mode').textContent=v?'Sair da edição':'Editar loja';try{sessionStorage.setItem('edit',v?'1':'')}catch{}render()}
$('#mode').onclick=()=>setMode(!editing);
const heroImg=$('.hero img'),logo=heroImg.src,hb=D.banner||{},ht=$('.hero p'),hs=$('.hero small');
if(hb.img){heroImg.src=hb.img;heroImg.style.width='100%';$('.hero').style.paddingTop='0'}
if(hb.t!==undefined)ht.textContent=hb.t;if(hb.s!==undefined)hs.textContent=hb.s;
$('#ban').onclick=()=>{$('#bi').value='';$('#bt').value=ht.textContent;$('#bs').value=hs.textContent;$('#berr').textContent='';$('#bz').showModal()};
$('#bx').onclick=()=>$('#bz').close();
$('#bsave').onclick=async()=>{let img=hb.img||'';try{if($('#bi').files[0])img=await shrink($('#bi').files[0])}catch{$('#berr').textContent='Não consegui abrir essa foto. Use JPG ou PNG.';return}
 save({...D,banner:{img,t:$('#bt').value.trim(),s:$('#bs').value.trim()}},$('#berr'))};
$('#borig').onclick=()=>save({...D,banner:{img:'',t:ht.textContent,s:hs.textContent}},$('#berr'));
const TX=[['nome','h1','Nome da loja'],['busca','#q','Texto da busca'],['frase','.tag','Frase abaixo do banner'],['titulo','.bar h2','Título da lista'],['rodape','footer','Rodapé']];
const getT=s=>s==='#q'?$(s).placeholder:$(s).textContent;
for(const [k,s] of TX){const v=(D.txt||{})[k];if(v===undefined)continue;s==='#q'?$(s).placeholder=v:$(s).textContent=v}
$('#txb').onclick=()=>{$('#txf').replaceChildren(...TX.map(([k,s,n])=>{const l=el('label',n),i=el('input');i.id='t_'+k;i.value=getT(s);i.maxLength=90;l.append(i);return l}));$('#terr').textContent='';$('#tx').showModal()};
$('#tc').onclick=()=>$('#tx').close();
$('#ts').onclick=()=>save({...D,txt:Object.fromEntries(TX.map(([k])=>[k,$id('t_'+k).value.trim()]))},$('#terr'));
let rows=[];
function drawCats(){$('#ctl').replaceChildren(...rows.map((r,k)=>{const d=el('div','','row'),i=el('input'),x=el('button','Excluir','sec');i.value=r.name;i.maxLength=30;i.setAttribute('aria-label','Nome da categoria '+(k+1));i.oninput=()=>r.name=i.value;x.type='button';
 x.onclick=()=>{const n=r.old?P.filter(p=>p[1]===r.old).length:0;if(n){$('#cerr').textContent='"'+r.old+'" tem '+n+(n>1?' produtos':' produto')+'. Mude a categoria antes de excluir.';return}rows.splice(k,1);$('#cerr').textContent='';drawCats()};d.append(i,x);return d}))}
$('#ctb').onclick=()=>{rows=CATS.map(c=>({old:c,name:c}));$('#cerr').textContent='';drawCats();$('#ct').showModal()};
$('#ca').onclick=()=>{rows.push({old:'',name:''});drawCats();$('#ctl').lastChild.firstChild.focus()};
$('#cc').onclick=()=>$('#ct').close();
$('#cs').onclick=()=>{const names=rows.map(r=>r.name.trim()),low=names.map(n=>n.toLowerCase());
 if(!names.length||low.some((n,i)=>!n||n==='início'||low.indexOf(n)!==i)){$('#cerr').textContent='Cada categoria precisa de um nome diferente (e não pode ser "Início").';return}
 const map=new Map(rows.filter(r=>r.old).map(r=>[r.old,r.name.trim()]));
 save({...D,cats:names,p:P.map(p=>map.has(p[1])?[p[0],map.get(p[1]),...p.slice(2)]:p)},$('#cerr'))};
(async()=>{if(!window.claude)return;const [a,u]=await Promise.all([claude.use('artifact'),claude.use('user')]);
 if(!a||!(await u?.canEdit()))return;artifact=a;$('#tools').hidden=false;let v='';try{v=sessionStorage.getItem('edit')}catch{}if(v)setMode(true)})();
