import {request} from './api.js';
import {e} from './ui.js';
import {categories,crop,cutout,defaultBoxes,dominantColor,localPhoto,png,poseBoxes,raster} from './intake-image.js';

const units={length:'衣长 / 裤长',shoulder:'肩宽',chest:'胸围',waist:'腰围',hip:'臀围',sleeve:'袖长',inseam:'内长',foot:'鞋内长'};
const maxBatch=12;
const owner=bridge=>bridge.state().user?.user_id||'single';
const button=(action,title,variant='')=>`<button type="button" data-intake="${action}" class="intake-btn ${variant}">${e(title)}</button>`;
const options=key=>Object.entries(categories).map(([id,name])=>`<option value="${id}" ${id===key?'selected':''}>${name}</option>`).join('');
const limits={price:'type="number" step=".01" min="0" max="9999999.99" inputmode="decimal"',purchased_on:'type="date"'};
const label=(name,title,value,opt='maxlength="80"')=>
  `<label>${title}<input autocomplete="off" name="${name}" value="${e(value)}" ${opt}></label>`;

function profile(item){
  return {brand:item.brand||'',size:item.size||'',price:item.price??'',purchased_on:item.purchased_on||'',
    location:item.location||'',measurements:{...item.measurements}};
}
function details(row){
  const data=profile(row.details);
  data.price=data.price===''?null:Number(data.price);
  for(const key of Object.keys(data.measurements)){
    const value=data.measurements[key];
    if(value==='')delete data.measurements[key];
    else data.measurements[key]=Number(value);
  }
  return data;
}
function fields(row,edit){
  const data=row.details;
  const purchaseLock=row.shopping_candidate?' disabled':'';
  return `<div class="intake-fields">
    ${edit?'':`${label('name','衣物名称',row.name,'required maxlength="120"')}
      <label>分类<select name="category" required><option value="">请选择</option>${options(row.category)}</select></label>
      <div class="intake-full">${label('tags','标签',row.tagsText,'maxlength="320" placeholder="用顿号或逗号分隔"')}</div>`}
    ${label('brand','品牌',data.brand)}
    ${label('size','尺码',data.size)}
    ${purchaseLock?'<p class="intake-full">这件衣服还在待购中。请先在心愿单确认购入并转入衣橱，再修改实付价、购入日期或分类。</p>':''}
    ${label('price','实付价格（元）',data.price,limits.price+purchaseLock)}
    ${label('purchased_on','购入日期',data.purchased_on,limits.purchased_on+purchaseLock)}
    <div class="intake-full">${label('location','存放位置',data.location,'maxlength="80" placeholder="例如，主卧衣柜第二层"')}</div>
    <details class="intake-full" ${edit||row.expanded?'open':''}>
      <summary>成衣尺寸（厘米）</summary>
      <div class="intake-fields">${Object.entries(units).map(([key,title])=>
        label(key,title,data.measurements[key],'type="number" min=".01" max="500" step="any" inputmode="decimal"')).join('')}</div>
    </details>
  </div>`;
}
function entry(info){
  return {...info,details:profile({}),original:info.photo,url:URL.createObjectURL(info.photo),
    tagsText:info.tags.map(tag=>tag.name).join('、'),tolerance:26,key:crypto.randomUUID()};
}
function parseLabels(row){
  const names=[...new Set(row.tagsText.split(/[,，、;\n；]/).map(x=>x.trim()).filter(Boolean))];
  return names.map(name=>row.tags.find(t=>t.name===name)||{name,kind:'custom'});
}
function valid(row){
  if(!row.name.trim())return '请填写衣物名称';
  if(!Object.hasOwn(categories,row.category))return '请先确认分类';
  const tags=parseLabels(row);
  if(tags.length>16||tags.some(tag=>tag.name.length>40))return '最多 16 个标签，每个标签限 40 字';
  const d=details(row);
  if(d.price!==null && (!Number.isFinite(d.price)||d.price>9999999.99||d.price<0||Math.abs(d.price*100-Math.round(d.price*100))>1e-6))return '请检查实付价格';
  if(Object.values(d.measurements).some(v=>!Number.isFinite(v)||v<=0||v>500))return '请检查成衣尺寸';
  return '';
}

export function createIntake(bridge){
  if(!document.querySelector('link[data-intake-style]')){
    const link=document.createElement('link');
    link.rel='stylesheet'; link.href=new URL('./intake.css',import.meta.url); link.dataset.intakeStyle='';
    document.head.append(link);
  }
  let current=null;
  function dispose(){current?.destroy();current=null;}
  function start(item){
    if(!bridge.alive()||current?.alive())return;
    if(bridge.state().active){bridge.toast('请先停止实时试衣，再整理衣橱');return;}
    dispose();
    current=new IntakeDialog(bridge,item);
    current.open().catch(err=>current?.message(err.message,true));
  }
  return {open:()=>start(null),edit:start,dispose};
}

class IntakeDialog {
  constructor(bridge,item){
    this.bridge=bridge;
    this.account=owner(bridge);
    this.headers={'X-FitVision-Owner':this.account};
    this.edit=Boolean(item);
    this.rows=item?[{...item,details:profile(item)}]:[];
    this.index=0;
    this.busy=false;
    this.dirty=false;
    this.abort=new AbortController();
    this.dialog=document.createElement('dialog');
    this.dialog.id='intake-dialog';
    this.dialog.setAttribute('aria-labelledby','intake-title');
    this.dialog.addEventListener('cancel',ev=>{ev.preventDefault();this.close();});
    this.dialog.addEventListener('keydown',ev=>ev.stopPropagation());
    this.dialog.addEventListener('click',ev=>{
      ev.stopPropagation();
      const btn=ev.target.closest('button');
      if(btn&&!this.busy)void this.handle(btn);
    });
    this.dialog.addEventListener('submit',ev=>ev.preventDefault());
    this.dialog.addEventListener('input',ev=>this.input(ev.target));
    this.dialog.addEventListener('change',ev=>{
      if(ev.target.id==='intake-files'&&!this.busy)void this.add([...ev.target.files]);
    });
    this.dialog.addEventListener('dragover',ev=>ev.preventDefault());
    this.dialog.addEventListener('drop',ev=>{
      ev.preventDefault();
      if(!this.edit&&!this.busy&&!this.split)void this.add([...ev.dataTransfer.files]);
    });
  }
  get row(){return this.rows[this.index];}
  select(selector){return this.dialog.querySelector(selector);}
  alive(){return !this.abort.signal.aborted&&this.bridge.alive()&&owner(this.bridge)===this.account;}
  async open(){
    document.body.append(this.dialog);
    this.dialog.showModal();
    await this.render();
    this.select('[data-intake="add"],.intake-form input')?.focus({preventScroll:true});
  }
  destroy(){
    this.abort.abort();
    this.rows.forEach(row=>{if(row.url)URL.revokeObjectURL(row.url);});
    this.rows.length=0;
    this.split=null;
    this.dialog.close();
    this.dialog.replaceChildren();
    this.dialog.remove();
  }
  close(){
    if(this.busy)return;
    if(this.split){this.split=null;void this.render();return;}
    if(this.dirty&&!confirm('还有未保存的衣物资料。放弃这些修改并关闭？'))return;
    this.destroy();
  }
  message(text,error=false){
    const region=this.select('#intake-notice');
    if(!region)return;
    region.textContent=text;
    region.dataset.error=String(error);
  }
  block(on){
    this.busy=on;
    this.dialog.setAttribute('aria-busy',String(on));
    for(const el of this.dialog.querySelectorAll('fieldset,button'))el.disabled=on;
  }
  async perform(work){
    if(this.busy)return;
    if(!this.alive()){this.destroy();return;}
    this.block(true);
    try{await work();}
    catch(err){if(this.alive())this.message(err.message||'操作未完成，请检查图片和填写内容',true);}
    finally{if(this.alive())this.block(false);else this.destroy();}
  }
  input(field){
    if(this.busy||!field.name||!this.row)return;
    if(this.split){
      const box=this.split.boxes[this.split.index];
      if(field.name==='part')box.category=field.value;
      else if(['x1','x2','y1','y2'].includes(field.name))box[field.name]=Math.max(0,Math.min(100,Number(field.value)));
      else if(field.name==='subject')this.split.useMask=field.checked;
      this.drawSplit();
      return;
    }
    const row=this.row;
    if(field.name==='tags')row.tagsText=field.value;
    else if(field.name==='name'||field.name==='category')row[field.name]=field.value;
    else if(field.name==='tolerance'){row.tolerance=Number(field.value);return;}
    else if(Object.hasOwn(units,field.name))row.details.measurements[field.name]=field.value;
    else if(Object.hasOwn(row.details,field.name))row.details[field.name]=field.value;
    else return;
    this.dirty=true;
    if(!this.edit)row.key=crypto.randomUUID();
  }
  async render(){
    if(!this.alive())return;
    const row=this.row, profileMode=this.edit, split=this.split;
    const heading=profileMode?'衣物档案':split?'拆分与裁切':'批量入柜';
    const {publicProfile}=this.bridge.state();
    const title=profileMode?row.name:split?'在图上拖出每件衣物的范围，确认后替换原预览。':
      publicProfile?'保存的衣物图片和资料会上传到当前服务器账号。':'保存的衣物图片和资料仅写入当前本机衣橱。';
    this.dialog.innerHTML=`
      <header class="intake-head"><div><h2 id="intake-title">${heading}</h2><p>${e(title)}</p></div>
        <button type="button" data-intake="close" aria-label="关闭" class="intake-x">×</button>
      </header>
      <div class="intake-scroll">
        <input id="intake-files" type="file" multiple accept="image/jpeg,image/png,image/webp" hidden>
        ${profileMode||split||!row?'':`<div class="intake-strip"><div class="intake-mini">
          ${this.rows.map((r,i)=>`<button type="button" data-intake-index="${i}" aria-label="第 ${i+1} 件 ${e(r.name)}" aria-pressed="${i===this.index}"><img src="${r.url}" alt=""><span>${i+1}</span></button>`).join('')}
          </div>${this.rows.length<maxBatch?button('add','加图'):''}</div>`}
        ${row?`<div class="intake-layout">
          <div class="intake-art">
            <div class="intake-stage">
              ${profileMode?`<img src="/api/v2/wardrobe/items/${encodeURIComponent(row.id)}/image" alt="${e(row.name)}">`:
                '<canvas id="intake-preview" aria-label="待保存的图片"></canvas>'}
            </div>
            ${profileMode||split?'':`<div class="intake-bar">
              ${button('cut','一键抠图')}${button('split','拆分 / 裁切')}
              ${row.photo!==row.original?button('reset','还原'):''}
            </div>
            <label class="intake-range">抠图强度<input type="range" name="tolerance" min="4" max="85" value="${row.tolerance}"></label>`}
          </div>
          <form class="intake-form"><fieldset>
            ${split?this.splitForm():fields(row,profileMode)}
            ${split||profileMode?'':`<div class="intake-ai">${button('vision','AI 识别这件衣服')}
              <p>分类和颜色会先在设备上估算，可自行更正。使用视觉模型前需单独确认。</p></div>`}
          </fieldset></form>
        </div>`:`<section class="intake-start">
          <svg aria-hidden="true" viewBox="0 0 48 48" width="54" height="54" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
            <path d="M19 13a5 5 0 1 1 5 5v4L5 33q-2 3 3 3h32q5 0 3-3L24 22"/>
          </svg>
          <h3>选择服装图片或拖到这里</h3>
          <p>最多 ${maxBatch} 件 · JPG、PNG 或 WebP · 单张 10 MiB 以内</p>
          ${button('add','选择图片','intake-primary')}
        </section>`}
      </div>
      <footer class="intake-foot">
        <p id="intake-notice" role="status"></p>
        <div class="intake-actions">
          ${split?button('cancel-split','返回')+button('apply-split','保留裁切结果','intake-primary'):
            row?(profileMode?button('close','取消'):button('remove','移除当前'))+
            button('save',profileMode?'保存档案':`保存 ${this.rows.length} 件${publicProfile?'到服务器':''}`,'intake-primary'):''}
        </div>
      </footer>`;
    if(this.busy)this.block(true);
    if(split)this.bindSplit();
    else if(row&&!profileMode){
      const node=this.select('#intake-preview');
      const src=await raster(row.photo);
      if(!this.alive()||!node.isConnected)return;
      node.width=src.width;node.height=src.height;node.getContext('2d').drawImage(src,0,0);
      const active=this.select('[data-intake-index][aria-pressed=true]');
      if(active)active.parentNode.scrollLeft=active.offsetLeft-active.parentNode.clientWidth/2+active.clientWidth/2;
    }
  }
  async add(files){
    if(!files.length)return;
    await this.perform(async()=>{
      const errors=[],start=this.rows.length;
      for(const file of files){
        if(this.rows.length>=maxBatch){errors.push('每次最多准备 12 件，其他图片未添加');break;}
        this.message(`正在本地读取 ${file.name}`);
        try{
          const data=await localPhoto(file);
          if(!this.alive())return;
          this.rows.push(entry(data));
          this.dirty=true;
        }catch(err){errors.push(file.name+' · '+err.message);}
      }
      if(this.rows.length>start)this.index=start;
      await this.render();
      if(errors.length)this.message(errors.join(' / '),true);
    });
  }
  async handle(btn){
    const action=btn.dataset.intake;
    if(action==='close'){this.close();return;}
    if(this.row&&!['remove','cancel-split','remove-box'].includes(action)){
      const invalid=[...this.dialog.querySelectorAll('.intake-form input,.intake-form select')].find(
        el=>el.validity.badInput||(['save','apply-split'].includes(action)&&!el.validity.valid));
      if(invalid){
        const group=invalid.closest('details');
        if(group)group.open=true;
        invalid.reportValidity();
        return;
      }
    }
    if(action==='add'){this.select('#intake-files').click();return;}
    if(!this.row)return;
    const row=this.row;
    if(!this.split)row.expanded=this.select('details')?.open;
    await this.perform(async()=>{
      if('intakeIndex' in btn.dataset){
        this.index=Number(btn.dataset.intakeIndex);
      }else if(action==='save')return this.save();
      else if(action==='vision')return this.recognize();
      else if(action==='remove'){
        URL.revokeObjectURL(row.url);
        this.rows.splice(this.index,1);
        this.index=Math.max(0,Math.min(this.index,this.rows.length-1));
        this.dirty=Boolean(this.rows.length);
      }else if(action==='cut'||action==='reset'){
        const image=await raster(row.original);
        if(action==='cut')cutout(image,row.tolerance);
        const blob=action==='cut'?await png(image):row.original;
        if(!this.alive())return;
        URL.revokeObjectURL(row.url);
        row.photo=blob;row.url=URL.createObjectURL(blob);row.key=crypto.randomUUID();
        const color=dominantColor(image);
        const label=row.tags.find(t=>t.kind==='color');
        if(label&&color&&row.tagsText===row.tags.map(t=>t.name).join('、')){
          label.name=color;
          row.tagsText=row.tags.map(t=>t.name).join('、');
        }
      }else if(action==='split'){
        const image=await raster(row.photo);
        if(!this.alive())return;
        this.split={image,boxes:[{category:row.category||'top',x1:5,x2:95,y1:5,y2:95}],index:0};
      }else if(this.split)return this.splitAction(btn);
      await this.render();
    });
  }
  async recognize(){
    const row=this.row;
    const config=await request('/settings',{signal:this.abort.signal});
    if(!this.alive())return;
    if(!config.external_calls_enabled||!config.configured?.LLM_API_KEY){
      throw Error('请在设置中启用外部服务并配置视觉模型。你仍可以手动填入资料。');
    }
    const service=`${config.llm_model}（${config.llm_base||'当前服务'}）`;
    if(!confirm(`将当前预览的 1 张图片发送给 ${service} 识别？服务商可能计费。识别结果会替换名称、分类和标签，保存入柜前可再修改。`))return;
    const data=new FormData();
    data.append('expected_revision',config.revision);data.append('approved','true');
    data.append('file',row.photo,'garment.png');
    this.message('正在识别当前单品…');
    const result=await request('/intake/suggest',{method:'POST',headers:this.headers,data,signal:this.abort.signal});
    if(!this.alive())return;
    row.name=result.name;row.category=result.category;row.tags=result.tags;
    row.tagsText=result.tags.map(t=>t.name).join('、');
    row.key=crypto.randomUUID();
    await this.render();
    this.message('已填入识别建议，请核对后再保存。');
  }
  async save(){
    const count=this.rows.length;
    if(!this.edit){
      for(const [i,row] of this.rows.entries()){
        const error=valid(row);
        if(error){this.index=i;await this.render();throw Error(`第 ${i+1} 件 · ${error}`);}
      }
    }
    let completed=0,failed;
    try{
      if(this.edit){
        const item=this.row;
        const edited=details(item);
        if(item.shopping_candidate){delete edited.price;delete edited.purchased_on;}
        await request('/wardrobe/items/'+encodeURIComponent(item.id),{method:'PATCH',
          headers:this.headers,data:{...edited,expected_revision:item.revision},signal:this.abort.signal});
        completed++;
      }else while(this.rows.length){
        if(!this.alive())return;
        const row=this.rows[0];
        this.message(`正在保存第 ${completed+1} / ${count} 件`);
        const data=new FormData();
        data.append('name',row.name.trim());data.append('category',row.category);
        data.append('details',JSON.stringify(details(row)));data.append('tags',JSON.stringify(parseLabels(row)));
        data.append('file',row.photo,'garment.png');
        await request('/wardrobe/items',{method:'POST',data,
          headers:{...this.headers,'Idempotency-Key':row.key},signal:this.abort.signal});
        if(!this.alive())return;
        URL.revokeObjectURL(row.url);this.rows.shift();completed++;
      }
    }catch(err){failed=err;}
    if(!this.alive())return;
    let stale=false;
    if(completed){
      try{await this.bridge.refresh();}catch{stale=true;}
    }
    if(!this.alive())return;
    if(failed){
      if(failed.code==='INTAKE_OWNER_CHANGED'){
        this.destroy();
        this.bridge.toast(failed.message);
        return;
      }
      if(!this.edit){this.index=0;await this.render();}
      throw Error((completed?`已保存 ${completed} 件。`:'')+failed.message);
    }
    this.destroy();
    this.bridge.toast((this.edit?'衣物档案已保存':`已入柜 ${completed} 件衣物`)+(stale?'，请刷新查看':''));
  }

  splitForm(){
    const {index,boxes,subject,useMask}=this.split;
    const box=boxes[index];
    return `<div class="intake-parts">
      ${button('auto-split','按人物位置拆分')}
      <p>适合一个人正面站立的全身照。可手动添加或移除裁切框，保留可见区域。</p>
      <div class="intake-bar">${boxes.map((b,i)=>`<button type="button" class="intake-btn" data-intake-box="${i}" aria-pressed="${index===i}">${i+1} · ${categories[b.category]}</button>`).join('')}</div>
      <label>裁切分类<select name="part">${options(box.category)}</select></label>
      <div class="intake-fields">${Object.entries({x1:'左边界',x2:'右边界',y1:'上边界',y2:'下边界'}).map(
        ([key,title])=>label(key,title+' %',box[key],'type="number" min="0" max="100"')).join('')}</div>
      <div class="intake-bar">${boxes.length<5?button('add-box','添加裁切框'):''}${boxes.length>1?button('remove-box','移除当前框'):''}</div>
      ${subject?`<label class="intake-check"><input type="checkbox" name="subject" ${useMask?'checked':''}>保留人物轮廓，去掉背景</label>`:''}
    </div>`;
  }
  drawSplit(){
    const {index,boxes,image,subject,useMask}=this.split;
    const node=this.select('#intake-preview'),ctx=node.getContext('2d');
    ctx.clearRect(0,0,node.width,node.height);
    ctx.drawImage(useMask?subject:image,0,0);
    const w=node.width/100,h=node.height/100;
    ctx.lineWidth=Math.max(1,Math.round(Math.min(w,h)/2));
    for(const [i,b] of boxes.entries()){
      ctx.strokeStyle=i===index?'#0c755e':'#777';
      ctx.fillStyle=i===index?'rgba(100,235,199,.16)':'rgba(0,0,0,.15)';
      ctx.fillRect(b.x1*w,b.y1*h,(b.x2-b.x1)*w,(b.y2-b.y1)*h);
      ctx.strokeRect(b.x1*w,b.y1*h,(b.x2-b.x1)*w,(b.y2-b.y1)*h);
      this.select('[data-intake-box="'+i+'"]').textContent=`${i+1} · ${categories[b.category]}`;
    }
  }
  bindSplit(){
    const {image,boxes,index}=this.split;
    const node=this.select('#intake-preview');
    node.width=image.width;node.height=image.height;node.classList.add('intake-crop');
    const coords=event=>{
      const r=node.getBoundingClientRect();
      return [[event.clientX-r.left,r.width],[event.clientY-r.top,r.height]].map(
        ([n,d])=>Math.round(Math.min(100,Math.max(0,100*n/d))));
    };
    let start=null;
    node.onpointerdown=event=>{
      if(this.busy)return;
      start=coords(event);node.setPointerCapture(event.pointerId);
    };
    node.onpointermove=event=>{
      if(!start||this.busy)return;
      const [x,y]=coords(event);
      const b=boxes[index];
      b.x1=Math.min(start[0],x);b.x2=Math.max(start[0],x);
      b.y1=Math.min(start[1],y);b.y2=Math.max(start[1],y);
      for(const key of ['x1','x2','y1','y2'])this.select('[name='+key+']').value=b[key];
      this.drawSplit();
    };
    node.onlostpointercapture=()=>{start=null;};
    this.drawSplit();
  }
  async splitAction(btn){
    const split=this.split;
    let note='';
    const action=btn.dataset.intake;
    if(action==='cancel-split')this.split=null;
    else if(action==='auto-split'){
      this.message('正在本机寻找人物轮廓…');
      let result;
      try{result=await poseBoxes(split.image);}catch{note='本机无法加载姿态模型。已放入三个参考框，请手动调整。';}
      if(!this.alive())return;
      split.boxes=result?.boxes||defaultBoxes();split.index=0;
      split.subject=result?.subject;split.useMask=!!split.subject;
      note=note||(result?'已按人物位置放置裁切框，请调整衣物边缘。':'没有识别到完整人像。已放入三个参考框，请手动调整。');
    }else if(action==='add-box'&&split.boxes.length<5){
      split.index=split.boxes.push({category:'top',x1:15,x2:85,y1:25,y2:75})-1;
    }else if(action==='remove-box'&&split.boxes.length>1){
      split.boxes.splice(split.index,1);split.index=Math.max(0,split.index-1);
    }else if('intakeBox' in btn.dataset)split.index=Number(btn.dataset.intakeBox);
    else if(action==='apply-split'){
      if(this.rows.length+split.boxes.length-1>maxBatch)throw Error('分拆后超过 12 件，请先减少裁切框或待入柜图片。');
      const pieces=[];
      for(const box of split.boxes)pieces.push(await crop(split.useMask?split.subject:split.image,box));
      if(!this.alive())return;
      if(pieces.length===1){
        const row=this.row;
        const data=pieces[0];
        const replacement=entry({...data,name:row.name});
        replacement.details=row.details;
        replacement.tags=row.tags;replacement.tagsText=row.tagsText;
        URL.revokeObjectURL(row.url);this.rows[this.index]=replacement;
      }else{
        URL.revokeObjectURL(this.row.url);this.rows.splice(this.index,1,...pieces.map(entry));
      }
      this.split=null;
      note='已更新预览。请逐件检查分类与名称。';
    }
    await this.render();
    if(note)this.message(note);
  }
}
