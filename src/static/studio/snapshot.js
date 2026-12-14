import {dialog,e} from './ui.js';

// Capture only the visible video frame. No server persistence or external transport.
export async function snapshot(root){
  const remote=root.querySelector('#vton-video-split');
  const isRemote=remote&&remote.style.display!=='none'&&!remote.hidden;
  const video=isRemote?remote:root.querySelector('#studio-camera');
  if(!video||video.hidden||video.readyState<2||!video.videoWidth||!video.videoHeight)
    throw new Error('当前画面尚无可截图的视频帧，请先开启相机或等待有效远端画面');
  const source=isRemote?'远端视频帧（效果待验收）':'本地相机预览（不是云端试衣结果）';
  if(!confirm('只在本机生成当前'+source+'的截图预览，由你另行点击保存；不会上传。是否继续？'))return;
  const scale=Math.min(1,1920/Math.max(video.videoWidth,video.videoHeight));
  const canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.round(video.videoWidth*scale));canvas.height=Math.max(1,Math.round(video.videoHeight*scale));
  const context=canvas.getContext('2d');
  if(!context)throw new Error('当前浏览器无法生成截图');
  context.drawImage(video,0,0,canvas.width,canvas.height);
  const blob=await new Promise((resolve,reject)=>{try{canvas.toBlob(value=>value?resolve(value):reject(new Error('截图生成失败，未保存或上传')),'image/png');}catch{reject(new Error('当前视频不允许本机截图，未保存或上传'));}});
  const url=URL.createObjectURL(blob);
  try{
    const popup=dialog(`<h2>截图到本机</h2><p class="notice">${e(source)}。仅保存在你指定的本机位置，不会写入衣橱或发送给 AI。</p><img class="preview-image" src="${e(url)}" alt="${e(source)}"><p><a class="btn" href="${e(url)}" download="fitvision-${isRemote?'remote-frame':'local-preview'}.png">保存 PNG</a></p>`);
    popup.addEventListener('close',()=>URL.revokeObjectURL(url),{once:true});
  }catch(error){URL.revokeObjectURL(url);throw error;}
}
