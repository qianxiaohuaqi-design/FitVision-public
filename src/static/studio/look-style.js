import {e,label} from './ui.js';

export async function picture(file){
  if(!file||!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>10*1024*1024)
    throw new Error('请选择 10 MB 内的 JPG、PNG 或 WebP');
  const img=await createImageBitmap(file);
  try{
    if(img.width*img.height>20000000)throw new Error('图片尺寸过大');
    const scale=Math.min(1,960/Math.max(img.width,img.height));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(img.width*scale));canvas.height=Math.max(1,Math.round(img.height*scale));
    const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(img,0,0,canvas.width,canvas.height);
    return canvas.toDataURL('image/jpeg',.84);
  }finally{img.close();}
}

export function createStyle(ctx){
  const {state,render,dialog,action,call,tell,previews,enqueue}=ctx;
  const find=sel=>dialog.querySelector(sel);
  let pool=[],pins={},results=[],keywords='',photo='',readTicket=0;
  function open(text=''){
    const initial=typeof text==='string'?{query:text}:text;
    pool=state().items.filter(i=>!i.shopping_candidate&&i.category!=='legacy');
    pins={...initial?.pins};results=[];keywords='';photo='';
    const canAI=state().config.external_calls_enabled&&state().config.configured?.LLM_API_KEY;
    const rows=pool.map((i,n)=>`<div class="fv-option" data-idx="${n}"><label>
      <input type="checkbox" ${n<100||pins[i.category]===i.id?'checked':''}>
      <img loading="lazy" alt="" src="${e(i.image_url)}"><span>${e(i.name)}<small>${label(i.category)}</small></span></label>
      ${action('pin','锁定',`data-i="${n}" aria-pressed="false"`)}</div>`).join('');
    render('帮我搭配',pool.length?`<div class="fv-beside">
      <input id="fv-occasion" maxlength="50" placeholder="场合，如通勤" aria-label="场合" value="${e(initial?.scene||'')}">
      ${action('idle','试试闲置款')}${action('use-draft','锁定当前')}</div>
      <label class="fv-label">你想怎么穿？<textarea id="fv-question" rows="2" maxlength="800" placeholder="比如明天见客户，想穿蓝衬衫和舒适的鞋">${e((initial?.query||'').slice(0,800))}</textarea></label>
      <details class="fv-section" open><summary>可参考的衣橱 <span id="fv-count"></span></summary>
      <div class="fv-beside"><input id="fv-search" type="search" placeholder="搜衣服、颜色或标签" aria-label="搜衣橱">
      ${action('visible','只选结果')}${action('all','全选')}</div>
      <p class="fv-sub">勾选可用衣服。锁定的单品会出现在每套里。</p>
      <div class="fv-scope">${rows}</div></details>
      <details class="fv-section"><summary>参考灵感图与个人偏好</summary>
      <label class="fv-label">灵感图 · 仅在确认请模型搭配时发送<input type="file" id="fv-ref" accept="image/png,image/jpeg,image/webp"></label>
      <div class="fv-beside" id="fv-ref-preview"></div>
      <label><input id="fv-persona" type="checkbox" ${state().role?'':'disabled'}>同时参考当前伙伴的人设和长期记忆</label>
      <label class="fv-label-inline"><input id="fv-feedback" type="checkbox">附选中单品的实穿次数和喜好评分，不附日期和备注</label></details>
      <div class="fv-actions">${action('local','本地试搭')}${action('find','AI 查衣橱')}${action('recommend','请伙伴搭配','data-primary')}</div>
      <p class="fv-sub">${canAI?'使用 '+e(state().config.llm_model)+' 时需确认发送范围及费用。':'本地试搭按标签和实穿记录选衣。请先在设置中启用模型，才能看图和使用 AI。'}</p>
      <div id="fv-results"></div>`:`<p class="fv-empty">衣橱里还没有自己的衣服，先添加几件吧。</p>${ctx.entry('intake','智能录入')}`);
    if(!pool.length)return;
    find('#fv-search').oninput=filter;
    find('.fv-scope').onchange=sync;
    find('#fv-ref').onchange=async ev=>{
      photo='';find('#fv-ref-preview').replaceChildren();
      const ticket=++readTicket;
      if(!ev.target.files.length)return;
      try{
        const result=await picture(ev.target.files[0]);
        if(ticket!==readTicket||!ev.target.isConnected)return;
        photo=result;
        find('#fv-ref-preview').innerHTML=`<img alt="仅供本次参考" src="${photo}">${action('drop-ref','移除图片')}`;
      }catch(err){if(ticket===readTicket)tell(err.message);}
    };
    sync();
  }
  function rows(){return [...dialog.querySelectorAll('.fv-option')];}
  function filter(){
    const words=find('#fv-search').value.toLowerCase().trim().split(/\s+/);
    rows().forEach((row,n)=>{
      const item=pool[n];
      const terms=[item.name,item.description,label(item.category),item.brand,...state().tags.filter(tag=>item.tag_ids.includes(tag.id)).map(t=>t.name)].join(' ').toLowerCase();
      row.hidden=!words.every(word=>terms.includes(word));
    });
  }
  function sync(){
    let count=0;
    rows().forEach((row,n)=>{
      const item=pool[n],checked=row.querySelector('input').checked;
      if(!checked&&pins[item.category]===item.id)delete pins[item.category];
      count+=Number(checked);
      const keep=pins[item.category]===item.id;
      const button=row.querySelector('button');
      button.setAttribute('aria-pressed',String(keep));button.textContent=keep?'已锁定':'锁定';
    });
    find('#fv-count').textContent=`${count} / ${pool.length} 件`;
  }
  function pin(i){
    const {category:key,id}=pool[i];
    if(pins[key]===id)delete pins[key];
    else{
      if(key==='dress'){delete pins.top;delete pins.bottom;}
      if(['top','bottom'].includes(key))delete pins.dress;
      pins[key]=id;rows()[i].querySelector('input').checked=true;
    }
    sync();
  }
  async function suggest(model,lookup=false){
    const scope={};
    rows().forEach((r,n)=>{if(r.querySelector('input').checked)scope[pool[n].id]=pool[n].revision;});
    const count=Object.keys(scope).length;
    if(!count)throw new Error('请先勾选可用的衣服');
    const feedback=find('#fv-feedback').checked;
    if(lookup&&!find('#fv-question').value.trim()&&!photo)throw new Error('请先描述要找的衣服，或选择一张灵感图');
    if(!model&&(photo||find('#fv-persona').checked||feedback))throw new Error('本地试搭会参考本机实穿情况。请取消附加资料或使用伙伴搭配');
    const {config,role}=state();
    const roleId=find('#fv-persona').checked?role:null;
    if(model){
      if(!config.configured?.LLM_API_KEY||!config.external_calls_enabled)throw new Error('请先在设置中启用 AI 穿搭顾问');
      if(count>100)throw new Error('请缩小范围，最多选 100 件');
      if(!confirm(`将本次要求、${count} 件衣服的名称、类别和标签${feedback?'、实穿次数和喜好评分':''}${photo?'、一张灵感图':''}${roleId?'、当前伙伴人设和记忆':''}发给 ${config.llm_model} ${lookup?'寻找单品':'生成方案'}，可能产生费用。继续吗？`))return;
    }
    const root=find('#fv-results');
    root.textContent=lookup?'正在查找衣物…':model?'伙伴正在搭配…':'正在整理已有单品…';
    let result;
    try{
      result=await call('/ideas',{scope,pins:lookup?{}:pins,task:lookup?'find':'outfit',feedback,scene:find('#fv-occasion').value.trim(),query:find('#fv-question').value.trim(),
        model,approved:model,model_revision:model?config.revision:null,role_id:model?roleId:null,images:photo?[photo]:[]});
    }finally{root.textContent='';}
    if(!root.isConnected)return;
    results=result.looks;keywords=result.keywords;
    root.innerHTML=`<div class="fv-heading"><h3>${lookup?'匹配单品':model?'伙伴推荐':'本地试搭'} · ${results.length} ${lookup?'件':'套'}</h3></div>`+
      (results.length?'':'<p>没有找到匹配的衣服，可以试试放宽条件。</p>')+
      results.map((look,n)=>`<article class="fv-row">${previews(look.slots)}<div class="fv-copy"><strong>${e(look.name)}</strong>
      <p>${e(Object.values(look.slots).filter(Boolean).map(id=>ctx.getItem(id)?.name).join(' · '))}</p>
      <small>${e(look.reason)}</small></div><div class="fv-actions">${action('refine',lookup?'围绕它搭配':'只换上衣',`data-n="${n}"`)}${action('queue-one','加入清单',`data-n="${n}"`)}${action('stage-one','选到镜前',`data-n="${n}" data-primary`)}</div></article>`).join('')+
      `<div class="fv-actions">${ctx.entry('queue','查看试衣清单')}${keywords?action('shop','找一找 '+e(keywords)):''}</div>`;
    root.scrollIntoView({block:'start'});
  }
  async function handle(act,button){
    if(act==='pin')pin(+button.dataset.i);
    if(act==='visible'||act==='all'){
      rows().forEach(row=>{row.querySelector('input').checked=act==='all'||!row.hidden;});sync();
    }
    if(act==='use-draft'){
      pins={};
      for(const id of Object.values(state().draft.slots)){
        const pos=pool.findIndex(x=>x.id===id);if(pos>=0)pin(pos);
      }
      sync();tell(Object.keys(pins).length?'已锁定当前搭配中的自有衣物':'镜前暂未选自有单品');
    }
    if(act==='idle')find('#fv-question').value='想试试闲置单品，优先选择最近少穿的衣服。';
    if(act==='drop-ref'){photo='';readTicket++;find('#fv-ref').value='';find('#fv-ref-preview').replaceChildren();}
    if(act==='local'||act==='recommend'||act==='find')return suggest(act!=='local',act==='find');
    if(act==='refine'){
      const slots=results[+button.dataset.n].slots;
      const search=button.textContent==='围绕它搭配';
      pins={};
      rows().forEach((row,n)=>{
        const item=pool[n];
        if(!search&&item.category==='dress')row.querySelector('input').checked=false;
        if(slots[item.category]!==item.id)return;
        if(!search&&['top','dress'].includes(item.category)){row.querySelector('input').checked=false;return;}
        pins[item.category]=item.id;row.querySelector('input').checked=true;
      });
      sync();find('#fv-question').focus();
      tell(search?'已锁定这件，核对需求后再次搭配':'已排除原上衣和连衣裙，锁定其余单品。请核对可选范围');
      return;
    }
    if(act==='shop')return ctx.open('shopping',keywords);
    if(act==='queue-one'||act==='stage-one'){
      const look=results[Number(button.dataset.n)];
      let row=ctx.book().queue.find(x=>!x.stale&&Object.keys(x.slots).every(k=>x.slots[k]===look.slots[k]));
      if(!row){
        await enqueue(look);
        row=ctx.book().queue.at(-1);
      }
      if(act==='stage-one'){
        const i=state().queue.findIndex(x=>x.id===row.id);
        if(await ctx.control('select',i))ctx.close();
      }else{button.disabled=true;button.textContent='已加入';}
    }
  }
  return {open,handle,leave(){photo='';readTicket++;results=[];pool=[];}};
}
