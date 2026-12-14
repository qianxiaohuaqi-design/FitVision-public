import {request} from './api.js';
import {dialog,e} from './ui.js';

const reasons = {
  credential_window_open:'旧凭证仍可能用于连接，请在下方时间之后核实。',
  provider_has_active_sessions:'服务商账户还有活动连接，可能包括其他窗口或项目；暂不能确认本次已结束。',
  provider_activity_unknown:'服务商暂未提供活动数量，状态仍待核实。',
  provider_query_failed:'本次未能查询服务商。记录已保留，可以稍后重试。',
  credential_changed:'当前凭据与这条会话不一致。请恢复原凭据后核实。',
  legacy_evidence_missing:'这条旧记录缺少凭据关联或有效期，不能自动解除。需要结合服务商记录人工核对。',
  provider_zero:'已核实：同一服务商账户当前没有活动连接。账单未核实。',
  vidu_ended:'已核实：Vidu S2 云端实时会话已结束，可立即开启下一场。账单未核实。',
  provider_duration_elapsed:'服务商未提供活动计数。这次凭证和服务端会话时限均已过去，可重新试衣。账单未核实。',
};
const timeLabel=value=>value?new Date(value*1000).toLocaleTimeString('zh-CN',{hour12:false}):'未知';
export const isTrialResolved=session=>['stopped','not_started'].includes(session.status);
export function checkTrialRecovery(id){
  return request('/realtime/recovery/'+encodeURIComponent(id)+'/check',{
    method:'POST',data:{},signal:AbortSignal.timeout(12000),
  });
}
export function recoveryMarkup(sessions){
  return `<section id="trial-recovery-panel"><p>查询上一场试衣的连接状态。账单需在服务商处核对。</p>
    ${sessions.length?sessions.map(session=>`<article class="recovery-record"><h3>Vidu S2 试穿 · ${e(session.id.slice(0,8))}</h3>
      <p>${e(session.recovery_reason==='provider_duration_elapsed'?'会话时限已过':session.status==='stopped'?'连接已核实结束':session.status==='not_started'?'未向浏览器交付凭证，本次未启动':'本次状态待核实')}</p>
      <p>${e(reasons[session.recovery_reason]||'停止或页面中断后保留了记录，请核实远端状态。')}</p>
      ${session.next_check_at&&session.status!=='stopped'?`<p>最早核实时间：${e(timeLabel(session.next_check_at))}</p>`:''}
      ${!isTrialResolved(session)?`<button type="button" class="btn" data-recovery-check="${e(session.id)}">核实状态</button>`:''}
      <p class="small muted">账单：${session.billing_status==='not_started'?'本次未启动':'未核实'}</p></article>`).join(''):'<p class="notice">没有待处理的试穿记录，可以返回试衣间。</p>'}
    <p id="trial-recovery-feedback" role="status" aria-live="polite"></p>
    <button type="button" class="btn" data-recovery-refresh>刷新本地记录</button></section>`;
}

export async function openTrialRecovery(onResolved=async()=>{},onRecordsChanged=()=>{}){
  let sessions=(await request('/realtime/recovery')).sessions;
  dialog(recoveryMarkup(sessions),'试衣会话核实');
  onRecordsChanged(sessions);
  const panel=document.querySelector('#trial-recovery-panel');
  let busy=false;
  panel.addEventListener('click',async event=>{
    const button=event.target.closest('[data-recovery-check],[data-recovery-refresh]');
    if(!button||busy)return;
    busy=true;button.disabled=true;
    const feedback=panel.querySelector('#trial-recovery-feedback');
    feedback.textContent=button.dataset.recoveryCheck?'正在核实状态…':'正在读取本地记录…';
    try{
      if(button.dataset.recoveryCheck){
        const result=await checkTrialRecovery(button.dataset.recoveryCheck);
        sessions=sessions.map(row=>row.id===result.id?result:row);
        if(isTrialResolved(result))await onResolved(result);
      }else sessions=(await request('/realtime/recovery')).sessions;
      onRecordsChanged(sessions);
      if(!panel.isConnected)return;
      const template=document.createElement('template');template.innerHTML=recoveryMarkup(sessions);
      panel.innerHTML=template.content.firstElementChild.innerHTML;
      const next=button.dataset.recoveryCheck&&panel.querySelector(`[data-recovery-check="${CSS.escape(button.dataset.recoveryCheck)}"]`);
      (next||panel.querySelector('[data-recovery-refresh]')).focus();
    }catch(error){if(panel.isConnected){feedback.textContent=error.message||'核实未完成，记录保持原状。';button.disabled=false;}}
    finally{busy=false;}
  });
}
