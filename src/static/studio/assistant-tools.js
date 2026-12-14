import {request} from './api.js';
import {e,label} from './ui.js';

export function createAssistantTools(bridge){
  const owner=bridge.state().user?.user_id;
  const abort=new AbortController();
  if(!document.querySelector('link[data-assistant-tools]')){
    const link=document.createElement('link');
    link.dataset.assistantTools='';
    link.rel='stylesheet';
    link.href=new URL('./assistant-tools.css',import.meta.url).href;
    document.head.append(link);
  }
  const dialog=document.createElement('dialog');
  dialog.className='assistant-tools';
  dialog.setAttribute('aria-labelledby','assistant-tools-title');
  document.body.append(dialog);
  const find=selector=>dialog.querySelector(selector);
  let generation=0,timer,busy=false,items=[];
  const alive=()=>!abort.signal.aborted&&bridge.alive()&&bridge.state().user?.user_id===owner;
  const call=(suffix='',method='GET',data)=>request('/assistant/grants'+suffix,{
    method,data,signal:abort.signal,headers:{'X-FitVision-Owner':owner}
  });
  const checked=()=>[...dialog.querySelectorAll('[data-pick]:checked')];
  function update(){
    const selected=checked().length;
    const picks=[...dialog.querySelectorAll('[data-pick]')].filter(x=>!x.parentElement.hidden);
    const count=picks.filter(x=>x.checked).length;
    find('[data-all]').checked=!!count&&count===picks.length;
    find('[data-all]').indeterminate=count>0&&count<picks.length;
    find('[data-all]').disabled=!picks.length;
    find('[data-count]').textContent='已选 '+selected+' / '+items.length+' 件';
    find('[data-authorize]').disabled=busy||!selected||selected>500||!/^[0-9]{8}$/.test(find('[name=code]').value);
  }
  function message(text){
    find('[role=status]').textContent=text;
  }
  function showGrants(entries){
    const target=find('[data-grants]');
    target.innerHTML=entries.length?entries.map(grant=>`
      <div class="assistant-tools-row">
        <div><strong>助手 · ${e(grant.id.slice(-4))}</strong>
          <small>${grant.count} 件 · ${grant.can_add?'可添加搭配':'仅查询'} · ${new Date(Date.now()+grant.expires_in*1000).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})} 到期</small></div>
        <button type="button" data-revoke="${e(grant.id)}">撤销</button>
      </div>`).join(''):'<p>目前没有生效的授权</p>';
  }
  async function sync(){
    const turn=generation;
    try{
      const result=await call();
      if(turn===generation&&alive()&&dialog.open)showGrants(result.grants);
    }catch(error){
      if(turn===generation&&alive()&&dialog.open)message(error.message);
    }
  }
  async function submit(revoke){
    if(busy||!alive())return;
    const turn=++generation;
    busy=true;
    update();
    try{
      if(revoke){
        await call('/'+encodeURIComponent(revoke),'DELETE');
      }else{
        const selected=checked().map(x=>items[Number(x.dataset.pick)]);
        const scope=Object.fromEntries(selected.map(x=>[x.id,x.revision]));
        await call('','POST',{code:find('[name=code]').value,scope,can_add:find('[name=add]').checked,approved:true});
      }
      if(turn===generation&&alive()&&dialog.open){
        message(revoke?'已撤销授权，后续访问已停止。':'已授权 15 分钟，请让助手重新查询。');
        if(!revoke){
          find('form').reset();
          for(const el of dialog.querySelectorAll('[data-pick]'))el.parentElement.hidden=false;
          if(find('[data-empty]'))find('[data-empty]').hidden=true;
        }
        await sync();
      }
    }catch(error){
      if(turn===generation&&alive()&&dialog.open)message(error.message);
    }finally{
      busy=false;
      if(alive()&&dialog.open)update();
    }
  }
  function open(){
    if(!owner||!alive()||bridge.state().publicProfile)return;
    ++generation;
    items=bridge.state().items.filter(row=>!row.shopping_candidate&&['top','dress','bottom','outerwear','shoes'].includes(row.category));
    dialog.innerHTML=`
      <header><h2 id="assistant-tools-title">外部助手</h2><button type="button" data-close aria-label="关闭">${bridge.ico('close')}</button></header>
      <section class="assistant-tools-content">
        <h3>已授权的助手</h3><div data-grants aria-live="polite"><p>正在核对授权…</p></div>
        <form autocomplete="off">
          <h3>连接本机助手</h3>
          <p>在已配置 FitVision 工具的桌面助手中查询衣橱，再输入它返回的 8 位配对码。只接受你刚刚主动发起的请求。</p>
          <input name="code" type="text" required inputmode="numeric" maxlength="8" pattern="[0-9]{8}" placeholder="配对码" aria-label="配对码">
          <div class="assistant-tools-row"><label><input type="checkbox" data-all>全选当前结果</label><small data-count></small></div>
          ${items.length?`<input type="search" name="filter" placeholder="按名称筛选单品" aria-label="按名称筛选单品">
          <div class="assistant-tools-list">${items.map((item,i)=>`
            <label><input type="checkbox" data-pick="${i}"><span>${e(item.name)}</span><small>${e(label(item.category))}</small></label>`).join('')}
            <p hidden data-empty>没有找到相符的单品</p></div>`:'<p>请先将自有单品加入衣橱。</p>'}
          <label><input type="checkbox" name="add">允许向试衣清单添加搭配</label>
          <p>助手能读取所选单品的名称、分类、标签，以及只含这些单品的套装和清单搭配的名称及组成。桌面助手可能把这些文字发给模型。不会提供图片、开启相机或启动试衣。</p>
          <button type="submit" data-authorize disabled>授权 15 分钟</button>
        </form>
      </section><div role="status"></div>`;
    if(!dialog.open)dialog.showModal();
    update();
    void sync();
    clearInterval(timer);
    timer=setInterval(()=>{if(!busy&&alive())void sync();},30000);
  }
  dialog.addEventListener('input',event=>{
    if(event.target.name==='filter'){
      const query=event.target.value.trim().toLowerCase();
      let visible=0;
      for(const el of dialog.querySelectorAll('[data-pick]')){
        el.parentElement.hidden=!items[+el.dataset.pick].name.toLowerCase().includes(query);
        if(!el.parentElement.hidden)visible++;
      }
      find('[data-empty]').hidden=!!visible;
    }
    if(event.target.hasAttribute('data-all')){
      for(const el of dialog.querySelectorAll('[data-pick]')){
        if(!el.parentElement.hidden)el.checked=event.target.checked;
      }
    }
    update();
  });
  dialog.addEventListener('submit',event=>{
    event.preventDefault();
    if(!find('[data-authorize]').disabled)void submit();
  });
  dialog.addEventListener('click',event=>{
    if(event.target.closest('[data-close]'))dialog.close();
    const button=event.target.closest('[data-revoke]');
    if(button)void submit(button.dataset.revoke);
  });
  dialog.addEventListener('close',()=>{
    if(dialog.open)return;
    clearInterval(timer);++generation;dialog.replaceChildren();items=[];
  });
  return {open,dispose(){abort.abort();clearInterval(timer);dialog.close();dialog.remove();items=[];}};
}
