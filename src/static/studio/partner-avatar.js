// Original vector portraits. Only the fixed palette and shapes below enter the SVG.
const styles=[
  ['nova','燕麦','#E7D7BC','#32272A','#FFD0AD','#FAF5E9'],
  ['iris','莓果','#E8CAD1','#783835','#FFCCAB','#68273C'],
  ['sage','青橄榄','#CBD7C0','#23272C','#DC956B','#294B42'],
  ['sky','晴空','#BFD9EC','#E7B76F','#FFE0BB','#30587D'],
  ['lilac','丁香','#DCD3EC','#2F2435','#A86045','#F3E8DA'],
  ['ink','墨蓝','#B3C3CD','#212329','#F4B78C','#202C42'],
  ['rose','蔷薇','#F5C9B4','#A64930','#FFD3B4','#B33632'],
  ['mint','薄荷','#BCDEDA','#594134','#F0B38D','#FEF9EC']
];
const portraits=styles.map(([id,name,bg,hair,skin,coat],i)=>{
  const bob=[0,1,3,6].includes(i),bun=[0,4].includes(i);
  const fringe=[
    'M24 47Q19 10 51 14Q82 11 77 49Q61 41 56 23Q48 39 24 47',
    'M23 44Q19 11 51 13Q80 15 77 45L69 34L69 39H45L42 29L41 39H30Z',
    'M24 50Q13 33 23 23Q18 11 40 13Q57 3 72 15Q84 22 76 50L70 32Q48 42 30 33Z',
    'M22 53Q14 12 52 12Q76 12 81 45Q61 34 62 22Q49 44 22 53',
    'M23 50Q13 16 50 16Q86 16 77 50L67 34Q55 34 50 26Q43 34 32 34Z',
    'M24 48L16 27L25 28L22 15L34 18Q56 1 77 18L81 16L76 48L65 29L48 40L51 31L29 39Z',
    'M22 52Q10 17 44 16Q79 5 78 48Q70 37 63 30Q52 46 33 41Q44 34 42 28Z',
    'M24 48Q7 24 34 15Q52 5 60 14Q85 14 76 50L65 31L53 40L56 30L36 41L38 34Z'
  ][i];
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
    <rect width="100" height="100" fill="${bg}"/>
    <g fill="${hair}">${bun?'<ellipse cx="53" cy="17" rx="19" ry="15"/>':''}
    ${bob?'<path d="M17 79Q23 65 19 43Q16 15 49 14Q83 12 81 47Q78 62 86 80Q47 92 17 79"/>':''}
    ${i===4?'<circle cx="28" cy="32" r="14"/><circle cx="72" cy="32" r="14"/>':''}</g>
    <path fill="${coat}" d="M5 105Q9 81 42 76H58Q92 81 95 105"/>
    <g fill="${skin}"><path d="M42 65H58L60 78Q50 93 40 78Z"/>
    <circle cx="26" cy="50" r="6"/><circle cx="74" cy="50" r="6"/>
    <path d="M26 44Q25 21 50 21Q75 21 74 44L71 57Q68 69 50 74Q32 69 29 57Z"/></g>
    <path fill="${hair}" d="${fringe}"/>
    <g fill="#2B2024"><ellipse cx="39" cy="49" rx="2" ry="3"/><ellipse cx="61" cy="49" rx="2" ry="3"/></g>
    <g fill="none" stroke-linecap="round"><path d="M34 43L41 42M59 42L66 43" stroke="${hair}" stroke-width="1.7"/>
    <path d="M50 51L48 55H51" stroke="#AE604C"/><path d="M45 61Q50 ${i%2?66:64} 55 61" stroke="#963E3A" stroke-width="2"/></g>
    ${[2,5,7].includes(i)?'<g stroke="#372E32" stroke-width="1.6" fill="none"><circle cx="38" cy="50" r="9"/><circle cx="62" cy="50" r="9"/><path d="M47 49H53M29 48L25 46M71 48L75 46"/></g>':'<g fill="#FFF7DB"><circle cx="25" cy="56" r="2.5"/><circle cx="75" cy="56" r="2.5"/></g>'}
    ${i%2?'<path d="M38 76L50 88L39 94L30 79M62 76L50 88L61 94L70 79" fill="#FFFBEE"/>':'<path d="M37 76Q50 85 63 76L66 88Q50 95 34 88Z" fill="'+coat+'"/><path d="M34 88Q50 95 66 88" stroke="#000" opacity=".15" fill="none"/>'}
  </svg>`;
  return {id,name,src:'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg)};
});
function defaultPortrait(id){
  if(id==='char_nova')return portraits[0];
  const hash=[...id].reduce((n,c)=>(n*31+c.charCodeAt(0))>>>0,0);
  return portraits[1+hash%(portraits.length-1)];
}
function resolvePortrait(id,value){
  if(/^data:image\/jpeg;base64,[a-zA-Z0-9+/]+=*$/.test(value||''))return {id:'custom',src:value};
  return portraits.find(p=>p.id===value)||defaultPortrait(id);
}
function picture(p){
  return `<img data-portrait="${p.id}" alt="" src="${p.src}">`;
}
export function avatar(id,value){
  return picture(resolvePortrait(id,value));
}
export function chooseAvatar(id,value,{modal,save,notice}){
  let choice=resolvePortrait(id,value),version=0,pending=false;
  modal('更换头像',`<section class="fv-avatar-picker">
    <div id="fv-avatar-preview"></div>
    <div id="fv-avatar-options">${portraits.map(p=>`<button type="button" data-portrait="${p.id}" aria-label="${p.name}" title="${p.name}">${picture(p)}</button>`).join('')}</div>
    <div class="controlset"><button type="button" class="btn" id="fv-avatar-file">上传图片</button><button type="button" class="btn" id="fv-avatar-reset">恢复默认</button></div>
    <input type="file" id="fv-avatar-upload" accept="image/jpeg,image/png,image/webp" hidden>
    <small role="status">JPG、PNG 或 WebP，最大 10 MB，自动居中裁剪。<br>保存后，同一账号下的这位伙伴会使用新头像。</small>
  </section>`,[{text:'取消'},{text:'保存头像',close:false,variant:'dark',fn:async()=>{
    if(pending)return;
    await save(choice.id==='custom'?choice.src:choice.id);
    if(root.isConnected)window.closeModal();
    notice('头像已更新');
  }}]);
  const root=document.querySelector('.fv-avatar-picker');
  const preview=root.querySelector('#fv-avatar-preview'),input=root.querySelector('input');
  const status=root.querySelector('small'),hint=status.textContent;
  function select(p){
    version++;choice=p;pending=false;status.textContent=hint;
    preview.innerHTML=picture(p);
    root.querySelectorAll('button[data-portrait]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.portrait===p.id)));
  }
  select(choice);
  root.querySelectorAll('button[data-portrait]').forEach((b,i)=>b.onclick=()=>select(portraits[i]));
  root.querySelector('#fv-avatar-reset').onclick=()=>select(defaultPortrait(id));
  root.querySelector('#fv-avatar-file').onclick=()=>input.click();
  input.onchange=async()=>{
    const file=input.files[0];input.value='';
    if(!file)return;
    const current=++version;
    pending=true;status.textContent='正在生成预览…';
    let bitmap;
    try{
      if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>10*1024*1024)throw Error();
      bitmap=await createImageBitmap(file);
      if(current!==version||!root.isConnected)return;
      const {width:w,height:h}=bitmap,side=Math.min(w,h);
      const canvas=document.createElement('canvas');canvas.width=canvas.height=256;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle='#faf8f4';ctx.fillRect(0,0,256,256);
      ctx.drawImage(bitmap,(w-side)/2,(h-side)/2,side,side,0,0,256,256);
      select({id:'custom',src:canvas.toDataURL('image/jpeg',.91)});
    }catch{
      if(current===version){pending=false;status.textContent='无法读取图片，请选择 10 MB 以内的 JPG、PNG 或 WebP。';}
    }finally{bitmap?.close();}
  };
}
