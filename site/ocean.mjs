// EU Copernicus Marine Service, GLOBAL_ANALYSISFORECAST_PHY_001_024
const hour=3600000, rad=Math.PI/180, wrap=x=>(x+540)%360-180
const endpoint='https://raw.githubusercontent.com/maritimospelomundo/maritime-command-radar/ocean-fields/currents.json'
let cache
async function fields(){
 if(!cache||cache.until<Date.now()){
  cache={until:Date.now()+1800000,data:fetch(endpoint,{signal:AbortSignal.timeout(12000)}).then(r=>r.ok?r.json():null).catch(()=>null)}
 }
 return cache.data
}
function mix(a,b,f){return a+(b-a)*f}
export function vector(grid,p){
 if(grid?.source!=='cmems_mod_glo_phy_anfc_0.083deg_PT1H-m'||!(Date.now()-grid.created<48*hour)||grid.created>Date.now()+60000)return
 for(const a of grid.tiles){
  const x=wrap(p.lon-a.x)*12,y=(p.lat-a.y)*12,k=a.t.findIndex(t=>t>=p.time)
  if(x<0||y<0||x>=a.w-1||y>=a.h-1||k<0||p.time<a.t[0])continue
  const j=Math.max(0,k-1),dt=a.t[k]-a.t[j]
  if(dt>hour)continue
  if(!a.buf)a.buf=new DataView(Uint8Array.from(atob(a.uv),c=>c.charCodeAt(0)).buffer)
  const get=(t,d)=>{
   const read=(i,l)=>{const v=a.buf.getInt16(4*((t*a.h+Math.floor(y)+l)*a.w+Math.floor(x)+i)+2*d,true);return v===-32768?NaN:v/1000}
   return mix(mix(read(0,0),read(1,0),x%1),mix(read(0,1),read(1,1),x%1),y%1)
  }
  const [u,v]=[0,1].map(d=>mix(get(j,d),get(k,d),dt?(p.time-a.t[j])/dt:0))
  if(Number.isFinite(u+v))return {u,v,source:'Copernicus Marine · direto',created:grid.created}
 }
}
export function effect(p,val){
 if(!val)return {...p,source:'Sem previsão'}
 const {u,v}=val,speed=Math.hypot(u,v)*3600/1852,set=speed<0.01?null:(Math.atan2(u,v)/rad+360)%360
 const along=(u*Math.sin(p.course*rad)+v*Math.cos(p.course*rad))*3600/1852
 return {...p,...val,speed,set,along,label:speed<0.05?'Fraca':Math.abs(along)<speed*0.383?'Través':along>0?'A favor':'Contra'}
}
export async function direct(p){try{return vector(await fields(),p)}catch{return undefined}}
async function backup(batch){
 const q=new URLSearchParams({latitude:batch.map(p=>p.lat.toFixed(4)).join(','),longitude:batch.map(p=>p.lon.toFixed(4)).join(','),models:'meteofrance_currents',hourly:'ocean_current_velocity,ocean_current_direction',wind_speed_unit:'ms',timezone:'GMT',timeformat:'unixtime',forecast_days:'7'})
 const r=await fetch('https://marine-api.open-meteo.com/v1/marine?'+q,{signal:AbortSignal.timeout(14000)})
 if(!r.ok)return []
 const result=await r.json(),list=Array.isArray(result)?result:[result]
 return batch.map((p,i)=>{
  const m=list[i],h=m?.hourly
  if(!h||m.hourly_units?.ocean_current_velocity!=='m/s')return
  const k=h.time.findIndex(t=>t*1000>=p.time)
  if(k<0||p.time<h.time[0]*1000)return
  const j=h.time[k]*1000===p.time?k:k-1,f=(p.time/1000-h.time[j])/3600
  if(j<0||h.time[k]-h.time[j]>3600)return
  const component=(n,fn)=>{
   const s=h.ocean_current_velocity[n],d=h.ocean_current_direction[n]
   return Number.isFinite(s)&&s>=0&&Number.isFinite(d)?s*fn(d*rad):NaN
  }
  const [u,v]=[Math.sin,Math.cos].map(fn=>mix(component(j,fn),component(k,fn),f))
  if(Number.isFinite(u+v))return {u,v,source:'Open-Meteo · reserva'}
 })
}
export async function forecast(points){
 const values=await Promise.all(points.map(direct))
 const missing=points.map((_,i)=>i).filter(i=>!values[i])
 for(let j=0;j<missing.length;j+=25){
  const ids=missing.slice(j,j+25)
  try{const rows=await backup(ids.map(i=>points[i]));ids.forEach((i,k)=>values[i]=rows[k])}catch{}
 }
 return points.map((p,i)=>effect(p,values[i]))
}
export function bearing(a,b){
 const y=(b.lat-a.lat),x=wrap(b.lon-a.lon)*Math.cos((a.lat+b.lat)*rad/2)
 return {course:(Math.atan2(x,y)/rad+360)%360,nm:60*Math.hypot(x,y)}
}
export function schedule(samples,epoch,now=Date.now()){
 if(!Number.isFinite(epoch)||epoch>now+60000||now-epoch>12*hour||samples.length<2)return []
 const rows=[],end=Math.min(now+120*hour,epoch+samples.at(-1).hours*hour)
 for(let time=now;time<=end;time=Math.min(time+hour,end)){
  const h=(time-epoch)/hour,i=samples.findIndex((s,j)=>j>0&&s.hours>=h-1e-7)
  if(i<1)break
  const a=samples[i-1],b=samples[i],f=(h-a.hours)/(b.hours-a.hours)
  const p={lat:mix(a.lat,b.lat,f),lon:wrap(a.lon+wrap(b.lon-a.lon)*f),time,course:bearing(a,b).course,hours:(time-now)/hour}
  if(!Number.isFinite(p.lat+p.lon)||Math.abs(p.lat)>80)break
  rows.push(p)
  if(time===end)break
 }
 return rows
}
export function fromFix(current,history,now=Date.now()){
 const point=p=>({lat:p.latitude,lon:p.longitude,hours:0}),stamp=p=>Date.parse(p.dateTime)
 const t=stamp(current),a=point(current)
 let c=current.cog,s=current.sog
 if(!Number.isFinite(c)||!Number.isFinite(s)){
  const prev=history.filter(p=>t-stamp(p)>=hour*0.5&&t-stamp(p)<=6*hour).sort((a,b)=>stamp(b)-stamp(a))[0]
  if(!prev)return []
  const leg=bearing(point(prev),a);c=leg.course;s=leg.nm*hour/(t-stamp(prev))
 }
 if(!(s>=2&&s<=30&&c>=0&&c<360))return []
 const path=[a]
 for(let h=1;h<=133;h++){
  const b=path.at(-1),lat=b.lat+s*Math.cos(c*rad)/60
  if(Math.abs(lat)>80)break
  path.push({lat,lon:wrap(b.lon+s*Math.sin(c*rad)/60/Math.cos((lat+b.lat)*rad/2)),hours:h})
 }
 return schedule(path,t,now)
}
export function utc(t){return new Date(t).toISOString().slice(5,16).replace('T',' ')}
export function describe(r){
 return utc(r.time)+' UTC · '+(r.label? (r.set===null?'—':String(Math.round(r.set)%360).padStart(3,'0')+'°')+' / '+r.speed.toFixed(1)+' kn · '+r.label+' '+(r.along>0?'+':'')+r.along.toFixed(2)+' kn · ':'')+r.source+(r.created?' · coleta '+utc(r.created)+' UTC':'')
}

export function readPlan(raw){
 const rows=JSON.parse(raw)
 if(!Array.isArray(rows)||!rows.length||rows.length>121||rows.some((p,i)=>!p||![p.lat,p.lon,p.time,p.course,p.hours].every(Number.isFinite)||Math.abs(p.lat)>80||Math.abs(p.lon)>180||p.course<0||p.course>=360||Math.abs(p.time-rows[0].time-p.hours*hour)>50||(i&&(!(p.hours>rows[i-1].hours)||p.hours-rows[i-1].hours>1.001)))||Math.abs(rows[0].time-Date.now())>12*hour||rows[0].hours!==0)throw Error('Plano inválido ou antigo. Exporte novamente no Portal Geral.')
 return rows.map(({lat,lon,time,course,hours})=>({lat,lon,time,course,hours})).filter(p=>p.time>Date.now()-hour)
}
export function impact(rows,speed=13,tons=48){
 let delta=0
 if(rows.length<2||rows.some(p=>!Number.isFinite(p.along)||p.along+speed<=0))return 'Impacto indisponível · cobertura incompleta'
 for(let i=1;i<rows.length;i++){
  const a=rows[i-1],b=rows[i],d=bearing(a,b).nm
  delta+=d/(speed+(a.along+b.along)/2)-d/speed
 }
 return 'Cenário no trecho · '+speed+' kn na água e '+tons+' t/d · '+(delta>=0?'+':'')+Math.round(delta*60)+' min · '+(delta>=0?'+':'')+(delta*tons/24).toFixed(1)+' t vs. água parada'
}
