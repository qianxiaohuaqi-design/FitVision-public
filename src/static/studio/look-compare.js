import {e} from './ui.js';

const jpeg=frame=>frame.data_uri;
const origin=source=>({tryon:'实时试衣',photo:'高清试穿',camera:'相机预览'}[source]||'历史画面');
function loadImage(src){
  const image=new Image();
  image.src=src;
  return image.decode().then(()=>image);
}
async function poster(rows){
  const images=await Promise.all(rows.map(f=>loadImage(jpeg(f))));
  const pieces=await Promise.all(rows.map(row=>Promise.all((row.pieces||[]).map(p=>loadImage(p.url)))));
  const canvas=document.createElement('canvas');
  canvas.width=rows.length*520+60;canvas.height=pieces.some(list=>list.length)?1050:890;
  const c=canvas.getContext('2d');
  c.fillStyle='#f8f6f0';c.fillRect(0,0,canvas.width,canvas.height);
  c.fillStyle='#222520';c.font='bold 35px Georgia';c.fillText('FitVision',40,56);
  c.font='17px Arial';c.textAlign='right';c.fillText('LOOKBOOK     /     '+new Date().toLocaleDateString(),canvas.width-40,52);
  images.forEach((image,i)=>{
    const x=40+i*520;
    c.fillStyle='#eeece8';c.fillRect(x,88,500,675);
    const scale=Math.min(500/image.width,675/image.height);
    const width=image.width*scale,height=image.height*scale;
    c.drawImage(image,x+(500-width)/2,88+(675-height)/2,width,height);
    c.textAlign='left';c.fillStyle='#292b27';
    c.font='600 24px "Microsoft YaHei",sans-serif';c.fillText(rows[i].name,x,812,490);
    c.font='18px "Microsoft YaHei",sans-serif';
    c.fillText('0'+(i+1)+'   /   '+origin(rows[i].source)+(rows[i].source==='camera'?'':'效果 · 仅供参考'),x,850);
    pieces[i].forEach((item,n)=>{
      const ratio=Math.min(92/item.width,114/item.height),w=item.width*ratio,h=item.height*ratio;
      c.fillStyle='#fff';c.fillRect(x+101*n,880,94,118);
      c.drawImage(item,x+101*n+(94-w)/2,880+(118-h)/2,w,h);
    });
    c.fillStyle='#292b27';c.fillText(rows[i].pieces?.map(p=>p.name).join(' · ')||'',x,1024,500);
  });
  return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('导出画报失败')),'image/png'));
}

export function createCompare(ctx){
  const {dialog,state,shots,render,tell,call,action,counter}=ctx;
  let chosen=new Set(),history=[],version=0;
  const q=selector=>dialog.querySelector(selector);
  function draw(){
    const options=shots.map((frame,i)=>`<figure>
      <img alt="${e(frame.name)}" src="${jpeg(frame)}">
      <label><input type="checkbox" data-shot="${i}" ${chosen.has(frame)?'checked':''}>${e(origin(frame.source))}</label>
      <input type="text" aria-label="图片 ${i+1} 标题" data-caption="${i}" value="${e(frame.name)}" maxlength="42">
      <div class="fv-actions">${frame.id?'':action('save-photo','存入历史',`data-i="${i}"`)}
      <a class="btn" download="FitVision-${frame.source}-${i+1}.jpg" href="${jpeg(frame)}">下载</a>
      ${action('discard','移除',`data-i="${i}"`)}
      ${action('pieces',frame.pieces?'取消附图':'附镜前单品',`data-i="${i}"`)}</div>
      ${frame.pieces?`<div class="fv-pieces">${frame.pieces.map(p=>`<img src="${p.url}" alt="${e(p.name)}">`).join('')}</div><small>仅用于本次画报 · ${e(frame.pieces.map(p=>p.name).join(' · '))}</small>`:''}</figure>`).join('');
    render('对比与画报',`<div class="fv-beside">${action('capture','保留当前画面','data-primary')}${action('delay','3 秒后拍摄')}${ctx.entry('queue','试衣清单')}</div>
      <p class="fv-sub">临时图片只留在本页。看清实际换装效果后再拍，手动填写款式。关闭或刷新会丢失未保存图片。</p>
      ${options?`<div class="fv-gallery">${options}</div>
      <div class="fv-actions">${action('poster','导出画报','data-primary')}${action('share','分享画报')}${state().user?action('vote','邀请好友帮选'):''}${action('compare','请伙伴点评')}</div>
      <label class="fv-label">想对比什么？<input id="fv-compare-question" maxlength="300" placeholder="哪一套更适合见客户？"></label>
      <div class="fv-response" id="fv-response" aria-live="polite"></div>`:'<p class="fv-empty">还没有图片。可以直接使用工作台的「截图」保留一帧。</p>'}
      <div class="fv-heading"><h3>试衣历史 · ${history.length} / 30</h3></div>
      <p class="fv-sub">仅显示你主动保存到${state().publicProfile?'服务器账号':'本机账号'}的图片。</p>
      ${history.map((p,i)=>`<article class="fv-row"><div class="fv-pieces"><img loading="lazy" src="/api/v2/looks/photos/${e(p.id)}" alt=""></div>
        <div class="fv-copy">${e(p.name)}<small>${e(origin(p.source))} · ${e(new Date(p.created_at*1000).toLocaleString())}</small></div>
        <div class="fv-actions">${action('restore','加入对比',`data-i="${i}"`)}${action('delete-photo','删除',`data-i="${i}"`)}</div></article>`).join('')}`);
    dialog.querySelectorAll('[data-shot]').forEach(input=>input.onchange=()=>{
      const f=shots[+input.dataset.shot];
      if(input.checked&&chosen.size>=3){input.checked=false;tell('每次最多对比三张');return;}
      if(input.checked)chosen.add(f);else chosen.delete(f);
    });
    dialog.querySelectorAll('[data-caption]').forEach(input=>input.oninput=()=>{
      shots[+input.dataset.caption].name=input.value.trim()||'未命名';
    });
    counter();
  }
  async function open(){
    const turn=++version;
    chosen=new Set(shots.slice(0,3));history=[];
    const loaded=await call('/photos');
    if(turn===version){history=loaded;draw();}
  }
  async function handle(act,button){
    const i=+button.dataset.i,frame=shots[i],saved=history[i],turn=version;
    const rows=shots.filter(f=>chosen.has(f));
    if(act==='capture'){await ctx.control('shot');return open();}
    if(act==='delay'){ctx.close();return ctx.countdown(3);}
    if(act==='save-photo'){
      const target=state().publicProfile?'服务器的个人历史':'本机账号的个人历史';
      if(!confirm('将这张画面和标题保存到'+target+'，供以后查看？'))return;
      const added=await call('/photos',{name:frame.name,source:frame.source,image:jpeg(frame),approved:true});
      frame.id=added.id;history.unshift(added);
    }
    if(act==='delete-photo'){
      if(!confirm('从账号历史中删除这张图片？已下载的文件与备份不受影响。'))return;
      await call('/photos/'+saved.id,undefined,'DELETE');
      for(const f of shots)if(f.id===saved.id)delete f.id;
      history.splice(i,1);
    }
    if(act==='discard'){chosen.delete(frame);shots.splice(i,1);}
    if(act==='pieces'){
      if(frame.pieces)delete frame.pieces;
      else{
        const items=Object.values(state().draft.slots).filter(Boolean).map(ctx.getItem);
        if(!items.length)throw new Error('镜前还没有单品');
        if(!confirm('请核对这张画面。把镜前选中的「'+items.map(i=>i.name).join('、')+'」附在这张图下方？'))return;
        const pieces=await Promise.all(items.map(async item=>{
          const img=await loadImage(item.image_url);
          const thumb=document.createElement('canvas'),ratio=Math.min(180/img.width,228/img.height);
          thumb.width=Math.max(1,img.width*ratio);thumb.height=Math.max(1,img.height*ratio);
          thumb.getContext('2d').drawImage(img,0,0,thumb.width,thumb.height);
          return {name:item.name,url:thumb.toDataURL()};
        }));
        if(turn!==version)return;
        frame.pieces=pieces;
      }
    }
    if(act==='restore'){
      let found=shots.find(f=>f.id===saved.id);
      if(!found){
        if(shots.length>=9)throw new Error('请先移除部分临时图片');
        const response=await fetch('/api/v2/looks/photos/'+saved.id,{cache:'no-store',signal:ctx.signal});
        if(!response.ok||response.headers.get('content-type')!=='image/jpeg')throw new Error('图片已变化，请刷新试衣历史');
        const data_uri=await new Promise((resolve,reject)=>{
          const read=new FileReader();read.onload=()=>resolve(read.result);read.onerror=()=>reject(new Error('读取失败'));
          response.blob().then(blob=>read.readAsDataURL(blob),reject);
        });
        if(turn!==version)return;
        found={...saved,data_uri};shots.unshift(found);
      }
      if(chosen.size<3)chosen.add(found);
    }
    if(['poster','share','compare','vote'].includes(act)){
      if(rows.length>3||act==='vote'&&rows.length<2)throw new Error('请勾选两到三张画面');
      if(rows.length<(act==='compare'?2:1))throw new Error(act==='compare'?'请勾选两到三张画面':'请先勾选要导出的画面');
      if(act==='compare'){
        const {config}=state();
        if(!config.configured?.LLM_API_KEY||!config.external_calls_enabled)throw new Error('请先在设置中启用视觉模型');
        const target=q('#fv-response'),query=q('#fv-compare-question').value.trim();
        if(!confirm(`按当前顺序将 ${rows.length} 张勾选的图片和问题发送给 ${config.llm_model}，可能产生费用。确认发送？`))return;
        target.textContent='正在对比…';
        try{
          const result=await call('/compare',{images:rows.map(jpeg),query,approved:true,model_revision:config.revision});
          target.textContent=result.text;
        }catch(err){target.textContent='';throw err;}
        return;
      }
      const blob=await poster(rows);
      if(turn!==version||!ctx.alive())return;
      if(act==='vote')return ctx.open('share',{blob,count:rows.length});
      const file=new File([blob],'FitVision-Lookbook.png',{type:blob.type});
      if(act==='share'&&navigator.canShare?.({files:[file]})){
        try{await navigator.share({files:[file],title:'FitVision 穿搭画报'});}catch(err){if(err.name!=='AbortError')throw err;}
        return;
      }
      const url=URL.createObjectURL(blob),link=document.createElement('a');
      link.href=url;link.download=file.name;link.click();setTimeout(()=>URL.revokeObjectURL(url),60000);
      if(act==='share')tell('此浏览器不支持系统分享，已导出图片供手动分享');
      return;
    }
    if(turn===version)draw();
  }
  return {open,handle,leave(){version++;chosen.clear();history=[];}};
}
