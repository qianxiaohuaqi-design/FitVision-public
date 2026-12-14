import {bootstrap,request} from './api.js';
import {e,heading,on,guard,toast} from './ui.js';
import {wardrobe,tagsView,outfitsView,tagEditor} from './wardrobe-ui.js';
import {rolesView,roleView,chatView} from './characters-ui.js';
import {studio} from './studio-ui.js';
const app=document.querySelector('#app');
const mirror=document.createElement('main');mirror.id='studio-root';document.querySelector('.app-header').after(mirror);
let currentHash='',renderVersion=0;
window.fitvisionUnsaved=false;
async function render(){
  const hash=location.hash||'#/studio';
  if(window.fitvisionUnsaved && hash!==currentHash){if(!confirm('当前文件有未保存修改，确认离开？')){history.replaceState(null,'',currentHash);return;}window.fitvisionUnsaved=false;}
  currentHash=hash;const version=++renderVersion;const [page,id,tab]=hash.replace(/^#\//,'').split('/');
  document.querySelectorAll('nav a').forEach(a=>a.classList.toggle('active',a.hash===hash||(a.hash==='#/roles'&&['role','chat'].includes(page))||(a.hash==='#/wardrobe'&&['tags','tag','tag-edit','item-tags','outfits','outfit'].includes(page))));
  app.style.display=page==='studio'?'none':'';mirror.style.display=page==='studio'?'':'none';
  const viewRoot=document.createElement('section');
  if(page!=='studio'){viewRoot.innerHTML='<p class="empty">正在读取本地资料…</p>';app.replaceChildren(viewRoot);}
  try{
    switch(page){
      case 'studio':await studio(mirror);break;
      case 'wardrobe':await wardrobe(viewRoot);break;
      case 'tags':await tagsView(viewRoot);break;
      case 'tag':await tagsView(viewRoot,id);break;
      case 'tag-edit':await tagEditor(viewRoot,id);break;
      case 'item-tags':await tagsView(viewRoot,null,id);break;
      case 'outfits':await outfitsView(viewRoot);break;
      case 'outfit':await outfitsView(viewRoot,id);break;
      case 'roles':await rolesView(viewRoot);break;
      case 'role':await roleView(viewRoot,id,tab);break;
      case 'chat':await chatView(viewRoot,id,tab);break;
      case 'settings':await settings(viewRoot);break;
      case 'help':help(viewRoot);break;
      default:location.hash='#/studio';
    }
  }catch(error){if(version!==renderVersion)return;app.style.display='';mirror.style.display='none';app.innerHTML=heading('暂时无法完成这一步')+`<div class="card"><p>${e(error.message)}</p><div class="actions"><button id="retry" class="dark">重新读取</button><a class="btn" href="#/studio">返回工作室</a></div></div>`;on('#retry','click',render,app);}
}
async function settings(app){
  const config=await request('/settings');
  app.innerHTML=heading('引擎与模型设置','密钥只保存在本机配置中。保存不等于允许发送图片、聊天或记忆。')+`<div class="split"><aside class="card"><h3>当前运行边界</h3><span class="badge">${config.external_calls_enabled?'外部能力可申请':'外部调用关闭'}</span><p class="muted">配置不会自动触发联网测速或模型请求。</p><p id="model-limits" class="notice">${config.model_request_limits?`文字模型最多同时 ${e(config.model_request_limits.max_concurrent)} 个请求；聊天、记忆整理和日记合计 ${e(config.model_request_limits.max_requests)} 次 / ${e(config.model_request_limits.window_seconds)} 秒。这是频率保护，不是费用上限。`:"文字模型限制尚未读取，请重新连接。"}</p><a class="btn" href="/legacy/">旧 NiceGUI 入口</a></aside><form class="card" id="settings-form"><h2>凭证与端点</h2>${['DECART_API_KEY','VIDU_API_KEY','LLM_API_KEY'].map(key=>`<label class="field">${key} · ${config.configured[key]?'已配置（不回显）':'未配置'}<input name="${key}" type="password" autocomplete="new-password" placeholder="留空保留现有配置"></label>`).join('')}<label class="field">LLM_API_BASE<input name="LLM_API_BASE" value="${e(config.llm_base)}" required></label><label class="field">LLM_MODEL<input name="LLM_MODEL" value="${e(config.llm_model)}" required></label><p class="notice">此前在源码历史中暴露过的有效密钥应在服务商侧撤销/轮换；删除当前源码不代表历史凭证已失效。</p><button class="dark" type="submit">保存到本机</button><h3>服务商能力</h3>${config.providers.map(p=>`<p class="muted">${e(p.id)} · ${e(p.capability)} · ${p.verified?'本地已验证':'真实云端待验证'}</p>`).join('')}</form></div>`;
  on('#settings-form','submit',async(ev,form)=>{ev.preventDefault();const values=Object.fromEntries(new FormData(form));await request('/settings',{method:'PUT',data:values});form.querySelectorAll('[type=password]').forEach(el=>el.value='');toast('本机配置已保存，没有发起外部请求');await settings(app);},app);
}
function help(app){app.innerHTML=heading('使用说明','本地数据、待试穿选择与真实试衣分别记录。')+`<div class="help-grid"><article class="card"><h2>先整理自己的衣橱</h2><p>导入本地 JPG、PNG、WebP；收藏和标签帮助筛选。套装可直接选择多件服装，应用后只更新待试穿搭配。</p><p>右侧衣橱先显示七个类别，打开面板不会移动镜面；普通参考图为上装+下装拼接，实验组合为未验证的多件网格；都不是试衣结果。截图仅在本机预览和保存，不自动上传。</p></article><article class="card"><h2>角色、记忆与日记</h2><p>每个角色独立保存 SOUL 和 MEMORY。SOUL 只有你主动保存才改变，记忆整理另需授权。</p><p>移除记忆会保留历史；恢复生成新版本。无法保证备份清除时，不提供“彻底删除成功”。</p></article><article class="card"><h2>数据与费用边界</h2><p>本轮真实视频、云端计费及停止尚未验收。外部调用默认关闭；开放后仍需逐次确认传输与费用。</p><p>本地模板不是模型生成；配置 Key 不自动授权聊天或记忆上传。外部失败不会无限重试。</p></article><article class="card"><h2>已有入口与扩展</h2><p><a class="btn" href="/legacy/">打开旧 NiceGUI</a></p><p>Vidu、语音、手势、美妆、录制和 MCP 等保持后续入口，不伪装成已完成能力。</p></article></div>`;}
window.addEventListener('hashchange',()=>render());
window.addEventListener('beforeunload',event=>{if(window.fitvisionUnsaved){event.preventDefault();event.returnValue='';}});
guard(async()=>{await bootstrap();document.querySelector('#connection').textContent='本机私有工作室';await render();})();
