import {request} from './api.js';
import {e} from './ui.js';

const categories={outerwear:'外套',top:'上装',bottom:'下装',dress:'连衣裙',shoes:'鞋'};
const shops={taobao:'淘宝 / 天猫',jd:'京东',pdd:'拼多多'};
const sizes={length:'衣长',shoulder:'肩宽',sleeve:'袖长',chest:'胸围',waist:'腰围',hip:'臀围',inseam:'内长',foot:'脚长'};
const money=n=>n==null?'未记录':'¥'+Number(n).toFixed(2);
const cardPrice=w=>money(w.status==='bought'?w.paid:w.price);
const num=s=>s===''?null:Number(s);
const date=ts=>new Date(ts*1000).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'short'});
const today=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const button=(id,text,style='',extra='')=>`<button type="button" data-shop="${id}" class="${style}" ${extra}>${text}</button>`;
const field=(key,title,value='',opts='')=>`<label>${title}<input name="${key}" value="${e(value)}" ${opts}></label>`;
const priceField=(key,title,value,extra='')=>field(key,title,value??'',`type="number" min="0" max="9999999.99" step="0.01" inputmode="decimal" ${extra}`);
const imageField=`<input type="file" name="file" accept="image/png,image/jpeg,image/webp">`;
const submit=text=>`<button type="submit" class="shopping-primary">${text}</button>`;
const photo=w=>w.image_url?`<img src="${e(w.image_url)}" alt="${e(w.name)}" loading="lazy">`:'<span class="shopping-placeholder">暂无图片</span>';
const productLink=w=>w.url?`<a href="${e(w.url)}" target="_blank" rel="noopener noreferrer">去${e(shops[w.platform]||'原平台')}查看 ↗</a>`:'';
const nameplate=w=>[shops[w.platform],w.brand,categories[w.category],w.color,w.size].filter(Boolean).join(' · ');

export function createShopping(bridge){
  if(!document.getElementById('shopping-theme')){
    const link=document.createElement('link');
    link.id='shopping-theme';link.rel='stylesheet';link.href=new URL('./shopping.css',import.meta.url);
    document.head.append(link);
  }
  const owner=bridge.state().user?.user_id||'single', controller=new AbortController();
  const dialog=document.createElement('dialog');
  dialog.id='shopping-room';
  dialog.setAttribute('aria-labelledby','shopping-title');
  document.body.append(dialog);
  const $=sel=>dialog.querySelector(sel);
  let book,active,advice,results=[],dirty=false,busy=false,pictureFile=null,urls=[],generation=0;
  let watchTimer,watchCount=0;
  const stopWatch=()=>{
    clearTimeout(watchTimer);watchCount=0;
    const button=$('[data-shop=watch]');
    if(button)button.textContent='本次看价';
  };
  const alive=()=>bridge.alive()&&!controller.signal.aborted;
  const own=()=>bridge.state().items.filter(i=>categories[i.category]&&!i.shopping_candidate);
  const api=async(path='',data,method=data?'POST':'GET',raw=false)=>{
    if(!alive())throw Error('请刷新后重新登录');
    const turn=generation;
    const value=await request('/shopping'+path,{method,data,raw,signal:controller.signal,headers:{'X-FitVision-Owner':owner}});
    if(!alive()||turn!==generation)throw Error('页面已切换');
    return value;
  };
  const refresh=async month=>{book=await api(month?'?month='+encodeURIComponent(month):'');};
  const wish=id=>'/wishes/'+encodeURIComponent(id);
  const revision=()=>({expected_revision:book.revision});
  function release(){urls.forEach(url=>URL.revokeObjectURL(url));urls=[];}
  function preview(file){const url=URL.createObjectURL(file);urls.push(url);return url;}
  function notify(text){
    const status=$('[role=status]');
    if(status)status.textContent=text;
  }
  const canLeave=()=>!dirty||window.confirm('还有未保存的修改，确定放弃吗？');
  function mount(title,html,back='home'){
    stopWatch();
    dirty=false;release();
    dialog.innerHTML=`<header><div>${back?button(back,bridge.ico('arrowLeft'),'shopping-plain','aria-label="返回"'):''}<h2 id="shopping-title">${title}</h2></div>
      <div>${bridge.state().active?button('stop','停止试衣','shopping-danger'):''}${button('close',bridge.ico('close'),'shopping-plain','aria-label="关闭"')}</div>
      </header><p role="status" aria-live="polite"></p><main>${html}</main>`;
    if(!dialog.open)dialog.showModal();
    $('[data-shop=close]').focus({preventScroll:true});
  }
  async function run(work){
    if(busy||!alive())return;
    busy=true;
    const main=$('main');
    if(main){main.inert=true; main.setAttribute('aria-busy','true');}
    notify('');
    try{await work();}
    catch(err){if(alive()){
      if(!dialog.open)bridge.toast(err.message);
      else notify(err.message+(err.code==='REVISION_CONFLICT'?' 关闭心愿单后重新打开即可重读。':''));
    }}
    finally{busy=false;if(main){main.inert=false;main.removeAttribute('aria-busy');}}
  }
  function home(){
    active=null;advice=null;pictureFile=null;results=[];
    const wanted=book.wishes.filter(w=>w.status!=='bought'),bought=book.wishes.filter(w=>w.status==='bought');
    const tracking=wanted.filter(w=>w.watch);
    const budgetLabel=book.budget==null?'设置月预算':(book.balance<0?'超出 ':'剩余 ')+money(Math.abs(book.balance));
    const renderItem=w=>`<article>
      <button type="button" data-shop="detail" data-id="${e(w.id)}">
        <span class="shopping-photo">${photo(w)}${w.reached?'<b>参考价达标</b>':''}</span>
        <strong>${e(w.name)}</strong><small>${e(nameplate(w))}</small>
        <span class="shopping-price">${cardPrice(w)}${w.status==='bought'?`<small>${w.item_id?'已购':'已移出衣橱'}</small>`:w.watch?'<small>已订阅</small>':w.item_id?'<small>试衣备选</small>':''}</span>
      </button></article>`;
    mount('购物与心愿单',`
      <div class="shopping-bar"><div><small>${e(book.month)} · 已购入柜</small><strong>${money(book.spent)}</strong></div>
      ${button('budget',budgetLabel,book.balance<0?'shopping-danger':'')}</div>
      ${tracking.length||book.notices.length?`<div class="shopping-line"><h3>价格提醒 · ${book.notices.length} 条未读</h3>${button('home','刷新')}</div>
        ${tracking.length?`<p>后台看价中 · ${tracking.length} 件，进入对应商品可随时退订。</p>`:''}
        ${book.notices.length?`<details class="shopping-notices" open><summary>最新提醒</summary>
        ${book.notices.map(n=>`<div class="shopping-line"><span>${e(n.name)}<small>${date(n.time)} · ${e(n.message)}</small></span>
          ${button('detail','查看','',`data-id="${e(n.wish_id)}"`)}</div>`).join('')}
        ${button('read','全部标为已读')}</details>`:''}`:''}
      <div class="shopping-line"><h3>想买的衣服 · ${wanted.length}</h3><div class="shopping-actions">
        ${button('search','AI 帮找') + button('new','添加商品','shopping-primary')}</div></div>
      ${wanted.length?`<div class="shopping-grid">${wanted.map(renderItem).join('')}</div>`:`<div class="shopping-empty">${bridge.ico('heart')}<h3>给心动的衣服留个位置</h3>
        <p>先存商品图或链接。想试时再和衣橱里的单品搭一搭。</p></div>`}
      ${bought.length?`<details class="shopping-bought"><summary>已购记录 · ${bought.length}</summary><div class="shopping-grid">${bought.map(renderItem).join('')}</div></details>`:''}`,'menu');
  }

  function editor(w={},image=null,back='home',quickTry=false){
    active=w.id?w:null;
    pictureFile=image;
    const fixed=!!w.item_id, lock=fixed?'disabled':'';
    mount(quickTry?'核对试衣商品':w.id?'编辑商品':'添加商品',`<form id="shopping-form" ${quickTry?'data-quick-try':''}>
      <div class="shopping-split">
        <div><div class="shopping-photo" id="shopping-preview">${photo(w)}</div>
          ${fixed?'<p>这件已加入试衣。更换图或规格前请先移除试衣备选。</p>':`<label>${quickTry?image?'更换试衣图':'试衣图（必填）':'试衣图（选填）'}${imageField}</label>
          <p>请选有权使用的单帧图片，最多 10 MiB。${bridge.state().publicProfile?'保存到服务器的个人账号。':'仅保存在当前电脑。'}</p>`}
        </div>
        <div class="shopping-fields">
          <div class="shopping-all">${field('name','商品名',w.name,'required maxlength="120" '+lock)}</div>
          <label>类别<select name="category" required ${lock}>${quickTry?'<option value="" disabled selected>请核对类别</option>':''}${Object.entries(categories).map(([k,v])=>`<option value="${k}" ${!quickTry&&w.category===k?'selected':''}>${v}</option>`).join('')}</select></label>
          ${priceField('price','当前参考价（元）',w.price)}
          ${quickTry?'<details class="shopping-all"><summary>品牌、规格与商品链接</summary><div class="shopping-fields">':''}
          ${field('brand','品牌',w.brand,'maxlength="80" '+lock)}
          ${field('color','颜色',w.color,'maxlength="40" '+lock)}
          ${field('size','尺码',w.size,'maxlength="80" '+lock)}
          ${priceField('target','目标价（元）',w.target)}
          <div class="shopping-all">
          ${field('url','商品链接（选填）',w.url,'type="url" placeholder="淘宝、京东或拼多多 HTTPS 链接" maxlength="2048" '+lock)}
          <div class="shopping-actions">${fixed?'':button('parse','识别链接')}
            ${!fixed&&book.external&&(book.integrations.jd||book.integrations.taobao)?button('lookup','从平台补全'):''}
            <small id="shopping-parse-result"></small></div>
          <p>识别仅提取平台和商品编号。保存链接不会访问商店。</p></div>
          <details class="shopping-all"><summary>商品尺寸表（厘米）</summary><div class="shopping-fields">
          ${Object.entries(sizes).map(([k,name])=>field(k,name,w.measurements?.[k],'type="number" min="0.01" max="500" step="0.01" '+lock)).join('')}</div></details>
          <div class="shopping-all">${field('notes','备注',w.notes,'maxlength="500"')}</div>
          ${quickTry?'</div></details>':''}
        </div>
      </div>
      ${quickTry?'<p>请核对图片和类别。保存到心愿单后会在衣橱创建待购备选，并加入试衣清单。不会开启相机或启动计费试衣。</p>':''}
      <div class="shopping-actions shopping-end">${submit(quickTry?'保存并加入试衣清单':w.id?'保存修改':'保存到心愿单')}</div>
    </form>`,back);
    if(image)$('#shopping-preview').innerHTML=`<img src="${preview(image)}" alt="待保存商品图">`;
  }
  function details(){
    const w=active, purchased=w.status==='bought';
    const hint=w.reached?'参考价已达到目标价':w.target==null?'可编辑目标价':'距离目标价 '+(w.price==null?'未知':money(w.price-w.target));
    const related=advice.similar;
    const quote=!purchased&&w.product_id&&w.platform!=='pdd'&&book.external&&book.integrations[w.platform];
    mount('商品与试搭',`<div class="shopping-split">
      <div><div class="shopping-photo">${photo(w)}</div>${productLink(w)}</div>
      <section><h3>${e(w.name)}</h3><small>${e(nameplate(w))}</small>
        <div class="shopping-line"><strong>${cardPrice(w)}</strong><span>${purchased?(w.purchased_on?'已购于 '+e(w.purchased_on):'购买日期未记录'):hint}</span></div>
        ${purchased&&!w.item_id?'<p>这件衣服已移出衣橱。此处保留确认购入当时的记录，不计入预算。</p>':''}
        ${!purchased&&w.target!=null?`<small>目标价 ${money(w.target)}</small>`:''}
        ${w.last_checked_at?`<small>上次查询 · ${date(w.last_checked_at)} · 商品级价格</small>`:''}
        ${w.notes?`<p>${e(w.notes)}</p>`:''}
        ${purchased?'':`<div class="shopping-actions">
          ${w.image_url?button('queue','加入试衣清单','shopping-primary'):button('edit','添加试衣图','shopping-primary')}
          ${w.image_url?button('edit','编辑'):''}${w.image_url?button('buy','确认已购'):''}
          ${w.item_id?button('release','移除试衣备选'):''}
        </div><p>加入清单会在衣橱创建待购单品。不会开启相机或开始计费。</p>`}
        <details><summary>价格记录 · ${w.history.length}</summary>
          ${w.history.slice().reverse().map(h=>`<div class="shopping-line"><span>${date(h.time)}</span><span>${h.source==='manual'?'手动记录':'平台参考价'} · ${money(h.price)}</span></div>`).join('')||'<p>保存参考价即可开始记录。</p>'}
          <p>价格变化以同一规格的记录为准，平台优惠与实际结算请回原站核对。</p>
        </details>
        <div class="shopping-actions">
          ${quote?button('check-price','查询参考价')+(w.watch?'':button('watch','本次看价')):''}
          ${!purchased?button('search-like','找相似款'):''}
          ${button('delete','移除记录','shopping-danger')}
        </div>
        ${!purchased&&w.platform&&!quote?'<p>这个链接暂不支持查价，可手动更新参考价查看提醒。</p>':''}
        ${w.watch?`<div class="shopping-line"><span>已订阅后台查价<small>${w.watch.checking?'正在核对参考价':'下次约 '+date(w.watch.next_at)} · 还可查 ${w.watch.remaining} 次<br>最迟 ${date(w.watch.expires)} 结束</small></span>${button('unsubscribe','立即退订')}</div>`:
          quote&&book.watch_enabled&&!w.reached?`<div class="shopping-line"><span>后台查价<small>${w.target==null?'编辑目标价后可以订阅。':'关闭网页后仍会查询，最多三天。'}</small></span>
          ${w.target!=null?button('subscribe','订阅此商品'):''}</div>`:''}
      </section>
    </div>
    ${purchased?'':`<h3>和我的衣服搭配</h3>
    ${advice.looks.map((look,i)=>`<div class="shopping-line"><span>${e(look.names.join(' + '))}</span>
      ${button('queue','试这套','',`data-index="${i}" ${w.image_url?'':'disabled'}`)}</div>`).join('')||'<p>衣橱里暂时没有能组合的其他品类。</p>'}
    <h3>同类旧衣与尺寸</h3>
    ${related.length?`<p>先试已有的衣服，不增加购衣支出。${advice.looks.length?'默认搭配上面的第一套。':''}</p>`:''}
    ${related.map((i,j)=>`<div class="shopping-line"><span>${e(i.name)}<small>${e(i.reasons.join(' · ')||'同类别')}</small></span>
        <span>${Object.entries(i.delta).map(([k,v])=>`${e(sizes[k])} ${v>0?'+':''}${v} cm`).join(' · ')||'缺少同项尺寸'}</span>
        ${button('owned','旧衣加入清单','',`data-index="${j}"`)}</div>`).join('')||'<p>衣橱内未找到同类单品。</p>'}
    <p>差值为新品减去旧衣的成衣尺寸，请核对商家测量方式。试穿画面无法保证合身。</p>`}`);
  }
  function budget(){
    mount('衣物预算',`<form id="shopping-budget">
      <div class="shopping-fields">${field('month','月份',book.month,'type="month" required min="1900-01" max="2099-12"')}
      ${priceField('budget','本月预算（元）',book.budget)}</div>
      <div class="shopping-line"><strong>入柜支出 · ${money(book.spent)}</strong>${submit('保存预算')}</div>
      <p>按当前衣橱的购买日期与实付价汇总，移除衣物后不再计入。清空预算可取消本月限额。</p>
      ${book.purchases.map(p=>`<div class="shopping-line"><span>${e(p.name)} <small>${e(p.on)}</small></span>${money(p.paid)}</div>`).join('')}
    </form>`);
  }


  function search(query='',platform=''){
    results=[];
    const enabled=Object.keys(shops).filter(id=>book.external&&book.integrations[id]);
    const model=bridge.state().config;
    const ai=book.external&&model?.configured?.LLM_API_KEY;
    if(typeof query!=='string')query='';
    const selected=enabled.includes(platform)?platform:enabled[0];
    const pieces=own();
    mount('AI 帮找',`
      <form id="shopping-ai">
        <label>场合、风格、预算或喜欢的款式
          <textarea name="prompt" rows="2" maxlength="600" placeholder="想添一件 300 元内的通勤开衫，配我的黑裤子">${e(query)}</textarea></label>
        <div class="shopping-fields"><label>以图找款（选填）${imageField}</label>
        <div id="shopping-inspiration"></div></div>
        ${pieces.length?`<details><summary>参考我的衣服 · 最多 12 件</summary><div class="shopping-checks">
        ${pieces.map(w=>`<label><input type="checkbox" name="owned" value="${e(w.name.slice(0,120))} · ${e(categories[w.category])}">${e(w.name)}</label>`).join('')}</div></details>`:''}
        <p>${ai?'使用 '+e(model.llm_model)+' 分析需求和选中的单品，提炼找款关键词。':'配置并启用 AI 穿搭顾问后，可从照片提取搜索词。'}不会自动向购物平台提交。</p>
        <div class="shopping-actions"><button type="submit" ${ai?'':'disabled'}>请伙伴推荐</button></div>
        <p id="shopping-reason" aria-live="polite"></p>
      </form>
      <form id="shopping-search">
        <h3>搜索商品</h3><div class="shopping-fields">
        ${field('query','关键词',query.slice(0,180),'maxlength="180" required')}
        ${priceField('max_price','预算上限（元）')}
        <label>购物平台<select name="platform">${Object.entries(shops).map(([id,title])=>`<option value="${id}" ${enabled.includes(id)?'':'disabled'} ${selected===id?'selected':''}>${title}${enabled.includes(id)?'':' · 未接入'}</option>`).join('')}</select></label>
        <div class="shopping-actions shopping-end"><button type="submit" class="shopping-primary" ${enabled.length?'':'disabled'}>确认搜索</button></div>
        </div>
        <p>${enabled.length?'结果可能包含推广链接。参考价未核实具体颜色、尺码和优惠条件。':'尚无可用的购物接口。可以先保存商品图和原链接。'}</p>
        <div class="shopping-actions">${button('new','手动添加商品')}</div>
      </form>
      <div id="shopping-results"></div>`);
  }
  function listResults(){
    $('#shopping-results').innerHTML=results.map((r,i)=>`<div class="shopping-line" data-result="${i}">
      <span>${e(r.name)}<small>${e(shops[r.platform])} · ${money(r.price)}${r.image_token?'':' · 试衣需自选图片'}</small>${productLink(r)}</span>
      <div class="shopping-actions">${button('try-card','试这件','shopping-primary',`data-index="${i}"`)}
      ${button('collect','收入心愿单','',`data-index="${i}"`)}
      ${r.image_token?button('collect-image','选用商品图','',`data-index="${i}"`):''}</div></div>`).join('')||'<p>没有匹配商品，请调整关键词或预算。</p>';
    $('#shopping-results').scrollIntoView({block:'nearest'});
  }
  async function lookup(query,platform,max_price=null){
    if(!window.confirm(`将「${query}」${max_price!=null?'和预算上限 '+money(max_price):''}发送至${shops[platform]}查询？可能占用平台调用额度。`))return;
    return (await api('/search',{query,platform,max_price,confirm:true})).results;
  }
  async function buyer(form){
    const source=new FormData(form),file=source.get('file');
    const prompt=source.get('prompt').trim(),selected=source.getAll('owned');
    const candidates=[...dialog.querySelectorAll('#shopping-results [data-result]')]
      .filter(row=>row.getClientRects().length&&getComputedStyle(row).visibility==='visible')
      .map(row=>results[Number(row.dataset.result)]).filter(Boolean).slice(0,12)
      .map(r=>`${r.name} · ${money(r.price)}`);
    if(!prompt&&!file?.size)throw Error('请描述需求或选择一张灵感图');
    if(selected.length>12)throw Error('请最多勾选 12 件衣服');
    const data=new FormData(),config=bridge.state().config;
    const review=[`本次发送至 ${config.llm_model}，可能计费。请核对内容。`,
      prompt&&`需求 · ${prompt}`,file?.size&&'已选的一张参考图',
      selected.length&&`已有单品 · ${selected.join('、')}`,
      candidates.length&&`当前商品 · ${candidates.length} 条\n${candidates.join('\n')}`,
      '确认发送？'].filter(Boolean).join('\n');
    if(!window.confirm(review))return;
    data.set('fields',JSON.stringify({prompt,selected,candidates,settings_revision:config.revision,confirm:true}));
    if(file?.size)data.set('file',file);
    const answer=await api('/buyer',data);
    $('#shopping-reason').textContent=answer.reason;
    const input=$('#shopping-search').elements;
    input.query.value=answer.query;
    input.max_price.value=answer.max_price??'';
    notify('请核对下方搜索词和预算。');
  }
  async function showDetail(w){
    advice=await api(wish(w.id)+'/advice');
    active=w;details();
  }
  async function queueSaved(saved){
    // The save already committed. Any retry must use the new wish ID, never resubmit the form.
    const turn=generation;
    pictureFile=null;advice=null;
    mount('已保存到心愿单','<p>正在加入试衣清单…</p>');
    try{
      await refresh(book.month);
      active=book.wishes.find(w=>w.id===saved.id);
      if(active?.revision!==saved.revision)throw Error('商品已变更，请重新核对。');
      await queue();
    }catch(error){
      if(!alive()||turn!==generation)return;
      if(!dialog.open){bridge.toast('请在穿搭工具中核对试衣清单。');return;}
      try{
        await refresh(book.month);
        const current=book.wishes.find(w=>w.id===saved.id);
        if(current)await showDetail(current);
        else home();
      }catch{
        if(!alive()||turn!==generation)return;
        mount('心愿已保存',button('home','重新打开心愿单'));
      }
      notify('已保存心愿。'+error.message+' 请核对清单后再试。');
    }
  }
  async function queue(index,useOwn=false){
    const w=active,look=advice?.looks[useOwn?0:index],versions={...look?.versions};
    const item=useOwn?advice.similar[index]:(await api(wish(w.id)+'/prepare',{...revision(),item_revision:w.item_revision})).item;
    await bridge.refresh();
    if(!useOwn){
      await refresh(book.month);
      active=book.wishes.find(x=>x.id===w.id);
    }
    versions[item.id]=item.revision;
    try{
      await bridge.enqueue({name:[item.name,...(look?.names||[])].join(' + '),slots:{...look?.slots,[w.category]:item.id},versions});
    }catch(err){
      if(alive()&&active&&advice&&!useOwn)details();
      throw Error(useOwn?err.message:`备选已保存，未能加入清单。${err.message}`);
    }
    if(!alive())return;
    dialog.close();
    await bridge.open('queue');
  }
  async function quotePrice(count){
    stopWatch();
    const prev=active.price,row=await api(wish(active.id)+'/quote',{...revision(),confirm:true});
    await refresh(book.month);
    await showDetail(book.wishes.find(x=>x.id===row.id));
    let note='参考价 '+money(row.price)+(row.reached?'，已达到目标价。':'。');
    if(prev!=null&&prev>row.price)note+='比上次低 '+money(prev-row.price)+'。';
    note+='请回原站确认所选规格和优惠。';
    if(count>1&&!row.reached&&!document.hidden&&$('[data-shop=watch]')){
      watchCount=count-1;
      $('[data-shop=watch]').textContent='停止看价';
      note+=`剩余 ${watchCount} 次，每 5 分钟查询一次。离开此页即停止。`;
      watchTimer=setTimeout(()=>{
        if(watchCount&&alive()&&dialog.open&&!document.hidden&&!busy)run(()=>quotePrice(watchCount));
        else stopWatch();
      },300000);
    }
    notify(note);
  }
  async function act(btn){
    const {shop,id,index}=btn.dataset;
    if(['home','menu','close','back-detail'].includes(shop)&&!canLeave())return;
    switch(shop){
      case 'home':await refresh(book.month);home();break;
      case 'menu':dialog.close();await bridge.open();break;
      case 'close':dialog.close();break;
      case 'new':editor();break;
      case 'edit':editor(active,null,'back-detail');break;
      case 'back-detail':details();break;
      case 'detail':await showDetail(book.wishes.find(x=>x.id===id));break;
      case 'queue':await queue(index);break;
      case 'owned':await queue(index,true);break;
      case 'budget':budget();break;
      case 'search':search();break;
      case 'search-like':search(active.name,active.platform);break;
      case 'read':
        await api('/notices/read',revision());await refresh(book.month);home();break;
      case 'subscribe':
      case 'unsubscribe':{
        const start=shop==='subscribe', w=active;
        if(start&&!window.confirm(`授权 FitVision 后台查询「${w.name}」？\n会发送商品链接到${shops[w.platform]}，可能占用平台额度。目标价 ${money(w.target)}，仅查商品级参考价，不限定颜色或尺码。\n首次约 30 分钟后，之后每 6 小时一次，最多 72 小时、12 次。关闭网页或退出账号后继续，服务重启或达到目标即停。可随时在商品页退订。`))return;
        stopWatch();
        if(start)await api(wish(w.id)+'/watch',{...revision(),confirm:true},'PUT');
        else await api(wish(w.id)+'/watch',undefined,'DELETE');
        await refresh(book.month);await showDetail(book.wishes.find(x=>x.id===w.id));
        notify(start?'已订阅，降价或达到目标价时可在心愿单查看提醒。':'已退订。已发出的查询无法撤回，结果将被丢弃。');
        break;
      }
      case 'lookup':
      case 'parse':{
        const input=$('#shopping-form [name=url]');
        if(!input.value.trim())throw Error('请先粘贴商品链接');
        const link=await api('/parse',{url:input.value});
        input.value=link.url;
        $('#shopping-parse-result').textContent=shops[link.platform]+(link.product_id?' · '+link.product_id:' · 仅保留链接');
        if(shop==='lookup'){
          if(!link.product_id||link.platform==='pdd'||!book.integrations[link.platform])throw Error('该链接不支持自动补全，请手动填写');
          const cards=await lookup(link.url,link.platform);
          if(!cards)return;
          const matches=cards.filter(x=>x.product_id===link.product_id);
          if(matches.length!==1)throw Error('没有唯一且编号完全匹配的结果，原字段未变更');
          const card=matches[0],values=$('#shopping-form').elements;
          if(!window.confirm(`用平台结果填写商品名${card.price!=null?'与参考价':''}？\n${card.name} · ${money(card.price)}`))return;
          values.namedItem('name').value=card.name;
          if(card.price!=null)values.price.value=card.price;
          dirty=true;
          if(card.image_token&&window.confirm('确认可使用商品图并从平台图床读取？将替换当前表单中的图片。')){
            pictureFile=await fetchPicture(card);
            values.file.value='';
            $('#shopping-preview').innerHTML=`<img src="${preview(pictureFile)}" alt="待保存商品图">`;
          }
        }
        break;
      }
      case 'try-card':
      case 'collect':
      case 'collect-image':{
        const card=results[index],quickTry=shop==='try-card',turn=generation;
        let file=null,hint='这件商品没有可读取的试衣图。';
        if(shop!=='collect'&&card.image_token){
          if(!window.confirm(`确认有权使用「${card.name}」的商品图，并从${shops[card.platform]}图床读取？可能占用平台额度。预览后可改选，尚不会保存或开启试衣。`))return;
          try{file=await fetchPicture(card);}
          catch(error){
            if(!quickTry)throw error;
            hint='商品图读取失败。'+error.message;
          }
        }
        if(!alive()||turn!==generation)return;
        editor(card,file,'home',quickTry);
        if(quickTry&&!file)notify(hint+' 请选择有权使用的本地图片。');
        break;
      }
      case 'watch':
      case 'check-price':{
        if(shop==='watch'&&watchCount){
          stopWatch();btn.textContent='本次看价';notify('看价已停止。');return;
        }
        const term=shop==='watch'?'现在查询一次，之后每 5 分钟查询，最多共 3 次。离开此页即停止。':'仅查询一次。';
        if(window.confirm(`发送商品链接到${shops[active.platform]}，记录同一商品编号的参考价？可能占用平台额度，未限定颜色或尺码。${term}`))await quotePrice(shop==='watch'?3:1);
        break;
      }
      case 'buy':
        mount('确认已购入',`<form id="shopping-buy"><h3>${e(active.name)}</h3>
          <p>请核实实付金额和日期。将这件衣服记入衣橱，不会向商店下单。已有备选的试衣清单需重新加入。</p>
          <div class="shopping-fields">${priceField('paid','实付金额（元）',active.price,'required')}
          ${field('on','购买日期',today(),`type="date" min="1900-01-01" max="${today()}" required`)}</div>
          <div class="shopping-actions shopping-end">${submit('转入衣橱')}</div></form>`,'back-detail');break;
      case 'release':
      case 'delete':{
        const releaseOnly=shop==='release';
        if(!window.confirm(releaseOnly?'移除待购单品并保留心愿记录？清单里的关联搭配将失效。':'移除此条心愿记录及待购单品？已购衣物仍保留。清单中的待购搭配将失效，图片可能留在存储中。'))return;
        await api(wish(active.id)+`?expected_revision=${book.revision}&candidate_only=${releaseOnly}`,null,'DELETE');
        await bridge.refresh();await refresh(book.month);home();break;
      }
    }
  }
  async function fetchPicture(card){
    const response=await api('/product-image',{token:card.image_token,confirm:true},'POST',true);
    return new File([await response.blob()],'product.png',{type:'image/png'});
  }
  async function save(form){
    const values=form.elements;
    switch(form.id){
      case 'shopping-ai':await buyer(form);return;
      case 'shopping-search':{
        const matches=await lookup(values.query.value,values.platform.value,num(values.max_price.value));
        if(matches){results=matches;listResults();}
        return;
      }
      case 'shopping-form':{
        const quickTry=form.hasAttribute('data-quick-try');
        if(quickTry){
          if(!pictureFile)throw Error('请选择有权使用的试衣图。');
          try{await $('#shopping-preview img').decode();}
          catch{throw Error('图片无法预览，请重新选择试衣图。');}
        }
        const fields={...revision(),measurements:{}};
        for(const key of ['name','category','brand','color','size','url','notes'])fields[key]=values.namedItem(key).value.trim();
        for(const key of ['price','target'])fields[key]=num(values[key].value);
        for(const key of Object.keys(sizes)){
          const val=values.namedItem(key).value;
          if(val!=='')fields.measurements[key]=Number(val);
        }
        const data=new FormData();data.set('fields',JSON.stringify(fields));
        if(pictureFile)data.set('file',pictureFile);
        const saved=await api(active?wish(active.id):'/wishes',data);
        if(quickTry)return queueSaved(saved);
        dirty=false;await refresh(book.month);home();
        notify(saved.reached?'已保存，当前记录价已达到目标。':'已保存到心愿单。');return;
      }
      case 'shopping-buy':
        await api(wish(active.id)+'/purchase',{...revision(),on:values.on.value,paid:num(values.paid.value),item_revision:active.item_revision});
        dirty=false;await bridge.refresh();await refresh(values.on.value.slice(0,7));home();notify('已转入衣橱。');return;
      case 'shopping-budget':
        await api('/budget',{...revision(),month:values.month.value,budget:num(values.budget.value)},'PUT');
        dirty=false;await refresh(values.month.value);home();return;
    }
  }
  dialog.addEventListener('click',ev=>{
    const btn=ev.target.closest('button[data-shop]');
    if(!btn)return;
    if(btn.dataset.shop==='stop'){bridge.stop().catch(err=>notify(err.message));return;}
    run(()=>act(btn));
  });
  dialog.addEventListener('submit',ev=>{ev.preventDefault();run(()=>save(ev.target));});
  dialog.addEventListener('input',ev=>{
    if(['shopping-form','shopping-budget','shopping-buy'].includes(ev.target.form?.id))dirty=true;
    if(ev.target.form?.id==='shopping-search'){
      results=[];
      $('#shopping-results').replaceChildren();
    }
  });
  dialog.addEventListener('change',ev=>{
    const input=ev.target;
    if(input.name==='month'&&input.value)run(async()=>{
      const old=$('#shopping-budget [name=budget]');
      if(num(old.value)!==book.budget&&!window.confirm('切换月份会放弃未保存的预算，继续吗？')){
        input.value=book.month;return;
      }
      try{await refresh(input.value);budget();}catch(err){input.value=book.month;throw err;}
    });
    if(input.type==='file'){
      const file=input.files[0], editing=input.form.id==='shopping-form';
      if(editing){dirty=true;pictureFile=file;}
      if(file)$(editing?'#shopping-preview':'#shopping-inspiration').innerHTML=`<img src="${preview(file)}" alt="本次选图">`;
    }
  });
  dialog.addEventListener('cancel',ev=>{if(busy||!canLeave())ev.preventDefault();});
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden&&watchCount){
      stopWatch();
      notify('已离开页面，看价已停止。');
    }
  },{signal:controller.signal});
  dialog.addEventListener('close',()=>{if(!dialog.open){generation++;stopWatch();release();pictureFile=null;active=null;results=[];dialog.replaceChildren();}});
  return {
    async open(query){
      generation++;await refresh();
      if(alive())query?search(query):home();
    },
    dispose(){generation++;stopWatch();controller.abort();release();dialog.close();dialog.remove();}
  };
}
