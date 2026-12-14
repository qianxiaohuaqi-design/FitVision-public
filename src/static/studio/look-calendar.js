import {e,label} from './ui.js';
import {request} from './api.js';
import {dates,shift,today,packing,wearStats} from './look-dates.js';

const dow=d=>'日一二三四五六'[new Date(d).getUTCDay()];
const opts=(choices,selected)=>choices.map(({name},i)=>`<option value="${i}" ${i===selected?'selected':''}>${e(name)}</option>`).join('');
const tabs=[['day','穿搭记录'],['week','一周计划'],['trip','旅行打包'],['stats','衣橱月报']];
export function createCalendar(ctx){
  const {action,render,dialog,state,book,previews,review,getItem,tell}=ctx;
  const q=id=>dialog.querySelector('#fv-'+id);
  const log=()=>book().calendar;
  const on=d=>log().filter(row=>row.day===d);
  let day=today(),tab='day',editing=null,choices=[],city='',scene='',weather=null,duration=5,checked=new Set(),selected={};
  const forecast=d=>weather?.days.find(w=>w.day===d);
  function conditions(d){
    const w=forecast(d);
    return w?`${w.condition} · ${w.low}–${w.high} °C · 降水概率 ${w.rain}%`:'';
  }
  function sourceOptions(){
    const {draft,outfits}=state();
    const sources=[...outfits,...book().queue.filter(row=>!row.stale)];
    if(Object.values(draft.slots).some(Boolean))sources.unshift({...draft,name:'镜前 · '+Object.values(draft.slots).filter(Boolean).map(id=>getItem(id)?.name).join(' + ')});
    const list=[],unique=new Set();
    for(const row of sources){
      const ids=Object.values(row.slots).filter(Boolean).sort();
      if(!ids.length||ids.some(id=>!getItem(id)||getItem(id).shopping_candidate)||unique.has(ids.join()))continue;
      unique.add(ids.join());list.push(review(row));
    }
    for(const item of state().items){
      if(item.category==='legacy'||item.shopping_candidate||unique.has(item.id))continue;
      list.push(review({name:'单品 · '+item.name,slots:{[item.category]:item.id}}));
    }
    return list;
  }
  function monthGrid(){
    const month=day.slice(0,7),first=month+'-01',offset=(new Date(first).getUTCDay()+6)%7;
    const days=dates(first,31).filter(d=>d.startsWith(month));
    const has=new Set(log().map(r=>r.day)),worn=new Set(log().filter(r=>r.worn).map(r=>r.day));
    return `<div class="fv-heading"><h3>${month}</h3><div class="fv-actions">${action('prev-month','上月')}${action('today','今天')}${action('next-month','下月')}</div></div>
      <div class="fv-month">${[...'一二三四五六日'].map(v=>`<small>${v}</small>`).join('')}${'<span></span>'.repeat(offset)}
      ${days.map(d=>`<button type="button" aria-label="${d} ${worn.has(d)?'穿过':has.has(d)?'计划':''}" data-fv-do="date" data-day="${d}" aria-pressed="${day===d}" class="${worn.has(d)?'worn':has.has(d)?'planned':''}">${Number(d.slice(-2))}</button>`).join('')}</div>
      <p class="fv-sub">实心点表示已穿，空心点表示待穿。按北京时间记录。</p>`;
  }
  function daily(){
    const entries=on(day);
    if(editing)choices.unshift({name:editing.name,slots:editing.slots,versions:editing.versions});
    return monthGrid()+`<div class="fv-heading"><h3>${day} · 周${dow(day)}</h3>${action('suggest','按当天情况搭配')}</div>
      ${entries.map(row=>`<article class="fv-row">${previews(row.slots)}<div class="fv-copy"><strong>${row.worn?'已穿':'计划'} · ${e(row.name)}</strong><small>${e(row.names.join(' · '))}</small>
      ${row.rating?row.rating>0?'喜欢 · ':'不合适 · ':''}${e(row.note)}</div><div class="fv-actions">
      ${!row.worn&&day<=today()?action('wore','标记实穿',`data-key="${e(row.id)}"`):''}
      ${action('edit','编辑',`data-key="${e(row.id)}"`)}${action('remove-day','删除',`data-key="${e(row.id)}"`)}</div></article>`).join('')}
      ${choices.length?`<div class="fv-heading"><h3>${editing?'修改记录':'添加搭配'}</h3>${editing?action('cancel-edit','取消编辑'):''}</div>
      <select id="fv-outfit" aria-label="选择穿搭">${opts(choices,0)}</select><div id="fv-day-preview">${previews(choices[0].slots)}</div>
      <div class="fv-beside"><input id="fv-note" value="${e(editing?.note||'')}" maxlength="800" placeholder="场合、舒适度或退换原因" aria-label="备注">
      <select id="fv-rating" aria-label="感受">${['不合适','未评价','喜欢'].map((s,i)=>`<option value="${i-1}" ${(editing?.rating||0)===i-1?'selected':''}>${s}</option>`).join('')}</select></div>
      <div class="fv-actions">${action('save-plan','保存为计划')}${day<=today()?action('save-worn','记录实穿','data-primary'):''}</div>`:'<p class="fv-empty">请先把自有衣服添加到衣橱。</p>'}`;
  }
  function report(){
    const {items,tags}=state(),month=day.slice(0,7),summary=wearStats(items,log(),month);
    const active=log().filter(x=>x.day.startsWith(month)&&x.worn);
    const idle=summary.filter(s=>!s.last||s.last<shift(today(),-30)).length;
    const previous=wearStats(items,log(),shift(month+'-01',-1).slice(0,7));
    function details(kind,rows=summary,inventory=false){
      const counts=new Map();
      for(const {item,month:worn} of rows){
        const n=inventory?1:worn;
        const keys=kind==='category'?[label(item.category)]:tags.filter(t=>t.kind===kind&&item.tag_ids.includes(t.id)).map(t=>t.name);
        if(n)for(const key of keys)counts.set(key,(counts.get(key)||0)+n);
      }
      return [...counts].sort((a,b)=>b[1]-a[1]).slice(0,6).map(([key,n])=>e(key)+' '+n+(inventory?' 件':' 次')).join(' · ')||'暂无记录';
    }
    return `<div class="fv-heading"><h3>${month} · 实穿 ${new Set(active.map(x=>x.day)).size} 天</h3>${action('idle-style','搭配闲置衣服')}</div>
      <p>已有 ${summary.length} 件 · 本月穿了 ${summary.filter(s=>s.month).length} 件 · 近 30 天未穿 ${idle} 件</p>
      <div class="fv-section">衣橱颜色　${details('color',summary,true)}<br>常穿类别　${details('category')}<br>常穿颜色　${details('color')}<br>常穿场合　${details('occasion')}<br>本月风格　${details('style')}<br>上月风格　${details('style',previous)}</div>
      <p class="fv-sub">按现有衣物标签和实穿记录统计。每次成本按实付价除以累计实穿次数，有价格且穿过才计算。</p>
      ${summary.map(({item,total,month:count,last,cost})=>`<article class="fv-row">${previews({item:item.id})}<div class="fv-copy">
      <strong>${e(item.name)}</strong><small>本月 ${count} 次 · 累计 ${total} 次 · ${last?'上次 '+last:'还没穿过'}</small>
      ${cost===null?'暂无单次成本':'¥'+cost.toFixed(2)+' / 次'}</div>
      ${item.category==='legacy'?'':action('item-style','围绕它搭配',`data-key="${e(item.id)}"`)}</article>`).join('')}`;
  }
  const interval=()=>dates(day,tab==='trip'?duration:7);
  function packingList(){
    const proposed=interval().filter(d=>!on(d).length&&choices[selected[d]]).map(d=>({...choices[selected[d]],day:d}));
    const {ids,empty}=packing([...log(),...proposed],day,duration);
    const left=ids.filter(id=>!checked.has(id)).length;
    const gaps=[...new Set(ids.map(id=>getItem(id)?.category))];
    const missing=[!gaps.includes('shoes')&&'鞋',!gaps.includes('dress')&&!gaps.includes('bottom')&&'下装',
      !gaps.includes('dress')&&!gaps.includes('top')&&'上装',interval().some(d=>forecast(d)?.rain>=50)&&'雨具'].filter(Boolean);
    return `<div class="fv-heading"><h3>行李 · ${ids.length} 件，待装 ${left} 件</h3>${action('pack-export','下载清单',ids.length?'':'disabled')}</div>
      <p class="fv-sub">同一件只需带一次。包括预选的搭配，勾选状态保留在本页。</p>
      ${empty.length?`<p>待安排 · ${empty.map(d=>d.slice(5)).join('、')}</p>`:''}
      ${missing.length?`<p>记得检查 · ${missing.join('、')}</p>`:''}
      ${ids.map(id=>`<label class="fv-row"><input type="checkbox" data-pack="${e(id)}" ${checked.has(id)?'checked':''}>${previews({id})}<span class="fv-copy">${e(getItem(id)?.name||'此单品已移除，请复查日历')}</span></label>`).join('')}`;
  }
  function schedule(){
    return `<div class="fv-heading"><h3>${tab==='trip'?'旅行安排':'从所选日期起安排七天'}</h3>
      ${tab==='trip'?`<label>天数 <select aria-label="行程天数" id="fv-duration">${Array.from({length:31},(_,n)=>`<option ${n+1===duration?'selected':''}>${n+1}</option>`).join('')}</select></label>`:''}
      ${action('auto','预排空白日期')}</div>
      <p class="fv-sub">优先轮换已有套装和试衣清单中的搭配，保留已记录的日期。可逐日调整再保存。</p>
      ${interval().map(d=>`<div class="fv-row"><div class="fv-copy"><strong>${d.slice(5)} 周${dow(d)}</strong>
        <small>${e(conditions(d))}</small>${on(d).map(r=>`<p>${r.worn?'已穿':'计划'} · ${e(r.name)}</p>${previews(r.slots)}`).join('')}</div>
        ${on(d).length?'':`<div class="fv-copy"><select data-plan="${d}" aria-label="${d} 的搭配"><option value="">先留空</option>${opts(choices,selected[d])}</select>
        <div data-preview="${d}">${previews(choices[selected[d]]?.slots)}</div></div>`}
        ${action('date','查看',`data-day="${d}"`)}</div>`).join('')}
      <div class="fv-actions">${action('bulk','保存选定计划','data-primary')}</div>
      ${tab==='trip'?`<section id="fv-pack">${packingList()}</section>`:''}`;
  }
  function draw(){
    choices=sourceOptions();
    render('穿搭日历',`<nav class="fv-actions" aria-label="日历工具">${tabs.map(([key,text])=>action('tab',text,`data-key="${key}" ${tab===key?'data-primary aria-current="true"':''}`)).join('')}</nav>
      <div class="fv-beside fv-when"><input type="date" min="1900-01-01" max="9999-10-31" aria-label="日期" value="${day}" id="fv-day">
      ${tab==='stats'?'':`<input id="fv-scene" maxlength="50" placeholder="场合或天气" aria-label="场合或天气" value="${e(scene)}">`}</div>
      ${tab==='stats'?'':`<details class="fv-section" ${tab==='trip'?'open':''}><summary>${weather?e(weather.place+' · '+(conditions(day)||'暂时没有当天预报')):'天气参考 · 可选'}</summary>
      <div class="fv-beside"><input id="fv-city" aria-label="城市" placeholder="城市或目的地" value="${e(city)}" maxlength="50">${state().publicProfile||!state().config.external_calls_enabled?'':action('weather','查询七天天气')}</div>
      <p class="fv-sub">${state().publicProfile||!state().config.external_calls_enabled?'这里可以记录目的地，天气请填在上方场合栏。':'也可以手填天气。在线查询仅发送城市，不使用定位。天气数据来自 <a href="https://open-meteo.com/" rel="noreferrer" target="_blank">Open-Meteo</a>。'}</p></details>`}
      ${tab==='day'?daily():tab==='stats'?report():schedule()}`);
    q('day').onchange=ev=>{if(ev.target.value&&ev.target.validity.valid)move(ev.target.value);};
    if(q('scene'))q('scene').oninput=ev=>{scene=ev.target.value;};
    if(q('city'))q('city').oninput=ev=>{if(city!==ev.target.value){city=ev.target.value;weather=null;ev.target.closest('details').querySelector('summary').textContent='天气参考 · 可选';}};
    if(q('outfit'))q('outfit').onchange=ev=>{q('day-preview').innerHTML=previews(choices[+ev.target.value].slots);};
    if(q('duration'))q('duration').onchange=ev=>{duration=+ev.target.value;draw();};
    dialog.querySelectorAll('[data-plan]').forEach(select=>select.onchange=()=>{
      const d=select.dataset.plan;
      if(select.value==='')delete selected[d];else selected[d]=+select.value;
      dialog.querySelector(`[data-preview="${d}"]`).innerHTML=previews(choices[selected[d]]?.slots);
      if(q('pack'))q('pack').innerHTML=packingList();
    });
    if(q('pack'))q('pack').onchange=ev=>{
      const {pack}=ev.target.dataset;
      if(ev.target.checked)checked.add(pack);else checked.delete(pack);
      q('pack').innerHTML=packingList();
    };
  }
  function move(d){
    if(d<'1900-01-01'||d>'9999-10-31'||d.length!==10)return;
    day=d;editing=null;draw();
  }
  async function save(path,fields){
    const result=await ctx.call('/'+path,{...fields,expected_revision:book().revision});
    ctx.setBook(result);
    if(!q('day'))return;
    editing=null;selected={};draw();tell('穿搭日历已更新');
  }
  function choose(){
    const pool=choices.map((c,i)=>({i,size:Object.keys(c.versions).length})).sort((a,b)=>b.size-a.size);
    if(!pool.length)throw new Error('请先添加自有单品');
    let use=pool.filter(p=>p.size>1||choices[p.i].slots.dress);
    if(!use.length)use=pool;
    const used=new Set(),times=new Map();
    const {tags}=state();
    const ranking=use.map(p=>{
      const {slots,versions}=choices[p.i],ids=Object.keys(versions);
      const labels=ids.map(id=>{
        const item=getItem(id);
        return [item.name,...tags.filter(t=>item.tag_ids.includes(t.id)).map(t=>t.name)].join(' ');
      }).join(' ');
      return {...p,slots,ids,labels};
    });
    let n=0;
    for(const d of interval()){
      const booked=on(d);
      if(booked.length||selected[d]!==undefined){
        for(const row of booked.length?booked:[choices[selected[d]]])Object.keys(row.versions).forEach(id=>used.add(id));
        continue;
      }
      const w=forecast(d),cold=w?w.low<=12:/冷|寒|冬|降温/.test(scene);
      const hot=w?w.high>=28:/热|高温|酷暑/.test(scene);
      function score(p){
        const repeated=p.ids.filter(id=>used.has(id)).length;
        const fit=(cold&&p.slots.outerwear?6:0)-(hot&&p.slots.outerwear?5:0);
        const rain=w?.rain>=50&&/防水|雨靴|冲锋/.test(p.labels)?3:0;
        const occasion=tags.some(t=>scene.includes(t.name)&&p.labels.includes(t.name))?4:0;
        return fit+rain+occasion+p.size+(tab==='trip'?1.5*repeated:0)-4*(times.get(p.i)||0);
      }
      let best=ranking[0];
      for(const candidate of ranking)if(score(candidate)>score(best))best=candidate;
      if(tab==='trip'&&times.size>=3&&!times.has(best.i)){
        best=ranking.filter(p=>times.has(p.i)).sort((a,b)=>score(b)-score(a))[0];
      }
      selected[d]=best.i;n++;times.set(best.i,(times.get(best.i)||0)+1);best.ids.forEach(id=>used.add(id));
    }
    draw();tell('已预选 '+n+' 天，检查后再保存');
  }
  async function handle(act,btn){
    const {key}=btn.dataset;
    const row=on(day).find(r=>r.id===key);
    if(act==='today')return move(today());
    if(act==='next-month'||act==='prev-month'){
      const base=day.slice(0,7)+'-01';
      return move(shift(base,act==='next-month'?32:-1).slice(0,7)+'-01');
    }
    if(act==='tab'){tab=key;editing=null;return draw();}
    if(act==='date'){tab='day';return move(btn.dataset.day);}
    if(act==='auto')return choose();
    if(act==='pack-export'){
      const text=[city,scene,day+' 起 '+duration+' 天',q('pack').innerText,...[...q('pack').querySelectorAll('input:checked')].map(el=>'已装 · '+el.parentElement.innerText)].join('\n');
      const url=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));
      const a=document.createElement('a');a.href=url;a.download='FitVision-'+day+'.txt';a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);return;
    }
    if(act==='weather'){
      if(!city.trim())throw new Error('请输入城市名');
      if(!confirm(`向 Open-Meteo 查询「${city}」的天气？将发送城市名称，并用该城市的公共坐标查询预报。`))return;
      const name=city;
      const result=await request('/weather',{method:'POST',data:{city:name,approved:true},signal:ctx.signal,
        headers:{'X-FitVision-Owner':state().user?.user_id||'single'}});
      if(!ctx.alive()||!btn.isConnected||city!==name)return;
      weather=result;draw();return;
    }
    if(act==='suggest'){
      const w=forecast(day);
      const hint=w?[w.low<=12?'低温，考虑保暖外套':'',w.high>=28?'天气热，考虑轻薄短袖':'',w.rain>=50?'有雨，考虑防水鞋':''].filter(Boolean).join('。'):'';
      return ctx.open('style',{scene,query:`为 ${day} 搭配。${scene} ${conditions(day)} ${hint}`});
    }
    if(act==='idle-style')return ctx.open('style','优先挑选少穿和闲置的衣服');
    if(act==='item-style')return ctx.open('style',{pins:{[getItem(key).category]:key}});
    if(act==='edit'||act==='cancel-edit'){
      editing=act==='edit'?row:null;draw();q('outfit')?.scrollIntoView({block:'center'});return;
    }
    if(act==='remove-day'&&confirm('从日历删除这条记录？'))return save('remove',{kind:'calendar',id:key});
    if(act==='wore')return save('calendar',{...review(row),day,id:key,note:row.note,rating:row.rating,worn:true});
    if(act==='save-plan'||act==='save-worn'){
      if(editing?.worn&&act==='save-plan'&&!confirm('改回计划会从统计中扣除此条实穿，继续吗？'))return;
      return save('calendar',{...choices[+q('outfit').value],day,id:editing?.id,note:q('note').value,rating:+q('rating').value,worn:act==='save-worn'});
    }
    if(act==='bulk'){
      const days=interval().filter(d=>!on(d).length&&choices[selected[d]]).map(d=>({...choices[selected[d]],day:d,note:[scene,conditions(d)].filter(Boolean).join(' · ')}));
      if(!days.length)throw new Error('请先为至少一个空白日期选择搭配');
      return save('plan',{days});
    }
  }
  return {open(){draw();},handle,leave(){selected={};editing=null;choices=[];},dispose(){checked.clear();weather=null;}};
}
