let csrf = '';
let owner = null;
export class ApiError extends Error { constructor(message, code, details) { super(message); Object.assign(this,{code,details}); } }
export async function bootstrap() {
  const result = await fetch('/api/v2/bootstrap',{cache:'no-store',credentials:'same-origin'});
  const body = await result.json();
  if (!result.ok) throw new ApiError(body.error?.message || '本地连接失败',body.error?.code);
  csrf=body.data.csrf_token;
  owner=body.data.user?.user_id||null;
  return body.data;
}
export async function request(path, {method='GET',data,headers={},raw=false,signal,keepalive=false}={}) {
  if (!csrf) await bootstrap();
  const options={method,credentials:'same-origin',cache:'no-store',signal,keepalive,headers:{...headers}};
  const reviewedOwner=owner;
  if(owner&&!new Headers(headers).has('X-FitVision-Owner'))options.headers['X-FitVision-Owner']=owner;
  if (method!=='GET') options.headers['X-FitVision-CSRF']=csrf;
  if (data instanceof FormData) options.body=data;
  else if (data!==undefined) { options.body=JSON.stringify(data);options.headers['Content-Type']='application/json'; }
  const result=await fetch('/api/v2'+path,options);
  if(reviewedOwner!==owner)throw new ApiError('账号已切换，请刷新并核对','OWNER_CHANGED');
  if (!result.ok) {
    const body=await result.json().catch(()=>({}));
    throw new ApiError(body.error?.message || '请求未完成',body.error?.code,body.error?.details);
  }
  if(raw)return result;
  const {data:payload}=await result.json();
  if(['/account/register','/account/login','/account/logout'].includes(path))owner=payload.user_id||null;
  if(payload?.csrf_token)csrf=payload.csrf_token;
  return payload;
}
export async function allItems() {
  let rows=[],page=1;
  while(true){const data=await request('/wardrobe/items?page_size=100&page='+page);rows.push(...data.items);if(rows.length>=data.total) return rows;page++;}
}
export async function streamChat(role,cid,data,onEvent) {
  const result=await request('/characters/'+role+'/conversations/'+cid+'/stream',{method:'POST',data,raw:true});
  const reader=result.body.getReader(),decoder=new TextDecoder();let buffer='',completed=false;
  try{
    while(true){const {value,done}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});let end;
      while((end=buffer.indexOf('\n\n'))>=0){const frame=buffer.slice(0,end);buffer=buffer.slice(end+2);for(const line of frame.split('\n'))if(line.startsWith('data: ')){const event=JSON.parse(line.slice(6));if(event.type==='done')completed=true;onEvent(event);}}}
    if(!completed)throw new ApiError('回复连接中断，请刷新确认已保存记录，再决定是否重发','CHAT_STREAM_INTERRUPTED');
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
