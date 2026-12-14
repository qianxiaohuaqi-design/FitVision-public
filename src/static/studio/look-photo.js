import {request} from './api.js';
import {e} from './ui.js';
import {localPhoto} from './intake-image.js';
import {picture} from './look-style.js';

const providers={
  dashscope_aitryon:['阿里云百炼','DASHSCOPE_API_KEY','dashscope_model','dashscope_base'],
  kling_tryon:['快手可灵','KLING_TRYON','kling_model',null],
  custom_image_tryon:['自定义生图服务','CUSTOM_IMAGE_TRYON','custom_image_model','custom_image_base'],
};
function origin(config,key){
  if(!key)return 'https://api-beijing.klingai.com';
  try{
    const address=new URL(config[key]);
    if(['https:','http:'].includes(address.protocol)&&!address.username&&!address.password)return address.origin;
  }catch{}
  return '';
}
function options(config){
  return Object.entries(providers).flatMap(([id,[name,flag,field,base]])=>{
    const host=origin(config,base),model=config[field];
    if(!host||!config.configured?.[flag]||!model)return [];
    if(id!=='custom_image_tryon'&&!/^[A-Za-z0-9._:/-]{2,80}$/.test(model))return [];
    return [{id,name,host,model}];
  });
}
function signature({draft,items}){
  return JSON.stringify([draft.revision,...Object.values(draft.slots).filter(Boolean)
    .map(id=>[id,items.find(item=>item.id===id)?.revision])]);
}
const selectable=state=>state.photoPreview&&!state.publicProfile;
const processing=job=>!['failed','succeeded'].includes(job.status);
const title='高清静态试穿';

export function createPhoto(ctx){
  if(!document.querySelector('link[data-fv-photo-css]')){
    const link=document.createElement('link');
    link.rel='stylesheet';link.href=new URL('./look-photo.css',import.meta.url);link.dataset.fvPhotoCss='';
    document.head.append(link);
  }
  const {action,dialog,state,render,tell}=ctx;
  const headers={'X-FitVision-Owner':state().user?.user_id||'single'};
  const find=id=>dialog.querySelector('#fv-photo-'+id);
  const jobsPath='/photo-tryon/jobs';
  const query=(path,opts={})=>request(path,{...opts,signal:ctx.signal,headers});
  let turn=0,read=0,jobs=[],config=null,choices=[],provider=null,person=null,url='',result=null;
  let reviewed='',blocked=false,sending=false;
  function valid(token){
    return ctx.alive()&&token===turn&&dialog.open&&selectable(state());
  }
  function clear(){
    ++read;
    if(url)URL.revokeObjectURL(url);
    person=result=null;url='';
  }
  function leave(){
    ++turn;clear();choices=[];jobs=[];provider=config=null;reviewed='';
  }
  async function open(){
    leave();
    const token=turn;
    if(!selectable(state()))throw Error('当前环境未开启高清静态试穿预览');
    render(title,'<p class="fv-sub">正在读取本机试穿记录…</p>');
    const [settings,list]=await Promise.all([query('/settings'),query(jobsPath)]);
    if(!valid(token))return;
    config=settings;jobs=list.jobs;
    choices=options(config);
    provider=choices.find(p=>p.id===config.default_photo_provider)||choices[0];
    reviewed=signature(state());
    draw();
  }
  function history(){
    return jobs.map((job,index)=>{
      const ref=`data-n="${index}"`;
      const label=processing(job)?'生成中':job.status==='failed'?'生成失败':job.has_result?'已完成':'结果文件缺失';
      const name=job.garments.map(g=>g.name).join(' · ');
      return `<article class="fv-row fv-photo-job">
        <div class="fv-copy"><strong>${e(name)}</strong>
          <small>${e(providers[job.provider]?.[0]||'服务商')} · ${e(new Date(job.created_at*1000).toLocaleString())}</small>
          <small>${label} · ${e(job.model)}</small></div>
        <div class="fv-actions">
          ${processing(job)?action('photo-poll','查询进度',ref):job.has_result?action('photo-result','查看效果',ref):''}
          ${action('photo-delete','删除记录',ref)}
        </div></article>`;
    }).join('');
  }
  function form(){
    const current=state();
    if(sending)return '<p class="fv-sub">正在提交试穿请求，关闭窗口不会撤回任务。</p>';
    if(jobs.some(processing))return '<p class="fv-sub">试穿正在生成。可随时查询进度或删除本机记录。删除后，本机不会保存稍后返回的结果，服务商仍可能收费。</p>';
    if(current.active)return '<p class="fv-sub">请先停止实时试衣，再提交静态照片。</p>';
    if(blocked)return `<div class="fv-actions">${action('photo-new','新建一次试穿')}</div>`;
    if(!config.external_calls_enabled||!provider){
      return '<p class="fv-sub">本机尚未启用外部服务或没有已配置的图像服务。可查看已有任务，不会自动上传照片。</p>';
    }
    const slots=current.draft.slots;
    const ids=Object.values(slots).filter(Boolean);
    if(!ids.length)return `<p class="fv-sub">请先从衣橱中选衣到镜前，或从试衣清单选择一套搭配。</p>${ctx.entry('queue','查看试衣清单')}`;
    return `<div class="fv-photo-grid">
      <div class="fv-photo-pick">
        <div class="fv-photo-image"><img id="fv-photo-preview" alt="本人照片预览" hidden>
          <span id="fv-photo-tip">正面站立，光线自然<br>尽量露出完整身形</span></div>
        ${action('photo-pick','选择本人照片')}
        <input hidden type="file" id="fv-photo-input" accept="image/jpeg,image/png,image/webp">
        <small>JPG、PNG 或 WebP，10 MiB 以内</small>
      </div>
      <div class="fv-photo-review">
        <h3>镜前搭配</h3>${ctx.previews(slots)}
        <p>${ids.map(id=>e(ctx.getItem(id)?.name)).join(' · ')}</p>
        <label>试穿服务<select id="fv-photo-provider">${choices.map(p=>
          `<option value="${p.id}" ${p===provider?'selected':''}>${p.name}</option>`).join('')}</select></label>
        <small id="fv-photo-model"></small>
        <p class="fv-sub">试穿画面由模型生成，可能改变服装细节或人物外观。任务会在本机账号下保留原照与结果。</p>
        <label class="fv-photo-permission"><input type="checkbox" id="fv-photo-transfer" autocomplete="off">
          同意将照片、衣物图片及名称发给所选服务商</label>
        <label class="fv-photo-permission"><input type="checkbox" id="fv-photo-fee" autocomplete="off">
          同意本次生成可能产生的费用，由我的服务商账号结算</label>
        ${action('photo-submit','提交一次试穿','disabled data-primary')}
      </div>
    </div>`;
  }
  function draw(){
    render(title,form()+`<div class="fv-heading"><h3>最近的本机任务</h3>${action('photo-reload','刷新记录')}</div>
      ${history()||'<p class="fv-sub">还没有试穿记录。</p>'}`);
    if(!find('input'))return;
    find('input').onchange=choose;
    find('provider').onchange=ev=>{
      provider=choices.find(p=>p.id===ev.target.value);
      sync(true);
    };
    for(const id of ['transfer','fee'])find(id).onchange=()=>sync(false);
    sync(true);
  }
  function compatible(){
    const slots=state().draft.slots;
    const count=Object.values(slots).filter(Boolean).length;
    // Built-in adapters accept at most one upper reference and one lower.
    return provider.id==='custom_image_tryon'||count===1||
      (count===2&&slots.bottom&&(slots.outerwear||slots.top));
  }
  function sync(reset){
    if(reset)find('transfer').checked=find('fee').checked=false;
    const ok=compatible();
    find('model').textContent=`${provider.model} · ${provider.host}${ok?'':'。此服务仅支持一件衣物，或一件上装 / 外套配一件下装。请重新选衣。'}`;
    dialog.querySelector('[data-fv-do="photo-submit"]').disabled=!person||sending||blocked||!ok||
      !find('transfer').checked||!find('fee').checked;
  }
  async function choose(event){
    const input=event.target;
    const file=input.files[0];
    if(!file)return;
    input.value='';
    clear();sync(true);
    const token=turn,ticket=read;
    find('preview').hidden=true;find('preview').removeAttribute('src');find('tip').hidden=false;
    try{
      const {photo}=await localPhoto(file);
      if(!valid(token)||read!==ticket||!input.isConnected)return;
      person=photo;url=URL.createObjectURL(photo);
      find('preview').src=url;find('preview').hidden=false;find('tip').hidden=true;
      sync(true);tell('预览已在本机生成，请核对后再上传。');
    }catch(error){if(valid(token)&&read===ticket)tell(error.message||'请检查图片格式');}
  }
  async function submit(){
    const token=turn,current=state();
    if(!valid(token)||blocked||sending||!person||!compatible()||!find('transfer').checked||!find('fee').checked)return;
    if(current.active||signature(current)!==reviewed){
      clear();blocked=true;draw();throw Error('镜前状态已改变，请重新核对照片与搭配');
    }
    if(!confirm(`确定向 ${provider.name}（${provider.host}）发送本人照片和衣物资料，使用 ${provider.model} 生成一次试穿效果？服务商可能计费。`))return;
    const body=new FormData();
    body.append('person_image',person,'person.png');
    for(const [key,value] of Object.entries({provider:provider.id,model:provider.model,draft_revision:current.draft.revision,
      expected_revision:config.revision,transfer_approved:true,fees_approved:true}))body.append(key,String(value));
    sending=blocked=true;
    clear();draw();tell('正在提交，关闭窗口不会取消本次生成。');
    let message;
    try{
      const job=await query(jobsPath,{method:'POST',data:body});
      if(!valid(token))return;
      jobs.unshift(job);
      message=processing(job)?'已提交。可稍后查询进度。':'已收到任务结果，请查看记录。';
    }catch(error){
      message=error.code==='MODEL_SETTINGS_CHANGED'||error.code==='DRAFT_CHANGED'?error.message+'，请重新核对':
        '未能确认提交结果，请核实本机记录和供应商账单。不会自动重试。';
    }finally{
      sending=false;
      if(valid(token)){draw();tell(message);}
    }
  }
  async function handle(act,button){
    const token=turn;
    if(!valid(token)||sending)return;
    if(act==='photo-pick'){find('input').click();return;}
    if(act==='photo-submit')return submit();
    if(act==='photo-new'||act==='photo-reload'){
      if(act==='photo-new'){blocked=false;await ctx.refresh();}
      if(valid(token))return open();
      return;
    }
    if(act==='photo-compare'&&result){
      const data_uri=await picture(result);
      if(valid(token)){ctx.remember({source:'photo',data_uri});return ctx.open('compare');}
      return;
    }
    const index=Number(button.dataset.n),job=jobs[index];
    if(!job)return;
    const path=jobsPath+'/'+encodeURIComponent(job.id);
    if(act==='photo-result'){
      const response=await query(path+'/result',{raw:true});
      const image=await response.blob();
      if(!valid(token))return;
      clear();result=image;url=URL.createObjectURL(image);
      render('静态试穿效果',`<img class="fv-photo-result" src="${url}" alt="模型生成的试穿效果">
        <p class="fv-sub">效果仅供参考。下载原尺寸图片，或将压缩版加入本页对比。</p>
        <div class="fv-actions">${action('photo-reload','返回记录')}
        <a class="btn" href="${url}" download="FitVision-${e(job.id)}.png">下载原图</a>
        ${action('photo-compare','加入对比','data-primary')}</div>`);
    }
    if(act==='photo-poll'){
      if(!confirm('查询此任务状态，可能联系原服务商并下载已完成的结果。不会重新提交照片。继续吗？'))return;
      const update=await query(path+'?expected_revision='+encodeURIComponent(config.revision));
      if(!valid(token))return;
      jobs[index]=update;clear();draw();
      tell(processing(update)?'任务仍在处理中，请稍后查询。':'已更新任务状态。');
    }
    if(act==='photo-delete'){
      const warning=processing(job)?
        '生成仍在进行。删除后，本机不会保存稍后返回的结果。删除无法取消服务商的任务，服务商仍可能收费。':
        '此操作无法撤销，也不会退还已产生的费用。';
      if(!confirm('删除本机任务及其照片和结果？'+warning))return;
      await query(path,{method:'DELETE'});
      if(!valid(token))return;
      jobs.splice(index,1);clear();draw();tell('已删除本机试穿记录。');
    }
  }
  return {open,handle,leave,suspend(){leave();if(find('input')||dialog.querySelector('.fv-photo-result'))ctx.close();},dispose:leave};
}
