// All decisions are derived from this frame only. No video, audio or raw points are retained.
export function poseState(poses){
  const frame={present:true,gesture:null};
  if(!poses.length)return {...frame,present:false,guide:'请进入镜头'};
  if(poses.length!==1)return {...frame,guide:'请单人入镜'};
  const p=poses[0];
  const visible=(...indices)=>indices.every(i=>{
    const pt=p[i];
    return pt?.visibility>.6&&pt.x>.01&&pt.x<.99&&pt.y>.01&&pt.y<.99;
  });
  if(!visible(0,11,12,23,24))return {...frame,guide:'请面向镜头，露出上半身'};
  const width=Math.abs(p[11].x-p[12].x);
  const mid=(p[11].x+p[12].x)/2;
  const shoulder=(p[11].y+p[12].y)/2;
  const height=(p[23].y+p[24].y)/2-shoulder;
  if(Math.abs(mid-.5)>.19)return {...frame,guide:'请站到画面中间'};
  if(width<.04||height<.1)return {...frame,guide:'请靠近镜头并正面站立'};
  if(!visible(27,28)||p[0].y<.065||Math.max(p[27].y,p[28].y)>.96)frame.guide='后退一点，露出全身';
  else if(Math.min(p[27].y,p[28].y)-p[0].y<.48)frame.guide='靠近一点，衣物会更清楚';
  else frame.guide='站位合适';
  if(!visible(13,14,15,16))return frame;
  const left=p[15],right=p[16];
  const raised=hand=>hand.y<shoulder-height*.37;
  const lowered=hand=>hand.y>shoulder+height*.45;
  const crossed=(left.x-right.x)*Math.sign(p[11].x-p[12].x)<-width*.32;
  if(crossed&&[left,right].every(pt=>Math.abs(pt.y-shoulder)<height*.43))frame.gesture='stop';
  else if(raised(left)&&raised(right))frame.gesture='shot';
  else if(raised(left)&&lowered(right))frame.gesture='prev';
  else if(raised(right)&&lowered(left))frame.gesture='next';
  else if(lowered(left)&&lowered(right))frame.gesture='rest';
  else frame.gesture='transition';
  return frame;
}

// Commands need a neutral stance, a steady hold and a release. A tracking gap clears
// both timers so a frozen preview cannot imitate a held hand or an empty room.
export function mirrorEvents(){
  let last=-Infinity,current=null,since=0,armed=false,emptySince=null;
  return ({gesture,present},now)=>{
    if(now-last>850||now<=last){
      current=null;armed=false;emptySince=null;
    }
    last=now;
    if(!present)emptySince??=now;
    else emptySince=null;
    const remaining=emptySince===null?null:Math.max(0,Math.ceil(15-(now-emptySince)/1000));
    const result={remaining,absent:remaining===0,action:null,holding:null};
    if(current!==gesture){current=gesture;since=now;}
    if(!gesture){armed=false;return result;}
    if(gesture==='transition'){
      if(now-since>1200)armed=false;
    }else if(gesture==='rest'){
      if(now-since>=500)armed=true;
    }else if(armed){
      if(now-since>=(gesture==='stop'?1500:1000)){
        result.action=gesture;armed=false;
      }else result.holding=gesture;
    }
    return result;
  };
}

const commands=new Map([['魔镜上一套','prev'],['魔镜下一套','next'],['魔镜拍照','shot'],['魔镜停止试衣','stop']]);
export function voiceCommand(result){
  if(!result?.isFinal)return null;
  const text=(result[0]?.transcript||'').replace(/[\s，,。.!！?？]/g,'');
  return commands.get(text)||null;
}

export const voiceLanguage={langs:['zh-CN'],processLocally:true};
export async function localSpeech(Recognition){
  const unsupported={available:false,reason:'此浏览器未提供中文离线语音，请使用手势或遥控。'};
  try{
    if(typeof Recognition?.available!=='function')return unsupported;
    const recognition=new Recognition();
    if(!('processLocally' in recognition))return unsupported;
    recognition.processLocally=true;
    if(recognition.processLocally!==true)return unsupported;
    const status=await Recognition.available(voiceLanguage);
    if(status==='downloadable'&&typeof Recognition.install==='function'){
      return {available:false,installable:true,reason:'需先下载浏览器中文离线语音包。'};
    }
    if(status!=='available')return unsupported;
    recognition.lang='zh-CN';recognition.continuous=true;
    recognition.interimResults=false;recognition.maxAlternatives=1;
    return {available:true,recognition};
  }catch{return unsupported;}
}

export function scopeFor(state){
  return {user:state.user?.user_id||'single',session:state.active?state.trial?.sessionId:null,
    active:state.active,queue:state.queue.map(row=>row.id)};
}
export function sameScope(scope,state,checkQueue=true){
  const next=scopeFor(state);
  return scope.user===next.user&&scope.active===next.active&&scope.session===next.session
    &&(!checkQueue||(scope.queue.length===next.queue.length&&scope.queue.every((id,i)=>id===next.queue[i])));
}
