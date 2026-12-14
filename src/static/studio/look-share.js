import {request} from './api.js';
import {e} from './ui.js';

function dataUri(blob){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result);
    reader.onerror=()=>reject(new Error('画报读取失败，请重新预览'));
    reader.readAsDataURL(blob);
  });
}
const groupCode=code=>code.match(/.{4}/g).join(' ');
const expiry=seconds=>new Date(Date.now()+seconds*1000).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
const status=row=>row.vote?'已选 '+row.vote+' 号':row.claimed?'等待投票':'等待接受邀请';

export function createShare(ctx){
  const {dialog,render,action,entry,tell}=ctx;
  const owner=ctx.state().user?.user_id;
  if(!document.querySelector('link[data-fv-share]')){
    const link=document.createElement('link');
    link.dataset.fvShare='';
    link.rel='stylesheet';link.href=new URL('./look-share.css',import.meta.url).href;
    document.head.append(link);
  }
  let turn=0,url='',current=null,preview=null,timer,expiryTimer,requestAbort;
  const live=n=>n===turn&&ctx.alive()&&ctx.state().user?.user_id===owner;
  function leave(){
    turn++;
    requestAbort?.abort();
    clearInterval(timer);
    clearTimeout(expiryTimer);
    if(url)URL.revokeObjectURL(url);
    url='';current=null;preview=null;
  }
  function reset(){
    leave();
    requestAbort=new AbortController();
    return turn;
  }
  async function call(path='',method='GET',data,raw=false){
    if(!owner||!live(turn))throw new Error('请先登录账号');
    const result=await request('/shares'+path,{method,data,raw,signal:requestAbort.signal,headers:{'X-FitVision-Owner':owner}});
    return raw?result.blob():result;
  }
  const img=()=>`<img class="fv-share-image" src="${e(url)}" alt="穿搭画报，造型编号从左到右排列">`;
  const actions=row=>row.role==='owner'?action('share-revoke','撤销并删除画报',`data-key="${e(row.id)}"`):'';
  function list(rows){
    render('好友帮选',`
      <h3>接受朋友的邀请</h3>
      <p class="fv-sub">仅接受来自熟人的邀请码。打开后，只有你的账号可以查看这张受邀画报和投票。</p>
      <div class="fv-beside fv-share-claim">
        <input id="fv-share-invite" aria-label="邀请码" placeholder="16 位邀请码" maxlength="24" autocomplete="off" spellcheck="false">
        ${action('share-claim','接受邀请','data-primary')}
      </div>
      <div class="fv-heading"><h3>我的画报</h3><div class="fv-actions">${action('share-list','刷新')}${entry('compare','制作画报')}</div></div>
      <p class="fv-sub">在「对比与画报」勾选两到三张画面，邀请朋友选一套。发布 10 分钟后或服务重启时自动删除画报与投票。</p>
      ${rows.length?rows.map(row=>`<article class="fv-row">
        <div class="fv-copy">${row.role==='owner'?'我发出的':'我收到的'} · ${row.count} 套 · ${status(row)}
        <small>画报 ${e(row.id.slice(-4))} · ${expiry(row.expires_in)} 到期</small></div>
        <div class="fv-actions">${action('share-view',row.role==='reader'&&!row.vote?'查看并投票':'查看画报',`data-key="${e(row.id)}"`)}${actions(row)}</div>
      </article>`).join(''):'<p class="fv-empty">暂无有效的画报邀请</p>'}`);
  }
  async function open({blob,count}={}){
    const n=reset();
    if(!owner)throw new Error('请先登录账号');
    if(!blob){
      const data=await call();
      if(live(n))list(data.shares);
      return;
    }
    if(blob.type!=='image/png'||blob.size>8*1024*1024||![2,3].includes(count))throw new Error('请勾选两至三套，生成不超过 8 MB 的 PNG 画报');
    url=URL.createObjectURL(blob);
    render('确认分享画报',`
      ${img()}
      <h3>邀请一位朋友，从 ${count} 套里选一套</h3>
      <p class="fv-share-notice">检查画面和标题里是否有不想分享的内容。确认后，画报将暂存于${ctx.state().publicProfile?'服务器':'这台电脑'}内存 10 分钟。首个在本站用其他账号登录并输入正确邀请码的人就能看到这张画报。</p>
      <p class="fv-sub">请只私下告诉朋友。撤销可阻止后续查看，无法收回对方已保存的图片。系统不会代发邀请码。</p>
      <div class="fv-actions">${action('share-publish','确认分享并生成邀请码','data-primary disabled')}${entry('compare','返回对比')}</div>`);
    await dialog.querySelector('.fv-share-image').decode();
    if(!live(n))return;
    preview={blob,count};
    dialog.querySelector('[data-fv-do="share-publish"]').disabled=false;
  }
  function detail(row,code=''){
    current=row;
    const own=row.role==='owner';
    render(own?'朋友的选择':'帮朋友选一套',`
      ${code?`<div class="fv-share-code">
        <p>把邀请码私下告诉一位朋友</p>
        <output>${e(groupCode(code))}</output>
        <p class="fv-sub">请朋友在同一站点打开「穿搭工具 → 好友帮选」。邀请码仅在此处显示一次。</p></div>`:''}
      ${img()}
      <div class="fv-heading"><h3>${status(row)}</h3><small>画报 ${e(row.id.slice(-4))} · ${expiry(row.expires_in)} 到期</small></div>
      ${own||row.vote?'':`<p class="fv-sub">按画报从左到右选择，确认投票后不能更改。</p>
        <div class="fv-actions">${Array.from({length:row.count},(_,i)=>action('share-vote','选 '+(i+1)+' 号',`data-key="${i+1}" data-primary`)).join('')}</div>`}
      <div class="fv-actions">${action('share-list','全部邀请')}${actions(row)}</div>`);
  }
  async function show(row,code='',blob){
    const n=reset();
    expiryTimer=setTimeout(()=>{
      if(!live(n))return;
      leave();
      ctx.close();
      ctx.toast('画报邀请已到期');
    },row.expires_in*1000);
    blob=blob||await call('/'+row.id+'/image','GET',undefined,true);
    if(!live(n))return;
    url=URL.createObjectURL(blob);
    detail(row,code);
    let polling=false;
    timer=setInterval(async()=>{
      if(polling||!live(n))return;
      polling=true;
      try{
        const data=await call();
        if(!live(n))return;
        const updated=data.shares.find(x=>x.id===row.id);
        if(!updated){
          leave();requestAbort=new AbortController();list(data.shares);tell('画报已过期或被撤销');
        }else if(updated.claimed!==current.claimed||updated.vote!==current.vote){
          detail(updated);
        }
      }catch{
        if(live(n)){leave();ctx.close();ctx.toast('无法确认画报访问权限，已关闭预览');}
      }finally{polling=false;}
    },4000);
  }
  async function handle(act,button){
    const n=turn,key=button.dataset.key;
    if(act==='share-list')return open();
    if(act==='share-publish'&&preview){
      const {blob,count}=preview;
      const image=await dataUri(blob);
      if(!live(n))return;
      const row=await call('','POST',{image,count,approved:true});
      if(live(n))return show(row,row.code,blob);
    }
    if(act==='share-claim'){
      const code=dialog.querySelector('#fv-share-invite').value.replace(/[\s-]/g,'').toUpperCase();
      if(!/^[2-9A-HJ-NP-Z]{16}$/.test(code))throw new Error('请输入 16 位邀请码');
      const row=await call('/claim','POST',{code,approved:true});
      if(live(n))return show(row);
    }
    if(act==='share-view'){
      const data=await call();
      if(!live(n))return;
      const row=data.shares.find(x=>x.id===key);
      if(!row){list(data.shares);tell('画报已过期或被撤销');return;}
      return show(row);
    }
    if(act==='share-revoke'){
      if(!confirm('撤销这张画报并删除投票？已被保存的副本无法收回。'))return;
      await call('/'+key,'DELETE');
      if(live(n)){
        await open();
        if(dialog.open)tell('已撤销，朋友无法再查看画报');
      }
    }
    if(act==='share-vote'&&current){
      if(!confirm('确认投给 '+key+' 号？提交后不能更改。'))return;
      const result=await call('/'+current.id+'/vote','POST',{choice:Number(key)});
      if(live(n))detail(result);
    }
  }
  return {open,handle,leave,dispose:leave,suspend(){if(url){leave();ctx.close();}}};
}
