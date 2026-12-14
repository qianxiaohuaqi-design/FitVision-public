/* Live adapter for the supplied V9 renderer. Design state is a projection, never persistence. */
import {bootstrap,request,allItems,streamChat} from './api.js';
import {e} from './ui.js';
import {avatar,chooseAvatar} from './partner-avatar.js';
import {trial,stopTrial,applyToTrial,showTrialRecovery,finishTrialRecovery,observeTrial,trialState} from './trial-ui.js';
import {checkTrialRecovery,isTrialResolved} from './trial-recovery.js';
import {createLookRoom} from './look-room.js';
let looks=null, facingMode='user';

const $=id=>document.getElementById(id), W=window.V9Workspace, A=window.V9Archive;
const categoryPairs=[['dress','连衣裙'],['outerwear','外套'],['top','上装'],['bottom','下装'],['shoes','鞋']];
const categoryName=Object.fromEntries(categoryPairs);
const kinds={season:'季节',style:'风格',occasion:'场合',color:'颜色',material:'材质',custom:'自定义'};
let items=[],outfits=[],tagRecords=[],roleRecords=[],draft=null,files={},config=null;
let account=null,accountActivity=[];
let viduDraft=null,viduRevealed=null,llmRevealed=null;
let authMode='login',studioMounted=false,bootInfo=null;
let camera=null,cameraTicket=0,cameraPending=false,cameraHandedOver=false,busy=false,chatBusy=false,chatTarget=null;
let chosenMode='auto',chosenDuration=60,objectUrls=new Set();
let pendingTrialRecovery=false;
let autoRecoveryMessage='',lastAutomaticRecoveryId=null;
let trialWaitStarted=0,trialWaitTimer=null;
const trialProgressMarkup='<div class="v9-trial-progress" hidden><span class="v9-trial-phase" role="status"></span><span class="v9-trial-elapsed" aria-hidden="true"></span></div>';
const trialRecoveryMarkup=id=>`<div class="v9-trial-recovery" hidden><span id="${id}" role="status">上一场试衣待核实，暂不能开始新一场。</span><button type="button" class="btn" data-action="trial-recovery">核实试衣状态</button></div>`;
const ICONS={
  tools:'<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><path d="M17.5 14v7M14 17.5h7"/>',
  calendar:'<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18m-13 5 3 3 5-5"/>',
  phone:'<rect x="6" y="2" width="12" height="20" rx="3"/><path d="M10 18h4"/>',
  hanger:'<path d="M12 6a2 2 0 1 0-2-2"/><path d="M12 6v2l8 5.2a1.5 1.5 0 0 1-.8 2.8H4.8a1.5 1.5 0 0 1-.8-2.8L12 8Z"/>',
  sparkles:'<path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z"/><path d="M19 15v4m-2-2h4"/>',
  camera:'<path d="M4 8.5A1.5 1.5 0 0 1 5.5 7H8l1.6-2.2a1 1 0 0 1 .8-.4h3.2a1 1 0 0 1 .8.4L16 7h2.5A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5v-9Z"/><circle cx="12" cy="13" r="3.2"/>',
  cameraOff:'<path d="M4 8.5A1.5 1.5 0 0 1 5.5 7H7m4.5 0h4.5l2.5 0A1.5 1.5 0 0 1 20 8.5v7.5m-1.5 3h-13A1.5 1.5 0 0 1 4 17.5v-9"/><path d="m3 3 18 18"/>',
  stop:'<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>',
  flip:'<path d="M12 4v16"/><path d="M8 8 4 12l4 4V8Z"/><path d="m16 8 4 4-4 4V8Z"/>',
  aperture:'<rect x="4" y="4" width="16" height="16" rx="3"/><circle cx="12" cy="12" r="3.2"/>',
  maximize:'<path d="M15 4h5v5M9 20H4v-5M20 4l-6 6M4 20l6-6"/>',
  settings:'<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1Z"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  heart:'<path d="M12 20s-7-4.6-7-10.2A4.2 4.2 0 0 1 12 6.8a4.2 4.2 0 0 1 7 3C19 15.4 12 20 12 20Z"/>',
  layers:'<path d="m12 4 8 4.5-8 4.5-8-4.5L12 4Z"/><path d="m4 13 8 4.5 8-4.5"/><path d="m4 17 8 4.5 8-4.5"/>',
  tag:'<path d="M4 11V5a1 1 0 0 1 1-1h6l8.6 8.6a1.4 1.4 0 0 1 0 2l-5 5a1.4 1.4 0 0 1-2 0L4 11Z"/><circle cx="8.5" cy="8.5" r="1"/>',
  grid:'<rect x="4" y="4" width="6.5" height="6.5" rx="1.2"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.2"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.2"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.2"/>',
  arrowUpRight:'<path d="M7 17 17 7M9 7h8v8"/>',
  arrowLeft:'<path d="M19 12H5m6-6-6 6 6 6"/>',
  send:'<path d="M12 19V5m-6 6 6-6 6 6"/>',
  sidebar:'<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M9 4.5v15"/>',
  users:'<circle cx="9.5" cy="8.5" r="3"/><path d="M4 19a5.5 5.5 0 0 1 11 0"/><circle cx="16.5" cy="9.5" r="2.2"/><path d="M16.5 14a4 4 0 0 1 3.5 3.8"/>',
  close:'<path d="m6 6 12 12M18 6 6 18"/>',
  edit:'<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5Z"/>',
  trash:'<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6"/>',
  broom:'<path d="M4 20h16"/><path d="m9 16 8-8a2.1 2.1 0 0 0-3-3l-8 8v3h3Z"/>',
  lock:'<rect x="4" y="11" width="16" height="9" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  upload:'<path d="M12 16V4m0 0-4 4m4-4 4 4"/><path d="M4 16v2.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V16"/>',
  search:'<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  dress:'<path d="M9 4 12 6.5 15 4l2 4.5-2.5 2L18 20H6l3.5-9.5L7 8.5 9 4Z"/>',
  coat:'<path d="M8.5 4 12 8l3.5-4L20 7.5 18 12l-2-1v9H8v-9l-2 1-2-4.5L8.5 4Z"/><path d="M12 8v12"/>',
  top:'<path d="M9 4.5a3 3 0 0 0 6 0L20 7l-1.8 4-2.2-1v9.5H8V10l-2.2 1L4 7l5-2.5Z"/>',
  bottom:'<path d="M7 4h10l1.5 16h-4.5l-2-9.5L10 20H5.5L7 4Z"/>',
  shoes:'<path d="M4 14.5c2.2 0 4-1.4 5-4.5l2.5 1.5c1.5.9 3.6 1.5 6.2 1.8A2 2 0 0 1 19.5 15v2.5H4v-3Z"/>',
};
const catIconKey={'连衣裙':'dress','外套':'coat','上装':'top','下装':'bottom','鞋':'shoes'};
function ico(name,extra=''){return `<svg class="v9-ico${extra?' '+extra:''}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]||''}</svg>`;}
function setBtn(el,iconName,label,{trailing=false,iconClass=''}={}){if(!el)return;const svg=iconName?ico(iconName,iconClass):'';const txt=`<span>${e(label)}</span>`;el.innerHTML=trailing?txt+svg:svg+txt;}
function decorateCloset(){
  const body=$('v6-closet-body'),top=$('v6-closet-top');
  if(body){
    body.querySelectorAll('.v6-closet-category').forEach(btn=>{
      const key=catIconKey[btn.dataset.category];
      if(!key){btn.remove();return;}
      const slot=btn.querySelector('.v6-cat-icon');
      if(slot&&slot.dataset.v9Icon!==key){slot.dataset.v9Icon=key;slot.innerHTML=ico(key);}
    });
    const fav=body.querySelector('[data-v6="favorites"]');
    if(fav&&fav.dataset.v9Icon!=='1'){fav.dataset.v9Icon='1';setBtn(fav,'heart','我的收藏');}
    const outfitsBtn=body.querySelector('[data-v6="outfits"]');
    if(outfitsBtn&&outfitsBtn.dataset.v9Icon!=='1'){outfitsBtn.dataset.v9Icon='1';setBtn(outfitsBtn,'layers','我的套装');}
    const label=body.querySelector('.v6-section-label');
    if(label&&label.textContent.includes('/')){label.textContent=label.textContent.split('/')[0].trim();}
  }
  if(top){
    const back=top.querySelector('[data-v6="back"]');
    if(back&&back.dataset.v9Icon!=='1'){back.dataset.v9Icon='1';setBtn(back,'arrowLeft','返回');}
  }
}
function syncWardrobeBadge(card,inDraft){
  const swatch=card?.querySelector('.large-swatch');
  if(!swatch)return;
  const badge=swatch.querySelector('.v9-in-draft-badge');
  if(inDraft&&!badge){
    const label=document.createElement('span');
    label.className='v9-in-draft-badge';
    label.textContent='已选试衣';
    swatch.append(label);
  }else if(!inDraft)badge?.remove();
}
function decorateWardrobe(){
  const activeSet=new Set(slotIds(draft?.slots||{}));
  document.querySelectorAll('#wardrobe-grid .wardrobe-card').forEach(card=>{
    const meta=card.querySelector('.card-data .caps');
    if(meta)meta.textContent=meta.textContent.replace(/\s*\/\s*$/,'').replace(/\s*\/\s*/,' · ');
    const heart=card.querySelector('.heart-corner');
    if(heart)heart.innerHTML=ico('heart',heart.classList.contains('active')?'v9-ico-filled':'');
    const del=card.querySelector('.corner-action');
    if(del)del.innerHTML=ico('close');
    const tryBtn=card.querySelector('[data-to-studio]');
    if(tryBtn){
      const item=itemByNumber(tryBtn.dataset.toStudio);
      const inDraft=!!(item&&activeSet.has(item.id));
      if(item?.shopping_candidate&&meta)meta.textContent='待购 · '+meta.textContent.replace(/^待购 · /,'');
      setBtn(tryBtn,'arrowUpRight','去试衣',{trailing:true});
      syncWardrobeBadge(card,inDraft);
    }
  });
  const suitsToggle=$('wardrobe-suits-toggle');
  if(suitsToggle&&!suitsToggle.querySelector('.v9-ico'))setBtn(suitsToggle,'layers',suitsToggle.textContent.trim()||'查看套装');
  const favToggle=document.querySelector('[data-action="wardrobe-favorites"]');
  if(favToggle)setBtn(favToggle,'heart','只看收藏',{iconClass:favToggle.classList.contains('active')?'v9-ico-filled':''});
}
function decorateStaticChrome(){
  const settingsBtn=document.querySelector('.app-header [data-page="settings"]');
  if(settingsBtn)settingsBtn.innerHTML=ico('settings','v9-ico-lg');
  setBtn(document.querySelector('#studio-shell .mirror-top [data-action="immersive"]'),'maximize','全屏镜面');
  setBtn($('dock-wardrobe'),'hanger','衣橱');
  setBtn($('dock-ai'),'sparkles','AI 顾问');
  setBtn($('dock-camera'),'camera','开启相机');
  setBtn(document.querySelector('#studio-shell .dock [data-action="mirror"]'),'flip','镜像');
  setBtn(document.querySelector('#studio-shell .dock [data-action="snapshot"]'),'aperture','截图');
  document.querySelectorAll('#studio-wardrobe-panel .closex, #studio-ai-panel .closex').forEach(btn=>{btn.innerHTML=ico('close');});
  const wardrobeH1=document.querySelector('#view-wardrobe .page-heading h1');
  if(wardrobeH1)wardrobeH1.textContent='数字衣橱';
  const settingsH1=document.querySelector('#view-settings .page-heading h1');
  if(settingsH1)settingsH1.textContent='设置';
  const settingsDesc=document.querySelector('#view-settings .page-heading p');
  if(settingsDesc)settingsDesc.textContent=bootInfo?.hosted?'查看平台服务、会员有效期与可用积分。':config?.public_profile
    ?'配置用于试衣和穿搭建议的服务密钥。密钥按账号加密保存。'
    :'配置用于试衣和穿搭建议的服务密钥。密钥加密保存在本机。';
  const settingsMenu=$('settings-menu');
  const settingsOrder=[['safety','账号与偏好'],['provider','实时试穿服务'],['llm','AI 穿搭顾问']];
  for(const [sec,label] of settingsOrder){
    const btn=document.querySelector(`#settings-menu [data-section="${sec}"]`);
    if(btn){btn.textContent=label;settingsMenu?.append(btn);}
  }
  const appBtn=document.querySelector('#settings-menu [data-section="appearance"]');
  if(appBtn){appBtn.hidden=true;settingsMenu?.append(appBtn);}
  const navSettingsBtn=document.querySelector('.app-header [data-page="settings"]');
  if(navSettingsBtn)navSettingsBtn.dataset.gotoSection='safety';
  settingsSection='safety';
  const studioStatus=$('studio-status');
  if(studioStatus&&studioStatus.textContent.includes('未连接云端'))studioStatus.textContent='待机 · 就绪';
  const voiceTab=document.querySelector('[data-v5-profile-tab="voice"]');
  if(voiceTab)voiceTab.hidden=true;
  const diarySide=document.querySelector('#companion-diary .diary-side');
  if(diarySide){
    diarySide.style.display='';
    const roleSel=$('diary-role');
    if(roleSel){
      roleSel.style.display='none';
      if(roleSel.previousElementSibling?.classList.contains('field-label'))roleSel.previousElementSibling.style.display='none';
    }
  }
  const diaryDraftBtn=document.querySelector('#companion-diary [data-action="diary-draft"]');
  if(diaryDraftBtn)setBtn(diaryDraftBtn,'plus','新建 / 生成草稿');
  const diarySaveBtn=document.querySelector('#companion-diary [data-action="diary-save"]');
  if(diarySaveBtn)diarySaveBtn.textContent='保存日记';
  const diaryResetBtn=document.querySelector('#companion-diary [data-action="diary-reset"]');
  if(diaryResetBtn)diaryResetBtn.textContent='重置';
  const diaryDelBtn=document.querySelector('#companion-diary [data-action="diary-delete"]');
  if(diaryDelBtn)diaryDelBtn.textContent='删除';
  setBtn(document.querySelector('#view-wardrobe [data-action="manage-tags"]'),'tag','管理标签');
  setBtn(document.querySelector('#view-wardrobe [data-action="import"]'),'plus','导入服装');
  setBtn(document.querySelector('#companion-chat [data-action="new-chat"]'),'plus','新对话');
  setBtn(document.querySelector('#companion-chat [data-action="send-chat"]'),'send','发送消息',{trailing:true});
  setBtn(document.querySelector('#studio-ai-panel [data-page="assistant"]'),'arrowUpRight','完整对话',{trailing:true});
  setBtn(document.querySelector('#studio-ai-panel [data-action="lite-send"]'),'send','发送',{trailing:true});
  const liteCompose=document.querySelector('#studio-ai-panel .panel-compose');
  if(liteCompose&&!$('v9-lite-tools')){
    const tools=document.createElement('div');
    tools.id='v9-lite-tools';
    tools.className='v9-lite-tools';
    tools.innerHTML=`<div class="v9-lite-tools-row">
      <label class="v9-lite-screen-opt"><input type="checkbox" id="v9-lite-screen" autocomplete="off"><span id="v9-lite-screen-text">附带画面</span></label>
      <button type="button" class="btn tiny v9-lite-critique-btn" data-action="lite-critique">${ico('sparkles')}<span>点评当前着装</span></button>
    </div>
    <div id="v9-lite-vision-hint" class="v9-lite-vision-hint" hidden></div>`;
    liteCompose.before(tools);
  }
  const composeMeta=document.querySelector('#companion-chat .ai-compose .controlset');
  if(composeMeta&&!$('v9-chat-opts')){
    const hint=composeMeta.querySelector('.small.muted');
    if(hint)hint.remove();
    const wrap=document.createElement('div');
    wrap.id='v9-chat-opts';
    wrap.className='v9-chat-opts';
    wrap.innerHTML=`<button type="button" id="fv-style-chat" class="btn tiny">${ico('hanger')}帮我搭配</button>
      <button type="button" id="fv-shop-chat" class="btn tiny">${ico('heart')}帮我找款</button>
      <span id="v9-chat-mode-badge" class="v9-cfg-pill">模板回复</span>
      <label id="v9-chat-ext-label" class="v9-chat-opt" hidden><input type="checkbox" id="v9-chat-external" checked><span id="v9-chat-ext-text">AI 模型</span></label>
      <label class="v9-chat-opt"><input type="checkbox" id="v9-chat-outfit" autocomplete="off"><span>本条附带当前穿搭</span></label>`;
    composeMeta.prepend(wrap);
    if(bootInfo?.studio_tools){
      $('fv-style-chat').onclick=()=>looks?.open('style',$('ai-input').value);
      $('fv-shop-chat').onclick=()=>looks?.open('shopping',$('ai-input').value.trim()||' ');
    }else{
      $('fv-style-chat').remove();$('fv-shop-chat').remove();
    }
    $('v9-chat-external').addEventListener('change',updateLiteVisionHint);
  }
  setBtn(document.querySelector('#immersive .full-exit'),'close','退出全屏 Esc');
  mountBrandLogo();
  mountAmbientMotion();
}
const BRAND_LOGO_SVG=`<svg class="v9-brand-mark" viewBox="0 0 256 256" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <path fill="#111113" d="M 76 32 H 118 V 81 A 48 48 0 0 0 118 175 V 224 H 76 A 48 48 0 0 1 28 176 V 80 A 48 48 0 0 1 76 32 Z"/>
  <path fill="#111113" d="M 138 32 H 180 A 48 48 0 0 1 228 80 V 176 A 48 48 0 0 1 180 224 H 138 V 192 H 178 A 18 18 0 0 0 196 174 V 82 A 18 18 0 0 0 178 64 H 138 Z"/>
  <circle class="v9-brand-iris" fill="#111113" cx="128" cy="128" r="28"/>
</svg>`;
const BRAND_FAVICON_SVG=`<svg viewBox="0 0 256 256" xmlns="http://www.w3.org/2000/svg">
  <style>.m{fill:#111113}@media(prefers-color-scheme:dark){.m{fill:#F6F6F3}}</style>
  <path class="m" d="M 76 32 H 118 V 81 A 48 48 0 0 0 118 175 V 224 H 76 A 48 48 0 0 1 28 176 V 80 A 48 48 0 0 1 76 32 Z"/>
  <path class="m" d="M 138 32 H 180 A 48 48 0 0 1 228 80 V 176 A 48 48 0 0 1 180 224 H 138 V 192 H 178 A 18 18 0 0 0 196 174 V 82 A 18 18 0 0 0 178 64 H 138 Z"/>
  <circle class="m" cx="128" cy="128" r="28"/>
</svg>`;
function mountBrandLogo(){
  const brand=document.querySelector('.app-header .brand');
  if(!brand)return;
  const monogram=brand.querySelector('.monogram');
  if(monogram)monogram.innerHTML=BRAND_LOGO_SVG;
  const title=brand.querySelector('.brand-title');
  if(title)title.innerHTML='<span class="v9-word-fit">Fit</span><span class="v9-word-vision">Vision</span>';
  const tag=brand.querySelector('.brand-tag');
  if(tag)tag.textContent='ATELIER · DIGITAL FITTING';
  let favicon=document.querySelector('link[rel="icon"]');
  if(!favicon){favicon=document.createElement('link');favicon.rel='icon';favicon.type='image/svg+xml';document.head.append(favicon);}
  favicon.href='data:image/svg+xml,'+encodeURIComponent(BRAND_FAVICON_SVG);
}
function mountAmbientMotion(){
  const shell=$('studio-shell');
  if(!shell||matchMedia('(prefers-reduced-motion: reduce)').matches||!matchMedia('(pointer: fine)').matches)return;
  let raf=0,px=50,py=36;
  const commit=()=>{raf=0;shell.style.setProperty('--mx',px.toFixed(1)+'%');shell.style.setProperty('--my',py.toFixed(1)+'%');};
  shell.addEventListener('pointermove',event=>{
    const rect=shell.getBoundingClientRect();
    if(!rect.width||!rect.height)return;
    px=Math.max(0,Math.min(100,((event.clientX-rect.left)/rect.width)*100));
    py=Math.max(0,Math.min(100,((event.clientY-rect.top)/rect.height)*100));
    if(!raf)raf=requestAnimationFrame(commit);
  },{passive:true});
  shell.addEventListener('pointerleave',()=>{px=50;py=34;if(!raf)raf=requestAnimationFrame(commit);},{passive:true});
}
const gid=new Map(),cid=new Map();let nextGid=1,nextCid=1;
const itemByNumber=id=>items.find(x=>gid.get(x.id)===Number(id));
const rolePath=id=>'/characters/'+encodeURIComponent(id);
const notice=message=>window.toast(message);
function modal(title,body,buttons=[{text:'关闭'}]){
  window.showModal(title,body,buttons.map(b=>({...b,fn:b.fn?()=>run(b.fn):undefined})));
}
function releaseImages(){for(const url of objectUrls)URL.revokeObjectURL(url);objectUrls.clear();}
const originalClose=window.closeModal;
window.closeModal=()=>{originalClose();releaseImages();};
window.FITVISION_DIALOG=(content,title)=>{modal(title||'真实调用状态',content);return $('modal-shade');};
window.FITVISION_TOAST=notice;
async function run(fn){
  if(busy){notice('上一操作尚未完成，请等待结果');return;}
  busy=true;
  try{await fn();}catch(error){if(error?.code==='LOCAL_ACCOUNT_REQUIRED'){renderHeaderAccount();showAuthPortal('login');}if(error?.code!=='TRIAL_CANCELLED_LOCALLY')notice(error?.message||'操作未完成，请重读后再试');}
  finally{busy=false;}
}
function numeric(id){if(!gid.has(id))gid.set(id,nextGid++);return gid.get(id);}
function slotIds(slots){return Object.values(slots).flat().filter(Boolean);}
function apiSlots(ids){const result={};for(const id of ids){const item=itemByNumber(id);if(!item||!categoryName[item.category])continue;result[item.category]=item.id;}return result;}
function outfitCompositionIds(ids){
  return [...ids].sort();
}
function projectWardrobe(){
  garments.splice(0,garments.length,...items.map(item=>({id:numeric(item.id),apiId:item.id,name:item.name,category:categoryName[item.category]||'旧分类',tone:'#AAA095',shape:'top',image:item.image_url,tags:tagRecords.filter(t=>item.tag_ids.includes(t.id)).map(t=>t.name)})));
  favoriteIDs.clear();items.filter(x=>x.favorite).forEach(x=>favoriteIDs.add(numeric(x.id)));
  savedLooks.splice(0,savedLooks.length,...outfits.map(o=>({id:o.id,name:o.name,description:o.description,revision:o.revision,ids:slotIds(o.slots).map(numeric),tags:[]})));
  projectSelection();
  W.tags=tagRecords.map(t=>({id:t.id,name:t.name,group:kinds[t.kind]||'自定义'}));
}
function projectSelection(){
  selectedOutfitSlots={};for(const [key,value] of Object.entries(draft.slots))if(categoryName[key])selectedOutfitSlots[categoryName[key]]=Array.isArray(value)?value.map(numeric):value?numeric(value):undefined;
  const [first]=slotIds(draft.slots);
  selected=first?numeric(first):null;
}
function updateLiveSelection(saved){
  const before=new Set(slotIds(draft.slots)),after=new Set(slotIds(saved.slots));
  draft=saved;
  projectSelection();
  updateLookChips();
  renderOutfitStrip();
  // Keep the drawer, its scroll position and all existing thumbnail nodes intact.
  for(const id of new Set([...before,...after])){
    const chosen=after.has(id);
    if(before.has(id)===chosen)continue;
    const num=numeric(id);
    const card=document.querySelector('#wardrobe-grid [data-to-studio="'+num+'"]')?.closest('.wardrobe-card');
    syncWardrobeBadge(card,chosen);
    const button=document.querySelector('#v6-closet-body [data-v6=garment][data-id="'+num+'"]');
    if(!button)continue;
    button.classList.toggle('active',chosen);
    button.querySelector('.v6-item-check').textContent=chosen?'✓':'';
    button.querySelector('small').textContent=categoryName[itemByNumber(num).category]+(chosen?' · 当前已选':'');
  }
}
async function loadWardrobe(){
  [items,outfits,tagRecords,draft]=await Promise.all([allItems(),request('/outfits'),request('/tags'),request('/outfit-draft')]);
  projectWardrobe();renderWardrobe();updateLookChips();renderPanel();W.draw();
  renderOutfitStrip();
}
function soulFields(content){
  const section=title=>{const match=content.match(new RegExp('(?:^|\\n)## '+title+'\\n([\\s\\S]*?)(?=\\n## |$)'));return match?match[1].trim():'';};
  return {personality:section('性格描述'),speech:section('说话方式'),backstory:section('角色背景与故事'),relation:section('关系类型'),nickname:section('用户称呼'),story:section('共同设定')};
}
function portraitValue(id){
  return files[id]?.avatar?.value;
}
function drawPortrait(id){
  $('v5-profile-avatar').innerHTML=avatar(id,portraitValue(id))+'<span class="fv-edit-avatar">'+ico('edit')+'</span>';
}
const originalRoles=window.renderRoles;
window.renderRoles=()=>{
  originalRoles();
  document.querySelectorAll('#role-cards .role-card').forEach(card=>{
    const id=card.querySelector('[data-v5-role-open]')?.dataset.v5RoleOpen;
    if(id)card.querySelector('.role-portrait').innerHTML=avatar(id,portraitValue(id));
  });
};
function roleMonogram(c){
  const name=(c?.name||'').trim();
  const ascii=name.match(/[A-Za-z]/);
  return (ascii?ascii[0].toUpperCase():name.charAt(0)||'F');
}
async function loadCharacters(){
  roleRecords=await request('/characters');
  const loaded=await Promise.all(roleRecords.map(async r=>[r.id,await request(rolePath(r.id)+'/files')]));files=Object.fromEntries(loaded);
  characters.splice(0,characters.length,...roleRecords.map(r=>({id:r.id,name:r.name,title:r.title,symbol:roleMonogram(r),...soulFields(files[r.id].SOUL.content)})));
  if(!characters.some(r=>r.id===activeCharacterId))activeCharacterId=characters[0]?.id;
  if(!activeCharacterId)throw new Error('当前账号没有可用伙伴');
  for(const r of roleRecords){
    const id=r.id,f=files[id];
    const [history,diary]=await Promise.all([request(rolePath(id)+'/memory/history'),request(rolePath(id)+'/diary')]);
    memories[id]=f.entries.map(x=>({id:x.id,text:x.text,source:'已保存'}));
    diaries[id]=diary.map(d=>({...d,text:d.content}));
    A.files[id]={SOUL:f.SOUL.content,MEMORY:f.MEMORY.content,auto:f.policy.enabled,blocked:new Set(),updated:'版本 '+f.MEMORY.revision,
      versions:history.map(h=>({n:h.revision,content:h.content,reason:h.reason,source:'版本历史',time:h.at?new Date(h.at*1000).toLocaleString('zh-CN'):''}))};
  }
  renderRoles();
}
async function loadThreads(preferred=null,chatRoleId=activeCharacterId){
  const all=await Promise.all(roleRecords.map(async r=>{
    const list=await request(rolePath(r.id)+'/conversations');
    return list.map(c=>{
      const key=r.id+':'+c.id;if(!cid.has(key))cid.set(key,nextCid++);
      return {id:cid.get(key),apiId:c.id,revision:c.revision,detailsRevision:c.details_revision||1,
        roleId:r.id,role:r.name,name:c.title,proposals:c.proposals||[],
        messages:c.messages.map(m=>({id:m.id,who:m.role,text:m.content,reasoning:m.reasoning||'',mode:m.mode,status:m.status}))};
    });
  }));
  threads=all.flat();
  let t=threads.find(x=>x.id===(preferred??currentThread)&&x.roleId===chatRoleId)||threads.find(x=>x.roleId===chatRoleId);
  if(!t){const made=await request(rolePath(chatRoleId)+'/conversations',{method:'POST',data:{title:'新对话'}});return loadThreads(cid.get(chatRoleId+':'+made.id),chatRoleId);}
  currentThread=t.id;role=t.role;renderAssistant();annotate();renderStudioAiDrawer();
}
async function refreshArchive(id){
  const f=await request(rolePath(id)+'/files');files[id]=f;
  const history=await request(rolePath(id)+'/memory/history');
  A.files[id]={...A.files[id],SOUL:f.SOUL.content,MEMORY:f.MEMORY.content,auto:f.policy.enabled,updated:'版本 '+f.MEMORY.revision,
    versions:history.map(h=>({n:h.revision,content:h.content,reason:h.reason,source:'版本历史',time:h.at?new Date(h.at*1000).toLocaleString('zh-CN'):''}))};
  memories[id]=f.entries.map(x=>({id:x.id,text:x.text,source:'已保存'}));A.patch();annotate();
}
function syncChatChrome(){
  const chat=$('companion-chat');if(!chat)return;
  const threadToggle=$('v6-threads-toggle');
  if(threadToggle){
    const collapsed=chat.classList.contains('v6-threads-collapsed');
    threadToggle.setAttribute('aria-expanded',String(!collapsed));
    threadToggle.title=collapsed?'展开会话列表':'收起会话列表';
    setBtn(threadToggle,'sidebar',collapsed?'会话':'会话');
    threadToggle.classList.toggle('active',!collapsed);
  }
  const ctxToggle=$('v7-context-toggle');
  if(ctxToggle){
    const hidden=chat.classList.contains('v7-context-hidden');
    ctxToggle.setAttribute('aria-pressed',hidden?'false':'true');
    setBtn(ctxToggle,'hanger',hidden?'穿搭参考':'收起穿搭');
    ctxToggle.classList.toggle('active',!hidden);
  }
}
function annotate(){
  const status=$('v9-status');if(status&&!A.dirty)status.textContent=config?.public_profile?'已读取当前记忆 · 修改后请保存':'已从本机读取 · 修改后保存';
  const helper=document.querySelector('#v5-role-form .v5-role-helper');if(helper)helper.textContent='保存后，这些设定会用于之后的对话。';
  const save=document.querySelector('#v5-role-form button[type=submit]');if(save)save.textContent='保存角色';
  document.querySelectorAll('.v8-memo-flag').forEach(el=>{if(el.textContent.includes('本次演示网页'))el.textContent='保存后可在当前账号查看';});
  const d=threads.find(t=>t.id===currentThread);if(d){
    $('ai-title').textContent=d.role;
    const llmReady=Boolean(config?.configured?.LLM_API_KEY&&config?.external_calls_enabled);
    const isVisionModel=isVisionModelConfigured();
    document.querySelector('#companion-chat .ai-center .caps').textContent=llmReady?`${config.llm_model||'AI 模型'} · ${isVisionModel?'可看衣图':'纯文字（换视觉模型可看图）'}`:'模板回复';
    const modeBadge=$('v9-chat-mode-badge');
    const extLabel=$('v9-chat-ext-label');
    const extBox=$('v9-chat-external');
    const extText=$('v9-chat-ext-text');
    if(modeBadge)modeBadge.hidden=llmReady;
    if(extLabel)extLabel.hidden=!llmReady;
    if(extBox&&extBox.dataset.ready!==String(llmReady)){
      extBox.dataset.ready=String(llmReady);
      extBox.checked=llmReady;
    }
    if(extText&&llmReady)extText.textContent=`AI 模型 (${config?.llm_model||'deepseek-chat'})`;
    $('persona-select').innerHTML=roleRecords.map(r=>`<option value="${e(r.id)}" ${r.id===d.roleId?'selected':''}>${e(r.name)}</option>`).join('');
    $('persona-select').hidden=roleRecords.length<=1;
    $('chat-stop').disabled=!chatTarget;
    $('chat-stop').hidden=!chatTarget;
  }
  syncChatChrome();
  updateLiteVisionHint();
  const diarySide=document.querySelector('#companion-diary .diary-side');
  if(diarySide&&diarySide.style.display==='none')diarySide.style.display='';
  const profileEditBtn=document.querySelector('#v5-role-profile [data-v5-edit-role]');
  if(profileEditBtn){
    profileEditBtn.hidden=activeCharacterId==='char_nova';
    if(!profileEditBtn.querySelector('.v9-ico'))setBtn(profileEditBtn,'edit','编辑资料');
  }
  const useRole=document.querySelector('#v5-role-profile [data-v5-use-role]');
  if(useRole)useRole.hidden=!d||d.roleId===activeCharacterId;
}
const categoryOrder=['连衣裙','外套','上装','下装','鞋','旧分类'];
const catRank=name=>{const i=categoryOrder.indexOf(name);return i===-1?99:i;};
// Retain V9 navigation while upgrading Wardrobe sorting & empty state cleanly.
svgGarment=g=>`<img class="dress-svg v9-real-image" src="${e(g.image)}" alt="${e(g.name)}" loading="lazy">`;
window.renderWardrobe=()=>{
  const grid=$('wardrobe-grid');if(!grid)return;
  const query=($('wardrobe-search')?.value||'').trim().toLowerCase();
  let res=garments.filter(g=>(wardrobeFilter==='全部'||wardrobeFilter===g.category)&&(!wardrobeFavOnly||favoriteIDs.has(g.id))&&(!query||g.name.toLowerCase().includes(query)||g.tags.some(t=>t.toLowerCase().includes(query))));
  const sort=$('wardrobe-sort')?.value||'category_name';
  if(sort==='category_name'){
    res.sort((a,b)=>(catRank(a.category)-catRank(b.category))||a.name.localeCompare(b.name,'zh'));
  }else if(sort==='recent'){
    res.sort((a,b)=>b.id-a.id);
  }else if(sort==='name_asc'||sort==='name'){
    res.sort((a,b)=>a.name.localeCompare(b.name,'zh'));
  }else if(sort==='name_desc'){
    res.sort((a,b)=>b.name.localeCompare(a.name,'zh'));
  }else if(sort==='favorite'){
    res.sort((a,b)=>(Number(favoriteIDs.has(b.id))-Number(favoriteIDs.has(a.id)))||(catRank(a.category)-catRank(b.category))||a.name.localeCompare(b.name,'zh'));
  }
  if(res.length){
    grid.innerHTML=res.map(g=>`<article class="wardrobe-card"><button class="heart-corner ${favoriteIDs.has(g.id)?'active':''}" data-favorite="${g.id}" title="收藏">${favoriteIDs.has(g.id)?'♥':'♡'}</button><button class="corner-action" aria-label="删除${e(g.name)}" title="删除" data-delete="${g.id}">×</button><div class="large-swatch">${svgGarment(g)}</div><div class="card-data"><div class="caps muted">${e(g.category)}${g.tags.length?' · '+e(g.tags.join(' · ')):''}</div><h3>${e(g.name)}</h3></div><div class="card-actions"><button class="btn dark tiny" data-to-studio="${g.id}">去试衣 ↗</button><button class="btn tiny" data-tag="${g.id}">标签</button><button class="btn tiny" data-edit="${g.id}">编辑</button></div></article>`).join('');
  }else{
    const hasFilter=wardrobeFilter!=='全部'||wardrobeFavOnly||Boolean(query);
    const title=hasFilter?'没有符合条件的服装':'衣橱里还没有服装';
    const desc=wardrobeFavOnly&&!query&&wardrobeFilter==='全部'?'点击服装卡片左上角的爱心即可收藏常穿单品。':hasFilter?'试试切换其他类别、清空搜索关键词，或直接导入新服装。':'导入几张白底平铺或挂拍服装图，即可开始实时虚拟试穿。';
    const actions=hasFilter
      ? `<button type="button" class="btn" data-action="wardrobe-reset-filters">清空筛选条件</button><button type="button" class="btn dark" data-action="import">${ico('plus')}<span>导入服装</span></button>`
      : `<button type="button" class="btn dark" data-action="import">${ico('plus')}<span>导入第一件服装</span></button>`;
    grid.innerHTML=`<div class="v9-empty-state"><div class="v9-empty-icon">${ico(hasFilter?'search':'hanger','v9-ico-lg')}</div><h3>${e(title)}</h3><p>${e(desc)}</p><div class="v9-empty-actions">${actions}</div></div>`;
  }
  $('suits-section').style.display=wardrobeSuits?'block':'none';
  $('wardrobe-suits-toggle').textContent=wardrobeSuits?'收起套装':'查看套装';
  document.querySelector('[data-action="wardrobe-favorites"]')?.classList.toggle('active',wardrobeFavOnly);
  if(typeof window.v5RenderClosetHome==='function')window.v5RenderClosetHome();
  decorateWardrobe();
};
function formatChatText(raw){
  return e(raw||'')
    .replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>')
    .replace(/`([^`]+)`/g,'<code>$1</code>')
    .replace(/\n/g,'<br>');
}
function renderChatBubbleInner(m,isStreaming){
  const thinking=m.reasoning?`<details class="v9-thinking-box"${isStreaming&&!m.text?' open':''}><summary>${isStreaming&&!m.text?'正在深度思考…':'查看思考过程'}</summary><div class="v9-thinking-body">${formatChatText(m.reasoning)}</div></details>`:'';
  const bodyHtml=m.text?formatChatText(m.text):(isStreaming?(m.reasoning?'':'<span class="v9-typing-dots">正在连接模型思考…</span>'):'');
  return `${thinking}<div class="v9-bubble-body">${bodyHtml}</div>`;
}
function renderProposalCards(thread,messageId){
  return (thread.proposals||[]).filter(proposal=>proposal.message_id===messageId).map(proposal=>{
    const kinds=proposal.changes.map(change=>change.kind==='SOUL'?'人设':'记忆').join('与');
    const status=proposal.status==='applied'?'已保存':proposal.status==='dismissed'?'已略过':'待确认';
    return `<div class="v9-edit-proposal"><div><strong>${e(kinds)}修改建议</strong><p>${e(proposal.reason)}</p></div>
      ${proposal.status==='pending'
        ?`<button type="button" class="btn tiny" data-action="review-companion-edit" data-tid="${thread.id}" data-proposal="${e(proposal.id)}">查看改动</button>`
        :`<small>${status}</small>`}</div>`;
  }).join('');
}
function patchOneStreamingBubble(bubble,scrollEl,m){
  if(!bubble)return;
  const nearBottom=!scrollEl||(scrollEl.scrollHeight-scrollEl.scrollTop-scrollEl.clientHeight<120);
  if(m.reasoning){
    let box=bubble.querySelector('.v9-thinking-box');
    if(!box){
      box=document.createElement('details');
      box.className='v9-thinking-box';
      box.open=!m.text;
      box.innerHTML='<summary>正在深度思考…</summary><div class="v9-thinking-body"></div>';
      bubble.prepend(box);
    }
    const sum=box.querySelector('summary');
    if(sum)sum.textContent=m.text?'查看思考过程':'正在深度思考…';
    if(m.text&&box.dataset.autoClosed!=='1'){box.open=false;box.dataset.autoClosed='1';}
    const tBody=box.querySelector('.v9-thinking-body');
    if(tBody)tBody.innerHTML=formatChatText(m.reasoning);
  }
  const body=bubble.querySelector('.v9-bubble-body');
  if(body){
    body.innerHTML=m.text?formatChatText(m.text):(m.reasoning?'':'<span class="v9-typing-dots">正在连接模型思考…</span>');
  }
  if(scrollEl&&nearBottom)scrollEl.scrollTop=scrollEl.scrollHeight;
}
function patchStreamingBubble(m){
  patchOneStreamingBubble($('v9-streaming-bubble'),$('ai-messages'),m);
  patchOneStreamingBubble($('v9-lite-streaming-bubble'),document.querySelector('#studio-ai-panel .chat-lite'),m);
}
const originalRenderAssistant=window.renderAssistant;
window.renderAssistant=()=>{
  const t=threads.find(x=>x.id===currentThread)||threads[0];
  if(!t)return originalRenderAssistant();
  role=t.role;
  if($('ai-title'))$('ai-title').textContent=t.role;
  const listEl=$('thread-list');
  if(listEl){
    const emptyThreads=threads.filter(th=>th.messages.length===0);
    const cleanupBtn=emptyThreads.length>1?`<button type="button" class="v9-thread-clean" data-action="thread-clear-empty">${ico('broom')}<span>清理多余空白会话 (${emptyThreads.length-1})</span></button>`:'';
    listEl.innerHTML=threads.map(th=>{
      const active=th.id===currentThread;
      const countText=th.messages.length?`${Math.ceil(th.messages.length/2)} 轮对话`:'空白会话';
      return `<div class="v9-thread-row${active?' active':''}">
        <button type="button" class="thread${active?' active':''}" data-thread="${th.id}">
          <span class="v9-thread-name">${e(th.name)}</span>
          <span class="micro muted">${e(th.role)} · ${countText}</span>
        </button>
        <div class="v9-thread-actions">
          <button type="button" class="v9-thread-act" data-action="thread-rename" data-tid="${th.id}" title="重命名对话" aria-label="重命名对话">${ico('edit')}</button>
          <button type="button" class="v9-thread-act danger" data-action="thread-delete" data-tid="${th.id}" title="删除对话" aria-label="删除对话">${ico('close')}</button>
        </div>
      </div>`;
    }).join('')+cleanupBtn;
  }
  const msgEl=$('ai-messages');
  if(msgEl){
    if(t.messages.length){
      msgEl.innerHTML=t.messages.map((m,idx)=>{
        const isStreaming=Boolean(chatBusy&&idx===t.messages.length-1&&m.who==='assistant');
        const idAttr=isStreaming?' id="v9-streaming-bubble"':'';
        return `<div${idAttr} class="chat-bubble ${m.who==='user'?'me':''}${isStreaming?' streaming':''}">${renderChatBubbleInner(m,isStreaming)}</div>${renderProposalCards(t,m.id)}`;
      }).join('');
      msgEl.scrollTop=msgEl.scrollHeight;
    }else{
      const c=characters.find(x=>x.id===t.roleId);
      const ids=slotIds(draft?.slots||{});
      const draftNames=ids.map(id=>items.find(x=>x.id===id)?.name).filter(Boolean);
      const starters=draftNames.length
        ? [`我选了 ${draftNames.join(' + ')}，帮我看看适合什么场合与鞋包？`,'这套搭配在色彩和比例上还可以怎么优化？','有没有风格更高级一点的叠穿建议？']
        : ['今天出门想穿得利落又不沉闷，有什么思路？','帮我推荐一套日常通勤显瘦配色方案','不同材质混搭怎么避免显得杂乱？'];
      msgEl.innerHTML=`<div class="v9-chat-welcome">
        <div class="v9-welcome-avatar">${avatar(t.roleId,portraitValue(t.roleId))}</div>
        <h3>和 ${e(t.role)} 开始穿搭讨论</h3>
        <p>${e(c?.title||'你的私人时尚穿搭顾问')} · ${draftNames.length?`当前已选：${e(draftNames.join(' + '))}`:'在衣橱选好服装后，可勾选穿搭随消息发送'}</p>
        <div class="v9-starter-list">${starters.map(q=>`<button type="button" class="v9-starter-chip" data-action="chat-starter" data-prompt="${e(q)}">${ico('sparkles')}<span>${e(q)}</span></button>`).join('')}</div>
      </div>`;
    }
  }
  if(typeof window.renderSelectedContext==='function')window.renderSelectedContext();
  annotate();
};
const originalCompanionScreen=window.v5SetCompanionScreen;
window.v5SetCompanionScreen=screen=>{
  if(screen==='chat'){
    const conversation=threads.find(t=>t.id===currentThread);
    if(conversation)activeCharacterId=conversation.roleId;
  }
  originalCompanionScreen(screen);
};
const originalProfile=window.v5SetProfileTab;
let archiveRole=null;
window.v5SetProfileTab=tab=>{
  if(tab==='voice')tab='overview';
  if(archiveRole!==A.role){A.index=-1;archiveRole=A.role;}
  originalProfile(tab);
  drawPortrait(activeCharacterId);
  if(tab==='overview'){
    const c=characters.find(x=>x.id===activeCharacterId);
    const target=$('v5-profile-section');
    if(c&&target){
      target.innerHTML=`<section class="v9-partner-card">
        <h3>当前人设</h3>
        <div class="v9-persona-text">${e(files[c.id]?.SOUL.content||'还没有填写人设。')}</div>
        <div class="controlset">
          <button type="button" class="btn" data-action="edit-persona">手动编辑</button>
          <button type="button" class="btn dark" data-action="ask-companion-edit" data-kind="SOUL">请伙伴优化</button>
        </div>
      </section>`;
    }
  }
  A.patch();annotate();
};
A.patch=()=>{
  if(v5ProfileTab!=='memory'||$('v5-role-profile').hidden)return;
  const f=files[A.role],versions=A.files[A.role]?.versions||[];
  if(!f)return;
  const selected=versions[A.index];
  $('v5-profile-section').innerHTML=`<section class="v9-partner-card">
    <h3>长期记忆</h3>
    <label for="v9-edit" class="small muted">保留穿搭偏好、常用场景和需要避开的单品。</label>
    <textarea id="v9-edit" class="form-control" rows="8" placeholder="例如：日常偏好低饱和配色">${e(f.MEMORY.content)}</textarea>
    <div class="v9-partner-actions"><span id="v9-status" class="small muted" aria-live="polite"></span>
      <button type="button" class="btn" data-action="ask-companion-edit" data-kind="MEMORY">请伙伴整理</button>
      <button type="button" class="btn dark" data-v9-act="save">保存记忆</button>
    </div>
    <details class="v9-partner-history"${selected?' open':''}><summary>版本历史</summary>
      <div class="v9-partner-versions">${versions.slice().reverse().map((v,i)=>`<button type="button" class="btn tiny" data-v9-act="inspect" data-i="${versions.length-i-1}">版本 ${v.n}${v.time?' · '+e(v.time):''}</button>`).join('')}</div>
      ${selected?`<div class="v9-persona-text">${e(selected.content||'此版本没有记忆。')}</div><button class="btn tiny" type="button" data-v9-act="restore" data-i="${A.index}">恢复此版本</button>`:''}
    </details>
  </section>`;
  A.dirty=false;
};
const originalSettings=window.renderSettings;
const activityLabels={
  account_registered:'注册数字衣橱账号',
  account_login:'登录数字衣橱',
  password_changed:'修改登录密码',
  settings_saved:'保存服务配置',
  model_attempt:'AI 穿搭顾问请求',
  decart_token_attempt:'Decart 试穿凭证申请',
  vidu_session_attempt:'Vidu S2 实时换装会话',
  photo_tryon_dashscope_aitryon:'通义千问图像编辑试穿',
  photo_tryon_kling_tryon:'快手可灵高清试穿',
  photo_tryon_custom_image_tryon:'通用生图 API 高清试穿',
};
const EYE_SVG=`<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="2.5"/><path class="v9-secret-slash" d="m4 4 16 16"/></svg>`;
function renderLocalAccount(content){
  if(!account?.username)return;
  const activity=accountActivity?.map(event=>`<li><time>${e(new Date(event.occurred_at*1000).toLocaleString('zh-CN'))}</time> ${e(activityLabels[event.action]||event.action)}</li>`).join('');
  const activityList=activity?`<ul>${activity}</ul>`:(accountActivity===null?'<p>活动记录读取失败，刷新后可重试。</p>':'<p>暂无活动记录</p>');
  const controls=`<div class="v9-account-summary">
      <div class="v9-account-id">
        <span class="v9-account-avatar">${e((account.username||'?').slice(0,1).toUpperCase())}</span>
        <div>
          <strong>${e(account.username)}</strong>
          <div class="small muted">${bootInfo?.hosted?'独立数字衣橱 · 平台提供模型与试衣服务':'独立数字衣橱 · 专属加密密钥空间'}</div>
        </div>
      </div>
      <div class="v9-account-btns">
        <button type="button" class="btn tiny" data-action="open-account-switch">切换账号</button>
        <button type="button" class="btn tiny" data-action="open-account-password">修改密码</button>
        <button type="button" class="btn tiny danger" data-action="account-logout">退出登录</button>
      </div>
    </div>
    <details><summary>账号活动记录</summary><p class="small muted">仅记录当前账号的配置变更及请求尝试。实际用量与费用请查看服务商账单。</p>${activityList}</details>`;
  content.insertAdjacentHTML('afterbegin',`<section class="v9-local-account" aria-label="当前账号"><h3>当前账号</h3>${controls}</section>`);
}
function renderHeaderAccount(){
  document.body.classList.remove('v9-has-account-menu');
  const host=$('v9-header-account');
  if(host)host.remove();
}
let switchAccountMode='login';
let publicAccountChannel=null;
function setSwitchAccountMode(mode){
  switchAccountMode=mode==='register'?'register':'login';
  const isReg=switchAccountMode==='register';
  document.querySelectorAll('#v9-switch-account-form [data-action="switch-account-mode"]').forEach(btn=>{
    btn.classList.toggle('active',btn.dataset.mode===switchAccountMode);
  });
  const cWrap=$('v9-switch-confirm-wrap'),cInput=$('v9-switch-confirm'),pw=$('v9-switch-pw'),err=$('v9-switch-error');
  if(cWrap)cWrap.hidden=!isReg;
  if(cInput){cInput.required=isReg;if(!isReg)cInput.value='';}
  if(pw)pw.autocomplete=isReg?'new-password':'current-password';
  if(err){err.hidden=true;err.textContent='';}
  const okBtn=$('modal-actions')?.lastElementChild;
  if(okBtn)okBtn.textContent=isReg?'注册并切换':'确认切换';
}
function assertTrialAllowsAccountChange(){
  if(chatBusy)throw new Error('请先停止当前 AI 回复，再切换或退出账号');
  if(cloudActive()||trialState().status==='uncertain'||autoRecoveryMessage){
    throw new Error('请先停止试衣并核实云端状态，再切换或退出账号');
  }
}
function openSwitchAccountModal(){
  assertTrialAllowsAccountChange();
  switchAccountMode='login';
  modal('切换账号',`<form id="v9-switch-account-form" class="v9-modal-form">
    <p class="small muted" style="margin:0 0 8px">当前已登录：<strong>${e(account?.username||'')}</strong>。验证目标账号后将直接切换为对应独立衣橱与密钥空间；若取消或密码错误，当前登录状态不会丢失。</p>
    <div class="v9-switch-tabs" role="tablist" aria-label="切换账号方式">
      <button type="button" class="v9-switch-tab active" data-action="switch-account-mode" data-mode="login">登录已有账号</button>
      <button type="button" class="v9-switch-tab" data-action="switch-account-mode" data-mode="register">注册新账号</button>
    </div>
    <label class="field-label" for="v9-switch-user" style="margin-top:10px">用户名</label>
    <input id="v9-switch-user" name="username" class="form-control" minlength="2" maxlength="32" autocomplete="username" placeholder="输入目标账号用户名" required>
    <label class="field-label" for="v9-switch-pw" style="margin-top:10px">密码</label>
    <input id="v9-switch-pw" name="password" class="form-control" type="password" minlength="8" maxlength="128" autocomplete="current-password" placeholder="输入至少 8 位密码" required>
    <div id="v9-switch-confirm-wrap" hidden>
      <label class="field-label" for="v9-switch-confirm" style="margin-top:10px">确认密码</label>
      <input id="v9-switch-confirm" name="confirm_password" class="form-control" type="password" minlength="8" maxlength="128" autocomplete="new-password" placeholder="再次输入密码以确认">
    </div>
    <div id="v9-switch-error" class="v9-auth-error" role="alert" style="margin-top:10px" hidden></div>
  </form>`,[
    {text:'取消'},
    {text:'确认切换',close:false,variant:'dark',fn:async()=>{const f=$('v9-switch-account-form');if(f&&f.reportValidity())return submit(f);}},
  ]);
  setTimeout(()=>$('v9-switch-user')?.focus(),20);
}
function openPasswordModal(){
  modal('修改登录密码',`<form id="v9-password-form" class="v9-modal-form">
    <label class="field-label" for="v9-pw-cur">当前密码</label>
    <input id="v9-pw-cur" name="current_password" class="form-control" type="password" autocomplete="current-password" required>
    <label class="field-label" for="v9-pw-new" style="margin-top:10px">新密码（至少 8 位）</label>
    <input id="v9-pw-new" name="new_password" class="form-control" type="password" minlength="8" maxlength="128" autocomplete="new-password" required>
    <label class="field-label" for="v9-pw-confirm" style="margin-top:10px">确认新密码</label>
    <input id="v9-pw-confirm" name="confirm_password" class="form-control" type="password" minlength="8" maxlength="128" autocomplete="new-password" required>
  </form>`,[
    {text:'取消'},
    {text:'确认修改',close:false,variant:'dark',fn:async()=>{const f=$('v9-password-form');if(f&&f.reportValidity())return submit(f);}},
  ]);
  setTimeout(()=>$('v9-pw-cur')?.focus(),20);
}
const authStageState={rafId:null,ctrl:null};
function createSilkStageController(screen){
  const canvas=$('v9-auth-canvas');
  const frame=screen.querySelector('.v9-magazine-frame');
  const heroEn=screen.querySelector('.v9-hero-en');
  const rail=screen.querySelector('.v9-auth-rail');
  const ctx=canvas?.getContext('2d');
  const reduced=()=>window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const ptr={tx:0.34,ty:0.48,cx:0.34,cy:0.48,inside:false};
  const waves=[];
  let w=0,h=0,dpr=1,startTs=0;
  function resize(){
    if(!canvas||!frame)return;
    dpr=Math.min(window.devicePixelRatio||1,2);
    const cw=Math.max(320,frame.clientWidth||window.innerWidth);
    const ch=Math.max(320,frame.clientHeight||window.innerHeight);
    w=canvas.width=Math.round(cw*dpr);
    h=canvas.height=Math.round(ch*dpr);
    canvas.style.width=cw+'px';
    canvas.style.height=ch+'px';
    if(reduced())renderFrame(1600,true);
  }
  function onPointerMove(ev){
    const r=(frame||screen).getBoundingClientRect();
    const nx=(ev.clientX-r.left)/Math.max(1,r.width);
    const ny=(ev.clientY-r.top)/Math.max(1,r.height);
    ptr.tx=Math.max(0,Math.min(1,nx));
    ptr.ty=Math.max(0,Math.min(1,ny));
    ptr.inside=true;
    if(!reduced()&&heroEn){
      heroEn.style.transform=`translate3d(${((0.5-ptr.tx)*14).toFixed(1)}px,${((0.5-ptr.ty)*9).toFixed(1)}px,0)`;
    }
    if(rail){
      const cr=rail.getBoundingClientRect();
      rail.style.setProperty('--mx',`${(ev.clientX-cr.left).toFixed(1)}px`);
      rail.style.setProperty('--my',`${(ev.clientY-cr.top).toFixed(1)}px`);
    }
  }
  function onPointerLeave(){
    ptr.inside=false;ptr.tx=0.34;ptr.ty=0.48;
    if(heroEn)heroEn.style.transform='translate3d(0,0,0)';
  }
  function onPointerDown(ev){
    if(reduced()||ev.target.closest('form,button,input,a,.v9-auth-rail'))return;
    const r=(frame||screen).getBoundingClientRect();
    waves.push({
      x:(ev.clientX-r.left)/Math.max(1,r.width),
      y:(ev.clientY-r.top)/Math.max(1,r.height),
      radius:0.02,
      amp:1,
    });
    if(waves.length>4)waves.shift();
  }
  function renderFrame(now,once=false){
    if(!once&&(!screen.isConnected||screen.hidden)){authStageState.rafId=null;return;}
    if(!startTs)startTs=now;
    const t=now-startTs;
    ptr.cx+=(ptr.tx-ptr.cx)*0.085;
    ptr.cy+=(ptr.ty-ptr.cy)*0.085;
    for(let i=waves.length-1;i>=0;i--){
      waves[i].radius+=0.0085;
      waves[i].amp*=0.968;
      if(waves[i].amp<0.02||waves[i].radius>1.3)waves.splice(i,1);
    }
    if(ctx&&!document.hidden){
      if(!w)resize();
      ctx.setTransform(dpr,0,0,dpr,0,0);
      const vw=w/dpr,vh=h/dpr;
      const bg=ctx.createLinearGradient(0,0,vw,vh);
      bg.addColorStop(0,'#EFECE5');
      bg.addColorStop(0.45,'#F6F4EE');
      bg.addColorStop(1,'#EBE7DE');
      ctx.fillStyle=bg;
      ctx.fillRect(0,0,vw,vh);
      const ribbons=50;
      const maxX=vw+60;
      const stepX=vw<720?18:14;
      for(let i=0;i<ribbons;i++){
        const ratio=i/(ribbons-1);
        const yBase=vh*(-0.14+ratio*1.28);
        ctx.beginPath();
        for(let x=-40;x<=maxX;x+=stepX){
          const nx=x/vw;
          const dist=Math.hypot(nx-ptr.cx,(yBase/vh)-ptr.cy);
          let ripple=Math.exp(-dist*4.1)*(ptr.inside?38:20)*Math.sin(dist*15-t*0.0020);
          for(const wv of waves){
            const wd=Math.hypot(nx-wv.x,(yBase/vh)-wv.y);
            const ring=Math.exp(-Math.pow((wd-wv.radius)/0.075,2));
            ripple+=ring*wv.amp*34*Math.sin((wd-wv.radius)*42);
          }
          const fold1=Math.sin(nx*3.8+ratio*3.6+t*0.00042)*66;
          const fold2=Math.cos(nx*7.2-ratio*5.1+t*0.00030)*24;
          const fold3=Math.sin(nx*2.0+ratio*6.8)*34;
          const y=yBase+fold1+fold2+fold3+ripple;
          if(x===-40)ctx.moveTo(x,y);else ctx.lineTo(x,y);
        }
        const highlight=Math.pow(0.5+0.5*Math.sin(ratio*Math.PI*5.2+0.6),2.3);
        const shadow=Math.pow(0.5+0.5*Math.cos(ratio*Math.PI*3.4-0.8),2.8);
        const grad=ctx.createLinearGradient(0,yBase-80,vw,yBase+90);
        grad.addColorStop(0,`rgba(26,25,29,${(0.04+shadow*0.16).toFixed(3)})`);
        grad.addColorStop(0.38,`rgba(176,166,150,${(0.07+highlight*0.14).toFixed(3)})`);
        grad.addColorStop(0.68,`rgba(255,254,250,${(0.18+highlight*0.40).toFixed(3)})`);
        grad.addColorStop(1,`rgba(36,34,38,${(0.045+shadow*0.13).toFixed(3)})`);
        ctx.strokeStyle=grad;
        ctx.lineWidth=22+highlight*20;
        ctx.lineCap='round';
        ctx.stroke();
        if(i%3===0){
          ctx.strokeStyle=`rgba(17,17,19,${(0.025+shadow*0.062).toFixed(3)})`;
          ctx.lineWidth=0.8;
          ctx.stroke();
        }
      }
    }
    if(!once&&!reduced())authStageState.rafId=requestAnimationFrame(renderFrame);
    else authStageState.rafId=null;
  }
  screen.addEventListener('pointermove',onPointerMove,{passive:true});
  screen.addEventListener('pointerleave',onPointerLeave,{passive:true});
  screen.addEventListener('pointerdown',onPointerDown,{passive:true});
  window.addEventListener('resize',resize);
  return {
    start(){
      resize();
      startTs=0;
      if(reduced()){renderFrame(1600,true);return;}
      if(!authStageState.rafId)authStageState.rafId=requestAnimationFrame(renderFrame);
    },
    stop(){
      if(authStageState.rafId){cancelAnimationFrame(authStageState.rafId);authStageState.rafId=null;}
      if(heroEn)heroEn.style.transform='translate3d(0,0,0)';
    },
  };
}
function setAuthMode(mode){
  authMode=mode==='register'?'register':'login';
  const screen=$('v9-auth-screen');if(!screen)return;
  screen.querySelectorAll('[data-action="auth-mode"]').forEach(b=>b.classList.toggle('active',b.dataset.mode===authMode));
  const isReg=authMode==='register';
  const h=$('v9-auth-heading'),sub=$('v9-auth-subtitle'),btn=$('v9-auth-submit'),pw=$('v9-auth-password'),cWrap=$('v9-auth-confirm-wrap'),cInput=$('v9-auth-confirm'),err=$('v9-auth-error');
  if(h)h.textContent=isReg?'创建专属数字衣橱账号':'欢迎回到数字衣橱';
  if(sub)sub.textContent=bootInfo?.hosted?'平台体验版 · 账号资料保存在服务器。AI 与试衣需有效积分，注册不自动发放。':bootInfo?.public_profile
    ?'衣橱和伙伴资料按账号保存在服务器。试衣和 AI 对话需自备密钥，分别由 Vidu 和 DeepSeek 计费。'
    :isReg?'注册后即可使用独立衣橱、伙伴记忆和加密密钥库。':'登录后即可打开你的个人衣橱、实时试衣间与 AI 穿搭顾问。';
  if(btn)btn.textContent=isReg?'创建并进入衣橱':'进入我的衣橱';
  if(pw)pw.autocomplete=isReg?'new-password':'current-password';
  if(cWrap)cWrap.hidden=!isReg;
  if(cInput){cInput.required=isReg;if(!isReg)cInput.value='';}
  if(err){err.hidden=true;err.textContent='';}
}
function showAuthPortal(defaultMode='login'){
  document.body.classList.add('v9-auth-gated');
  let screen=$('v9-auth-screen');
  if(!screen){
    screen=document.createElement('section');
    screen.id='v9-auth-screen';
    screen.className='v9-auth-screen';
    screen.setAttribute('aria-label','账号登录与注册');
    screen.innerHTML=`
      <div class="v9-magazine-frame">
        <canvas id="v9-auth-canvas" class="v9-auth-canvas" aria-hidden="true"></canvas>
        <div class="v9-silk-vignette" aria-hidden="true"></div>
        <div class="v9-editorial-left">
          <header class="v9-editorial-top">
            <div class="v9-corner-brand">
              <span class="v9-corner-mark">${BRAND_LOGO_SVG}</span>
              <span>FITVISION · DIGITAL WARDROBE</span>
            </div>
            <span class="v9-editorial-issue">PERSONAL FITTING · 私人数字衣橱</span>
          </header>
          <div class="v9-hero-block">
            <div class="v9-issue-kicker">PRIVATE DIGITAL WARDROBE</div>
            <div class="v9-hero-en" aria-hidden="true">Wardrobe<br>in Motion.</div>
            <h1 class="v9-hero-zh"><strong>私人数字衣橱</strong>，让搭配即刻上身</h1>
            <p class="v9-hero-copy">${bootInfo?.hosted?'管理你的衣橱和套装。在设置中查看会员积分，使用平台提供的 Vidu 实时试衣和 DeepSeek 穿搭建议。':bootInfo?.public_profile?'先把常穿的单品放进衣橱，搭成一套。配置密钥后，可以开启实时试衣，或请穿搭伙伴给点建议。':'管理你的衣橱和套装，用视频试衣和 AI 顾问探索搭配。衣橱按账号保存在本机，服务密钥单独加密。'}</p>
          </div>
          <footer class="v9-silk-caption">
            <div class="v9-silk-caps">
              <span><b>01</b>实时视频试穿</span>
              <span><b>02</b>私人数字衣橱</span>
              <span><b>03</b>AI 穿搭顾问</span>
            </div>
            <span class="v9-vault-tag">${bootInfo?.public_profile?'按账号保存':'127.0.0.1 本机私有'}</span>
          </footer>
        </div>
        <aside class="v9-auth-rail">
          <div class="v9-rail-top">
            <span>ACCOUNT ACCESS</span>
            <span class="v9-rail-live"><i class="v9-live-dot" aria-hidden="true"></i>${bootInfo?.public_profile?'账号与密钥保护':'本机加密就绪'}</span>
          </div>
          <div class="v9-auth-card">
            <div class="v9-auth-tabs" role="tablist" aria-label="登录或注册">
              <button type="button" class="v9-auth-tab" data-action="auth-mode" data-mode="login">账号登录</button>
              <button type="button" class="v9-auth-tab" data-action="auth-mode" data-mode="register">注册新账号</button>
            </div>
            <h2 id="v9-auth-heading">欢迎回到数字衣橱</h2>
            <p id="v9-auth-subtitle" class="v9-auth-sub"></p>
            <form id="v9-auth-form" class="v9-auth-form">
              <div class="v9-auth-field">
                <label for="v9-auth-username">用户名</label>
                <input id="v9-auth-username" class="form-control" name="username" minlength="2" maxlength="32" autocomplete="username" placeholder="输入 2–32 位用户名" required>
              </div>
              <div class="v9-auth-field">
                <label for="v9-auth-password">密码</label>
                <div class="v9-secret-field">
                  <input id="v9-auth-password" class="form-control" name="password" type="password" minlength="8" maxlength="128" autocomplete="current-password" placeholder="输入至少 8 位密码" required>
                  <button id="v9-auth-pw-eye" class="v9-secret-toggle" type="button" aria-label="显示或隐藏密码" aria-pressed="false">${EYE_SVG}</button>
                </div>
              </div>
              <div id="v9-auth-confirm-wrap" class="v9-auth-field" hidden>
                <label for="v9-auth-confirm">确认密码</label>
                <input id="v9-auth-confirm" class="form-control" name="confirm_password" type="password" minlength="8" maxlength="128" autocomplete="new-password" placeholder="再次输入密码以确认">
              </div>
              <div id="v9-auth-error" class="v9-auth-error" role="alert" hidden></div>
              <button id="v9-auth-submit" class="btn dark v9-auth-submit" type="submit">进入我的衣橱</button>
            </form>
          </div>
          <div class="v9-rail-foot">
            <span>${bootInfo?.public_profile?'衣橱无需配置密钥':'仅限本机同源访问'}</span>
            <span>${bootInfo?.hosted?'无需个人密钥':bootInfo?.public_profile?'服务密钥按账号加密':'服务密钥在本机加密保存'}</span>
          </div>
        </aside>
      </div>`;
    document.body.append(screen);
    $('v9-auth-pw-eye')?.addEventListener('click',()=>{
      const btn=$('v9-auth-pw-eye'),pw=$('v9-auth-password'),cf=$('v9-auth-confirm');
      const show=btn.getAttribute('aria-pressed')==='false';
      if(pw)pw.type=show?'text':'password';
      if(cf)cf.type=show?'text':'password';
      btn.setAttribute('aria-pressed',String(show));
    });
    authStageState.ctrl=createSilkStageController(screen);
  }
  screen.hidden=false;
  setAuthMode(defaultMode);
  authStageState.ctrl?.start();
  setTimeout(()=>$('v9-auth-username')?.focus({preventScroll:true}),20);
}
function hideAuthPortal(){
  authStageState.ctrl?.stop();
  document.body.classList.remove('v9-auth-gated');
  const screen=$('v9-auth-screen');
  if(screen)screen.hidden=true;
  if($('v9-auth-password'))$('v9-auth-password').value='';
  if($('v9-auth-confirm'))$('v9-auth-confirm').value='';
  if($('v9-auth-error')){$('v9-auth-error').hidden=true;$('v9-auth-error').textContent='';}
}
function clearWorkspaceMemory(){
  looks?.dispose();looks=null;facingMode='user';
  // Local account changes reuse the document, including the editor parked off screen.
  if(threads.length)window.v5SetCompanionScreen('chat');
  v5MemoryParking.append(v5Memory,v5Diary);
  $('v5-profile-section').replaceChildren();
  $('v5-role-form').reset();
  for(const id of ['ai-input','lite-input','diary-title','diary-text'])$(id).value='';
  for(const id of ['v9-chat-outfit','v9-lite-screen'])$(id).checked=false;
  document.querySelector('#studio-ai-panel .chat-lite')?.replaceChildren();
  setDiaryFilter('');
  activeDiaryId=null;diaryDraft=false;
  editingRoleId=v5EditBack=v5ProfileRole=archiveRole=null;
  v5ProfileTab='overview';A.dirty=false;A.index=-1;
  for(const cache of [diaries,memories,A.files]){
    for(const id of Object.keys(cache))delete cache[id];
  }
  gid.clear();cid.clear();nextGid=1;nextCid=1;
  items=[];outfits=[];tagRecords=[];roleRecords=[];draft={slots:{},revision:1};files={};config=null;
  accountActivity=[];
  pendingTrialRecovery=false;
  lastAutomaticRecoveryId=null;
  if($('v9-chat-external'))delete $('v9-chat-external').dataset.ready;
  viduDraft=null;viduRevealed=null;llmRevealed=null;
  garments.splice(0,garments.length);favoriteIDs.clear();savedLooks.splice(0,savedLooks.length);
  selectedOutfitSlots={};selected=null;W.tags=[];
  threads.splice(0,threads.length);characters.splice(0,characters.length);
  activeCharacterId=null;currentThread=null;settingsSection='safety';
  for(const id of ['wardrobe-grid','thread-list','ai-messages','settings-content','v9-outfit-strip',
    'diary-list','diary-state','diary-role','role-cards','v5-profile-name','v5-profile-desc','v5-profile-avatar']){
    const el=$(id);if(el)el.innerHTML='';
  }
}
async function refreshAccountActivity(){
  accountActivity=[];
  if(!account?.username)return;
  try{accountActivity=await request('/account/activity');}
  catch{accountActivity=null;}
}
const canMaskApiKey=CSS.supports('-webkit-text-security','disc');
function bindRevealToggle(input,toggle,{saved,revealPath,getRevealed,setRevealed,useTextMask}){
  toggle.addEventListener('click',async()=>{
    const visible=toggle.getAttribute('aria-pressed')==='false';
    if(visible&&saved&&!input.value){
      toggle.disabled=true;
      try{
        const {key}=await request(revealPath,{method:'POST'});
        if(!input.isConnected||input.value)return;
        input.value=key;
        setRevealed(key);
      }catch(error){
        if(input.isConnected)notice(error.message);
        return;
      }finally{toggle.disabled=false;}
    }else if(!visible&&getRevealed()!==null){
      input.value='';
      setRevealed(null);
    }
    if(useTextMask){
      input.classList.toggle('v9-secret-masked',!visible);
      if(!canMaskApiKey)input.type=visible?'text':'password';
    }else{
      input.type=visible?'text':'password';
    }
    toggle.setAttribute('aria-pressed',String(visible));
    toggle.title=visible?'隐藏密钥':'显示密钥';
  });
}
function mountViduKeyField(hostEl,placeholder,locked,saved){
  const input=document.createElement('input');
  input.id='live-vidu-key';
  input.className='form-control v9-secret-masked';
  input.type=canMaskApiKey?'text':'password';
  input.disabled=locked;
  input.placeholder=placeholder;
  input.setAttribute('aria-label','Vidu API Key');
  input.setAttribute('aria-describedby','v9-vidu-save-state');
  input.autocomplete='off';
  input.spellcheck=false;
  input.autocapitalize='none';
  let editType='';
  input.addEventListener('beforeinput',event=>{
    editType=event.isTrusted&&event.inputType!=='insertReplacementText'?event.inputType:'';
  });
  input.addEventListener('input',event=>{
    if(event.isTrusted&&editType&&event.inputType===editType){
      viduDraft=input.value;
      viduRevealed=null;
    }
    editType='';
  });
  hostEl.replaceChildren(input);
  if(config?.public_profile)return;
  hostEl.insertAdjacentHTML('beforeend',`<button id="v9-vidu-visibility" class="v9-secret-toggle" type="button" aria-label="显示 Vidu API Key" aria-controls="live-vidu-key" aria-pressed="false" title="显示密钥" ${locked?'disabled':''}>${EYE_SVG}</button>`);
  const toggle=$('v9-vidu-visibility');
  toggle.addEventListener('click',async()=>{
    const visible=toggle.getAttribute('aria-pressed')==='false';
    if(visible&&saved&&!input.value){
      const startDraft=viduDraft;
      toggle.disabled=true;
      try{
        const {key}=await request('/settings/vidu-key/reveal',{method:'POST'});
        if(!input.isConnected||input.value||viduDraft!==startDraft)return;
        input.value=key;
        viduRevealed=key;
      }catch(error){
        if(input.isConnected)notice(error.message);
        return;
      }finally{toggle.disabled=false;}
    }else if(!visible&&viduRevealed!==null){
      input.value='';
      viduRevealed=null;
    }
    input.classList.toggle('v9-secret-masked',!visible);
    if(!canMaskApiKey)input.type=visible?'text':'password';
    toggle.setAttribute('aria-pressed',String(visible));
    toggle.title=visible?'隐藏密钥':'显示密钥';
  });
}
function assertServiceEditable(key){
  if(key==='VIDU_API_KEY'&&(cloudActive()||pendingTrialRecovery||autoRecoveryMessage||trialState().status==='uncertain')){
    throw new Error('请先停止试衣并核实云端状态，再修改 Vidu 配置');
  }
  if(key==='LLM_API_KEY'&&chatBusy)throw new Error('请等当前 AI 回复结束或先停止回复，再修改模型配置');
}
function removeServiceKey(){
  const vidu=settingsSection==='provider';
  const key=vidu?'VIDU_API_KEY':'LLM_API_KEY';
  if(!config?.public_profile||!config.saved_keys?.[key]||(!vidu&&settingsSection!=='llm'))return;
  assertServiceEditable(key);
  const service=vidu?'Vidu':'DeepSeek';
  const revision=config.revision;
  const effect=vidu?'重新配置前，仍可使用相机预览和衣橱。':'重新配置前，穿搭伙伴将使用模板回复。';
  modal(`移除 ${service} 密钥？`,`<p>仅移除当前 FitVision 账号保存的 ${service} 密钥。如需在 ${service} 平台撤销，请前往该平台操作。</p><p>${effect}</p>`,[
    {text:'取消'},
    {text:'确认移除',variant:'danger',fn:async()=>{
      assertServiceEditable(key);
      config=await request('/settings',{method:'PUT',data:{clear_keys:[key],expected_revision:revision}});
      window.renderSettings();annotate();
      notice(`${service} 密钥已移除`);
      await refreshAccountActivity();
    }},
  ]);
}
const LLM_PRESETS=[
  {id:'deepseek_flash',label:'DeepSeek V4.1 Flash（deepseek-flash · 看图与思考）',base:'https://api.deepseek.com/v1',model:'deepseek-flash'},
  {id:'dashscope_vl',label:'阿里云百炼 · 通义千问视觉（qwen-vl-max · 可看衣图，推荐）',base:'https://dashscope.aliyuncs.com/compatible-mode/v1',model:'qwen-vl-max'},
  {id:'dashscope_vl_plus',label:'阿里云百炼 · 通义千问视觉轻量（qwen-vl-plus · 可看衣图）',base:'https://dashscope.aliyuncs.com/compatible-mode/v1',model:'qwen-vl-plus'},
  {id:'deepseek_pro',label:'DeepSeek V4 Pro（deepseek-v4-pro · 文字与思考）',base:'https://api.deepseek.com/v1',model:'deepseek-v4-pro'},
  {id:'dashscope',label:'阿里云百炼 · 通义千问（纯文字 · qwen-plus）',base:'https://dashscope.aliyuncs.com/compatible-mode/v1',model:'qwen-plus'},
  {id:'moonshot',label:'月之暗面 · Kimi（纯文字）',base:'https://api.moonshot.cn/v1',model:'moonshot-v1-8k'},
  {id:'openai',label:'OpenAI（gpt-4o-mini · 可看衣图）',base:'https://api.openai.com/v1',model:'gpt-4o-mini'},
  {id:'custom',label:'自定义 OpenAI 兼容接口',base:'',model:''},
];
async function membershipInfo(target){
  target.innerHTML='<p>正在读取会员积分…</p>';
  try{
    const result=await request('/membership');
    if(!target.isConnected)return;
    const when=ts=>e(new Date(ts*1000).toLocaleString());
    const names={grant:'发放积分',model:'AI 请求',vidu:'试衣请求'};
    target.innerHTML=`<div class="v9-settings-head"><h2>平台额度 · ${result.points} 积分</h2>
      <p>${result.active?'会员有效至 '+when(result.until):result.until?'会员已到期':'尚未开通会员'} · 账号编号 ${e(account.user_id)}</p>
      <p class="small muted">平台提供 DeepSeek 与 Vidu 服务。每次模型请求 1 积分，试衣按选定时长每 30 秒 1 积分，不足 30 秒按 30 秒计算。请求发出时扣除，失败或提前结束不自动退回。积分到期失效，体验版不收款。</p>
      <details><summary>最近变动</summary>${result.recent.map(r=>`<p>${when(r.at)} · ${names[r.kind]}　${r.points>0?'+':''}${r.points}</p>`).join('')||'<p>暂无记录</p>'}</details></div>`;
  }catch(err){target.textContent=err.message;}
}
window.renderSettings=()=>{
  viduDraft=null;viduRevealed=null;llmRevealed=null;
  if(!['safety','provider','llm'].includes(settingsSection))settingsSection='safety';
  document.querySelectorAll('#settings-menu button').forEach(b=>b.classList.toggle('active',b.dataset.section===settingsSection));
  const content=$('settings-content');if(!content)return;
  const locked=account!==null&&!account.username;
  const configured=config?.configured||{};
  const publicMode=Boolean(config?.public_profile);
  if(bootInfo?.hosted&&settingsSection!=='safety'){
    content.replaceChildren(document.createElement('section'));
    void membershipInfo(content.firstChild);
    return;
  }
  const removeButton=publicMode&&!locked?'<button type="button" class="btn danger" data-action="remove-service-key">移除密钥</button>':'';
  const badge=(ok,okText='已配置',noText='未配置')=>`<span class="v9-cfg-pill${ok?' ok':''}">${ok?okText:noText}</span>`;
  const lockBanner=locked?`<div class="v9-lock-banner" role="alert"><div class="v9-lock-copy">${ico('lock')}<span>本机密钥库已锁定 · 请先在「账号与偏好」登录后再查看或保存服务密钥。</span></div><button type="button" class="btn tiny dark" data-action="goto-settings-section" data-section="safety">前往登录 →</button></div>`:'';
  if(settingsSection==='provider'){
    const saved=Boolean(config?.vidu_key_saved);
    const viduHost=config?.vidu_host||'api.vidu.cn';
    content.innerHTML=`
      <div class="v9-settings-head">
        <h2>实时试穿服务</h2>
        <p class="small muted">实时试衣使用 Vidu S2，由 Vidu 在你的账号下计费。${config?.external_calls_enabled?'保存密钥后可在试衣工作台开始试衣。':publicMode?'当前站点尚未开启实时试衣，可先保存密钥。':'本机尚未开启外部调用，可先保存密钥。'}</p>
      </div>
      ${lockBanner}
      <div class="v9-provider-group-title">实时视频换装（流式）</div>
      <div class="setting-row">
        <div>
          <div class="field-label">生数科技 Vidu S2 API Key ${badge(configured.VIDU_API_KEY)}</div>
          <div id="v9-vidu-save-state" class="field-help" role="status">${saved?(publicMode?'已按账号加密保存，可粘贴新密钥替换。':'已保存到本机（加密存储）。点小眼睛查看，粘贴新密钥可替换。'):configured.VIDU_API_KEY?'已有本机环境配置，保存新密钥后可在此查看。':'国内低延迟实时视频换装（vda_ 开头），密钥仅留存服务端。'}</div>
        </div>
        <div id="v9-vidu-key-host" class="field-input v9-secret-field"></div>
      </div>
      <div class="setting-row">
        <div>
          <div class="field-label">Vidu 服务区域</div>
          <div class="field-help">中国大陆账号选中国站（默认直连，不走系统代理）。</div>
        </div>
        <select id="live-vidu-host" class="form-control field-input" aria-label="Vidu 服务区域" ${locked?'disabled':''}>
          <option value="api.vidu.cn" ${viduHost==='api.vidu.cn'?'selected':''}>中国站 · api.vidu.cn（推荐）</option>
          <option value="api.vidu.com" ${viduHost==='api.vidu.com'?'selected':''}>全球站 · api.vidu.com</option>
        </select>
      </div>
      ${publicMode?'':`<details class="v9-reserved-box">
        <summary>其他实时视频引擎（预留扩展接口 · 未实测）</summary>
        <p class="small muted">实时视频试穿架构采用统一适配器模式，后端保留 Decart 等扩展协议接口以便后续按需接入；当前入口使用 Vidu S2。</p>
      </details>`}
      <div class="v9-settings-footer">
        ${saved?removeButton:''}
        <button type="button" class="btn" data-action="trial-recovery">查看会话恢复记录</button>
        <button type="button" class="btn" data-action="diagnose">试衣连接诊断</button>
        <button type="button" class="btn dark" data-action="save-demo-settings" ${locked?'disabled':''}>保存设置</button>
      </div>`;
    mountViduKeyField($('v9-vidu-key-host'),locked?'请先登录本机账号':saved?'••••••••':'粘贴 vda_... API Key',locked,saved);
  }else if(settingsSection==='llm'){
    const llmBase=config?.llm_base||'https://api.deepseek.com/v1';
    const llmModel=config?.llm_model||'deepseek-chat';
    const llmSaved=Boolean(config?.llm_key_saved);
    const presets=publicMode?LLM_PRESETS.filter(p=>['deepseek_flash','deepseek_pro'].includes(p.id)):LLM_PRESETS;
    const normalizedBase=llmBase.replace(/\/+$/,'');
    const matchedPreset=presets.find(p=>p.model===llmModel&&(
      p.base===normalizedBase||p.base==='https://api.deepseek.com/v1'&&normalizedBase==='https://api.deepseek.com'
    ))?.id||'custom';
    content.innerHTML=`
      <div class="v9-settings-head">
        <h2>AI 穿搭顾问</h2>
        <p class="small muted">${publicMode?'配置你的 DeepSeek API Key。Flash 支持衣图和当前试衣截图，费用由 DeepSeek 向你的账号结算。':'配置穿搭顾问、角色对话与记忆整理使用的大模型。DeepSeek Flash 等视觉模型可参考衣橱服装实拍图并点评。'}</p>
      </div>
      ${lockBanner}
      <div class="setting-row">
        <div>
          <div class="field-label">当前状态 ${badge(configured.LLM_API_KEY)}</div>
          <div class="field-help">${configured.LLM_API_KEY?(config?.external_calls_enabled?'已保存密钥，可前往「AI 伙伴」发消息。':publicMode?'已保存密钥，当前站点尚未启用外部模型。':'密钥已保存，启动时开启本机外部调用后即可使用。'):'未配置 API Key 时，对话使用模板回复。'}</div>
        </div>
      </div>
      <div class="setting-row">
        <div>
          <div class="field-label">服务商快捷预设</div>
          <div class="field-help">${publicMode?'Flash 可看图，V4 Pro 用于文字对话。':'选择预设可填入服务地址与模型。'}</div>
        </div>
        <select id="live-llm-preset" class="form-control field-input" aria-label="AI 服务商预设" ${locked?'disabled':''}>
          ${presets.map(p=>`<option value="${p.id}" ${p.id===matchedPreset?'selected':''}>${e(p.label)}</option>`).join('')}
        </select>
      </div>
      <div class="setting-row">
        <div>
          <div class="field-label">API Key</div>
          <div class="field-help">${llmSaved?(publicMode?'已按账号加密保存，留空保留原密钥。':'已加密保存在本机，点右侧小眼睛可查看；留空保留原密钥。'):configured.LLM_API_KEY?'已检测到环境密钥，粘贴新密钥可覆盖保存。':'填入对应大模型平台的 API Key。'}</div>
        </div>
        <div class="field-input v9-secret-field">
          <input id="live-llm-key" class="form-control" type="password" aria-label="AI 模型 API Key" autocomplete="off" spellcheck="false" placeholder="${locked?'请先登录本机账号':configured.LLM_API_KEY?'••••••••':'粘贴大模型 API Key'}" ${locked?'disabled':''}>
          ${publicMode?'':`<button id="v9-llm-visibility" class="v9-secret-toggle" type="button" aria-label="显示 AI 模型 API Key" aria-controls="live-llm-key" aria-pressed="false" title="显示密钥" ${locked?'disabled':''}>${EYE_SVG}</button>`}
        </div>
      </div>
      <div class="setting-row">
        <div>
          <div class="field-label">模型名称</div>
          <div class="field-help">${publicMode?'由所选模型决定。':'例如 deepseek-flash、qwen-plus、gpt-4o-mini。'}</div>
        </div>
        <input id="live-model" class="form-control field-input" type="text" aria-label="模型名称" value="${e(llmModel)}" placeholder="例如 deepseek-flash" ${locked?'disabled':publicMode?'readonly':''}>
      </div>
      <div class="setting-row">
        <div>
          <div class="field-label">API Base URL</div>
          <div class="field-help">OpenAI 兼容网关地址，以 <code>/v1</code> 结尾。</div>
        </div>
        <input id="live-llm-base" class="form-control field-input" type="text" aria-label="API Base URL" value="${e(llmBase)}" placeholder="https://api.deepseek.com/v1" ${locked?'disabled':publicMode?'readonly':''}>
      </div>
      <div class="v9-settings-footer">
        ${llmSaved&&removeButton?removeButton:'<span></span>'}
        <button type="button" class="btn dark" data-action="save-demo-settings" ${locked?'disabled':''}>保存设置</button>
      </div>`;
    $('live-llm-preset').addEventListener('change',ev=>{
      const preset=presets.find(p=>p.id===ev.target.value);
      if(preset&&preset.base){
        $('live-llm-base').value=preset.base;
        $('live-model').value=preset.model;
      }
    });
    if(!publicMode)bindRevealToggle($('live-llm-key'),$('v9-llm-visibility'),{
      saved:llmSaved,revealPath:'/settings/llm-key/reveal',
      getRevealed:()=>llmRevealed,setRevealed:v=>{llmRevealed=v;},useTextMask:false,
    });
  }else{
    const prefDur=Number.isInteger(config?.default_trial_duration)?config.default_trial_duration:(Number.isInteger(chosenDuration)?chosenDuration:60);
    const prefMir=config?.default_mirrored!==false;
    const durationOpts=trialDurationOptions();
    content.innerHTML=`
      <div class="v9-settings-head">
        <h2>账号与偏好</h2>
        <p class="small muted">管理账号、试衣时长、镜像偏好和会话记录。</p>
      </div>
      <div class="v9-provider-group-title">试衣间默认偏好</div>
      <div class="setting-row">
        <div>
          <div class="field-label">默认单次实时试衣时长</div>
          <div class="field-help">${publicMode?'每场试衣到时自动停止，也可以提前结束。开始前可调整本次时长。':'开始前可调整本次时长。选择「手动结束」时，需自行点击停止。'}</div>
        </div>
        <select id="live-pref-duration" class="form-control field-input" aria-label="默认试衣时长" ${locked?'disabled':''}>
          ${durationOpts.map(([n,lbl])=>`<option value="${n}" ${n===prefDur?'selected':''}>${lbl}</option>`).join('')}
        </select>
      </div>
      <div class="setting-row">
        <div>
          <div class="field-label">试衣镜默认左右镜像</div>
          <div class="field-help">开启后本机预览与 Vidu 实时试穿画面均与照镜子方向一致。</div>
        </div>
        <select id="live-pref-mirror" class="form-control field-input" aria-label="默认左右镜像" ${locked?'disabled':''}>
          <option value="1" ${prefMir?'selected':''}>开启（推荐 · 与照镜子一致）</option>
          <option value="0" ${!prefMir?'selected':''}>关闭（原始镜头方向）</option>
        </select>
      </div>
      <div class="v9-provider-group-title">隐私与安全</div>
      <div class="setting-row">
        <div>
          <div class="field-label">外部云端调用状态 ${badge(Boolean(config?.external_calls_enabled),'已开启','已关闭')}</div>
          <div class="field-help">${publicMode?'衣橱、对话和伙伴资料保存在服务器，密钥按账号加密。确认试衣后，摄像头视频和服装参考图会传至 Vidu。启用 AI 模型后，DeepSeek 会收到对话和相关伙伴资料。勾选附图或确认点评时才会发送对应图片。':'衣橱照片、角色设定与日记保存在本机账号空间。已保存的密钥受 Windows 凭据保护，可在设置中主动查看或替换。'}</div>
        </div>
        <button type="button" class="btn" data-action="trial-recovery">查看会话恢复</button>
      </div>
      <div class="v9-settings-footer">
        <span></span>
        <button type="button" class="btn dark" data-action="save-demo-settings" ${locked?'disabled':''}>保存偏好</button>
      </div>`;
    if(bootInfo?.hosted){
      const section=document.createElement('section');
      content.prepend(section);
      void membershipInfo(section);
    }
    if(account)renderLocalAccount(content);
  }
};
window.sendChat=()=>{void sendMessage(false).catch(error=>notice(error.message));};
window.newChat=()=>{void createThread().catch(error=>notice(error.message));};
window.switchActiveCharacter=id=>{void switchRole(id).catch(error=>notice(error.message));};
window.selectGarment=id=>{void run(()=>selectItem(id));};
window.selectOutfit=id=>{void run(()=>useOutfit(id));};
function mountWardrobeFilters(){
  const sort=$('wardrobe-sort');
  if(sort){
    sort.innerHTML=`
      <option value="category_name" selected>按类别 · 类内按名称</option>
      <option value="recent">最近添加</option>
      <option value="name_asc">名称 A–Z</option>
      <option value="name_desc">名称 Z–A</option>
      <option value="favorite">收藏优先</option>`;
  }
  const category=$('v9-wardrobe-category');
  category.add(new Option('全部类别','全部'));
  for(const [,label] of categoryPairs)category.add(new Option(label,label));
  category.value=wardrobeFilter;
  category.addEventListener('change',()=>{
    wardrobeFilter=category.value;
    renderWardrobe();
  });
  $('v9-wardrobe-search-form').addEventListener('submit',event=>{
    event.preventDefault();
    renderWardrobe();
  });
  renderWardrobe();
}
const narrowCompanion=matchMedia('(max-width: 820px)');
function closeNarrowConversations(){
  const toggle=$('v6-threads-toggle');
  if(narrowCompanion.matches&&toggle.getAttribute('aria-expanded')==='true'){
    toggle.click();
    toggle.focus();
  }
}
function mountCompanionNavigation(){
  const nav=document.querySelector('.companion-nav-v5'),chat=$('companion-chat');
  const sidebar=chat.querySelector('.ai-sidebar'),toggle=$('v6-threads-toggle');
  const workshop=nav.querySelector('[data-v5-companion="roles"]');
  const back=nav.querySelector('[data-v5-companion="chat"]');
  sidebar.id='v9-conversations';
  sidebar.setAttribute('aria-label','会话列表');
  sidebar.querySelector('.caps').remove();
  workshop.className='thread v9-workshop';
  delete workshop.dataset.v5Companion;
  workshop.dataset.action='companion-settings';
  setBtn(workshop,'users','伙伴设置');
  sidebar.append(workshop);
  back.id='v9-return-to-chat';
  back.className='btn';
  setBtn(back,'arrowLeft','返回对话');
  const actions=document.createElement('div');
  actions.id='v9-partner-actions';
  $('v5-companion-work').prepend(actions);
  nav.remove();
  const profile=$('v5-role-profile');
  const picture=document.createElement('button');
  picture.type='button';picture.className='v5-avatar';
  picture.title='更换头像';picture.setAttribute('aria-label','更换头像');
  $('v5-profile-avatar').replaceWith(picture);picture.id='v5-profile-avatar';
  picture.onclick=()=>{
    const id=activeCharacterId,profileFiles=files[id];
    chooseAvatar(id,portraitValue(id),{modal,notice,save:async value=>{
      if(files[id]!==profileFiles||activeCharacterId!==id)throw Error('伙伴资料已变化，请重新打开');
      if(!profileFiles.avatar)throw Error('头像服务已更新，请刷新页面后重试');
      profileFiles.avatar=await request(rolePath(id)+'/avatar',{method:'PUT',data:{
        value,expected_revision:profileFiles.avatar.revision
      }});
      if(files[id]!==profileFiles||activeCharacterId!==id)return;
      drawPortrait(id);
      renderRoles();
    }});
  };
  const manage=profile.querySelector('[data-v5-roles-back]');
  manage.className='btn';
  manage.textContent='管理伙伴';
  const create=document.querySelector('#companion-roles [data-action=role-new]');
  setBtn(create,'plus','添加伙伴');
  actions.append(back,manage,create);
  for(const [tab,label] of [['overview','人设'],['memory','记忆'],['diary','穿搭日记']]){
    profile.querySelector(`[data-v5-profile-tab="${tab}"]`).textContent=label;
  }
  const library=$('companion-roles');
  library.querySelector('.subview-heading h2').textContent='管理伙伴';
  library.querySelector('.subview-heading p').textContent='选择伙伴，或添加自己的穿搭伙伴。';

  const close=document.createElement('button');
  close.type='button';
  close.className='btn tiny v9-close-conversations';
  setBtn(close,'close','收起');
  close.setAttribute('aria-label','收起会话列表');
  sidebar.prepend(close);
  close.addEventListener('click',closeNarrowConversations);
  sidebar.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&narrowCompanion.matches)closeNarrowConversations();
  });
  sidebar.addEventListener('focusout',event=>{
    if(narrowCompanion.matches&&event.relatedTarget&&!sidebar.contains(event.relatedTarget)&&toggle.getAttribute('aria-expanded')==='true')toggle.click();
  });
  toggle.setAttribute('aria-controls',sidebar.id);
  const fitViewport=()=>{
    chat.classList.toggle('v6-threads-collapsed',narrowCompanion.matches);
    syncChatChrome();
  };
  toggle.addEventListener('click',()=>{
    syncChatChrome();
    setTimeout(()=>{
      syncChatChrome();
      if(narrowCompanion.matches&&toggle.getAttribute('aria-expanded')==='true')sidebar.querySelector('[data-action="new-chat"]')?.focus();
    },0);
  });
  $('v7-context-toggle')?.addEventListener('click',()=>{
    syncChatChrome();
    setTimeout(syncChatChrome,0);
  });
  narrowCompanion.addEventListener('change',fitViewport);
  fitViewport();
}
function guardNavigation(button){
  const d=button.dataset;
  const navigation=d.page||d.v5Companion||d.v5ProfileTab||d.v5RoleOpen||d.v9File||d.v8||'v5EditBack'in d||'v5RolesBack'in d||'v5UseRole'in d||['ask-companion-edit','role-new'].includes(d.action);
  if(navigation||'v5EditRole'in d){
    if(diaryPending){notice('日记操作还未完成，请稍后再切换');return true;}
    if(diaryChanged()){
      if(!confirmDiscardDiary())return true;
      window.clearDiary();
    }
  }
  if(navigation&&A.dirty&&!confirm('文件有未保存修改，确认离开并放弃？'))return true;
  const leavesForm=d.page||d.v5Companion||'v5EditBack'in d||'v5RolesBack'in d||'v5UseRole'in d||['close','tag-list','suit-list'].includes(d.v8);
  if(leavesForm&&window.v9FormDirty&&!confirm('表单有未保存修改，确认离开并放弃？'))return true;
  if(leavesForm)window.v9FormDirty=false;
  if(navigation)A.dirty=false;
  return false;
}
function resumeMirrorPlayback(){
  if(document.hidden||!$('view-studio')?.classList.contains('active'))return;
  for(const id of ['studio-camera','vton-video-split']){
    const video=$(id);
    if(video?.srcObject&&video.paused)void video.play().catch(()=>{});
  }
}
function afterNavigation(button){
  if(button.dataset.action==='panel-ai'&&$('studio-ai-panel').classList.contains('open'))renderStudioAiDrawer(true);
  setTimeout(()=>{
    annotate();
    if(button.dataset.v5Companion==='roles'){
      $('v9-return-to-chat').focus();
    }else if(button.dataset.v5Companion==='chat'){
      closeNarrowConversations();
      const toggle=$('v6-threads-toggle');
      (toggle.getAttribute('aria-expanded')==='true'
        ? document.querySelector('#v9-conversations [data-action="companion-settings"]')
        : toggle).focus();
    }
  },0);
}
function cloudActive(){
  const {preparing,status,localDisconnected}=trialState();
  return preparing||!localDisconnected&&!['idle','stopped'].includes(status);
}
function renderTrialElapsed(){
  const elapsed=`已等待 ${Math.floor((performance.now()-trialWaitStarted)/1000)} 秒`;
  for(const node of document.querySelectorAll('.v9-trial-elapsed'))node.textContent=elapsed;
}
function syncTrialProgress(message){
  for(const banner of document.querySelectorAll('.v9-trial-progress')){
    banner.hidden=!message;
    const stage=banner.querySelector('.v9-trial-phase');
    if(stage.textContent!==message)stage.textContent=message;
  }
  if(!message){
    clearInterval(trialWaitTimer);
    trialWaitTimer=null;
  }else if(trialWaitTimer===null){
    trialWaitStarted=performance.now();
    renderTrialElapsed();
    trialWaitTimer=setInterval(renderTrialElapsed,1000);
  }
}
function syncTrialControls(){
  const {status,localDisconnected,hasDecodedFrame,preparing,switching,connectionMessage}=trialState();
  const active=cloudActive();
  const recovery=!active&&(pendingTrialRecovery||status==='uncertain'&&localDisconnected);
  const label=status==='stopping'?'正在停止…':active?'停止试衣':'开始试衣';
  const icon=status==='stopping'?'stop':active?'stop':'sparkles';
  for(const [id,hint] of [['dock-tryon','v9-recovery-hint'],['full-tryon','v9-full-recovery-hint']]){
    const button=$(id);
    setBtn(button,icon,label);
    button.classList.toggle('stop',active);
    button.disabled=status==='stopping'||recovery||!!autoRecoveryMessage;
    $(hint).parentElement.hidden=!recovery||!!autoRecoveryMessage;
    if(autoRecoveryMessage)button.setAttribute('aria-describedby',id+'-progress');
    else if(recovery)button.setAttribute('aria-describedby',hint);
    else button.removeAttribute('aria-describedby');
  }
  let message='';
  if(autoRecoveryMessage)message=autoRecoveryMessage;
  else if(status==='stopping')message='正在停止试衣';
  else if(active&&status==='connecting')message=connectionMessage||'正在连接试衣服务';
  else if(active&&!hasDecodedFrame&&window.FitVisionVTON?.canStayInBackground)message='正在恢复试衣画面';
  else if(active&&!hasDecodedFrame&&['awaiting_frame','connected','switching','generating'].includes(status))message='已连接，正在等待试衣画面';
  else if(active&&(switching||status==='switching'||preparing&&hasDecodedFrame))message='正在应用服装';
  else if(active&&preparing)message='正在准备试衣';
  syncTrialProgress(message);
  const isLive=active&&hasDecodedFrame&&!['stopping','uncertain','error'].includes(status);
  const statusLabel=isLive?'实时试衣运行中 · 按秒计费':message||'云端试衣状态待核实';
  const globalStop=document.querySelector('.v9-header-trial');
  globalStop.hidden=!active&&!recovery&&!autoRecoveryMessage;
  $('immersive').classList.toggle('has-trial',!globalStop.hidden);
  globalStop.textContent=status==='stopping'?'正在停止':!active?'核实状态':'停止试衣';
  globalStop.title=statusLabel;
  globalStop.disabled=status==='stopping'||!!autoRecoveryMessage;
  if(camera||cameraHandedOver){
    $('camera-state').hidden=hasDecodedFrame;
    $('camera-state').textContent='本机相机预览';
  }
  if($('immersive').classList.contains('active'))syncFullVideo();
}
function setTrialRecoveryRecords(sessions){
  pendingTrialRecovery=sessions.some(session=>!isTrialResolved(session));
  syncTrialControls();
}
const recoveryRequestTimeout=()=>AbortSignal.timeout(12000);
async function refreshTrialRecovery(sessions){
  setTrialRecoveryRecords(sessions??(await request('/realtime/recovery',{signal:recoveryRequestTimeout()})).sessions);
}
function readTrialSession(id){
  return request('/realtime/sessions/'+encodeURIComponent(id),{signal:recoveryRequestTimeout()});
}
async function openV9TrialRecovery(){
  if(autoRecoveryMessage){notice(autoRecoveryMessage);return;}
  const {status,localDisconnected,sessionId}=trialState();
  if(status==='uncertain'&&localDisconnected&&sessionId){
    // A previous check can commit on the server even if its response never reaches this page.
    const result=await readTrialSession(sessionId).catch(()=>null);
    if(result&&isTrialResolved(result))await finishTrialRecovery(result);
  }
  return showTrialRecovery(setTrialRecoveryRecords);
}
function onTrialStateChange(){
  looks?.syncTrial?.();
  const {status,localDisconnected,sessionId}=trialState();
  if(status==='uncertain'&&localDisconnected&&sessionId&&sessionId!==lastAutomaticRecoveryId){
    lastAutomaticRecoveryId=sessionId;
    void automaticallyRecoverTrial(sessionId,chosenDuration);
  }
  syncTrialControls();
}
async function automaticallyRecoverTrial(id,duration){
  const setProgress=message=>{autoRecoveryMessage=message;syncTrialControls();};
  const checkAt=async seconds=>{
    const wait=seconds*1000-Date.now();
    if(wait>0){
      setProgress('本地已停止，正在核实云端结束状态');
      await new Promise(resolve=>setTimeout(resolve,wait+250));
    }
    setProgress('正在核实云端会话');
    return checkTrialRecovery(id).catch(()=>readTrialSession(id));
  };
  pendingTrialRecovery=true;
  setProgress('正在核实云端会话');
  try{
    const {sessions}=await request('/realtime/recovery',{signal:recoveryRequestTimeout()});
    const record=sessions.find(session=>session.id===id);
    let result=await (record?checkAt(record.next_check_at):readTrialSession(id));
    if(!isTrialResolved(result)&&record?.provider==='vidu_stream'){
      // Vidu room teardown can take 3-8 seconds after hangup; gently re-poll up to 4 more times.
      for(let attempt=0;attempt<4&&!isTrialResolved(result);attempt++){
        setProgress('Vidu 正在结束云端会话…');
        await new Promise(resolve=>setTimeout(resolve,2000));
        result=await checkTrialRecovery(id).catch(()=>readTrialSession(id));
      }
    }
    if(!isTrialResolved(result)&&result.recovery_reason==='provider_activity_unknown'&&result.next_check_at){
      const durationCheckAt=result.next_check_at+duration+50;
      if(durationCheckAt*1000>Date.now())result=await checkAt(durationCheckAt);
    }
    if(isTrialResolved(result)){
      await finishTrialRecovery(result);
      setTrialRecoveryRecords(sessions.filter(session=>session.id!==id));
    }
  }catch{/* Keep the record blocked and let the user retry with the separate button. */}
  finally{setProgress('');}
}
function guardTrialClear(){
  if(cloudActive())throw new Error('当前仍在试衣，请直接选择另一件，或先停止试衣再清空搭配');
}
async function saveSelection(path,options){
  const {sessionId}=trialState();
  const record=sessionId?startSwitchDiagnostics():undefined;
  let saved;
  try{saved=await request(path,options);}
  catch(error){
    if(error.code!=='REVISION_CONFLICT')throw error;
    await loadWardrobe();
    throw new Error('套装或搭配已变化，已重新读取，请核对后再选');
  }
  // The write returns the complete committed draft. The permit and the final
  // pre-send check both verify its revision independently.
  if(sessionId&&sessionId===trialState().sessionId&&saved.revision===draft.revision+1&&saved.slots&&
     slotIds(saved.slots).every(id=>items.some(item=>item.id===id))){
    updateLiveSelection(saved);
  }else await loadWardrobe();
  if(!Number.isInteger(saved.revision)||draft.revision!==saved.revision){
    throw new Error('搭配已变化，未发送换装图片，请重新选择');
  }
  record?.('saved');
  return {revision:saved.revision,record};
}
async function selectItem(id,{ensureSelected=false}={}){const item=itemByNumber(id);if(!item)throw new Error('服装已变化，请刷新重读');const slots=Object.fromEntries(categoryPairs.map(([k])=>[k,draft.slots?.[k]||null])),key=item.category;
  if(!categoryName[key])throw new Error('旧分类保留在衣橱中，当前不支持加入服装槽位');
  if(ensureSelected&&slots[key]===item.id){notice('已在当前试衣搭配中');return;}
  slots[key]=slots[key]===item.id?null:item.id;
  if(slots[key]){if(key==='dress'){slots.top=null;slots.bottom=null;}if(['top','bottom'].includes(key))slots.dress=null;}
  if(!slotIds(slots).length)guardTrialClear();
  const {sessionId}=trialState();
  const change=await saveSelection('/outfit-draft',{method:'PUT',data:{slots,expected_revision:draft.revision}});
  const isNowSelected=slots[key]===item.id;
  notice(isNowSelected?`已选：${item.name}`:`已取消：${item.name}`);
  if(sessionId&&sessionId===trialState().sessionId)await syncRunningTrialOutfit(change);
}
async function syncRunningTrialOutfit({revision,record},reportFailure=false){
  if(!slotIds(draft.slots).length||!['generating','awaiting_frame','connected'].includes(window.FitVisionVTON?.status))return;
  try{await applyToTrial(revision,{record,reportFailure});}
  catch(error){
    if(error.code==='DRAFT_CHANGED')await loadWardrobe();
    throw error;
  }
}
async function useOutfit(id,{returnToStudio=false}={}){
  const outfit=outfits.find(o=>o.id===id);
  if(!outfit)throw new Error('套装已变化，请刷新重读');
  if(!slotIds(outfit.slots).length)throw new Error('套装中没有可用服装，请先编辑套装');
  const live=cloudActive();
  const {sessionId}=trialState();
  const ready=()=>{
    const state=trialState();
    return sessionId&&state.sessionId===sessionId&&state.status==='generating'&&state.hasDecodedFrame;
  };
  const revision=draft.revision;
  const apply=async()=>{
    if(live&&!ready())throw new Error('本场试衣状态已变化，请重新选择套装');
    const change=await saveSelection('/outfits/'+encodeURIComponent(id)+'/apply',{
      method:'POST',data:{expected_draft_revision:revision,expected_outfit_revision:outfit.revision}
    });
    if(returnToStudio){W.close();window.navigate('studio');}
    if(!live){notice('已应用套装搭配');return;}
    if(!ready()){notice('搭配已保存，试衣状态已变化，未发送套装');return;}
    await syncRunningTrialOutfit(change);
  };
  if(!live)return apply();
  if(!ready())throw new Error('请等试衣画面恢复，或先停止试衣再更换套装');
  modal('换上这套搭配？',`<p>将「${e(outfit.name)}」的服装参考图发送给 Vidu，在当前试衣中换装。本场试衣继续按秒计费。</p>`,[
    {text:'取消'},{text:'发送并换装',variant:'dark',fn:apply}
  ]);
}
async function favorite(id){const item=itemByNumber(id);await request('/wardrobe/items/'+item.id,{method:'PATCH',data:{favorite:!item.favorite,expected_revision:item.revision}});await loadWardrobe();}
async function preview(){
  const ids=slotIds(draft.slots);if(!ids.length)throw new Error('请先选择服装');
  const ordinary=ids.length===2&&draft.slots.top&&draft.slots.bottom;
  const response=await request(ordinary?'/outfits/preview':'/outfits/preview-experimental',{method:'POST',data:ordinary?{}:{expected_draft_revision:draft.revision},raw:true});
  const url=URL.createObjectURL(await response.blob());objectUrls.add(url);
  modal('整套组合参考图',`<p>这张拼图仅供搭配参考，未发送给 AI。${ordinary?'上装和下装分区展示。':'实验组合，实际效果待验证。'}</p><img src="${e(url)}" style="max-width:100%;max-height:60vh;object-fit:contain" alt="组合参考图"><p><a class="btn" href="${e(url)}" download="fitvision-reference.png">保存参考图 PNG</a></p>`);
}
async function importItem(item=null){
  modal(item?'编辑服装':'添加服装',`<form id="live-item-form" class="v9-import-form">
    <div class="v9-import-row">
      <label class="v9-field"><span>服装名称</span><input id="live-item-name" class="form-control" required maxlength="120" placeholder="选图后自动按文件名预填，可修改" value="${e(item?.name||'')}"></label>
      <label class="v9-field"><span>服装分类${item?.shopping_candidate?' · 从心愿单确认购入后可更改':''}</span><select id="live-item-category" class="form-control" ${item?.shopping_candidate?'disabled':''}>${categoryPairs.map(([k,n])=>`<option value="${k}" ${k===item?.category?'selected':''}>${n}</option>`).join('')}</select></label>
    </div>
    ${item?'':`<div class="v9-field"><span>服装图片</span>
      <label id="v9-import-dropzone" class="v9-import-dropzone" for="live-item-file">
        <img id="v9-import-preview" class="v9-import-preview" alt="服装预览" hidden>
        <div id="v9-import-placeholder" class="v9-import-placeholder">
          <span class="v9-import-ico">${ico('upload','v9-ico-lg')}</span>
          <strong>点击选择或拖拽服装图片到此处</strong>
          <small>支持 JPG / PNG / WebP · 白底平铺或挂拍图试穿效果最佳</small>
        </div>
        <div id="v9-import-filename" class="v9-import-filename" hidden></div>
        <input id="live-item-file" class="v9-sr-file" type="file" accept="image/png,image/jpeg,image/webp" required aria-label="服装图片">
      </label>
    </div>`}
    ${config?.public_profile&&!item?'<p class="small muted">保存后，图片会上传到服务器上的个人衣橱。移除衣橱记录后，服务器仍会保留原图。</p>':''}
  </form>`,[{text:'取消'},{text:config?.public_profile?'保存到衣橱':'保存到本机',close:false,variant:'dark',fn:async()=>{
    const form=$('live-item-form');
    if(!item&&!$('live-item-file')?.files?.length){notice('请先选择一张服装图片');return;}
    if(!form.reportValidity())return;
    if(item)await request('/wardrobe/items/'+item.id,{method:'PATCH',data:{name:$('live-item-name').value,category:$('live-item-category').value,expected_revision:item.revision}});
    else{const data=new FormData();data.set('name',$('live-item-name').value);data.set('category',$('live-item-category').value);data.set('file',$('live-item-file').files[0]);await request('/wardrobe/items',{method:'POST',data});}
    await loadWardrobe();window.closeModal();notice('已保存到衣橱');
  }}]);
  const fileInput=$('live-item-file');
  const advanced=document.createElement('button');
  advanced.type='button';advanced.className='btn tiny';advanced.id='fv-intake-editor';
  advanced.textContent=item?'详细档案':'批量导入与智能整理';
  advanced.onclick=()=>{window.closeModal();looks?.open('intake',item);};
  if(looks)$('live-item-form').append(advanced);
  if(fileInput){
    const previewImg=$('v9-import-preview');
    const placeholder=$('v9-import-placeholder');
    const fileNameEl=$('v9-import-filename');
    const dropzone=$('v9-import-dropzone');
    const nameInput=$('live-item-name');
    const syncPreview=file=>{
      if(!file)return;
      if(!nameInput.value.trim()){
        const clean=file.name.replace(/\.[^.]+$/,'').replace(/[_-]+/g,' ').trim().slice(0,60);
        if(clean)nameInput.value=clean;
      }
      const url=URL.createObjectURL(file);objectUrls.add(url);
      previewImg.src=url;previewImg.hidden=false;
      placeholder.hidden=true;
      fileNameEl.textContent=`${file.name} · 点击可重新选择`;
      fileNameEl.hidden=false;
      dropzone.classList.add('has-file');
    };
    fileInput.addEventListener('change',()=>syncPreview(fileInput.files?.[0]));
    dropzone.addEventListener('dragover',ev=>{ev.preventDefault();dropzone.classList.add('dragover');});
    dropzone.addEventListener('dragleave',()=>dropzone.classList.remove('dragover'));
    dropzone.addEventListener('drop',ev=>{
      ev.preventDefault();dropzone.classList.remove('dragover');
      const f=ev.dataTransfer?.files?.[0];
      if(!f)return;
      const dt=new DataTransfer();dt.items.add(f);fileInput.files=dt.files;
      syncPreview(f);
    });
  }
  $('live-item-form').addEventListener('submit',event=>{event.preventDefault();$('modal-actions').lastElementChild.click();});
}
async function saveRole(){
  if(!$('v5-role-form').reportValidity())return;
  const submittedRoleId=editingRoleId;
  const sections=[['性格描述','role-personality'],['说话方式','role-speech'],['角色背景与故事','role-backstory']];
  const fields=['role-name','role-title',...sections.map(([,field])=>field)];
  const values=Object.fromEntries(fields.map(field=>[field,$(field).value]));
  const old=roleRecords.find(r=>r.id===submittedRoleId),name=values['role-name'].trim(),title=values['role-title'].trim();
  const record=await request(old?rolePath(old.id):'/characters',{method:old?'PATCH':'POST',data:{name,title,...(old?{expected_revision:old.revision}:{})}});
  const f=old?files[old.id]:await request(rolePath(record.id)+'/files');
  // Preserve hand-written SOUL content outside the named form sections.
  let soul=f.SOUL.content;
  for(const [heading,field] of sections){
    const section='## '+heading+'\n'+values[field].trim()+'\n';const pattern=new RegExp('(?:^|\\n)## '+heading+'\\n[\\s\\S]*?(?=\\n## |$)');
    soul=pattern.test(soul)?soul.replace(pattern,()=> '\n'+section):soul+'\n\n'+section;
  }
  await request(rolePath(record.id)+'/files/SOUL',{method:'PUT',data:{content:soul,expected_revision:f.SOUL.revision}});
  const conversation=threads.find(t=>t.id===currentThread);
  await loadCharacters();
  await loadThreads(conversation?.id,conversation?.roleId);
  const stillEditing=$('view-assistant').classList.contains('active')&&!$('v5-role-edit-page').hidden&&editingRoleId===submittedRoleId;
  if(stillEditing){
    if(fields.every(field=>$(field).value===values[field])){
      window.v9FormDirty=false;
      window.v5OpenRoleProfile(record.id);
    }else if(!old){
      editingRoleId=record.id;
      v5EditBack=record.id;
      $('v5-edit-heading').textContent='编辑 '+record.name+' 的人物设定';
    }
  }
  notice('伙伴和人设已保存');
}
async function createThread(){
  if(chatBusy)throw new Error('请先停止当前回复');
  const chatRoleId=threads.find(t=>t.id===currentThread)?.roleId??activeCharacterId;
  const active=threads.find(t=>t.id===currentThread&&t.roleId===chatRoleId);
  if(active&&active.messages.length===0&&active.name==='新对话'){
    closeNarrowConversations();
    $('ai-input')?.focus();
    notice('当前已在空白新对话中');
    return;
  }
  const conversation=await request(rolePath(chatRoleId)+'/conversations',{method:'POST',data:{title:'新对话'}});
  await loadThreads(null,chatRoleId);
  currentThread=threads.find(t=>t.roleId===chatRoleId&&t.apiId===conversation.id).id;
  renderAssistant();
  closeNarrowConversations();
  $('ai-input')?.focus();
}
async function switchRole(id){
  if(chatBusy)throw new Error('请先停止当前回复再切换角色');
  await loadThreads(null,id);
  window.v5SetCompanionScreen('chat');
}
const VISION_MODEL_RE=/^deepseek-(?:flash|v4-flash(?:-vision-exp)?)$|(?:^|[-_/.])(?:vl|vision|omni)(?:$|[-_/.0-9])|gpt-4o|gpt-4\.1|gpt-5|o4-mini|gemini|claude-3|claude-4|qwen3\.5|kimi-k2\.5|glm-4v|glm-4\.5v|step-1v/i;
function isVisionModelConfigured(){
  return VISION_MODEL_RE.test((config?.llm_model||'').trim());
}
function activeMirrorVideo(){
  const remote=$('vton-video-split');
  if(isPlayableVideo(remote)&&remote.style.display!=='none'&&remote.style.opacity!=='0')return {video:remote,source:'tryon'};
  const local=$('studio-camera');
  if(isPlayableVideo(local))return {video:local,source:'camera'};
  return null;
}
function isPlayableVideo(video){return Boolean(video?.srcObject&&!video.hidden&&video.readyState>=2&&video.videoWidth);}
function captureLiveMirrorFrame(){
  const active=activeMirrorVideo();
  if(!active)return null;
  const {video,source}=active;
  const scale=Math.min(1,768/Math.max(video.videoWidth,video.videoHeight));
  const canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.round(video.videoWidth*scale));
  canvas.height=Math.max(1,Math.round(video.videoHeight*scale));
  const ctx=canvas.getContext('2d');
  if(!ctx)return null;
  if(mirrored){ctx.translate(canvas.width,0);ctx.scale(-1,1);}
  ctx.drawImage(video,0,0,canvas.width,canvas.height);
  try{
    const data_uri=canvas.toDataURL('image/jpeg',0.8);
    if(!data_uri.startsWith('data:image/'))return null;
    return {data_uri,source};
  }catch{return null;}
}
async function sendMessage(lite=false,presetText=null,{screenFrame,outfitRevision}={}){
  if(chatBusy)throw new Error('回复正在生成，请先停止');
  const input=$(lite?'lite-input':'ai-input');
  const text=(presetText!==null?presetText:(input?.value||'')).trim();
  if(!text)return;
  const t=threads.find(t=>t.id===currentThread);if(!t)throw new Error('请先创建会话');
  const llmAvailable=Boolean(config?.external_calls_enabled&&config?.configured?.LLM_API_KEY);
  const extBox=$('v9-chat-external'),outfitBox=$('v9-chat-outfit');
  const external=llmAvailable&&(extBox?extBox.checked:true);
  const include=Boolean(external&&(lite?outfitRevision!==undefined:outfitBox?.checked));
  const canSendScreen=lite&&external&&isVisionModelConfigured();
  const screenBox=$('v9-lite-screen');
  let captured=canSendScreen?screenFrame:null;
  if(canSendScreen&&screenFrame===undefined&&screenBox?.checked){
    captured=captureLiveMirrorFrame();
    if(!captured||captured.source!==screenBox.dataset.source){
      updateLiteVisionHint();
      throw new Error('当前画面已变化，请核对后重新勾选');
    }
  }
  if(lite&&screenBox)screenBox.checked=false;
  if(!lite&&outfitBox)outfitBox.checked=false;
  const sendButton=document.querySelector('#companion-chat [data-action="send-chat"]');
  const liteSendBtn=document.querySelector('#studio-ai-panel [data-action="lite-send"]');
  const liteCritiqueBtn=document.querySelector('#studio-ai-panel [data-action="lite-critique"]');
  if(sendButton)sendButton.disabled=true;
  if(liteSendBtn)liteSendBtn.disabled=true;
  if(liteCritiqueBtn)liteCritiqueBtn.disabled=true;
  chatBusy=true;chatTarget={role:t.roleId,cid:t.apiId};$('chat-stop').disabled=false;
  if(presetText===null&&input)input.value='';
  const message={who:'assistant',text:'',reasoning:'',mode:external?'model':'local_template'};t.messages.push({who:'user',text},message);renderAssistant();renderStudioAiDrawer(lite);
  let delivered=false;
  try{
    const payload={text,request_key:crypto.randomUUID(),external,transfer_approved:external,include_outfit:include};
    if(external)payload.expected_settings_revision=config.revision;
    if(include)payload.expected_draft_revision=outfitRevision??draft.revision;
    if(captured){payload.screen_frame=captured.data_uri;payload.screen_source=captured.source;}
    await streamChat(t.roleId,t.apiId,payload,event=>{
      if(event.type==='reasoning'){message.reasoning=event.delta||'';patchStreamingBubble(message);$('chat-stop').disabled=false;}
      if(event.type==='content'){message.text=event.delta||'';patchStreamingBubble(message);$('chat-stop').disabled=false;}
      if(event.type==='error')throw new Error(event.message||'回复失败');
    });
    delivered=true;
  }catch(error){
    if(presetText===null&&input&&!input.value)input.value=text;
    const changed=['OUTFIT_CHANGED','MODEL_SETTINGS_CHANGED'].includes(error.code);
    notice(changed?error.message:error.message+'。请查看记录后决定是否重新发送');
  }
  finally{
    chatTarget=null;
    $('chat-stop').disabled=true;
    try{
      if(delivered&&t.name==='新对话'&&t.revision){
        const autoTitle=text.replace(/\s+/g,' ').trim().slice(0,18);
        if(autoTitle){
          await request(rolePath(t.roleId)+'/conversations/'+encodeURIComponent(t.apiId),{method:'PATCH',data:{title:autoTitle,expected_revision:t.revision}}).catch(()=>{});
        }
      }
      await loadThreads(t.id,t.roleId);
    }finally{
      chatBusy=false;
      if(sendButton)sendButton.disabled=false;
      if(liteSendBtn)liteSendBtn.disabled=false;
      if(liteCritiqueBtn)liteCritiqueBtn.disabled=false;
    }
  }
}
async function liteCritique(){
  const llmAvailable=Boolean(config?.external_calls_enabled&&config?.configured?.LLM_API_KEY);
  const outfitRevision=draft.revision;
  const outfitIds=categoryPairs.map(([key])=>draft.slots[key]).filter(Boolean);
  const outfitNames=outfitIds.map(id=>items.find(item=>item.id===id)?.name).filter(Boolean);
  const provider=config?.public_profile?'DeepSeek':'当前 AI 模型';
  const usesModel=llmAvailable&&($('v9-chat-external')?.checked??true);
  if(!usesModel){
    notice('请在顾问设置中配置视觉模型，并在对话中启用模型服务');
    return;
  }
  if(!isVisionModelConfigured()){
    const modelLabel=config?.llm_model||'deepseek-chat';
    modal('当前模型无法查看试衣画面',`<p>当前顾问使用 <strong>${e(modelLabel)}</strong>。如使用 DeepSeek 官方接口，请选择 <strong>DeepSeek V4.1 Flash</strong>（<code>deepseek-flash</code>）获取截图点评。</p>`,[
      {text:'取消'},
      ...(outfitNames.length?[{text:'发送穿搭信息做文字点评',fn:()=>sendMessage(true,'帮我点评一下当前选中的这套搭配，给点穿搭建议。',{screenFrame:null,outfitRevision})}]:[]),
      {text:'去设置切换视觉模型',variant:'dark',fn:()=>{window.closeModal();window.navigate('settings','llm');}}
    ]);
    return;
  }
  const frame=captureLiveMirrorFrame();
  if(!frame&&!outfitNames.length){
    notice('请先开启相机，或在衣橱选择一件服装');
    return;
  }
  if(frame){
    const prompt=frame.source==='tryon'
      ?'请看我当前实时试衣画面里的上身效果，从合身度、版型比例、配色气质几个角度点评一下，并给一点搭配建议。'
      :'请看我当前摄像头画面里的着装，点评一下风格和配色，并给一点搭配建议。';
    const source=frame.source==='tryon'?'试衣':'相机';
    modal(`发送这张${source}截图？`,`<img class="v9-critique-preview" src="${e(frame.data_uri)}" alt="本次将发送的${source}截图"><p>把这张截图发给${provider}点评，不附带衣橱原图。费用由服务商结算。</p>`,[
      {text:'取消'},
      {text:'发送截图并点评',variant:'dark',fn:()=>sendMessage(true,prompt,{screenFrame:frame})},
    ]);
    return;
  }
  modal('发送衣橱搭配？',`<p>当前没有可用的镜头画面。将把以下单品的资料及最多 3 张衣图发给${provider}点评，费用由服务商结算。</p><p>${e(outfitNames.join('、'))}</p>`,[
    {text:'取消'},
    {text:'发送穿搭并点评',variant:'dark',fn:()=>sendMessage(true,'请结合我当前选中的衣橱服装图片，帮我点评一下版型、颜色和搭配建议。',{screenFrame:null,outfitRevision})},
  ]);
}
let diaryPending=false;
async function withDiaryLock(operation){
  const title=$('diary-title'),text=$('diary-text'),date=$('diary-date');
  diaryPending=true;
  title.readOnly=text.readOnly=date.disabled=true;
  $('companion-diary').setAttribute('aria-busy','true');
  try{return await operation(activeCharacterId);}
  finally{
    title.readOnly=text.readOnly=date.disabled=false;
    $('companion-diary').removeAttribute('aria-busy');
    diaryPending=false;
  }
}
function diaryChanged(){
  if(v5ProfileTab!=='diary'||$('v5-role-profile').hidden||!$('view-assistant').classList.contains('active'))return false;
  const saved=diaries[activeCharacterId]?.find(d=>d.id===activeDiaryId);
  return $('diary-title').value!==(saved?.title??'')||$('diary-text').value!==(saved?.content??'');
}
function confirmDiscardDiary(){
  return !diaryChanged()||confirm('日记有未保存的修改，确定放弃这些修改吗？');
}
function setDiaryFilter(value){
  const filter=$('diary-date');
  filter.value=filter.defaultValue=value;
}
$('diary-date').addEventListener('change',({target})=>{
  if(diaryPending||!confirmDiscardDiary()){target.value=target.defaultValue;return;}
  setDiaryFilter(target.value);
  window.clearDiary();
});
$('companion-diary').addEventListener('input',({target})=>{
  if(!target.matches('#diary-title,#diary-text'))return;
  const saved=diaries[activeCharacterId]?.find(d=>d.id===activeDiaryId);
  $('diary-state').textContent=diaryChanged()?'有未保存的修改':saved?.status==='draft'?'模型草稿 · 未确认':saved?'已确认 · 可以编辑':'未保存草稿';
});
async function saveDiary(id){
  const old=diaries[id]?.find(d=>d.id===activeDiaryId),title=$('diary-title').value.trim(),content=$('diary-text').value;
  if(activeDiaryId&&!old)throw new Error('当前日记已变化，请重新选择');
  if(!title||!content.trim())throw new Error('标题和正文不能为空');
  const body={title,content,date:old?.date||new Date().toLocaleDateString('sv-SE'),confirmed:true,...(old?{expected_revision:old.revision}:{})};
  const saved=await request(rolePath(id)+'/diary'+(old?'/'+old.id:''),{method:old?'PATCH':'POST',data:body});
  diaries[id]=(await request(rolePath(id)+'/diary')).map(d=>({...d,text:d.content}));
  if($('diary-date').value!==saved.date)setDiaryFilter('');
  activeDiaryId=saved.id;diaryDraft=false;renderDiary();
  $('diary-state').textContent=config?.public_profile?'已确认 · 保存在当前账号':'已确认 · 保存在本机';
}
function askCompanionEdit(button){
  if(chatBusy)throw new Error('请等当前回复完成');
  if(!config?.external_calls_enabled||!config?.configured?.LLM_API_KEY||
     ($('v9-chat-external')&&!$('v9-chat-external').checked)){
    throw new Error('请先在设置中配置 AI 模型，并在对话中启用');
  }
  if(guardNavigation(button))return;
  const roleId=activeCharacterId;
  const previous=threads.find(t=>t.id===currentThread);
  const open=previous?.roleId===roleId?Promise.resolve():loadThreads(null,roleId);
  return open.then(()=>{
    window.v5SetCompanionScreen('chat');
    const input=$('ai-input');
    input.value=button.dataset.kind==='SOUL'
      ?'看看你目前的人设有什么地方可以更适合我。先说明理由和具体建议，等我确认后再改。'
      :'根据这段聊天里我明确说过的长期穿搭偏好，看看记忆是否要新增、修正或删除。先列出改动，等我确认后再改。';
    input.focus();
  });
}
function reviewCompanionEdit(threadId,proposalId){
  const thread=threads.find(t=>t.id===threadId);
  const proposal=thread?.proposals.find(p=>p.id===proposalId&&p.status==='pending');
  if(!proposal)throw new Error('这条建议已处理或不在当前对话');
  const review=proposal.changes.map(change=>`<section class="v9-review-change">
    <h3>${change.kind==='SOUL'?'人设':'记忆'}</h3>
    <div class="v9-review-versions">
      <div><strong>改动前</strong><pre>${e(change.before||'（空）')}</pre></div>
      <div><strong>改动后</strong><pre>${e(change.after||'（空）')}</pre></div>
    </div>
  </section>`).join('');
  const decide=async accept=>{
    await request(rolePath(thread.roleId)+'/conversations/'+encodeURIComponent(thread.apiId)+'/proposals/'+encodeURIComponent(proposal.id),
      {method:'POST',data:{accept}});
    window.closeModal();
    if(accept)await refreshArchive(thread.roleId);
    await loadThreads(thread.id,thread.roleId);
    const focus=document.querySelector('#studio-ai-panel.open #lite-input')||$('ai-input');
    focus?.focus();
    notice(accept?'修改已保存，会在后续对话中生效':'已略过这条建议');
  };
  modal('确认伙伴修改',`<p class="v9-review-reason">${e(proposal.reason)}</p>${review}`,[
    {text:'稍后再看'},{text:'略过建议',close:false,fn:()=>decide(false)},
    {text:'确认修改',variant:'dark',close:false,fn:()=>decide(true)}
  ]);
}
async function memoryAction(action,button){
  const id=A.role,f=files[id];
  if(action==='save'){
    await request(rolePath(id)+'/files/MEMORY',{method:'PUT',data:{content:$('v9-edit').value,expected_revision:f.MEMORY.revision}});
    await refreshArchive(id);notice('记忆已保存');
  }
  if(action==='inspect'){
    if(A.dirty&&!confirm('记忆有未保存修改，确认放弃？'))return;
    A.index=Number(button.dataset.i);A.patch();annotate();
  }
  if(action==='restore'){const version=A.files[id].versions[Number(button.dataset.i)];if(!confirm('恢复此版本内容并生成一个新版本？'))return;await request(rolePath(id)+'/memory/restore',{method:'POST',data:{revision:version.n,expected_revision:f.MEMORY.revision}});await refreshArchive(id);}
}
async function submit(form){
  if(form.id==='v9-auth-form'){
    const errEl=$('v9-auth-error'),submitBtn=$('v9-auth-submit');
    const data=Object.fromEntries(new FormData(form));
    const username=String(data.username||'').trim();
    const password=String(data.password||'');
    const isReg=authMode==='register';
    const showErr=msg=>{if(errEl){errEl.textContent=msg;errEl.hidden=false;}else notice(msg);};
    if(errEl){errEl.hidden=true;errEl.textContent='';}
    if(username.length<2){showErr('用户名至少需要 2 个字符');return;}
    if(password.length<8){showErr('密码至少需要 8 位字符');return;}
    if(isReg&&password!==String(data.confirm_password||'')){showErr('两次输入的密码不一致');return;}
    if(submitBtn)submitBtn.disabled=true;
    try{
      account=await request('/account/'+(isReg?'register':'login'),{method:'POST',data:{username,password}});
      publicAccountChannel?.postMessage('changed');
      await enterAuthenticatedWorkspace();
      hideAuthPortal();
      if(typeof window.navigate==='function')window.navigate('studio');
      notice(isReg?`欢迎加入，${account.username}！已为你创建独立空间`:`欢迎回来，${account.username}`);
    }catch(error){
      showErr(error.message||'操作失败，请检查输入');
    }finally{
      if(submitBtn)submitBtn.disabled=false;
    }
    return;
  }
  if(form.id==='v9-switch-account-form'){
    assertTrialAllowsAccountChange();
    const errEl=$('v9-switch-error');
    const showErr=msg=>{if(errEl){errEl.textContent=msg;errEl.hidden=false;}else notice(msg);};
    if(errEl){errEl.hidden=true;errEl.textContent='';}
    const data=Object.fromEntries(new FormData(form));
    const username=String(data.username||'').trim();
    const password=String(data.password||'');
    const isReg=switchAccountMode==='register';
    if(username.length<2){showErr('用户名至少需要 2 个字符');return;}
    if(password.length<8){showErr('密码至少需要 8 位字符');return;}
    if(!isReg&&account?.username&&username.toLowerCase()===account.username.toLowerCase()){showErr(`当前已登录「${account.username}」，请输入其他账号`);return;}
    if(isReg&&password!==String(data.confirm_password||'')){showErr('两次输入的密码不一致');return;}
    try{
      if(camera||cameraPending||cameraHandedOver)await closeCamera('已切换账号，本地相机已关闭').catch(()=>{});
      const nextAccount=await request('/account/'+(isReg?'register':'login'),{method:'POST',data:{username,password}});
      publicAccountChannel?.postMessage('changed');
      if(bootInfo?.public_profile){
        location.replace('/studio/');
        return;
      }
      window.closeModal();
      clearWorkspaceMemory();
      account=nextAccount;
      await enterAuthenticatedWorkspace();
      if($('view-settings')?.classList.contains('active'))window.renderSettings();
      notice(isReg?`已创建并切换至新账号：${account.username}`:`已切换至账号：${account.username}`);
    }catch(error){
      showErr(error.message||'切换账号失败，请检查用户名与密码');
    }
    return;
  }
  if(form.id==='v9-password-form'){
    const data=Object.fromEntries(new FormData(form));
    if(String(data.new_password||'')!==String(data.confirm_password||''))throw new Error('两次输入的新密码不一致');
    await request('/account/password',{method:'PATCH',data:{current_password:data.current_password,new_password:data.new_password}});
    window.closeModal();
    await refreshAccountActivity();
    if($('view-settings')?.classList.contains('active'))window.renderSettings();
    notice('登录密码已更新');
    return;
  }
  if(form.id==='v9-account-form'){
    const data=Object.fromEntries(new FormData(form));
    try{
      account=await request('/account/'+(account.registered?'login':'register'),{method:'POST',data});
    }finally{form.elements.password.value='';}
    await enterAuthenticatedWorkspace();
    window.renderSettings();
    notice('账号已登录');
    return;
  }
  if(form.id==='v5-role-form')return saveRole();
  if(form.id==='v8-tag-form'){
    const old=tagRecords.find(t=>t.id===W.state.tagEditing),name=$('v8-tag-name').value.trim(),group=$('v8-tag-group').value;
    await request('/tags'+(old?'/'+old.id:''),{method:old?'PATCH':'POST',data:{name,kind:Object.keys(kinds).find(k=>kinds[k]===group)||'custom',...(old?{expected_revision:old.revision}:{})}});
    W.state.screen='tags';W.state.tagEditing=null;await loadWardrobe();window.v9FormDirty=false;notice('标签已保存');
  }
  if(form.id==='v8-suit-form'){
    const d=W.state.draft;
    d.name=$('v8-suit-name').value.trim();
    d.description=$('v8-suit-desc').value;
    const selectedIds=outfitCompositionIds(d.ids),originalIds=outfitCompositionIds(d.originalIds);
    // Metadata edits must not replace the stored pieces with the visible slot projection.
    const detailsOnly=d.id&&selectedIds.length===originalIds.length&&selectedIds.every((id,index)=>id===originalIds[index]);
    const data={name:d.name,description:d.description};
    if(d.id)data.expected_revision=d.revision;
    if(!detailsOnly)data.slots=apiSlots(d.ids);
    const path=d.id?'/outfits/'+encodeURIComponent(d.id):'/outfits';
    const result=await request(path+(detailsOnly?'/details':''),{method:d.id?'PATCH':'POST',data});
    W.state.suitId=result.id;W.state.screen='suit-detail';await loadWardrobe();window.v9FormDirty=false;notice('套装已保存 · 未调用云端');
  }
}
async function change(target){
  if(target.matches('[data-v8-check-tag]')){
    const t=tagRecords.find(t=>t.id===target.dataset.v8CheckTag),g=itemByNumber(target.dataset.g);if(!t||!g)throw new Error('标签或服装已变化');
    const tag_ids=target.checked?[...new Set([...g.tag_ids,t.id])]:g.tag_ids.filter(id=>id!==t.id);
    await request('/wardrobe/items/'+g.id,{method:'PATCH',data:{tag_ids,expected_revision:g.revision}});await loadWardrobe();
  }else return switchRole(target.value);
}
async function click(button){
  const d=button.dataset;
  if(d.v9Act)return memoryAction(d.v9Act,button);
  if(d.v8){
    if(d.v8==='suit-use')return useOutfit(d.id,{returnToStudio:true});
    const tag=d.v8==='tag-delete',record=(tag?tagRecords:outfits).find(x=>x.id===d.id);if(!record)throw new Error('记录已变化，请重读');
    if(!confirm(tag?'删除标签并清理服装引用？不会删除服装。':'删除套装？不会删除源服装。'))return;
    await request((tag?'/tags/':'/outfits/')+record.id+'?expected_revision='+record.revision,{method:'DELETE'});W.state.screen=tag?'tags':'suits';await loadWardrobe();return;
  }
  if(d.toStudio){await selectItem(d.toStudio,{ensureSelected:true});window.navigate('studio');return;}
  if(d.v6==='garment'||d.select){await selectItem(d.id||d.select);return;}
  if(d.v6==='useOutfit'||d.outfitPick){await useOutfit(d.id||d.outfitPick);return;}
  if(d.favorite)return favorite(d.favorite);
  if(d.edit)return importItem(itemByNumber(d.edit));
  if(d.delete){
    const item=itemByNumber(d.delete);
    if(cloudActive()&&slotIds(draft.slots).includes(item.id))throw new Error('这件服装正在试衣，请先停止试衣再删除');
    if(!confirm(`从衣橱、套装和草稿中移除这件服装？原图仍保留在${config?.public_profile?'服务器':'本机'}。`))return;
    await request('/wardrobe/items/'+item.id+'?expected_revision='+item.revision+'&detach=true',{method:'DELETE'});
    await loadWardrobe();return;
  }
  if(d.slotRemove){const item=itemByNumber(d.slotRemove);return selectItem(item.id?numeric(item.id):d.slotRemove);}
  if(d.roleSelect)return switchRole(d.roleSelect);
  if('v5UseRole' in d){
    if(chatBusy||!guardNavigation(button))return switchRole(v5ProfileRole);
    return;
  }
  if(d.thread){if(chatBusy)throw new Error('请先停止当前回复');const t=threads.find(t=>t.id===Number(d.thread));if(!t)throw new Error('会话不存在');activeCharacterId=t.roleId;currentThread=t.id;renderAssistant();closeNarrowConversations();return;}
  if(d.diarySelect){
    if(!confirmDiscardDiary())return;
    activeDiaryId=d.diarySelect;diaryDraft=false;renderDiary();return;
  }
  switch(d.action){
    case 'companion-settings':{
      const thread=threads.find(t=>t.id===currentThread);
      window.v5OpenRoleProfile(thread?.roleId||activeCharacterId);
      $('v9-return-to-chat').focus();
      return;
    }
    case 'edit-persona':{
      const id=activeCharacterId;
      const soul=files[id].SOUL;
      modal('编辑伙伴人设',`<textarea id="v9-persona-edit" class="form-control" aria-label="伙伴人设" rows="8" maxlength="30000">${e(soul.content)}</textarea>`,[
        {text:'取消'},{text:'保存人设',variant:'dark',close:false,fn:async()=>{
          await request(rolePath(id)+'/files/SOUL',{method:'PUT',data:{content:$('v9-persona-edit').value,expected_revision:soul.revision}});
          window.closeModal();await refreshArchive(id);window.v5SetProfileTab('overview');notice('人设已保存');
        }}
      ]);
      $('v9-persona-edit').focus();
      return;
    }
    case 'ask-companion-edit':return askCompanionEdit(button);
    case 'review-companion-edit':return reviewCompanionEdit(Number(d.tid),d.proposal);
    case 'clear-outfit':
      guardTrialClear();
      await request('/outfit-draft',{method:'PUT',data:{slots:{},expected_revision:draft.revision}});
      return loadWardrobe();
    case 'sample-outfit':{
      const top=items.find(g=>g.category==='top'),bottom=items.find(g=>g.category==='bottom');
      if(!top||!bottom)throw new Error('请先在衣橱导入上装和下装，再查看组合');
      await request('/outfit-draft',{method:'PUT',data:{slots:{top:top.id,bottom:bottom.id},expected_revision:draft.revision}});await loadWardrobe();return preview();
    }
    case 'outfit-preview':return preview();
    case 'import':return importItem();
    case 'new-chat':return createThread();
    case 'thread-rename':{
      const tid=Number(d.tid);
      const t=threads.find(x=>x.id===tid);if(!t)throw new Error('会话不存在');
      modal('重命名对话',`<p class="small muted">为与 ${e(t.role)} 的这段会话设置便于查找的标题：</p><input id="v9-rename-input" class="form-control" type="text" maxlength="80" value="${e(t.name)}" autocomplete="off">`,[
        {text:'取消'},
        {text:'保存名称',close:false,variant:'dark',fn:async()=>{
          const next=($('v9-rename-input')?.value||'').trim();
          if(!next)throw new Error('会话标题不能为空');
          const res=await request(rolePath(t.roleId)+'/conversations/'+encodeURIComponent(t.apiId),{method:'PATCH',data:{title:next,expected_revision:t.detailsRevision||1}});
          t.name=res.title||next;
          t.detailsRevision=res.details_revision??((t.detailsRevision||1)+1);
          window.closeModal();
          renderAssistant();
          notice('会话已重命名');
        }},
      ]);
      setTimeout(()=>$('v9-rename-input')?.select(),20);
      return;
    }
    case 'thread-delete':{
      if(chatBusy)throw new Error('请先停止当前回复后再删除会话');
      const tid=Number(d.tid);
      const t=threads.find(x=>x.id===tid);if(!t)throw new Error('会话不存在');
      if(t.messages.length>0&&!confirm(`确定删除对话「${t.name}」吗？其中的 ${t.messages.length} 条记录将被移除，不影响角色永久记忆。`))return;
      await request(rolePath(t.roleId)+'/conversations/'+encodeURIComponent(t.apiId),{method:'DELETE'});
      await loadThreads(currentThread===tid?null:currentThread,activeCharacterId);
      notice('对话已删除');return;
    }
    case 'thread-clear-empty':{
      if(chatBusy)throw new Error('请先停止当前回复');
      const empties=threads.filter(x=>x.messages.length===0);
      const victims=empties.filter((x,i)=>x.id!==currentThread&&(empties.some(y=>y.id===currentThread)||i>0));
      if(!victims.length)return;
      if(!confirm(`清理 ${victims.length} 个多余的空白对话？`))return;
      for(const v of victims)await request(rolePath(v.roleId)+'/conversations/'+encodeURIComponent(v.apiId),{method:'DELETE'});
      await loadThreads(currentThread,activeCharacterId);
      notice(`已清理 ${victims.length} 个空白对话`);return;
    }
    case 'chat-starter':{
      const input=$('ai-input');
      if(input&&d.prompt){input.value=d.prompt;return sendMessage(false);}
      return;
    }
    case 'goto-settings-section':{
      const sec=d.section||'safety';
      if(!$('view-settings')?.classList.contains('active')){window.navigate('settings',sec);return;}
      settingsSection=sec;
      window.renderSettings();
      $('settings-content')?.scrollTo({top:0,behavior:'smooth'});
      return;
    }
    case 'send-chat':void sendMessage().catch(error=>notice(error.message));return;
    case 'lite-send':void sendMessage(true).catch(error=>notice(error.message));return;
    case 'lite-critique':void liteCritique().catch(error=>notice(error.message));return;
    case 'chat-stop':if(chatTarget)await request(rolePath(chatTarget.role)+'/conversations/'+chatTarget.cid+'/stop',{method:'POST',data:{}});return;
    case 'chat-retry':throw new Error('请查看已保存会话后，在输入框明确重新发送；不自动重试收费请求');
    case 'role-save':return saveRole();
    case 'diary-save':return withDiaryLock(saveDiary);
    case 'diary-reset':if(confirmDiscardDiary())window.clearDiary();return;
    case 'diary-delete':{
      const diary=diaries[activeCharacterId]?.find(x=>x.id===activeDiaryId);if(!diary)throw new Error('请先选择日记');if(!confirm('删除当前日记？'))return;
      return withDiaryLock(async id=>{
        await request(rolePath(id)+'/diary/'+diary.id+'?expected_revision='+diary.revision,{method:'DELETE'});
        diaries[id]=(await request(rolePath(id)+'/diary')).map(x=>({...x,text:x.content}));
        window.clearDiary();
      });
    }
    case 'diary-draft':return diaryDraftModal();
    case 'memory-new':window.v5SetProfileTab('memory');return;
    case 'auth-mode':setAuthMode(d.mode);return;
    case 'switch-account-mode':setSwitchAccountMode(d.mode);return;
    case 'open-account-switch':openSwitchAccountModal();return;
    case 'open-account-password':openPasswordModal();return;
    case 'relationship-save':throw new Error('关系设定请在 SOUL.md 中编辑保存，不会在页面临时伪保存');
    case 'account-logout':{
      if(config?.public_profile){
        if(camera||cameraPending||cameraHandedOver)await closeCamera('本地相机已关闭').catch(()=>{});
        else if(cloudActive())await stopTrial().catch(()=>{});
        await request('/account/logout',{method:'POST'});
        looks?.dispose();
        publicAccountChannel?.postMessage('changed');
        location.replace('/studio/');
        return;
      }
      assertTrialAllowsAccountChange();
      if(camera||cameraPending||cameraHandedOver)await closeCamera('已退出账号，本地相机已关闭').catch(()=>{});
      account=await request('/account/logout',{method:'POST'});
      publicAccountChannel?.postMessage('changed');
      clearWorkspaceMemory();
      renderHeaderAccount();
      showAuthPortal('login');
      notice('已安全退出当前账号');return;
    }
    case 'remove-service-key':return removeServiceKey();
    case 'save-demo-settings':{
      const data={};
      const vidu=$('live-vidu-key');
      if(vidu?.value&&vidu.value!==viduRevealed){
        if(vidu.value!==viduDraft)throw new Error('请清空 Vidu 输入框，手动粘贴新密钥，或留空保留原密钥');
        if(!viduDraft.trim())throw new Error('Vidu API Key 不能为空格');
        data.VIDU_API_KEY=viduDraft.trim();
      }
      if($('live-vidu-host')?.value&&$('live-vidu-host').value!==(config.vidu_host||'api.vidu.cn'))data.VIDU_HOST=$('live-vidu-host').value;
      if('VIDU_API_KEY' in data||'VIDU_HOST' in data)assertServiceEditable('VIDU_API_KEY');
      const llmKey=$('live-llm-key');
      if(llmKey?.value?.trim()&&llmKey.value!==llmRevealed)data.LLM_API_KEY=llmKey.value.trim();
      if($('live-model')){
        const modelVal=$('live-model').value.trim();
        const baseVal=$('live-llm-base')?.value?.trim();
        if(modelVal&&modelVal!==config.llm_model)data.LLM_MODEL=modelVal;
        if(baseVal&&baseVal!==config.llm_base)data.LLM_API_BASE=baseVal;
      }
      const curPrefDur=Number.isInteger(config.default_trial_duration)?config.default_trial_duration:60;
      if($('live-pref-duration')?.value!==undefined&&$('live-pref-duration')?.value!==''&&Number($('live-pref-duration').value)!==curPrefDur)data.DEFAULT_TRIAL_DURATION=$('live-pref-duration').value;
      if($('live-pref-mirror')?.value&&(($('live-pref-mirror').value==='1')!==(config.default_mirrored!==false)))data.DEFAULT_MIRRORED=$('live-pref-mirror').value;
      if(!Object.keys(data).length)throw new Error('没有新的配置变更');
      if('LLM_API_KEY' in data||'LLM_MODEL' in data||'LLM_API_BASE' in data)assertServiceEditable('LLM_API_KEY');
      config=await request('/settings',{method:'PUT',data:{...data,expected_revision:config.revision}});
      if('DEFAULT_TRIAL_DURATION' in data)chosenDuration=Number.isInteger(config.default_trial_duration)?config.default_trial_duration:60;
      if(data.DEFAULT_MIRRORED){mirrored=config.default_mirrored!==false;mediaMirror();}
      if(account)await refreshAccountActivity();
      window.renderSettings();
      annotate();
      const savedNames=[
        data.VIDU_API_KEY?'Vidu S2':'',
        (data.LLM_API_KEY||data.LLM_MODEL||data.LLM_API_BASE)?'AI 穿搭顾问':'',
      ].filter(Boolean);
      notice(savedNames.length?savedNames.join(' / ')+' 已保存':'偏好设置已保存');return;
    }
    case 'wardrobe-reset-filters':{
      wardrobeFilter='全部';wardrobeFavOnly=false;
      if($('wardrobe-search'))$('wardrobe-search').value='';
      if($('v9-wardrobe-category'))$('v9-wardrobe-category').value='全部';
      renderWardrobe();return;
    }
    case 'idle-open-closet':{
      const btn=$('dock-wardrobe');if(btn)btn.click();return;
    }
    case 'diagnose':return showTrialDiagnostics();
    case 'camera':return toggleCamera();
    case 'tryon':return startTrial();
    case 'stop-global-trial':return cloudActive()?stopTrial():openV9TrialRecovery();
    case 'trial-recovery':return openV9TrialRecovery();
    case 'mirror':mirrored=!mirrored;mediaMirror();return;
    case 'snapshot':return takeSnapshot();
    case 'immersive':window.openImmersive();syncFullVideo();return;
    case 'immersive-exit':$('immersive').classList.remove('active');return;
  }
}
async function diaryDraftModal(){
  modal('角色日记草稿','<p>可先创建空白手工草稿。模型创作需单独确认素材传输和费用，生成后仍须你确认。</p><textarea id="live-diary-notes" class="form-control" placeholder="模型创作素材（只填写允许发送的内容）" maxlength="6000"></textarea>',[
    {text:'取消'},{text:'手工空白草稿',fn:()=>{
      if(!confirmDiscardDiary())return;
      setDiaryFilter('');window.clearDiary();diaryDraft=true;$('diary-state').textContent='未保存手工草稿';
    }},
    {text:'确认模型生成草稿',close:false,variant:'dark',fn:async()=>{
      if(!config.external_calls_enabled)throw new Error('外部能力关闭，未发送素材');const notes=$('live-diary-notes').value.trim();if(!notes)throw new Error('请先填写允许发送的素材');
      if(!confirmDiscardDiary()||!confirm('发送此角色 SOUL 和本次素材给模型，最多700输出Token，可能产生费用；不附带MEMORY。是否继续？'))return;
      return withDiaryLock(async id=>{
        const result=await request(rolePath(id)+'/diary/generate',{method:'POST',data:{title:'角色日记草稿',date:new Date().toLocaleDateString('sv-SE'),notes,transfer_approved:true,include_memory:false}});
        diaries[id]=(await request(rolePath(id)+'/diary')).map(x=>({...x,text:x.content}));
        setDiaryFilter('');activeDiaryId=result.id;diaryDraft=false;renderDiary();
        if($('modal-shade').classList.contains('show'))window.closeModal();
        $('diary-state').textContent='模型草稿 · 未确认';
      });
    }}]);
}
function mediaMirror(){
  window.isCameraMirrored=mirrored;
  for(const id of ['studio-camera','vton-video-split','v9-full-video','v9-camera-hold','v9-full-hold']){
    const surface=$(id);if(surface)surface.style.transform=mirrored?'scaleX(-1)':'scaleX(1)';
  }
}
const idleMarkup='<div class="v9-idle"><button type="button" class="v9-idle-trigger" data-action="camera" aria-label="开启相机开始试衣"><svg viewBox="0 0 64 64" aria-hidden="true"><path d="M9 20h12l5-7h12l5 7h12v31H9z"/><circle cx="32" cy="35" r="11"/></svg><p>开启相机开始试衣</p><small>点击开启本机预览，仅试衣时连接 Vidu S2</small></button></div>';
function syncCameraHints(){
  const ready=!!activeMirrorVideo();
  document.querySelectorAll('[data-action="mirror"],[data-action="snapshot"]').forEach(btn=>{
    btn.dataset.cameraReady=ready?'1':'0';
    if(!ready&&!btn.title)btn.title='开启本机相机后可用';
    else if(ready)btn.removeAttribute('title');
  });
}
function copyMirrorFrame(hold,source){
  const width=source.videoWidth||source.width,height=source.videoHeight||source.height;
  if(!width||!height)return;
  const context=hold.getContext('2d');
  if(!context)return;
  const scale=Math.min(1,1280/Math.max(width,height));
  hold.width=Math.round(width*scale);hold.height=Math.round(height*scale);
  try{
    context.drawImage(source,0,0,hold.width,hold.height);
    hold.hidden=false;
  }catch{clearMirrorFrame(hold);}
}
function clearMirrorFrame(hold){hold.hidden=true;hold.width=0;hold.height=0;}
function retainLocalPreview(){
  const local=$('studio-camera');
  if(isPlayableVideo(local))copyMirrorFrame($('v9-camera-hold'),local);
}
function syncFullVideo(){
  const figure=$('full-figure'),stream=activeMirrorVideo()?.video.srcObject,localHold=$('v9-camera-hold');
  const hasPicture=!!stream||!localHold.hidden;
  $('immersive').classList.toggle('has-video',hasPicture);
  if(!hasPicture){
    if($('immersive').classList.contains('has-trial'))figure.replaceChildren();
    else if(!figure.querySelector('.v9-idle'))figure.innerHTML=idleMarkup;
    return;
  }
  if(!$('v9-full-video')){
    figure.innerHTML='<video id="v9-full-video" autoplay muted playsinline></video><canvas id="v9-full-hold" hidden aria-hidden="true"></canvas>';
    const hold=$('v9-full-hold');
    $('v9-full-video').addEventListener('loadeddata',()=>clearMirrorFrame(hold));
    mediaMirror();
  }
  const full=$('v9-full-video'),hold=$('v9-full-hold');
  if(!stream){copyMirrorFrame(hold,localHold);full.srcObject=null;return;}
  if(full.srcObject===stream)return;
  if(isPlayableVideo(full))copyMirrorFrame(hold,full);
  else if(!localHold.hidden)copyMirrorFrame(hold,localHold);
  full.srcObject=stream;
}
function syncIdle(){
  $('v9-idle-state').hidden=!!activeMirrorVideo()||!$('v9-camera-hold').hidden;
  syncCameraHints();
  updateLiteVisionHint();
  if($('immersive').classList.contains('active'))syncFullVideo();
}
function renderOutfitStrip(){
  const strip=$('v9-outfit-strip');if(!strip)return;
  const ids=slotIds(draft?.slots||{});
  if(!ids.length){
    strip.hidden=true;
    strip.innerHTML='';
    return;
  }
  strip.hidden=false;
  const chips=ids.map(id=>{
    const item=items.find(x=>x.id===id);
    if(!item)return '';
    const num=numeric(item.id);
    return `<span class="v9-strip-chip"><img src="${e(item.image_url)}" alt=""><span>${e(item.name)}</span><button type="button" class="v9-strip-x" data-slot-remove="${num}" aria-label="移除 ${e(item.name)}">×</button></span>`;
  }).join('');
  const clearBtn=ids.length>1?`<button type="button" class="v9-strip-clear" data-action="clear-outfit">清空</button>`:'';
  strip.innerHTML=`<div class="v9-strip-list">${chips}${clearBtn}</div>`;
}
function updateLiteVisionHint(){
  const hint=$('v9-lite-vision-hint');if(!hint)return;
  const llmAvailable=Boolean(config?.external_calls_enabled&&config?.configured?.LLM_API_KEY);
  const mirror=activeMirrorVideo();
  const screenCheck=$('v9-lite-screen');
  const screenText=$('v9-lite-screen-text');
  const useModel=llmAvailable&&$('v9-chat-external')?.checked;
  const outfit=$('v9-chat-outfit');
  const selection=`${currentThread}:${draft?.revision}`;
  if(outfit){
    outfit.disabled=!useModel||!slotIds(draft?.slots||{}).length;
    if(outfit.disabled||outfit.dataset.selection!==selection)outfit.checked=false;
    outfit.dataset.selection=selection;
    outfit.nextElementSibling.textContent=useModel&&isVisionModelConfigured()?'本条附穿搭（最多 3 张衣图）':'本条附穿搭信息';
  }
  const source=mirror?.source||'';
  if(!useModel||!isVisionModelConfigured()||screenCheck.dataset.source!==source||screenCheck.dataset.selection!==selection)screenCheck.checked=false;
  screenCheck.dataset.selection=selection;
  screenCheck.dataset.source=source;
  screenText.textContent=source==='tryon'?'本条附试衣截图':source?'本条附相机截图':'附带画面';
  hint.hidden=false;
  if(!llmAvailable){
    hint.className='v9-lite-vision-hint';
    hint.innerHTML=`<span>模板回复</span><button type="button" class="v9-lite-link" data-action="goto-settings-section" data-section="llm">配置视觉模型</button>`;
    if(screenCheck)screenCheck.disabled=true;
    return;
  }
  if($('v9-chat-external')?.checked===false){
    hint.className='v9-lite-vision-hint';
    hint.textContent='已切换至模板回复';
    if(screenCheck)screenCheck.disabled=true;
    return;
  }
  if(!isVisionModelConfigured()){
    hint.className='v9-lite-vision-hint warn';
    hint.innerHTML=`<span>当前模型仅支持文字</span><button type="button" class="v9-lite-link" data-action="goto-settings-section" data-section="llm">切换视觉模型</button>`;
    if(screenCheck)screenCheck.disabled=true;
    return;
  }
  screenCheck.disabled=!mirror;
  hint.className='v9-lite-vision-hint';
  hint.hidden=!!mirror;
  hint.textContent=mirror?'':'开启相机后可附带画面';
}
function renderStudioAiDrawer(forceScroll=false){
  const panel=$('studio-ai-panel');if(!panel)return;
  updateLiteVisionHint();
  const t=threads.find(x=>x.id===currentThread);
  if(t)$('lite-persona').textContent=t.role;
  const chat=panel.querySelector('.chat-lite');if(!chat||!t)return;
  const top=chat.scrollTop;
  const follow=forceScroll||chat.dataset.thread!==String(t.id)||chat.scrollHeight-top-chat.clientHeight<100;
  chat.dataset.thread=t.id;
  const recent=t.messages.slice(-24);
  if(!recent.length){
    chat.innerHTML='<p class="v9-lite-empty">想聊聊这套搭配吗？</p>';
    return;
  }
  chat.innerHTML=recent.map((m,idx)=>{
    const isStreaming=Boolean(chatBusy&&m.who!=='user'&&idx===recent.length-1);
    const idAttr=isStreaming?' id="v9-lite-streaming-bubble"':'';
    const inner=m.who==='user'?formatChatText(m.text):renderChatBubbleInner(m,isStreaming);
    return `<div${idAttr} class="chat-bubble ${m.who==='user'?'me':''}">${inner}</div>${renderProposalCards(t,m.id)}`;
  }).join('');
  chat.scrollTop=follow?chat.scrollHeight:top;
}
async function closeCamera(reason){++cameraTicket;cameraPending=false;cameraHandedOver=false;const old=camera;camera=null;old?.getTracks().forEach(t=>t.stop());window.globalWebcamStream=null;$('studio-camera').srcObject=null;$('studio-camera').hidden=true;clearMirrorFrame($('v9-camera-hold'));setBtn($('dock-camera'),'camera','开启相机');await stopTrial();$('camera-state').hidden=false;$('camera-state').textContent=reason;syncIdle();}
function openLocalCamera(){
  const ticket=++cameraTicket;cameraPending=true;cameraHandedOver=false;setBtn($('dock-camera'),'cameraOff','取消相机请求');
  if(!navigator.mediaDevices?.getUserMedia){
    cameraPending=false;setBtn($('dock-camera'),'camera','开启相机');
    notice('请用支持相机的浏览器，通过 HTTPS 或本机地址访问');return;
  }
  return navigator.mediaDevices.getUserMedia({video:{width:{ideal:1920},height:{ideal:1080},resizeMode:{ideal:'none'},facingMode:{ideal:facingMode}},audio:false}).then(async opened=>{
    if(ticket!==cameraTicket||document.hidden){opened.getTracks().forEach(t=>t.stop());return;}
    camera=opened;
    opened.getVideoTracks().forEach(t=>t.addEventListener('ended',()=>{if(camera===opened&&!cameraHandedOver)void closeCamera('设备断开或权限撤销').catch(error=>notice(error.message));},{once:true}));
    try{const track=opened.getVideoTracks()[0],zoom=track?.getCapabilities?.().zoom;if(Number.isFinite(zoom?.min))await track.applyConstraints({...track.getConstraints(),advanced:[{zoom:zoom.min}]});}catch{/* Optional device zoom must not prevent local preview. */}
    if(ticket!==cameraTicket||document.hidden||camera!==opened){opened.getTracks().forEach(t=>t.stop());return;}
    const video=$('studio-camera');video.srcObject=opened;video.hidden=false;setBtn($('dock-camera'),'cameraOff','关闭相机');$('camera-state').hidden=false;$('camera-state').textContent='本机相机预览';mediaMirror();syncIdle();
  }).catch(error=>{if(ticket===cameraTicket){notice(error.message);clearMirrorFrame($('v9-camera-hold'));setBtn($('dock-camera'),'camera','开启相机');syncIdle();}}).finally(()=>{if(ticket===cameraTicket)cameraPending=false;});
}
async function toggleCamera(){
  if(camera||cameraPending||cameraHandedOver)return closeCamera('本地相机已关闭');
  void openLocalCamera();
}
async function pauseLocalCameraForRtc(){
  if(!camera)return;
  retainLocalPreview();
  cameraHandedOver=true;
  const old=camera;camera=null;
  old.getTracks().forEach(t=>t.stop());
  window.globalWebcamStream=null;
  $('studio-camera').srcObject=null;
  syncIdle();
}
async function restoreLocalCameraAfterRtc(){
  if(!cameraHandedOver)return;
  cameraHandedOver=false;
  if(!document.hidden&&$('view-studio').classList.contains('active'))await openLocalCamera();
  else{
    setBtn($('dock-camera'),'camera','开启相机');
    $('studio-camera').hidden=true;
    clearMirrorFrame($('v9-camera-hold'));
    syncIdle();
  }
}
function trialDurationOptions(){
  const durations=[[30,'30 秒'],[60,'60 秒'],[120,'120 秒'],[300,'300 秒']];
  return config?.public_profile?durations:[[0,'手动结束（不自动限时）'],...durations];
}
const trialStageNames={
  requested:'确认开始试衣',local_ready:'本机检查和引擎加载完成',sdk_ready:'视频 SDK 已就绪',
  room_created:'Vidu 房间已创建',remote_open:'已连接 Vidu 控制服务器',not_ready:'Vidu 提示渲染器仍在预热',
  control_ready:'Vidu 控制通道已就绪',
  rtc_joined:'已加入 RTC 频道',camera_preview:'RTC 已打开相机预览',publish_requested:'已请求发布相机视频',
  rtc_reconnecting:'RTC 正在重连',rtc_reconnected:'RTC 已恢复连接',
  video_published:'RTC 已确认相机视频发布',camera_sending:'已发送相机视频数据',renderer_online:'已找到 Vidu 渲染端',
  renderer_camera:'Vidu 已通告换装视频轨道',renderer_recheck:'已在同一会话复核订阅',
  renderer_recheck_after_reconnect:'RTC 重连后已复核订阅',
  renderer_subscribed:'已订阅 Vidu 视频',renderer_receiving:'已收到 Vidu 视频数据',
  first_frame:'已解码并显示首帧',first_frame_timeout:'等待首帧超时',
  provider_render_error:'Vidu 云端渲染失败',provider_ended:'Vidu 结束会话',
};
function trialDiagnosticsKey(){
  return 'fitvision:vidu-startup:'+(account?.user_id||'workspace');
}
const switchStageNames={saved:'已保存搭配',permitted:'已取得换装许可',image_ready:'参考图已就绪',sent:'浏览器已发送换装指令'};
function startSwitchDiagnostics(){
  const key=trialDiagnosticsKey()+':switch';
  const trace={startedAt:Date.now(),stages:{}},start=performance.now();
  return stage=>{
    trace.stages[stage]=Math.round(performance.now()-start);
    try{sessionStorage.setItem(key,JSON.stringify(trace));}catch{/* Optional timings only. */}
  };
}
function showTrialDiagnostics(){
  let trace,change;
  try{
    trace=JSON.parse(sessionStorage.getItem(trialDiagnosticsKey()));
    change=JSON.parse(sessionStorage.getItem(trialDiagnosticsKey()+':switch'));
  }catch{/* Storage may be unavailable. */}
  const stages=Object.entries(trace?.stages||{}).filter(([key,time])=>Object.hasOwn(trialStageNames,key)&&Number.isFinite(time));
  if(!stages.length){modal('试衣连接诊断','<p>此标签页还没有试衣连接记录。</p>');return;}
  const rows=stages.map(([key,ms])=>`<li><strong>${(ms/1000).toFixed(1)} 秒</strong> · ${e(trialStageNames[key])}</li>`).join('');
  const recent=change?.startedAt>=trace.startedAt?Object.entries(change.stages||{})
    .filter(([key,time])=>Object.hasOwn(switchStageNames,key)&&Number.isFinite(time))
    .map(([key,ms])=>`<li><strong>${ms} 毫秒</strong> · ${e(switchStageNames[key])}</li>`).join(''):'';
  const details=recent?`<h3>最近一次换装</h3><p class="small muted">从选择服装开始计时，不含云端出画时间。</p><ol>${recent}</ol>`:'';
  modal('试衣连接诊断',`${details}<p class="small muted">${e(new Date(trace.startedAt).toLocaleString('zh-CN'))} · 从确认开始试衣计时</p><ol>${rows}</ol>`);
}
async function startTrial(){
  if(cloudActive()){await stopTrial();return;}
  if($('dock-tryon').disabled)return;
  if(!config.external_calls_enabled){modal('实时试穿尚未开放','<p>当前实例已关闭外部能力，未连接 Vidu S2。你可以先体验本机相机预览与数字衣橱。</p>');return;}
  if(config.local_account_enabled){
    account=await request('/account');
    if(!account.username){
      modal('请先登录本机账号','<p>登录后才能使用已保存的 Vidu S2 密钥开启实时试衣。</p>',[
        {text:'关闭'},{text:'前往登录',variant:'dark',fn:()=>window.navigate('settings','provider')}
      ]);
      return;
    }
  }
  await refreshTrialRecovery();
  if(pendingTrialRecovery)return;
  if(!camera&&!cameraHandedOver){
    modal('请先开启本机相机','<p>实时换装需要开启摄像头，画面在点击「开始实时试衣」前不会上传。</p>',[
      {text:'取消'},{text:'立即开启相机',variant:'dark',fn:()=>toggleCamera()}
    ]);
    return;
  }
  const cfg=config.configured||{};
  if(!cfg.VIDU_API_KEY){
    modal('请先配置 Vidu S2 密钥','<p>前往设置页粘贴你的生数科技 Vidu API Key（vda_ 开头）即可开始实时流式换装。</p>',[
      {text:'取消'},{text:'去填写密钥',variant:'dark',fn:()=>window.navigate('settings','provider')}
    ]);
    return;
  }
  const draftRevision=draft.revision;
  const ids=slotIds(draft.slots);
  const garmentNames=ids.map(id=>items.find(x=>x.id===id)?.name).filter(Boolean);
  if(!garmentNames.length){
    modal('请先选择服装','<p>还没有挑选要试穿的服装，请先从衣橱选择至少一件。</p>',[
      {text:'取消'},
      {text:'打开衣橱选衣',variant:'dark',fn:()=>{$('dock-wardrobe')?.click();}}
    ]);
    return;
  }
  const trialDurOpts=trialDurationOptions();
  modal('开始实时试衣',`<p>确认后，摄像头视频和 <strong>${e(garmentNames.join(' + '))}</strong> 的服装参考图会发送给 Vidu S2。试衣中换件会向当前会话发送新的参考图。</p><div class="v9-live-options">
    <label>试衣时长<select id="live-trial-duration" class="form-control">${trialDurOpts.map(([n,lbl])=>`<option value="${n}" ${n===chosenDuration?'selected':''}>${lbl}</option>`).join('')}</select></label>
  </div><p class="small muted">${bootInfo?.hosted?'按选定时长每 30 秒扣 1 积分，请求失败或提前结束不自动退回。':'按秒计费。'}出画后可切换工作区。切到其他浏览器标签时仍会继续，最多 5 分钟，同时遵守本次选定的时长。可随时点击「停止试衣」。</p>`,[
    {text:'取消'},
    {text:'开始实时试衣',close:false,variant:'dark',fn:async()=>{
      chosenDuration=Number($('live-trial-duration').value);
      window.closeModal();
      const diagnosticKey=trialDiagnosticsKey();
      await trial(camera,'auto',chosenDuration,refreshTrialRecovery,{
        draftRevision,
        saveDiagnostics:trace=>{
          try{sessionStorage.setItem(diagnosticKey,JSON.stringify(trace));}catch{/* Trial can continue without storage. */}
        },
        onBeforeCameraPublish:pauseLocalCameraForRtc,
        onBeforeCameraRelease:()=>{if(cameraHandedOver)retainLocalPreview();},
        onAfterCameraRelease:restoreLocalCameraAfterRtc,
      });
    }}
  ]);
}
async function takeSnapshot(){
  const active=activeMirrorVideo();
  if(!active)throw new Error('请先开启相机再截图');
  const trial=trialState();
  if(cloudActive()&&(active.source!=='tryon'||trial.switching||trial.status!=='generating'||!trial.hasDecodedFrame))
    throw new Error('请等试衣画面稳定后再截图');
  const {video,source}=active,isRemote=source==='tryon';
  const canvas=document.createElement('canvas'),scale=Math.min(1,1920/Math.max(video.videoWidth,video.videoHeight));canvas.width=video.videoWidth*scale;canvas.height=video.videoHeight*scale;
  const ctx=canvas.getContext('2d');if(mirrored){ctx.translate(canvas.width,0);ctx.scale(-1,1);}ctx.drawImage(video,0,0,canvas.width,canvas.height);
  const blob=await new Promise((resolve,reject)=>{try{canvas.toBlob(b=>b?resolve(b):reject(new Error('截图失败')),'image/png');}catch{reject(new Error('当前视频不允许截图'));}});const url=URL.createObjectURL(blob);objectUrls.add(url);
  modal('截图预览',`<p class="small muted">${isRemote?'当前 Vidu 实时试衣画面':'当前本机相机预览（仅保存在本机）'}</p><img src="${e(url)}" style="max-width:100%;max-height:60vh;border-radius:12px" alt="当前视频截图"><p style="margin-top:10px"><a class="btn dark" href="${e(url)}" download="fitvision-${isRemote?'tryon':'local-preview'}.png">保存 PNG</a></p>`,[
    {text:'关闭'},...(looks?[{text:'加入对比',variant:'dark',fn:()=>{
      looks?.remember({source,data_uri:canvas.toDataURL('image/jpeg',.85)});
      looks?.open('compare');
    }}]:[])
  ]);
}
window.V9Live={run,click,submit,change,guardNavigation,afterNavigation,loadWardrobe,loadCharacters,get isBusy(){return busy}};
const navigateView=window.navigate;
window.navigate=(...args)=>{navigateView(...args);resumeMirrorPlayback();};
document.addEventListener('input',event=>{if(event.target.closest('#v5-role-form,#v8-tag-form,#v8-suit-form'))window.v9FormDirty=true;});
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden){resumeMirrorPlayback();return;}
  if(!window.FitVisionVTON?.canStayInBackground&&(camera||cameraPending||cameraHandedOver)){
    void closeCamera('页面隐藏，本地相机已关闭').catch(error=>notice(error.message));
  }
});
window.addEventListener('beforeunload',event=>{if(A.dirty||window.v9FormDirty||diaryChanged()){event.preventDefault();event.returnValue='';}});
window.addEventListener('pagehide',releaseImages);
// Upgrade original modal to keyboard/focus behavior without changing its geometry.
let returnFocus=null;
const oldShow=window.showModal;
window.showModal=(...args)=>{returnFocus=document.activeElement;oldShow(...args);$('modal-actions').querySelector('button')?.focus();};
const closeWithFocus=window.closeModal;window.closeModal=()=>{
  closeWithFocus();
  const hiddenRecovery=returnFocus?.closest('.v9-trial-recovery')?.hidden;
  const fallback=$('immersive').classList.contains('active')?$('full-tryon'):$('dock-tryon');
  (hiddenRecovery?(fallback.getClientRects().length?fallback:document.querySelector('.full-exit')):returnFocus)?.focus();
};
document.addEventListener('keydown',event=>{
  if(!$('modal-shade').classList.contains('show'))return;
  if(event.key==='Escape'){event.preventDefault();window.closeModal();}
  if(event.key==='Tab'){const nodes=[...$('modal-shade').querySelectorAll('button,input,select,textarea,a[href]')].filter(n=>!n.disabled&&n.getClientRects().length);const first=nodes[0],last=nodes.at(-1);if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}}
});
function mountStudioChromeOnce(){
  if(studioMounted)return;
  studioMounted=true;
  document.title='FitVision · 试衣工作台';document.querySelector('.proto-pill').textContent='FitVision';
  mountWardrobeFilters();
  mountCompanionNavigation();
  const footer=document.querySelector('.footer-note');if(footer)footer.textContent='衣橱照片与伙伴资料按账号保存，实时试衣与 AI 服务按需连接。';
  const stage=document.querySelector('.figure-stage');stage.insertAdjacentHTML('beforeend','<video id="studio-camera" autoplay muted playsinline hidden></video><canvas id="v9-camera-hold" hidden aria-hidden="true"></canvas><video id="vton-video-split" autoplay muted playsinline style="display:none;opacity:0"></video>');
  $('studio-camera').addEventListener('loadeddata',()=>{
    clearMirrorFrame($('v9-camera-hold'));
    syncIdle();
  });
  $('vton-video-split')?.addEventListener('loadeddata',updateLiteVisionHint);
  const status=$('studio-status').parentElement;status.className='v9-stream-status';status.setAttribute('role','status');document.querySelector('.mirror-top>div').append(status);
  status.insertAdjacentHTML('afterend',trialProgressMarkup+trialRecoveryMarkup('v9-recovery-hint'));
  $('immersive').insertAdjacentHTML('beforeend',trialProgressMarkup+trialRecoveryMarkup('v9-full-recovery-hint'));
  document.querySelector('#studio-shell .v9-trial-phase').id='dock-tryon-progress';
  document.querySelector('#immersive .v9-trial-phase').id='full-tryon-progress';
  stage.insertAdjacentHTML('beforeend',idleMarkup.replace('class="v9-idle"','id="v9-idle-state" class="v9-idle"'));
  $('studio-shell').insertAdjacentHTML('beforeend',`<div id="v9-outfit-strip" class="v9-outfit-strip" aria-label="当前已选搭配"></div>`);
  $('immersive').insertAdjacentHTML('beforeend',`<div id="v9-full-controls" class="v9-full-controls"><button type="button" data-action="mirror">${ico('flip')}<span>镜像</span></button><button type="button" data-action="snapshot">${ico('aperture')}<span>截图</span></button><button type="button" data-action="immersive-exit">${ico('close')}<span>退出全屏</span></button></div>`);
  const fullTryon=$('full-tryon');
  fullTryon.classList.add('v9-full-cta');
  $('v9-full-controls').lastElementChild.before(fullTryon);
  const sanitizeSuitWorkspace=()=>{
    const form=$('v8-suit-form');
    if(!form)return;
    form.querySelectorAll('[data-v8="suit-filter"][data-val="袜子"],[data-v8="suit-filter"][data-val="饰品"]').forEach(el=>el.remove());
    form.querySelectorAll('.v8-help').forEach(el=>{
      if(el.textContent.includes('鞋袜')||el.textContent.includes('饰品')){
        el.textContent='连衣裙与上装/下装互斥；外套与鞋可搭配。保存仅记录配置，不能保证云端实际还原。';
      }
    });
  };
  const v8Work=$('v8-workspace');
  if(v8Work){
    sanitizeSuitWorkspace();
    new MutationObserver(sanitizeSuitWorkspace).observe(v8Work,{childList:true});
  }
  const previewButton=document.querySelector('#studio-shell .dock [data-action="outfit-preview"]');previewButton.remove();previewButton.id='v9-closet-preview';setBtn(previewButton,'grid','整套合成预览');
  const closetImportBtn=document.createElement('button');closetImportBtn.type='button';closetImportBtn.id='v9-closet-import';closetImportBtn.dataset.action='import';setBtn(closetImportBtn,'plus','导入新服装');
  const closetBody=$('v6-closet-body'),closetTop=$('v6-closet-top');
  const placePreview=()=>{decorateCloset();if(!closetBody.contains(closetImportBtn))closetBody.append(closetImportBtn);if(!closetBody.contains(previewButton))closetBody.append(previewButton);};
  placePreview();
  new MutationObserver(placePreview).observe(closetBody,{childList:true});
  if(closetTop)new MutationObserver(decorateCloset).observe(closetTop,{childList:true});
  new MutationObserver(syncIdle).observe($('vton-video-split'),{attributes:true,attributeFilter:['style','hidden']});
  new MutationObserver(()=>{
    if(!$('immersive').classList.contains('active')&&$('v9-full-video'))$('full-figure').replaceChildren();
  }).observe($('immersive'),{attributes:true,attributeFilter:['class']});
  $('studio-status').insertAdjacentHTML('afterend','<span id="camera-state" class="small muted" hidden></span>');
  decorateStaticChrome();
  observeTrial(onTrialStateChange);
}
async function stageQueuedLook(id,revision,owner,remote){
  if(diaryChanged()||diaryPending||A.dirty||window.v9FormDirty)throw new Error('请先在工作台保存或取消正在编辑的内容');
  if(busy||$('modal-shade').classList.contains('show'))throw new Error('请先完成当前操作');
  const ownerId=()=>account?.user_id||'single';
  if(owner!==ownerId())throw new Error('账号已切换，请重新进入');
  const active=cloudActive(),before=trialState();
  const ready=()=>before.sessionId&&before.sessionId===trialState().sessionId&&trialState().status==='generating'&&trialState().hasDecodedFrame;
  if(active&&!ready())throw new Error('请等待试衣画面恢复后换装');
  busy=true;
  try{
    const change=await saveSelection('/looks/queue/'+encodeURIComponent(id)+'/apply',{
      method:'POST',headers:{'X-FitVision-Owner':owner},data:{expected_revision:revision,draft_revision:draft.revision}
    });
    if(owner!==ownerId())throw new Error('账号已切换，未提交换装');
    if(!remote){W.close();window.navigate('studio');}
    if(active){
      if(!ready())throw new Error('会话已变化，未发送新衣图');
      await syncRunningTrialOutfit(change,true);
    }else notice('已选到镜前。开始试衣前请核对衣服和时长');
  }finally{busy=false;}
}
async function switchCamera(){
  if(cloudActive()||cameraHandedOver||cameraPending)throw new Error('请先结束当前试衣或相机请求');
  const wasOn=Boolean(camera);
  if(wasOn)await closeCamera('正在切换相机');
  facingMode=facingMode==='user'?'environment':'user';
  if(wasOn)await openLocalCamera();
  return facingMode;
}
async function enterAuthenticatedWorkspace(){
  config=await request('/settings');
  chosenDuration=Number.isInteger(config.default_trial_duration)?config.default_trial_duration:60;
  mirrored=typeof config.default_mirrored==='boolean'?config.default_mirrored:true;
  if(config.local_account_enabled){
    account=await request('/account');
    await refreshAccountActivity();
  }else{
    account=null;accountActivity=[];
  }
  await loadWardrobe();await loadCharacters();await loadThreads();
  mountStudioChromeOnce();
  looks?.dispose();
  looks=bootInfo?.studio_tools?createLookRoom({
    state:()=>({items,outfits,draft,config,user:account,publicProfile:!!config?.public_profile,tags:tagRecords,
      photoPreview:!!bootInfo?.photo_preview,active:cloudActive(),role:activeCharacterId,trial:trialState(),facingMode}),
    ico,toast:notice,refresh:loadWardrobe,stage:stageQueuedLook,stop:stopTrial,
    capture:captureLiveMirrorFrame,video:activeMirrorVideo,switchCamera
  }):null;
  renderHeaderAccount();
  mediaMirror();
  decorateWardrobe();
  renderOutfitStrip();
  renderStudioAiDrawer();
  syncCameraHints();
  syncIdle();
  annotate();
  if($('view-settings')?.classList.contains('active'))window.renderSettings();
  if(config.external_calls_enabled)void refreshTrialRecovery().catch(()=>{});
}
try{
  bootInfo=await bootstrap();
  if(bootInfo.auth_required&&'BroadcastChannel' in window){
    publicAccountChannel=new BroadcastChannel('fitvision-public-account');
    publicAccountChannel.onmessage=event=>{
      if(event.data!=='changed')return;
      looks?.dispose();
      camera?.getTracks().forEach(track=>track.stop());
      A.dirty=false;
      window.v9FormDirty=false;
      if(diaryChanged())window.clearDiary();
      location.replace('/studio/');
    };
  }
  if(bootInfo.auth_required){
    account=await request('/account');
    if(!account?.authenticated){
      showAuthPortal(account?.has_users?'login':'register');
      window.V9_READY=true;document.body.classList.remove('v9-loading');
    }else{
      await enterAuthenticatedWorkspace();
      hideAuthPortal();
      window.V9_READY=true;document.body.classList.remove('v9-loading');annotate();
      const requestedView=new URLSearchParams(location.search).get('view');
      if(['studio','assistant','settings','help','wardrobe'].includes(requestedView))document.querySelector(`[data-page="${requestedView}"]`)?.click();
    }
  }else{
    await enterAuthenticatedWorkspace();
    window.V9_READY=true;document.body.classList.remove('v9-loading');annotate();
    const requestedView=new URLSearchParams(location.search).get('view');
    if(['studio','assistant','settings','help','wardrobe'].includes(requestedView))document.querySelector(`[data-page="${requestedView}"]`)?.click();
  }
}catch(error){document.body.classList.remove('v9-loading');document.querySelector('main').innerHTML=`<section class="page-card" style="padding:30px"><h2>工作室资料未能读取</h2><p>${e(error.message)}</p><p>请刷新重读；当前界面操作未开放，未显示演示成功。</p></section>`;notice('初始化未完成，请刷新重读');}
