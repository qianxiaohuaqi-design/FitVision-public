import {snapshot} from './snapshot.js';
import {request,allItems} from './api.js';
import {trial,stopTrial,applyToTrial} from './trial-ui.js';
import {e,categories,label,on,dialog,toast,toggle} from './ui.js';
let mounted=false,stream=null,closetCategory=null,cameraPending=false,cameraGeneration=0;
export async function studio(root){
  if(!mounted){root.innerHTML=`<div class="studio-head"><div><div class="eyebrow">YOUR EVERYDAY RITUAL</div><div class="studio-title">私人试衣工作室</div></div><a class="btn" href="#/outfits">搭配与套装</a></div><section class="studio-shell"><div class="mirror-stage"><div class="mirror-placeholder" id="mirror-placeholder"><strong>Make room<br>for your own style.</strong><p>开启本地相机，或先从衣橱选择今天的搭配。</p><p>选衣和离线参考图不会自动启动云端。</p></div><video id="studio-camera" autoplay playsinline muted hidden></video><video id="vton-video-split" autoplay playsinline style="display:none"></video></div><div class="mirror-top"><span class="eyebrow">FITVISION · ATELIER</span><div class="mirror-feedback"><span id="studio-status" class="mirror-status">本地待机 · 未上传视频</span><small id="camera-state">本地相机未开启</small></div></div><div id="selection" class="selection-bar"></div><aside id="closet" class="closet" aria-label="右侧衣橱" hidden></aside><div class="mirror-dock"><button id="open-closet">衣橱</button><button id="camera">开启相机</button><button id="preview" class="gold">整套参考图</button><button id="snapshot">截图到本机</button><button id="clear-selection">清空本地选择</button><select id="trial-mode" aria-label="试穿模式"><option value="single">快速单件</option><option value="outfit">整套上装+下装</option><option value="experimental">实验组合（未验证）</option></select><select id="trial-duration" aria-label="本次会话最大时长"><option value="15">最多15秒</option><option value="30" selected>最多30秒</option><option value="60">最多60秒</option><option value="120">最多120秒</option><option value="300">最多300秒</option></select><button id="cloud-trial">真实试穿 / 停止</button><button id="hot-switch">发送到已有连接</button><a class="btn" href="#/roles">AI 伙伴</a></div></section>`;
    on('#open-closet','click',async()=>{const panel=root.querySelector('#closet');panel.hidden=!panel.hidden;if(!panel.hidden){closetCategory=null;await renderCloset(root);}},root);
    on('#camera','click',async(_,button)=>{
      if(stream||cameraPending){await closeCamera(root,'本地相机已关闭');return;}
      if(!confirm('允许打开本机相机预览？这一步不上传画面、不启动云端试衣。'))return;
      const ticket=++cameraGeneration;cameraPending=true;button.textContent='取消相机请求';root.querySelector('#camera-state').textContent='等待本机相机权限';
      try{const opened=await navigator.mediaDevices.getUserMedia({video:true,audio:false});
        if(ticket!==cameraGeneration||document.hidden){opened.getTracks().forEach(t=>t.stop());return;}
        stream=opened;const video=root.querySelector('#studio-camera');video.srcObject=stream;video.hidden=false;root.querySelector('#mirror-placeholder').hidden=true;root.querySelector('#camera-state').textContent='本机相机预览';
        opened.getVideoTracks().forEach(track=>track.addEventListener('ended',()=>{if(stream===opened)void closeCamera(root,'相机已断开或权限被撤销').catch(()=>{});},{once:true}));
      }catch(error){if(ticket===cameraGeneration)root.querySelector('#camera-state').textContent='相机未开启 · 请检查权限';throw error;}
      finally{if(ticket===cameraGeneration){cameraPending=false;button.textContent=stream?'关闭相机':'开启相机';}}
    },root);
    on('#preview','click',async()=>{const experimental=root.querySelector('#trial-mode').value==='experimental';const plan=experimental?await request('/outfit-draft/reference-plan'):null;const result=await request(experimental?'/outfits/preview-experimental':'/outfits/preview',{method:'POST',data:experimental?{expected_draft_revision:plan.draft_revision}:{},raw:true});const url=URL.createObjectURL(await result.blob());const popup=dialog(`<h2>${experimental?'实验组合参考图':'整套离线参考图'}</h2><p class="notice">仅在本机拼图，不是真人试衣结果。${experimental?'类别效果未验证；真实测试由你单独开始。':'上装+下装双区域参考，没有发送到 AI。'}</p>${experimental?'<ol>'+plan.items.map(p=>'<li>'+e(p.panel)+'. '+e(p.name)+' · '+e(p.category)+'</li>').join('')+'</ol>':''}<img class="preview-image" src="${e(url)}" alt="本地服装参考图"><p><a class="btn" href="${e(url)}" download="${experimental?'fitvision-experimental-reference':'fitvision-outfit-reference'}.png">保存参考图</a></p>`);popup.addEventListener('close',()=>URL.revokeObjectURL(url),{once:true});},root);
    on('#snapshot','click',async(_,button)=>{if(button.disabled)return;button.disabled=true;try{await snapshot(root);}finally{button.disabled=false;}},root);
    on('#clear-selection','click',async()=>{const draft=await request('/outfit-draft');await request('/outfit-draft',{method:'PUT',data:{slots:{},expected_revision:draft.revision}});await selection(root);if(!root.querySelector('#closet').hidden)await renderCloset(root);toast('本地待试穿选择已清空');},root);
    on('#cloud-trial','click',()=>trial(stream,root.querySelector('#trial-mode').value,Number(root.querySelector('#trial-duration').value)),root);
    on('#hot-switch','click',applyToTrial,root);
    document.addEventListener('visibilitychange',()=>{if(document.hidden&&(stream||cameraPending))void closeCamera(root,'页面隐藏，本地相机已关闭').catch(()=>{});});
    mounted=true;
  }
  await selection(root);
}
async function closeCamera(root,reason){
  ++cameraGeneration;cameraPending=false;const old=stream;stream=null;old?.getTracks().forEach(track=>track.stop());window.globalWebcamStream=null;
  root.querySelector('#studio-camera').srcObject=null;root.querySelector('#studio-camera').hidden=true;root.querySelector('#mirror-placeholder').hidden=false;root.querySelector('#camera').textContent='开启相机';root.querySelector('#camera-state').textContent=reason;
  return stopTrial();
}
async function selection(root){const [draft,items]=await Promise.all([request('/outfit-draft'),allItems()]);const ids=Object.values(draft.slots).flat().filter(Boolean);root.querySelector('#selection').innerHTML='<span class="eyebrow">待试穿搭配</span><br>'+e(ids.map(id=>items.find(i=>i.id===id)?.name||'旧服装').join(' · ')||'尚未选择服装');}
async function renderCloset(root){const panel=root.querySelector('#closet');const [counts,items,draft]=await Promise.all([request('/wardrobe/categories'),allItems(),request('/outfit-draft')]);panel.innerHTML=`<div class="inline"><strong>${closetCategory?e(label(closetCategory)):'选择服装分类'}</strong><button id="close-closet" aria-label="关闭右侧衣橱">×</button></div>${closetCategory?'<button id="back-categories">← 返回类别</button>':''}<div id="closet-items">${closetCategory?items.filter(i=>i.category===closetCategory).map(i=>`<button data-select="${e(i.id)}" class="small-card"><img src="${e(i.image_url)}" alt=""><span>${e(i.name)}</span><span>${(i.category==='accessories'?draft.slots.accessories.includes(i.id):draft.slots[i.category]===i.id)?'✓':''}</span></button>`).join('')||'<p class="muted">暂无单品，请前往数字衣橱导入。</p>':counts.map(c=>`<button data-category="${e(c.id)}">${e(c.label)}<span>${c.count} ›</span></button>`).join('')}</div><p><a class="muted" href="#/wardrobe">打开完整衣橱 →</a></p>`;
  on('#close-closet','click',()=>panel.hidden=true,panel);on('#back-categories','click',async()=>{closetCategory=null;await renderCloset(root);},panel);on('[data-category]','click',async(_,el)=>{closetCategory=el.dataset.category;await renderCloset(root);},panel);on('[data-select]','click',async(_,el)=>{const item=items.find(i=>i.id===el.dataset.select);await request('/outfit-draft',{method:'PUT',data:{slots:toggle(draft.slots,item),expected_revision:draft.revision}});await renderCloset(root);await selection(root);},panel);
}
