export const today=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
export const shift=(day,n)=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
export const dates=(day,n)=>Array.from({length:n},(_,i)=>shift(day,i));

export function wearStats(items,log,month){
  const records=new Map(items.filter(i=>!i.shopping_candidate).map(item=>[item.id,{item,total:0,month:0,cost:null,last:''}]));
  for(const row of log){
    if(!row.worn)continue;
    for(const id of Object.keys(row.versions)){
      const r=records.get(id);
      if(!r)continue;
      r.total++;
      if(row.day.startsWith(month))r.month++;
      if(r.last<row.day)r.last=row.day;
      if(Number.isFinite(r.item.price))r.cost=r.item.price/r.total;
    }
  }
  return Array.from(records.values()).sort((a,b)=>b.month-a.month||b.total-a.total);
}
export function packing(log,day,n){
  const days=dates(day,n),ids=new Set(),empty=new Set(days);
  for(const row of log){
    if(!days.includes(row.day))continue;
    empty.delete(row.day);
    for(const id of Object.keys(row.versions))ids.add(id);
  }
  return {ids:Array.from(ids),empty:Array.from(empty)};
}
