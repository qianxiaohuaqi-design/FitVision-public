// Registered before the design's delegated handlers: persistence always goes through live APIs.
window.V9_READY=false;
const mutations=new Set(['camera','tryon','stop-global-trial','mirror','snapshot','immersive','immersive-exit','import','new-chat','send-chat','chat-stop','chat-retry','lite-send','lite-critique','clear-outfit','sample-outfit','outfit-preview','save-demo-settings','diagnose','diary-draft','diary-save','diary-delete','diary-reset','relationship-save','memory-new','role-save','trial-recovery','account-logout','idle-open-closet','thread-rename','thread-delete','thread-clear-empty','chat-starter','goto-settings-section','auth-mode','open-account-password','open-account-switch','switch-account-mode']);
for(const action of ['companion-settings','edit-persona','ask-companion-edit','review-companion-edit'])mutations.add(action);
mutations.add('remove-service-key');
function consume(event){event.preventDefault();event.stopImmediatePropagation();}
window.addEventListener('click',event=>{
  const button=event.target.closest('button');if(!button)return;
  if(!window.V9_READY){consume(event);return;}
  const d=button.dataset;
  const persistent=mutations.has(d.action)||['select','toStudio','delete','edit','favorite','outfitPick','slotRemove','roleSelect','v5UseRole','thread','diarySelect'].some(k=>k in d)||
    (d.v6&&['garment','useOutfit'].includes(d.v6))||(d.v8&&['tag-delete','suit-delete','suit-use'].includes(d.v8))||
    (d.v9Act&&['save','toggle','simulate','delete','purge','inspect','restore'].includes(d.v9Act));
  if(persistent){consume(event);const urgent=['camera','tryon','stop-global-trial','chat-stop'].includes(d.action);if(urgent)window.V9Live.click(button).catch(error=>window.toast(error.message));else window.V9Live.run(()=>window.V9Live.click(button));return;}
  if(window.V9Live.guardNavigation(button)){consume(event);return;}
  queueMicrotask(()=>window.V9Live.afterNavigation(button));
},true);
window.addEventListener('submit',event=>{
  if(!['v8-tag-form','v8-suit-form','v5-role-form','v9-account-form','v9-auth-form','v9-password-form','v9-switch-account-form'].includes(event.target.id))return;
  consume(event);if(window.V9_READY)window.V9Live.run(()=>window.V9Live.submit(event.target));
},true);
window.addEventListener('change',event=>{
  const target=event.target;
  if(target.matches('[data-v8-check-tag],#persona-select,#memory-role,#diary-role')){
    consume(event);if(window.V9_READY)window.V9Live.run(()=>window.V9Live.change(target));
  }
},true);
window.addEventListener('keydown',event=>{
  if(event.target?.id==='lite-input'&&event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&event.keyCode!==229){
    consume(event);
    const btn=document.querySelector('#studio-ai-panel [data-action="lite-send"]');
    if(window.V9_READY&&btn)window.V9Live.run(()=>window.V9Live.click(btn));
  }
},true);
