import {bootstrap, request} from './api.js';

const get=id=>document.getElementById('remote-'+id);
const socketURL=(location.protocol==='https:'?'wss:':'ws:')+'//'+location.host+'/api/v2/remote/ws';
const send=(socket,data)=>{
  if(socket?.readyState!==WebSocket.OPEN)return false;
  socket.send(JSON.stringify(data));
  return true;
};

function connect(hello,onMessage,onEnd){
  const socket=new WebSocket(socketURL);
  socket.onopen=()=>send(socket,hello);
  socket.onmessage=event=>onMessage(JSON.parse(event.data));
  socket.onclose=onEnd;
  return socket;
}

function controllerView(state,changed,active){
  const titles=changed?[]:state.queue.map(item=>String(item.name||'未命名搭配').slice(0,120));
  const index=Number.isInteger(state.index)&&state.index>=0&&state.index<titles.length?state.index:-1;
  return {titles,index,active,changed};
}

function queueKey(state){
  return JSON.stringify(state.queue.map(item=>[item.id,item.name]));
}

function renderApproval(container,packet,isPhone,count){
  container.innerHTML='<h2 id="remote-heading">核对配对码</h2>'+
    '<p>请确认两块屏幕上的六位数字相同。</p><strong id="remote-pin" class="remote-pin"></strong>'+
    '<p id="remote-permission"></p><button id="remote-approve" class="remote-button remote-primary">确认配对</button>'+
    '<button id="remote-cancel" class="remote-button">取消配对</button>';
  get('pin').textContent=packet.pin;
  get('permission').textContent=isPhone
    ?'可切换清单、在电脑截图和停止试衣。试衣中换装会发送服装参考图给 Vidu，试衣继续，适用本场确认的计费规则。结束试衣后自动断开。'
    :'允许遥控当前 '+count+' 套搭配、在本机截图和停止试衣。试衣中换装会发送服装参考图给 Vidu，试衣继续，适用本场确认的计费规则。结束试衣后自动断开。';
}

function approve(socket){
  if(!send(socket,{action:'approve'}))return;
  get('approve').disabled=true;
  get('approve').textContent='等待另一端确认…';
}

export function createRemote(bridge){
  let current=null;
  if(!document.querySelector('link[data-remote-style]')){
    const style=document.createElement('link');
    style.dataset.remoteStyle='';
    style.rel='stylesheet';
    style.href=new URL('./remote.css',import.meta.url);
    document.head.append(style);
  }

  function dispose(){
    const session=current;
    if(!session)return;
    current=null;
    clearInterval(session.tick);
    window.removeEventListener('pagehide',dispose);
    session.socket?.close();
    session.dialog.close();
    session.dialog.remove();
    document.getElementById('fv-tools')?.classList.remove('remote-linked');
  }

  // Bind the first actual trial, never the temporary "preparing" flag or the
  // retained ID of an already stopped engine. No trial ID leaves this screen.
  function sample(session){
    if(!session||current!==session)return null;
    const state=bridge.alive()&&bridge.state();
    if(!state||state.user?.user_id!==session.user){
      dispose();
      return null;
    }
    const trial=state.trial;
    const id=state.active&&!trial?.localDisconnected&&!['idle','stopping','stopped'].includes(trial?.status)
      ?trial?.sessionId:null;
    if(session.trialId&&session.trialId!==id){
      dispose();
      bridge.toast('试衣已结束或场次已变化，遥控已断开');
      return null;
    }
    if(id)session.trialId=id;
    return state;
  }

  function disconnected(session){
    if(!sample(session))return;
    const message=session.paired?'遥控已断开，请在工作台核对试衣状态。':'配对已取消或过期，请重新发起。';
    if(!session.dialog.open){
      dispose();
      bridge.toast(message);
      return;
    }
    clearInterval(session.tick);
    document.getElementById('fv-tools')?.classList.remove('remote-linked');
    session.paired=false;
    session.panel.innerHTML='<h2 id="remote-heading">连接已结束</h2><p></p>'+
      '<button id="remote-retry" class="remote-button remote-primary">重新配对</button>';
    session.panel.querySelector('p').textContent=message;
    get('retry').onclick=()=>{dispose();void open();};
  }

  function sync(session){
    const state=sample(session);
    if(!state||!session.paired)return null;
    session.changed ||= session.approvedQueue!==queueKey(state);
    const view=controllerView(state,session.changed,!!session.trialId);
    const signature=JSON.stringify(view);
    if(signature===session.signature)return state;
    session.signature=signature;
    send(session.socket,{action:'state',...view,version:++session.version});
    get('state').textContent=session.changed
      ?'试衣清单已变化，仅保留停止操作。请断开后重新配对。'
      :'已授权 '+view.titles.length+' 套搭配。关闭这个窗口后仍可遥控，关闭工作台或退出登录即断开。';
    return state;
  }

  async function run(session,command){
    const state=sync(session);
    if(!state||command.seq<=session.last)return;
    session.last=command.seq;
    const {action,index,seq,version}=command;
    const result=value=>send(session.socket,{action:'result',seq,result:value});
    if(!session.trialId&&(state.active||action==='stop'))return result('busy');
    if(action!=='stop'){
      if(version!==session.version||session.changed)return result('changed');
      if(session.busy)return result('busy');
    }
    session.busy++;
    try{
      const ok=await bridge.control(action,index);
      if(!sync(session))return;
      result(ok===false?'failed':'ok');
    }catch(error){
      if(sample(session)){
        result('failed');
        bridge.toast(error.message||'请检查试衣状态');
      }
    }finally{
      session.busy--;
    }
  }

  function handle(session,packet){
    const state=sample(session);
    if(!state)return;
    const {panel,socket}=session;
    if(packet.event==='offer'){
      panel.innerHTML='<h2 id="remote-heading">双屏遥控</h2>'+
        (packet.qr?'<p>用手机扫码，登录同一账号后核对配对码。</p><img id="remote-qr" alt="临时遥控配对二维码">':
         '<p>本机工作台仅允许这台电脑连接。打开遥控窗口后，可以将它拖到另一块屏幕。手机扫码需要使用同一 HTTPS 站点。</p>')+
        '<p id="remote-timer" class="remote-muted"></p>'+
        '<a class="remote-button remote-primary" id="remote-second" rel="noopener noreferrer" target="_blank">打开同机遥控窗口</a>';
      if(packet.qr)get('qr').src=packet.qr;
      get('second').href='/studio/remote.html#'+packet.invite;
      const deadline=Date.now()+packet.seconds*1000;
      const countdown=()=>{
        const seconds=Math.max(0,Math.ceil((deadline-Date.now())/1000));
        if(get('timer'))get('timer').textContent='仅可使用一次 · '+seconds+' 秒后过期';
      };
      countdown();
      session.tick=setInterval(countdown,1000);
    }else if(packet.event==='verify'){
      clearInterval(session.tick);
      const reviewed=queueKey(state);
      renderApproval(panel,packet,false,state.queue.length);
      get('cancel').onclick=dispose;
      get('approve').onclick=()=>{
        const latest=sample(session);
        if(!latest)return;
        if(queueKey(latest)!==reviewed){
          dispose();
          bridge.toast('清单已变化，请重新配对');
          return;
        }
        session.approvedQueue=reviewed;
        approve(socket);
      };
    }else if(packet.event==='paired'){
      session.paired=true;
      panel.innerHTML='<h2 id="remote-heading">遥控已连接</h2><p id="remote-state"></p>'+
        '<p>断开遥控后，试衣仍会继续。如需结束，请点「停止试衣」。</p>'+
        '<button id="remote-disconnect" class="remote-button remote-primary">断开遥控</button>';
      get('disconnect').onclick=dispose;
      if(!sync(session))return;
      session.tick=setInterval(()=>sync(session),400);
      document.getElementById('fv-tools')?.classList.add('remote-linked');
      session.dialog.close();
      bridge.toast('双屏遥控已连接');
    }else if(packet.action){
      void run(session,packet);
    }
  }

  async function open(){
    if(current&&sample(current)){
      if(!current.dialog.open)current.dialog.showModal();
      return;
    }
    const user=bridge.state().user?.user_id;
    if(!user){bridge.toast('请先登录账号再配对');return;}
    const dialog=document.createElement('dialog');
    dialog.className='remote-dialog remote-surface';
    dialog.setAttribute('aria-labelledby','remote-heading');
    dialog.innerHTML='<button id="remote-close" aria-label="关闭" class="remote-close">×</button>'+
      '<div class="remote-panel" aria-live="polite"><h2 id="remote-heading">正在准备遥控…</h2></div>';
    const session={dialog,user,panel:dialog.lastElementChild,version:0,last:0,busy:0,paired:false,changed:false};
    current=session;
    if(!sample(session))return;
    document.body.append(dialog);
    get('close').onclick=()=>dialog.close();
    dialog.onclose=()=>{if(current===session&&!session.paired)dispose();};
    window.addEventListener('pagehide',dispose);
    dialog.showModal();
    try{
      const boot=await bootstrap();
      if(!sample(session))return;
      if(boot.user?.user_id!==user)throw Error('登录状态已切换，请刷新');
      session.socket=connect({role:'screen',csrf:boot.csrf_token},
        packet=>handle(session,packet),()=>disconnected(session));
    }catch(error){
      if(current===session){dispose();bridge.toast(error.message||'遥控暂不可用');}
    }
  }
  return {open,dispose,observe(){if(current)sync(current);}};
}

function controller(){
  const invite=location.hash.slice(1);
  history.replaceState(null,'',location.pathname);
  const panel=get('panel'),badge=get('badge');
  let socket=null,view=null,seq=0,closed=false;
  const outstanding=new Map();

  function finish(message='遥控已断开'){
    if(closed)return;
    closed=true;
    for(const timer of outstanding.values())clearTimeout(timer);
    outstanding.clear();
    socket?.close();
    view=null;
    badge.textContent='未连接';
    panel.innerHTML='<h2 id="remote-heading"></h2><p>请从工作台重新配对。断开遥控不会停止试衣，请在电脑上核对结束状态。</p>'+
      '<a href="/studio/" class="remote-button remote-primary">返回工作台</a>';
    get('heading').textContent=message;
  }

  function enableControls(){
    const offline=!view||view.changed||outstanding.size>0;
    for(const button of panel.querySelectorAll('[data-remote-command], [data-remote-select]')){
      const action=button.dataset.remoteCommand;
      if(action==='stop')button.disabled=!view?.active;
      else if(action==='shot')button.disabled=offline;
      else if(!action)button.disabled=offline||Number(button.dataset.remoteSelect)===view.index;
      else button.disabled=offline||view.titles.length<2;
    }
  }

  function issue(action,index=-1){
    if(!view||closed||(!action&&index<0)||(action!=='stop'&&(view.changed||outstanding.size)))return;
    if(!send(socket,{action,index,seq:++seq,version:view.version})){finish();return;}
    outstanding.set(seq,setTimeout(()=>finish('电脑未确认操作'),15000));
    enableControls();
    get('result').textContent='等待电脑确认…';
  }

  function display(state){
    if(!view){
      panel.innerHTML='<p id="remote-number" class="remote-number"></p>'+
        '<h2 id="remote-title"></h2><div class="remote-pair">'+
        '<button class="remote-button" id="remote-prev" data-remote-command="prev">上一套</button>'+
        '<button class="remote-button remote-primary" id="remote-next" data-remote-command="next">下一套</button></div>'+
        '<button class="remote-button" id="remote-shot" data-remote-command="shot">在电脑上截图</button>'+
        '<button class="remote-button remote-danger" id="remote-stop" data-remote-command="stop">停止试衣</button>'+
        '<p id="remote-result" role="status"></p>'+
        '<div id="remote-list" aria-label="已授权的试衣清单"></div>'+
        '<p class="remote-muted">试衣中换装会把服装参考图发给 Vidu。断开遥控不会停止试衣。</p>'+
        '<button class="remote-button remote-quiet" id="remote-disconnect">断开遥控</button>';
      for(const button of panel.querySelectorAll('[data-remote-command]')){
        button.onclick=()=>issue(button.dataset.remoteCommand);
      }
      get('disconnect').onclick=()=>finish();
    }
    view=state;
    const {active,index,titles,changed}=state;
    badge.textContent=active?'试衣中':'已连接';
    get('number').textContent=changed?'试衣清单已变化':index<0?'试衣清单':'清单位置 · '+(index+1)+' / '+titles.length;
    get('title').textContent=changed?'请重新配对':titles[index]||(titles.length?'选择一套搭配':'清单暂时为空');
    get('stop').hidden=!active;
    get('result').textContent=changed?'切换已暂停。请在电脑上重新配对。':titles.length?'':'在电脑加入搭配后，请重新配对。';
    const list=get('list');
    list.replaceChildren();
    titles.forEach((title,i)=>{
      const row=document.createElement('button');
      row.className='remote-row';
      row.dataset.remoteSelect=String(i);
      row.setAttribute('aria-pressed',String(i===index));
      row.onclick=()=>issue('select',i);
      const position=document.createElement('span');
      position.textContent=String(i+1).padStart(2,'0');
      const label=document.createElement('span');
      label.textContent=title;
      row.append(position,label);
      list.append(row);
    });
    enableControls();
  }

  function handle(packet){
    if(closed)return;
    if(packet.event==='verify'){
      badge.textContent='待确认';
      renderApproval(panel,packet,true);
      get('approve').onclick=()=>approve(socket);
      get('cancel').onclick=()=>finish('配对已取消');
    }else if(packet.event==='paired'){
      panel.textContent='正在同步试衣清单…';
    }else if(packet.action==='state'){
      display(packet);
    }else if(packet.action==='result'&&outstanding.has(packet.seq)){
      clearTimeout(outstanding.get(packet.seq));
      outstanding.delete(packet.seq);
      enableControls();
      const messages={ok:'电脑已响应，请核对镜面状态。',busy:'正在执行上一项，请稍后再试。',
        changed:'清单或选中项已更新，请重新核对。',failed:'操作未完成，请查看电脑上的提示。'};
      get('result').textContent=messages[packet.result];
    }
  }

  async function start(){
    const boot=await bootstrap();
    if(closed)return;
    if(!boot.authenticated){
      panel.innerHTML='<h2 id="remote-heading">登录同一账号</h2><p>使用电脑上的 FitVision 账号，登录后继续配对。</p>'+
        '<form id="remote-form"><label for="remote-name">用户名</label>'+
        '<input id="remote-name" name="username" required maxlength="64" autocomplete="username">'+
        '<label for="remote-password">密码</label>'+
        '<input type="password" id="remote-password" name="password" required maxlength="128" autocomplete="current-password">'+
        '<p role="alert" id="remote-error"></p><button id="remote-login" class="remote-button remote-primary">登录并继续</button></form>';
      get('form').onsubmit=async event=>{
        event.preventDefault();
        const password=get('password'),login=get('login');
        if(login.disabled)return;
        login.disabled=true;
        try{
          await request('/account/login',{method:'POST',data:{username:get('name').value,password:password.value}});
          if(boot.public_profile&&'BroadcastChannel' in window){
            const channel=new BroadcastChannel('fitvision-public-account');
            channel.postMessage('changed');channel.close();
          }
          password.value='';
          await start();
        }catch(error){
          if(!closed)get('error').textContent=error.message;
        }finally{login.disabled=false;}
      };
      return;
    }
    panel.innerHTML='<h2 id="remote-heading">连接试衣镜</h2><p id="remote-owner"></p>'+
      '<p>请只连接自己的电脑。核对配对码后，即可遥控清单和截图。</p>'+
      '<button class="remote-button remote-primary" id="remote-connect">请求配对</button>';
    get('owner').textContent='当前账号 · '+boot.user.username;
    get('connect').onclick=()=>{
      get('connect').disabled=true;
      badge.textContent='连接中';
      socket=connect({role:'phone',invite,csrf:boot.csrf_token},handle,
        ()=>finish(view?'遥控已断开':'配对已取消、过期或账号不一致'));
    };
  }
  window.addEventListener('pagehide',()=>finish());
  // QR scanners sometimes reuse the already-open controller tab. A new hash
  // alone doesn't reload JS or consume the new invitation.
  window.addEventListener('hashchange',()=>{
    if(/^#[A-Za-z0-9_-]{43}$/.test(location.hash)){
      finish();
      location.reload();
    }
  });
  if(!/^[A-Za-z0-9_-]{43}$/.test(invite))finish('需要新的配对码');
  else start().catch(()=>finish('无法连接工作台'));
}

if(document.body.id==='remote-controller')controller();
