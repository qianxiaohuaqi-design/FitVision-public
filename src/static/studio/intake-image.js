/* Browser-only helpers. Source photos never leave this device during preparation. */
export const categories={top:'上装',bottom:'下装',outerwear:'外套',dress:'连衣裙',shoes:'鞋'};
const suffixes={PNG:/\.png$/i,JPEG:/\.jpe?g$/i,WEBP:/\.webp$/i};
const MAX=10*1024*1024;

function canvas(w,h){
  const node=document.createElement('canvas');
  node.width=w;node.height=h;
  return node;
}
export function png(node){
  return new Promise((resolve,reject)=>node.toBlob(blob=>{
    if(!blob||blob.size>MAX)reject(Error('图片转换失败，请尝试较小的图片'));
    else resolve(blob);
  },'image/png'));
}
export async function raster(file){
  const url=URL.createObjectURL(file);
  const img=new Image();
  try{
    img.src=url;
    await img.decode();
    const w=img.naturalWidth,h=img.naturalHeight;
    if(!w||!h||w*h>20000000||w>6000||h>6000)throw Error('图片过大，请先缩小分辨率');
    const ratio=Math.min(1,1440/Math.max(w,h));
    const node=canvas(Math.max(1,Math.round(w*ratio)),Math.max(1,Math.round(h*ratio)));
    node.getContext('2d').drawImage(img,0,0,node.width,node.height);
    return node;
  }finally{URL.revokeObjectURL(url);}
}

function inspect(buffer,file){
  const data=new Uint8Array(buffer), view=new DataView(buffer);
  const text=(i,n)=>String.fromCharCode(...data.subarray(i,i+n));
  let type;
  if(data[0]===255&&data[1]===216&&data[2]===255)type='JPEG';
  if(data[0]===137&&text(1,3)==='PNG')type='PNG';
  if(text(0,4)==='RIFF'&&text(8,4)==='WEBP')type='WEBP';
  if(!type||!suffixes[type].test(file.name)||(file.type&&file.type!=='image/'+type.toLowerCase())){
    throw Error('请使用单帧 JPG、PNG 或 WebP 图片');
  }
  if(type==='JPEG')return;
  const webp=type==='WEBP';
  for(let i=webp?12:8;i+8<=data.length;){
    const tag=text(i+(webp?0:4),4);
    if(tag==='ANIM'||tag==='ANMF'||tag==='acTL')throw Error('请先将动态图另存为单张图片');
    const length=view.getUint32(i+(webp?4:0),webp);
    i+=length+(webp?8+(length%2):12);
  }
}

export async function localPhoto(file){
  if(!file.size||file.size>MAX)throw Error('单张图片不能超过 10 MiB');
  inspect(await file.arrayBuffer(),file);
  const node=await raster(file);
  const photo=await png(node);
  const name=file.name.replace(/\.[^.]+$/,'').trim().slice(0,120);
  const category=[['dress',/连衣裙|连身裙|礼服|dress/i],['shoes',/鞋|靴|sneaker|shoe|boot/i],
    ['outerwear',/风衣|大衣|外套|羽绒|夹克|西装|开衫|jacket|coat/i],
    ['bottom',/裤|半身裙|短裙|长裙|jeans|trousers|skirt|pants/i],
    ['top',/衬衫|上衣|针织|卫衣|毛衣|T恤|吊带|背心|shirt|top|sweater/i]].find(([,pattern])=>pattern.test(name))?.[0]||'';
  const tags=[];
  const color=dominantColor(node);
  if(color)tags.push({name:color,kind:'color'});
  for(const [season,reg] of [['春季',/春/],['夏季',/夏|短袖|凉鞋|吊带/],['秋季',/秋/],['冬季',/冬|羽绒|毛衣/]]){
    if(reg.test(name))tags.push({name:season,kind:'season'});
  }
  for(const word of ['通勤','约会','旅行','休闲','商务','运动','上课']){
    if(name.includes(word))tags.push({name:word,kind:'occasion'});
  }
  return {name,category,tags,photo};
}

export function dominantColor(node){
  const sample=canvas(48,48);
  const ctx=sample.getContext('2d');
  ctx.drawImage(node,0,0,48,48);
  const {data}=ctx.getImageData(0,0,48,48),counts=new Map();
  for(let y=4;y<44;y++)for(let x=8;x<40;x++){
    const i=(y*48+x)*4;
    if(data[i+3]<160)continue;
    const key=(data[i]>>5)*64+(data[i+1]>>5)*8+(data[i+2]>>5);
    const match=counts.get(key)||{n:0,r:0,g:0,b:0};
    match.n++;match.r+=data[i];match.g+=data[i+1];match.b+=data[i+2];
    counts.set(key,match);
  }
  const bins=[...counts.values()].sort((a,b)=>b.n-a.n);
  const c=bins.find(v=>v.n>60&&Math.min(v.r,v.g,v.b)/v.n<235)||bins[0];
  if(!c||c.n<24)return '';
  const r=c.r/c.n,g=c.g/c.n,b=c.b/c.n;
  const max=Math.max(r,g,b),min=Math.min(r,g,b),delta=max-min;
  if(max<45)return '黑色';
  if(delta<19)return min>211?'白色':'灰色';
  if(max>220&&delta<64&&r>b&&g>b)return '米色';
  const hue=((max===r?(g-b)/delta:max===g?2+(b-r)/delta:4+(r-g)/delta)*60+360)%360;
  if(hue<18||hue>=342)return min>130?'粉色':'红色';
  if(hue<45)return max<184?'棕色':'橙色';
  if(hue<70)return '黄色';
  if(hue<161)return '绿色';
  if(hue<188)return '青色';
  if(hue<260)return max<134?'藏蓝':'蓝色';
  return hue<320?'紫色':'粉色';
}

// Flood only the background connected to the outer edge. Enclosed areas (white logos,
// buttons etc.) remain opaque. If most of the edges disagree, offer manual crop instead.
export function cutout(node,tolerance){
  const w=node.width,h=node.height,ctx=node.getContext('2d',{willReadFrequently:true});
  const image=ctx.getImageData(0,0,w,h),data=image.data;
  const edges=[],colors=new Map();
  function edge(index){
    const i=index*4;
    if(data[i+3]<180)return;
    edges.push(index);
    const key=(data[i]>>5)*64+(data[i+1]>>5)*8+(data[i+2]>>5);
    const cell=colors.get(key)||[0,0,0,0];
    cell[0]++;cell[1]+=data[i];cell[2]+=data[i+1];cell[3]+=data[i+2];colors.set(key,cell);
  }
  for(let x=0;x<w;x++){edge(x);edge((h-1)*w+x);}
  for(let y=1;y<h-1;y++){edge(y*w);edge(y*w+w-1);}
  const best=[...colors.values()].sort((a,b)=>b[0]-a[0])[0];
  if(!best||edges.length<(w+h)*.5)throw Error('图片已有透明背景，请直接查看预览');
  if(best[0]<edges.length*.25)throw Error('边缘背景较复杂，请先裁切单品');
  const [count,r,g,b]=best,red=r/count,green=g/count,blue=b/count;
  const visited=new Uint8Array(w*h),queue=new Int32Array(w*h);
  let length=0;
  function accept(index){
    if(visited[index])return;
    visited[index]=1;
    const i=index*4;
    if(data[i+3]===0)return;
    const distance=Math.max(Math.abs(data[i]-red),Math.abs(data[i+1]-green),Math.abs(data[i+2]-blue));
    if(distance>tolerance+5)return;
    if(distance>tolerance){
      data[i+3]*=(distance-tolerance)/5;
      return;
    }
    data[i+3]=0;
    queue[length++]=index;
  }
  edges.forEach(accept);
  for(let head=0;head<length;head++){
    const n=queue[head];
    if(n%w)accept(n-1);
    if(n%w<w-1)accept(n+1);
    if(n>=w)accept(n-w);
    if(n<w*(h-1))accept(n+w);
  }
  if(length<Math.max(3,w*h*.005)||length>w*h*.985)throw Error('衣物与背景不易区分，请调低强度或改用裁切');
  ctx.putImageData(image,0,0);
}

const clamp=v=>Math.max(0,Math.min(100,Math.round(v)));
export function defaultBoxes(){
  return [
    {category:'top',x1:16,y1:14,x2:84,y2:48},
    {category:'bottom',x1:22,y1:48,x2:78,y2:87},
    {category:'shoes',x1:18,y1:87,x2:82,y2:99},
  ];
}

export async function poseBoxes(node){
  const {FilesetResolver,PoseLandmarker}=await import('/studio-runtime/mediapipe/vision_bundle.mjs');
  const resolver=await FilesetResolver.forVisionTasks('/studio-runtime/mediapipe/wasm');
  const detector=await PoseLandmarker.createFromOptions(resolver,{
    baseOptions:{modelAssetPath:'/studio-runtime/mediapipe/models/pose_landmarker_lite.task',delegate:'CPU'},
    runningMode:'IMAGE',numPoses:1,outputSegmentationMasks:true,
  });
  try{
    const result=detector.detect(node);
    try{
      const pose=result.landmarks?.[0];
      if(!pose||[11,12,23,24,27,28].some(i=>pose[i].visibility<.45))return null;
      const y=(a,b)=>50*(pose[a].y+pose[b].y);
      const shoulders=y(11,12),waist=y(23,24)-3,ankles=y(27,28)-1;
      if(waist-shoulders<8||ankles-waist<10)return null;
      function box(category,points,margin,top,bottom){
        const xs=points.map(i=>pose[i].x*100);
        return {category,x1:clamp(Math.min(...xs)-margin),x2:clamp(Math.max(...xs)+margin),
          y1:clamp(top),y2:clamp(bottom)};
      }
      const boxes=[
        box('top',[11,12,13,14,15,16,23,24],8,shoulders-5,waist),
        box('bottom',[23,24,25,26,27,28],9,waist,ankles),
        box('shoes',[27,28,29,30,31,32],7,ankles,100),
      ];
      if(boxes.some(b=>b.x2-b.x1<5||b.y2-b.y1<4))return null;
      const mask=result.segmentationMasks?.[0];
      let subject=null;
      if(mask){
        const {width:w,height:h}=mask,alpha=mask.getAsFloat32Array();
        const matte=canvas(w,h),ctx=matte.getContext('2d');
        const pixels=ctx.createImageData(w,h);
        for(let i=0;i<alpha.length;i++)pixels.data[4*i+3]=Math.min(1,Math.max(0,(alpha[i]-.28)/.38))*255;
        ctx.putImageData(pixels,0,0);
        subject=canvas(node.width,node.height);
        const context=subject.getContext('2d');
        context.drawImage(node,0,0);
        context.globalCompositeOperation='destination-in';
        context.drawImage(matte,0,0,node.width,node.height);
      }
      return {boxes,subject};
    }finally{result.close?.();}
  }finally{detector.close();}
}

export async function crop(node,box){
  const x=Math.round(box.x1*node.width/100),y=Math.round(box.y1*node.height/100);
  const w=Math.round(box.x2*node.width/100)-x,h=Math.round(box.y2*node.height/100)-y;
  if(w<2||h<2)throw Error('所选范围太小，请扩大裁切框');
  const piece=canvas(w,h);
  piece.getContext('2d').drawImage(node,x,y,w,h,0,0,w,h);
  const color=dominantColor(piece);
  return {name:categories[box.category],category:box.category,tags:color?[{name:color,kind:'color'}]:[],photo:await png(piece)};
}
