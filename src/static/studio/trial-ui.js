import {request} from './api.js';
import {dialog,toast} from './ui.js';
import {openTrialRecovery} from './trial-recovery.js';
let engine=null,trialDraft=null,mode='auto',duration=60,preparing=false,switching=false,generation=0;
let observer=()=>{};
export function observeTrial(callback){observer=callback;observer();}
export function trialState(){return {preparing,switching,status:engine?.status||'idle',sessionId:engine?.sessionInfo?.id,localDisconnected:engine?.localDisconnected===true,hasDecodedFrame:engine?.hasDecodedFrame===true,connectionMessage:engine?.connectionMessage};}
const current=epoch=>{if(epoch!==generation)throw Object.assign(new Error('本次实时试衣操作已取消'),{code:'TRIAL_CANCELLED_LOCALLY'});};
export async function finishTrialRecovery(session){
  if(engine?.sessionInfo?.id===session.id&&!(await engine.acceptRecoveredSession?.(session)))await stopTrial();
}
export function showTrialRecovery(onRecordsChanged){
  return openTrialRecovery(finishTrialRecovery,onRecordsChanged);
}
const optionsFor=plan=>plan.mode==='single'?{name:plan.items[0].name,category:plan.items[0].category}:{name:'整套搭配',prompt:plan.prompt};
async function imageFor(plan,prepared){
  if(typeof prepared==='string'&&prepared.startsWith('data:image/jpeg;base64,'))return prepared;
  // A running server from before compact references still returns the plan alone.
  const path=plan.mode==='single'?'/wardrobe/items/'+encodeURIComponent(plan.items[0].id)+'/image':plan.experimental?'/outfits/preview-experimental':'/outfits/preview';
  const result=await request(path,plan.mode==='single'?{raw:true}:{method:'POST',data:plan.experimental?{expected_draft_revision:plan.draft_revision}:{},raw:true});
  return result.blob();
}
async function loadLocalEngine(){
  if(!engine)await import('/studio-runtime/js/vton_engine_unified.js');
}
async function transport(path,payload){
  if(path.endsWith('/session/start'))return request('/realtime/authorize',{method:'POST',data:{provider_id:'vidu_stream',mode,draft_revision:trialDraft.revision,transfer_approved:true,fees_approved:true,experimental_approved:mode==='experimental',max_session_duration:duration}});
  if(path.endsWith('/decart/client-token'))return request('/realtime/token',{method:'POST',data:{session_id:payload.session_id}});
  if(path.endsWith('/session/observe'))return {session:await request('/realtime/sessions/'+payload.session_id+'/observe',{method:'POST',data:{status:payload.status}})};
  if(path.endsWith('/session/stop'))return request('/realtime/sessions/'+payload.session_id+'/stop',{method:'POST',signal:AbortSignal.timeout(4000),data:{local_disconnected:payload.local_disconnected===true}});
  throw new Error('未识别的试穿操作');
}
export async function trial(stream,requestedMode='auto',maxDuration=60,onRecoveryRequired=()=>showTrialRecovery(),hooks={}){
  if(preparing){await stopTrial();toast('已取消启动');return;}
  if(engine&&!['idle','stopped'].includes(engine.status)){
    const result=await stopTrial();
    if(result?.ok)toast('实时试衣已停止');
    else await onRecoveryRequired();
    return;
  }
  preparing=true;const epoch=++generation;observer();
  const trace={startedAt:Date.now(),stages:{}};
  const clock=performance.now();
  const record=stage=>{
    if(Object.hasOwn(trace.stages,stage))return;
    trace.stages[stage]=Math.round(performance.now()-clock);
    try{hooks.saveDiagnostics?.(trace);}catch{/* Diagnostics are optional. */}
  };
  record('requested');
  try{
    const settings=await request('/settings');current(epoch);
    if(!settings.external_calls_enabled){dialog('<h2>实时试穿尚未开启</h2><p class="notice">当前实例已关闭外部能力，未连接 Vidu S2。</p>');return;}
    if(!stream){toast('请先开启本机相机');return;}
    // Only preload local code. A slow or failed import must never hide recovery.
    const loading=loadLocalEngine().catch(error=>({error}));
    const recovery=await request('/realtime/recovery');current(epoch);
    if(recovery.sessions.length){await onRecoveryRequired(recovery.sessions);return;}
    if(!Number.isInteger(maxDuration)||(maxDuration!==0&&(maxDuration<10||maxDuration>300)))throw new Error('本次时长应为手动结束或 10–300 秒');
    const confirmedRevision=hooks.draftRevision;
    const revision=confirmedRevision??(await request('/outfit-draft')).revision;current(epoch);
    const failed=await loading;current(epoch);
    if(failed)throw failed.error;
    trialDraft={revision};mode=requestedMode||'auto';duration=maxDuration;
    if(!engine){
      window.FITVISION_REALTIME_TRANSPORT=transport;
      window.FITVISION_REALTIME_EXIT=sid=>request('/realtime/sessions/'+sid+'/stop',{method:'POST',data:{local_disconnected:false},keepalive:true}).catch(()=>{});
      engine=window.FitVisionVTON;
      const original=engine.updateHUD.bind(engine);engine.updateHUD=(text,tone)=>{original(text,tone);const node=document.querySelector('#studio-status');if(node)node.textContent=text;observer(text);};
    }
    if(typeof engine.setProvider==='function')await engine.setProvider('vidu_stream');
    current(epoch);record('local_ready');
    window.globalWebcamStream=stream;
    try{
      const preparedSdk=await engine.prepare?.();current(epoch);record('sdk_ready');
      if(confirmedRevision==null){
        const refreshedDraft=await request('/outfit-draft');current(epoch);
        if(refreshedDraft.revision!==trialDraft.revision)throw new Error('准备试衣时搭配已变化，请重试');
      }
      return await engine.connect(stream,{
        consent:true,
        preparedSdk,
        onBeforeCameraPublish:hooks.onBeforeCameraPublish,
        onBeforeCameraRelease:hooks.onBeforeCameraRelease,
        onAfterCameraRelease:hooks.onAfterCameraRelease,
        onActionError:msg=>toast(msg),
        onDiagnostic:record,
      });
    }catch(error){
      current(epoch);
      await stopTrial();
      if(error?.code==='UNRESOLVED_CLOUD_SESSION'){await onRecoveryRequired();return;}
      throw error;
    }
  }finally{preparing=false;observer();}
}
export async function stopTrial(){++generation;try{if(engine&&!['idle','stopped'].includes(engine.status))return await engine.stop();}finally{observer();}}
export async function applyToTrial(savedDraftRevision,{reportFailure=false,record}={}){
  if(switching)throw new Error('正在切换服装，请稍候');
  if(!engine?.sessionInfo||!['generating','awaiting_frame','connected'].includes(engine.status))return;
  switching=true;const epoch=generation;observer();
  try{
    const revision=savedDraftRevision??(await request('/outfit-draft')).revision;
    current(epoch);
    const permit=await request('/realtime/sessions/'+engine.sessionInfo.id+'/garment',{
      method:'POST',headers:{'X-FitVision-Reference':'jpeg'},data:{draft_revision:revision,transfer_approved:true}
    });
    current(epoch);
    if(permit.reference?.draft_revision!==revision)throw Object.assign(new Error('搭配已变化，未发送换装图片，请重新选择'),{code:'DRAFT_CHANGED'});
    record?.('permitted');
    try{
      const image=await imageFor(permit.reference,permit.image_data_uri);current(epoch);
      record?.('image_ready');
      const latest=await request('/outfit-draft');current(epoch);
      if(latest.revision!==revision)throw Object.assign(new Error('准备图片时搭配已变化，请重试'),{code:'DRAFT_CHANGED'});
      await engine.setImage(image,optionsFor(permit.reference));
      record?.('sent');
      const names=permit.reference.items.map(i=>i.name).join(' + ');
      toast('已发送换件请求：'+names);
    }catch(error){current(epoch);if(reportFailure||error.code==='DRAFT_CHANGED')throw error;toast(error.message||'切换服装失败');}
  }finally{switching=false;observer();}
}
