import {request} from './api.js';
import {e} from './ui.js';

const panels=[
  ['style','sparkles','帮我搭配','用衣橱里的衣服搭一套，或参考灵感图'],
  ['queue','hanger','试衣清单','选好想试的衣服，按顺序换装'],
  ['compare','layers','对比与画报','对比截图、保存历史、听取伙伴建议'],
  ['shopping','heart','购物与心愿单','挑选新衣，先和常穿的单品搭一搭'],
  ['intake','upload','智能录入','批量整理衣服和单品资料'],
  ['calendar','calendar','穿搭日历','记录实穿，安排下周与旅行穿搭'],
  ['remote','phone','双屏遥控','从手机或另一扇窗口控制本场试衣'],
  ['mirror','maximize','魔镜设置','调整相机、倒计时和远距离控制'],
  ['assistant','users','外部助手','授权桌面助手查询衣橱和准备搭配'],
  ['share','layers','好友帮选','邀请朋友挑一套，或输入收到的邀请码'],
  ['photo','camera','高清静态试穿','用本人照片和选定的衣服生成效果图'],
];
const valid=item=>['top','bottom','outerwear','dress','shoes'].includes(item.category);
const ids=slots=>Object.values(slots||{}).filter(Boolean);
const action=(key,text,extra='')=>`<button type="button" class="btn" data-fv-do="${key}" ${extra}>${text}</button>`;
const entry=(key,text)=>`<button type="button" class="btn" data-fv-open="${key}">${text}</button>`;

export function createLookRoom(api){
  const owner=api.state().user?.user_id||'single', abort=new AbortController(),signal=abort.signal;
  let book={revision:0,queue:[],calendar:[]},pending=false,generation=0,selection=-1;
  let page='menu',panel=null,locked=false;
  const modules=new Map(), shots=[];
  const dialog=document.createElement('dialog');
  dialog.id='fv-room';dialog.className='fv-room';dialog.setAttribute('aria-labelledby','fv-title');
  document.body.append(dialog);
  const tool=document.createElement('button');
  tool.type='button';tool.id='fv-tools';tool.className='iconbtn';
  tool.title='穿搭工具';tool.setAttribute('aria-label','穿搭工具');
  tool.innerHTML=api.ico('tools')+'<span>穿搭工具</span>';
  document.querySelector('.header-right [data-page="settings"]').before(tool);
  const alive=()=>!signal.aborted&&(api.state().user?.user_id||'single')===owner;
  const ensure=()=>{if(!alive())throw new Error('账号已变化，请重新进入');};
  const call=async(path='',data,method=data?'POST':'GET')=>{
    ensure();
    const result=await request('/looks'+path,{method,data,signal,headers:{'X-FitVision-Owner':owner}});
    ensure();return result;
  };
  function state(){
    const data=api.state(),entries=book.queue.filter(o=>!o.stale);
    const slots=entries[selection]?.slots;
    const match=slots&&Object.keys(slots).every(k=>data.draft.slots[k]===slots[k]);
    return {...data,queue:entries.map(({id,name})=>({id,name})),index:match?selection:-1};
  }
  function setBook(next){
    if(next.revision<book.revision)return;
    const selected=state().queue[state().index]?.id;
    book=next;selection=state().queue.findIndex(row=>row.id===selected);
    counter();
  }
  function counter(){
    tool.title=`穿搭工具 · ${state().queue.length} 套待试 · ${shots.length} 张对比`;
    const quick=document.querySelector('#fv-queue-shortcut');
    if(quick)quick.textContent=`试衣清单 · ${state().queue.length}`;
  }
  async function reload(){setBook(await call());}
  const getItem=id=>api.state().items.find(item=>item.id===id);
  function review(body){
    const versions={},names=[];
    for(const id of ids(body.slots)){
      const item=getItem(id);
      if(!item||body.versions&&body.versions[id]!==item.revision)throw new Error('衣服已变更，请重新选择');
      versions[id]=item.revision;names.push(item.name);
    }
    return {name:(body.name||names.join(' + ')).slice(0,120),slots:body.slots,versions};
  }
  async function enqueue(body){
    if(!book.revision)await reload();
    setBook(await call('/queue',{...review(body),expected_revision:book.revision}));
    tell('已加入试衣清单');
  }
  function tell(text){
    if(!alive())return;
    const region=dialog.querySelector('[role=status]');
    if(dialog.open&&region){region.textContent=text;region.hidden=false;}
    else api.toast(text);
  }
  function render(title,content){
    if(!alive()||page==='closed')return;
    const isMenu=page==='menu';
    dialog.classList.toggle('fv-compact',isMenu);
    dialog.innerHTML=`<header><div>${isMenu?'':action('menu',api.ico('arrowLeft'),'aria-label="返回穿搭工具"')}<h2 id="fv-title">${e(title)}</h2></div><div>${api.state().active?action('stop','停止试衣'):''}${action('close',api.ico('close'),'aria-label="关闭"')}</div></header><p role="status" hidden></p><div class="fv-scroll">${content}</div>`;
    if(!dialog.open)dialog.showModal();
    dialog.querySelector('button[data-fv-do="close"]').focus({preventScroll:true});
  }
  function menu(){
    const {user,publicProfile,photoPreview}=state();
    const visible=panels.filter(([key])=>{
      if(key==='photo')return photoPreview&&!publicProfile;
      if(key==='share')return !!user;
      if(key==='assistant')return !publicProfile&&user;
      return true;
    });
    render('穿搭工具',`<div class="fv-menu">${visible.map(([key,icon,name,sub])=>`<button type="button" data-fv-open="${key}">${api.ico(icon)}<span><strong>${name}</strong><small>${sub}</small></span>${api.ico('arrowUpRight')}</button>`).join('')}</div>`);
  }
  function previews(slots){
    return `<div class="fv-pieces">${ids(slots).map(id=>getItem(id)).filter(Boolean).map(item=>`<img src="${e(item.image_url)}" title="${e(item.name)}" alt="${e(item.name)}">`).join('')}</div>`;
  }
  function queue(){
    const {draft,outfits,items}=api.state();
    const own=items.filter(valid);
    render('试衣清单',`<div class="fv-add">
      <div>${previews(draft.slots)}<strong>${ids(draft.slots).length?'当前搭配':'从单品或套装开始'}</strong></div>
      ${action('add','加入当前搭配',`data-fv-add="draft" ${ids(draft.slots).length?'':'disabled'}`)}
      <div class="fv-beside"><select aria-label="选择套装或单品" id="fv-add-id"><option value="">选择套装或单品</option>${outfits.map((o,i)=>`<option value="o${i}">套装 · ${e(o.name)}</option>`).join('')}${own.map((o,i)=>`<option value="i${i}">${o.shopping_candidate?'待购':'单品'} · ${e(o.name)}</option>`).join('')}</select>
      ${action('add-choice','加入清单')}</div></div>
      <div class="fv-heading"><h3>准备试穿 · ${book.queue.length} / 20</h3>${entry('remote','双屏遥控')}</div>
      <p class="fv-sub">加入清单不会开启相机或产生试衣费用。换装后请看到新画面再截图。</p>
      ${book.queue.map(row=>`<article class="fv-row">${previews(row.slots)}<div class="fv-copy"><strong>${e(row.name)}</strong><small>${row.stale?'衣物已变化，请移除后重新加入':e(row.names.join(' · '))}</small></div>
        <div class="fv-actions">${action('apply',api.state().active?'发送并换装':'选到镜前',`data-key="${e(row.id)}" ${row.stale?'disabled':''}`)}
        ${action('remove','移除',`data-key="${e(row.id)}"`)}</div></article>`).join('')||'<p class="fv-empty">还没有待试搭配。可以让伙伴先挑几套。</p>'}
      <div class="fv-actions">${entry('style','帮我搭配')}${entry('compare','查看对比')}</div>`);
  }
  function remember(frame){
    ensure();
    if(shots.length>=9)throw new Error('最多保留 9 张临时截图，请先整理对比页');
    shots.unshift({...frame,name:frame.source==='photo'?'高清试穿':frame.source==='tryon'?'试衣画面':'相机预览'});
    counter();tell(`已留在本页对比 · ${shots.length} 张`);return true;
  }
  let timer=0;
  const timerBtn=document.createElement('button');
  timerBtn.id='fv-timer';timerBtn.type='button';timerBtn.hidden=true;
  document.body.append(timerBtn);
  function cancelTimer(){
    clearInterval(timer);timer=0;timerBtn.hidden=true;
  }
  timerBtn.onclick=cancelTimer;
  document.addEventListener('visibilitychange',()=>{if(document.hidden)cancelTimer();},{signal});
  function countdown(seconds=3){
    if(timer){cancelTimer();return;}
    const source=api.video()?.source;
    if(!source||document.hidden)throw new Error('请先打开镜面并等待画面稳定');
    timerBtn.hidden=false;
    timerBtn.textContent=seconds+' 秒后拍摄 · 取消';
    const session=api.state().trial.sessionId;
    timer=setInterval(()=>{
      if(!alive()||api.video()?.source!==source||session!==api.state().trial.sessionId||document.hidden){
        cancelTimer();tell('镜面已变化，已取消拍摄');return;
      }
      if(--seconds){timerBtn.textContent=seconds+' 秒后拍摄 · 取消';return;}
      cancelTimer();void control('shot').catch(error=>tell(error.message));
    },1000);
  }
  async function control(action,index,remote=false){
    ensure();
    if(action==='stop'){cancelTimer();return api.stop();}
    if(pending)throw new Error('正在换装，请稍候');
    if(action==='shot'){
      if(remote&&dialog.open&&page==='compare')throw new Error('请先完成当前画面的对比');
      const {active,trial}=api.state();
      if(active&&(trial.switching||trial.status!=='generating'||!trial.hasDecodedFrame))throw new Error('试衣画面仍在切换，请等画面恢复');
      if(shots.length>=9)throw new Error('最多保留 9 张临时截图，请先整理对比页');
      const frame=api.capture();
      if(!frame)throw new Error('请先在工作台开启相机，等待画面稳定');
      if(api.state().active&&frame.source!=='tryon')throw new Error('试衣画面尚未恢复，未记录相机帧');
      return remember(frame);
    }
    const rows=state().queue;
    if(!rows.length)throw new Error('请先将衣服加入试衣清单');
    const current=state().index;
    const n=action==='select'?index:action==='prev'?(current<=0?rows.length-1:current-1):(current+1)%rows.length;
    if(!rows[n])throw new Error('这套搭配已经不在清单中');
    const row=rows[n];
    if(api.state().active&&!remote&&!confirm(`将「${row.name}」的衣图发给 Vidu 在本场换装？试衣继续，适用本场确认的计费规则。`))return false;
    const revision=book.revision;
    pending=true;
    try{
      await api.stage(row.id,revision,owner,remote);
      ensure();
      selection=n;counter();
      return true;
    }finally{pending=false;}
  }
  const bridge={...api,alive,state,enqueue,open,control:(a,i)=>control(a,i,true)};
  const context={...bridge,control,countdown,remember,signal,open,dialog,shots,action,entry,render,tell,review,previews,call,reload,setBook,
                 book:()=>book,close:()=>dialog.close(),getItem,counter};
  const modulesByKey={
    intake:async()=> (await import('./intake.js')).createIntake(bridge),
    shopping:async()=> (await import('./shopping.js')).createShopping(bridge),
    remote:async()=> (await import('./remote.js')).createRemote(bridge),
    assistant:async()=> (await import('./assistant-tools.js')).createAssistantTools(bridge),
    style:async()=> (await import('./look-style.js')).createStyle(context),
    compare:async()=> (await import('./look-compare.js')).createCompare(context),
    photo:async()=> (await import('./look-photo.js')).createPhoto(context),
    share:async()=> (await import('./look-share.js')).createShare(context),
    calendar:async()=> (await import('./look-calendar.js')).createCalendar(context),
    mirror:async()=> (await import('./look-mirror.js')).createMirror(context)
  };
  async function open(key='menu',param){
    ensure();
    const turn=++generation;
    panel?.leave?.();panel=null;page=key;
    if(key==='menu')return menu();
    await reload();
    if(turn!==generation)return;
    if(key==='queue')return queue();
    if(!modules.has(key)){
      const instance=await modulesByKey[key]();
      if(!alive()||turn!==generation){instance.dispose?.();return;}
      modules.set(key,instance);
    }
    panel=modules.get(key);
    if(['intake','shopping','remote','assistant'].includes(key)&&dialog.open)dialog.close();
    return key==='intake'&&param?panel.edit(param):panel.open(param);
  }
  async function handle(button){
    if(button.dataset.fvOpen)return open(button.dataset.fvOpen);
    const {fvDo:act,key}=button.dataset;
    if(act==='menu')return open();
    if(act==='add'||act==='add-choice'){
      const {draft,outfits,items}=api.state();
      const choice=dialog.querySelector('#fv-add-id').value;
      if(act==='add-choice'&&!choice)throw new Error('请先选择单品或套装');
      const selected=choice.startsWith('i')?items.filter(valid)[+choice.slice(1)]:null;
      await enqueue(act==='add'?draft:selected?{name:selected.name,slots:{[selected.category]:selected.id}}:outfits[+choice.slice(1)]);
      if(dialog.open&&page==='queue')queue();return;
    }
    if(act==='remove'){
      setBook(await call('/remove',{expected_revision:book.revision,id:key,kind:'queue'}));
      if(dialog.open&&page==='queue')queue();
      return;
    }
    if(act==='apply'){
      if(await control('select',state().queue.findIndex(r=>r.id===key)))dialog.close();
      return;
    }
    return panel?.handle?.(act,button);
  }
  function launch(task){
    if(locked||!alive())return;
    locked=true;
    Promise.resolve().then(task).catch(async error=>{
      if(!alive())return;
      if(['REVISION_CONFLICT','GARMENTS_CHANGED','LOOK_SCOPE_CHANGED'].includes(error.code)){
        try{await api.refresh();await reload();if(dialog.open&&page==='queue')queue();}catch{}
      }
      tell(error.message||'操作未完成，请刷新');
    }).finally(()=>{locked=false;});
  }
  tool.addEventListener('click',()=>launch(()=>open()));
  dialog.addEventListener('click',ev=>{
    const btn=ev.target.closest('button');
    if(!btn||btn.disabled)return;
    if(btn.dataset.fvDo==='close'){endPanel();dialog.close();return;}
    if(btn.dataset.fvDo==='stop'){void api.stop().catch(err=>tell(err.message));return;}
    launch(()=>handle(btn));
  });
  function endPanel(){
    generation++;panel?.leave?.();panel=null;page='closed';dialog.replaceChildren();
  }
  dialog.addEventListener('cancel',endPanel);
  dialog.addEventListener('close',()=>{
    if(!dialog.open&&!['intake','shopping','remote','assistant','closed'].includes(page))endPanel();
  });
  window.addEventListener('pagehide',()=>{shots.length=0;modules.forEach(m=>m.suspend?.());},{signal});
  void reload().catch(()=>{});
  return {
    open:(key,param)=>launch(()=>open(key,param)),control,countdown,remember,
    syncTrial:()=>modules.get('remote')?.observe?.(),
    dispose(){
      abort.abort();generation++;modules.forEach(m=>m.dispose?.());shots.length=0;
      cancelTimer();timerBtn.remove();dialog.close();dialog.remove();tool.remove();
    }
  };
}
