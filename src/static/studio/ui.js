export const e=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const categories=[['dress','连衣裙'],['outerwear','外套'],['top','上装'],['bottom','下装'],['socks','袜子'],['shoes','鞋'],['accessories','饰品']];
export const emptySlots=()=>Object.fromEntries(categories.map(([id])=>[id,id==='accessories'?[]:null]));
export const label=id=>categories.find(x=>x[0]===id)?.[1]||'旧分类';
export function heading(title,subtitle='',actions=''){return `<div class="page-heading"><div><div class="eyebrow">FITVISION · YOUR PRIVATE ATELIER</div><h1>${e(title)}</h1><p class="muted">${e(subtitle)}</p></div><div class="actions">${actions}</div></div>`;}
let toastTimer;
export function toast(message){if(window.FITVISION_TOAST)return window.FITVISION_TOAST(message);const el=document.querySelector('#toast');el.textContent=message;el.style.display='block';clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.style.display='none',5000);}
export const guard=fn=>async(...args)=>{try{return await fn(...args);}catch(error){toast(error.message||'操作未完成，请刷新重读');console.warn('FitVision operation failed',error.code||'local');}};
const submitting=new WeakSet();
export function on(selector,event,handler,root=document){root.querySelectorAll(selector).forEach(el=>el.addEventListener(event,guard(async ev=>{
  if(event!=='submit')return handler(ev,el);
  ev.preventDefault();if(submitting.has(el))return;
  submitting.add(el);const busy=el.getAttribute('aria-busy');el.setAttribute('aria-busy','true');
  const buttons=[...el.querySelectorAll('button:not([type=button]),input[type=submit]')].map(button=>[button,button.disabled]);
  buttons.forEach(([button])=>button.disabled=true);
  try{return await handler(ev,el);}finally{submitting.delete(el);if(busy===null)el.removeAttribute('aria-busy');else el.setAttribute('aria-busy',busy);buttons.forEach(([button,disabled])=>button.disabled=disabled);}
})));}
export function dialog(content,title=''){
  if(window.FITVISION_DIALOG)return window.FITVISION_DIALOG(content,title);
  const el=document.querySelector('#dialog');document.querySelector('#dialog-content').innerHTML=(title?`<h2>${e(title)}</h2>`:'')+content;
  if(!el.dataset.focusGuard){
    el.dataset.focusGuard='true';
    el.addEventListener('keydown',event=>{
      if(event.key!=='Tab')return;
      const focusable=[...el.querySelectorAll('a[href],button,input,select,textarea,[tabindex]')].filter(node=>!node.disabled&&node.tabIndex>=0&&node.getClientRects().length);
      const first=focusable[0],last=focusable.at(-1),active=document.activeElement;
      if(!first){event.preventDefault();el.focus();return;}
      if(event.shiftKey&&(active===first||!el.contains(active))){event.preventDefault();last.focus();}
      else if(!event.shiftKey&&(active===last||!el.contains(active))){event.preventDefault();first.focus();}
    });
  }
  if(!el.open)el.showModal();return el;
}
export function closeDialog(){document.querySelector('#dialog').close();}
export const button=(text,id,cls='')=>`<button type="button" data-action="${e(id)}" class="${e(cls)}">${e(text)}</button>`;
export function selected(slots,item){return item.category==='accessories'?slots.accessories.includes(item.id):slots[item.category]===item.id;}
export function toggle(slots,item){const next=structuredClone(slots);if(item.category==='accessories'){next.accessories=next.accessories.includes(item.id)?next.accessories.filter(id=>id!==item.id):[...next.accessories,item.id];}
else {next[item.category]=next[item.category]===item.id?null:item.id;if(next[item.category]){if(item.category==='dress'){next.top=null;next.bottom=null;}if(['top','bottom'].includes(item.category))next.dress=null;}}return next;}
