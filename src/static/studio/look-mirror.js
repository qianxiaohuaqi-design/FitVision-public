import {e} from './ui.js';
import {poseState,mirrorEvents,voiceCommand,localSpeech,voiceLanguage,scopeFor,sameScope} from './look-mirror-signals.js';

const actions={prev:'上一套',next:'下一套',shot:'倒计时拍照',stop:'停止试衣'};
const checkbox=(id,label,detail,attrs='')=>`<label class="fv-mirror-option">
  <input type="checkbox" id="fv-mirror-${id}" ${attrs}>
  <span><strong>${label}</strong><small>${detail}</small></span></label>`;

function camera(ctx){
  const local=document.querySelector('#studio-camera');
  const view=ctx.video();
  const source=local?.srcObject?local:(view?.source==='camera'?view.video:null);
  const track=source?.srcObject?.getVideoTracks()[0];
  if(track?.readyState!=='live'||!track.enabled||source.readyState<2||!source.videoWidth)return null;
  return {source,track};
}
async function detector(){
  const {FilesetResolver,PoseLandmarker}=await import('/studio-runtime/mediapipe/vision_bundle.mjs');
  const files=await FilesetResolver.forVisionTasks('/studio-runtime/mediapipe/wasm');
  return PoseLandmarker.createFromOptions(files,{
    baseOptions:{modelAssetPath:'/studio-runtime/mediapipe/models/pose_landmarker_lite.task',delegate:'CPU'},
    runningMode:'VIDEO',numPoses:2,
  });
}
function overlays(cancel){
  const nodes=[];
  for(const host of document.querySelectorAll('#studio-shell,#immersive')){
    const node=document.createElement('div');
    node.className='fv-mirror-hud';
    node.innerHTML='<div><small></small><span></span></div><button type="button" aria-label="关闭魔镜辅助">关闭辅助</button>';
    node.querySelector('button').onclick=cancel;
    host.append(node);nodes.push(node);
  }
  return {
    remove:()=>nodes.forEach(n=>n.remove()),
    show(mode,tip){
      for(const node of nodes){
        const label=node.querySelector('small'),status=node.querySelector('span');
        if(mode!==label.textContent)label.textContent=mode;
        if(tip!==status.textContent)status.textContent=tip;
      }
    }
  };
}
function speechType(){
  const policy=document.permissionsPolicy||document.featurePolicy;
  if(policy?.allowsFeature?.('microphone')===false)return null;
  return window.SpeechRecognition||window.webkitSpeechRecognition;
}
const inStudio=()=>document.querySelector('#view-studio')?.classList.contains('active');
const unobstructed=()=>inStudio()&&!document.querySelector('dialog[open],#modal-shade.show,.studio-shell.panel-visible');

export function createMirror(ctx){
  if(!document.querySelector('link[data-fv-mirror-css]')){
    const link=document.createElement('link');
    link.dataset.fvMirrorCss='';link.href=new URL('./look-mirror.css',import.meta.url);link.rel='stylesheet';
    document.head.append(link);
  }
  const {dialog,state,render,action,tell}=ctx;
  const find=id=>dialog.querySelector('#fv-mirror-'+id);
  let scope=null,version=0,live=null;
  function open(){
    ++version;
    const current=state(),ready=!!camera(ctx)&&inStudio();
    scope=scopeFor(current);
    const paid=current.active;
    const list=current.queue.map(item=>{
      const row=ctx.book().queue.find(r=>r.id===item.id);
      return `<li>${ctx.previews(row.slots)}<div>${e(item.name)}<small>${e(row.names.join(' · '))}</small></div></li>`;
    }).join('');
    render('魔镜设置',`<div class="fv-mirror-camera"><div>
      <h3>本机预览 · ${current.facingMode==='environment'?'优先后置':'优先前置'}</h3>
      <p class="fv-sub">仅影响本机预览。实际镜头取决于设备。</p></div>
      ${action('mirror-switch','切换镜头',paid||live?'disabled':'')}</div>
      <div class="fv-mirror-bar">
        ${action('mirror-fit',document.body.classList.contains('fv-mirror-fit')?'铺满镜面':'显示完整画面')}
        ${action('mirror-timer','3 秒后拍照',ready?'':'disabled')}
      </div>
      ${live?`<div class="fv-mirror-live"><strong>魔镜辅助已开启</strong>
        <p class="fv-sub">${mode(live)}。关闭设置可继续使用。调整选项前请先关闭辅助。</p>
        ${action('mirror-off','关闭辅助')}</div>`:`
      <div class="fv-heading"><h3>远距离控制</h3>${ctx.entry('queue','试衣清单')}</div>
      <p class="fv-sub">使用现有相机画面在设备上识别。离开工作台、隐藏标签、切换相机或试衣会话后需重新开启。</p>
      <div class="fv-mirror-options">
        ${checkbox('guide','站位提示','查看距离和全身入镜提示。','checked')}
        ${checkbox('gesture','抬手操作','先垂手半秒。抬左手上一套，右手下一套，双手拍照。保持 1 秒再放下。双臂在胸前交叉 1.5 秒停止试衣。')}
        ${checkbox('voice','本机语音','需麦克风权限和中文离线语音包。说“魔镜”加“上一套”“下一套”“拍照”或“停止试衣”。')}
        ${checkbox('away','离开后停止试衣',paid?'连续 15 秒未检测到人、页面隐藏或识别中断时请求停止本场试衣。请核实停止状态。':'在实时试衣开始并出画后可开启。',paid?'':'disabled')}
      </div>
      <div id="fv-mirror-install" hidden>${action('mirror-language','下载中文离线语音包')}</div>
      ${list?`<section class="fv-mirror-review">
        <h3>本次可切换的搭配 · ${current.queue.length} 套</h3>
        <ol>${list}</ol>
        ${checkbox('change','我已核对，允许切换以上搭配',paid?'每次换装都会向 Vidu 发送对应衣图，费用沿用本场已确认的计费规则。':'仅切换镜前选衣，无法启动实时试衣。')}
      </section>`:'<p class="fv-sub">试衣清单为空。加入搭配并确认后可远程换装。</p>'}
      <p class="fv-sub" id="fv-mirror-ready">${ready?'拍照前有 3 秒倒计时，截图只留在当前页面对比。':'请先到试衣工作台手动开启相机并等待画面稳定。'}</p>
      <div class="fv-actions">${action('mirror-start','开启所选辅助',ready?'data-primary':'disabled')}</div>`}`);
  }
  function mode(s){
    return [s.guide&&'站位',s.gesture&&'手势',s.voice&&'语音',s.away&&'离人停止'].filter(Boolean).join(' · ');
  }
  function release(){
    ++version;
    const s=live;
    if(!s)return;
    live=null;
    clearTimeout(s.timer);
    s.track.removeEventListener('ended',s.ended);
    s.hud.remove();
    if(s.recognition){
      s.recognition.onresult=s.recognition.onerror=s.recognition.onend=null;
      try{s.recognition.abort();}catch{}
    }
    s.detector?.close();
  }
  function stop(reason){
    const permitted=live?.scope.active&&ctx.alive()&&sameScope(live.scope,state(),false);
    release();
    if(!permitted)return;
    tell(reason+'，正在请求停止试衣');
    void ctx.control('stop',undefined,true).catch(()=>tell('请核实停止结果，本场试衣可能仍在计费'));
  }
  function suspend(){
    if(live?.away)stop('离人保护已触发');
    else release();
  }
  function valid(s){
    if(live!==s)return false;
    if(!ctx.alive()||!sameScope(s.scope,state(),false)){release();return false;}
    if(document.hidden||!inStudio()||camera(ctx)?.track!==s.track){
      suspend();return false;
    }
    if(s.change&&!sameScope(s.scope,state())){
      s.change=false;
      tell('试衣清单已变化，请重新核对搭配再换装');
    }
    return true;
  }
  async function dispatch(s,cmd){
    if(!valid(s)||!unobstructed())return;
    if(cmd==='stop'){
      if(s.scope.active)stop('收到停止指令');
      else tell('当前没有实时试衣');
      return;
    }
    if(!['shot','next','prev'].includes(cmd)||s.busy||performance.now()<s.cooldown)return;
    s.cooldown=performance.now()+(cmd==='shot'?3600:2000);
    if(cmd==='shot'){
      if(document.querySelector('#fv-timer')?.hidden!==false)ctx.countdown(3);
      return;
    }
    if(!s.change||!sameScope(s.scope,state())){
      tell('请先在魔镜设置中核对并允许切换试衣清单');
      return;
    }
    s.busy=true;
    try{await ctx.control(cmd,undefined,true);}
    catch(err){
      if(live===s){
        s.change=false;
        tell((err.message||'换装未完成')+'，请重新核对清单');
      }
    }finally{s.busy=false;}
  }
  function command(s,cmd){
    void dispatch(s,cmd).catch(err=>{if(live===s)tell(err.message||'未能执行操作');});
  }
  function observe(s){
    if(!valid(s))return;
    const now=performance.now();
    const src=s.source;
    if(src.currentTime!==s.frame&&!s.track.muted&&!src.paused){
      s.frame=src.currentTime;s.lastFrame=now;
      if(s.detector){
        let result;
        try{
          s.surface.drawImage(src,0,0,s.surface.canvas.width,s.surface.canvas.height);
          result=s.detector.detectForVideo(s.surface.canvas,now);
          const pose=poseState(result.landmarks);
          const visible=unobstructed();
          const status=s.events(visible?pose:{...pose,gesture:null},now);
          let msg=s.guide?pose.guide:'辅助已开启';
          if(s.gesture&&visible){
            if(status.holding)msg='请保持 · '+actions[status.holding];
            else if(status.action)command(s,status.action);
            else if(pose.gesture==='rest'&&!s.guide)msg='可以抬手了';
          }
          if(live!==s)return;
          if(s.away&&status.absent){stop('连续 15 秒未检测到人');return;}
          if(s.away&&status.remaining!==null)msg='未检测到人 · '+status.remaining+' 秒后停止试衣';
          s.hud.show(mode(s),msg);
        }catch{
          suspend();tell('姿态识别中断，已关闭辅助，请核实试衣状态');return;
        }finally{result?.close?.();}
      }
    }else if(now-s.lastFrame>4000){
      suspend();tell('相机画面已中断，请核实试衣状态');return;
    }
    s.timer=setTimeout(()=>observe(s),s.detector?190:350);
  }
  async function start(){
    const cameraView=camera(ctx);
    const current=state();
    if(live||!cameraView||!inStudio()||document.hidden)throw Error('请回工作台开启相机并等待画面稳定');
    if(!sameScope(scope,current))throw Error('试衣状态或清单已改变，请重新进入魔镜设置');
    if(current.active&&(!scope.session||current.trial.status!=='generating'||!current.trial.hasDecodedFrame)){
      throw Error('请在试衣画面稳定后开启');
    }
    const s={...cameraView,scope,events:mirrorEvents(),cooldown:0};
    for(const name of ['guide','gesture','away','voice','change'])s[name]=!!find(name)?.checked;
    if(!mode(s))throw Error('请选择需要的辅助功能');
    s.change=s.change&&(s.voice||s.gesture);
    if(s.change&&scope.active&&!confirm(`确认允许本次手势或语音切换已核对的 ${scope.queue.length} 套搭配？换装时会将衣图发送给 Vidu，费用沿用本场已确认的计费规则。`))return;
    const token=++version;
    const ready=()=>token===version&&ctx.alive()&&dialog.open&&!!find('guide')&&!document.hidden;
    if(s.voice){
      const speech=await localSpeech(speechType());
      if(!ready())return;
      find('install').hidden=!speech.installable;
      if(!speech.available)throw Error(speech.reason);
      s.recognition=speech.recognition;
    }
    if(s.guide||s.gesture||s.away){
      tell('正在加载设备上的姿态模型…');
      try{s.detector=await detector();}
      catch{if(ready())throw Error('无法加载本地姿态模型，请关闭站位、手势和离人停止后再试');return;}
      const surface=document.createElement('canvas');
      const ratio=384/Math.max(s.source.videoWidth,s.source.videoHeight);
      surface.width=Math.max(1,Math.round(s.source.videoWidth*ratio));
      surface.height=Math.max(1,Math.round(s.source.videoHeight*ratio));
      s.surface=surface.getContext('2d');
    }
    if(!ready()||!sameScope(s.scope,state())||s.track!==camera(ctx)?.track){
      s.detector?.close();
      if(ready())tell('画面或试衣状态已改变，请重新进入魔镜设置');
      return;
    }
    live=s;
    s.hud=overlays(()=>{if(live===s)release();});
    s.hud.show(mode(s),'辅助已开启');
    s.ended=()=>{if(live===s)suspend();};
    s.track.addEventListener('ended',s.ended,{once:true});
    if(s.recognition){
      const r=s.recognition;
      r.onresult=ev=>{
        const result=ev.results[ev.results.length-1];
        const cmd=voiceCommand(result);
        if(cmd&&live===s)command(s,cmd);
      };
      r.onend=r.onerror=()=>{
        if(live!==s||!s.voice)return;
        s.voice=false;
        try{r.abort();}catch{}
        if(!s.detector)release();
        tell('本机语音已结束，请检查麦克风权限或重新开启');
      };
      try{r.start();}catch{release();throw Error('未能启动本机麦克风，请检查权限');}
    }
    ctx.close();
    s.lastFrame=performance.now();
    observe(s);
  }
  async function handle(act){
    if(act==='mirror-start')return start();
    if(act==='mirror-off'){release();open();return;}
    if(act==='mirror-switch'){
      const token=version;
      await ctx.switchCamera();
      if(token===version&&dialog.open&&ctx.alive())open();
    }
    if(act==='mirror-fit'){
      const fit=document.body.classList.toggle('fv-mirror-fit');
      dialog.querySelector('[data-fv-do="mirror-fit"]').textContent=fit?'铺满镜面':'显示完整画面';
    }
    if(act==='mirror-timer'){ctx.countdown(3);ctx.close();}
    if(act==='mirror-language'){
      const Recognition=speechType();
      if(!Recognition?.install||!confirm('交给浏览器下载中文离线语音包？下载会使用网络流量和设备空间，不会开启麦克风。'))return;
      const token=version;
      let ok=false;
      try{ok=await Recognition.install(voiceLanguage);}catch{}
      if(token===version&&dialog.open&&ctx.alive()){
        find('install').hidden=ok;
        tell(ok?'语音包已就绪，请再次开启辅助':'下载未完成，可改用手势或遥控');
      }
    }
  }
  const hidden=()=>{if(document.hidden)suspend();};
  document.addEventListener('visibilitychange',hidden,{signal:ctx.signal});
  document.querySelector('#studio-camera')?.addEventListener('loadeddata',()=>{
    if(!ctx.alive()||!dialog.open||!find('ready')||!camera(ctx)||!inStudio())return;
    for(const button of dialog.querySelectorAll('[data-fv-do="mirror-start"],[data-fv-do="mirror-timer"]')){
      button.disabled=false;
    }
    find('ready').textContent='拍照前有 3 秒倒计时，截图只留在当前页面对比。';
  },{signal:ctx.signal});
  return {
    open,handle,suspend,leave(){++version;},
    dispose(){
      release();document.removeEventListener('visibilitychange',hidden);
      document.body.classList.remove('fv-mirror-fit');
    }
  };
}
