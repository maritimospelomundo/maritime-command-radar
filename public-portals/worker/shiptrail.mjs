import {read,write} from './spot-mode.mjs';
import {normalize} from './position-policy.mjs';
const H=3600000,M=710032990,fleet=[710234000,710239000,710023040,710020930,710023030];
export async function call(name,args){
 const version='2026-07-28';
 const r=await fetch('https://shiptrail.io/mcp',{method:'POST',redirect:'manual',headers:{
 'Content-Type':'application/json',Accept:'application/json, text/event-stream','MCP-Protocol-Version':version,'Mcp-Method':'tools/call','Mcp-Name':name
 },body:JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/call',params:{name,arguments:args,_meta:{
 'io.modelcontextprotocol/protocolVersion':version,'io.modelcontextprotocol/clientInfo':{name:'abdias-position',version:'1'},'io.modelcontextprotocol/clientCapabilities':{}
 }}}),signal:AbortSignal.timeout(12000)});
 if(!r.ok)throw Object.assign(Error('HTTP '+r.status),{retry:r.headers.get('Retry-After')});
 const raw=await r.text();
 const {result}=JSON.parse(raw.trimStart().startsWith('{')?raw:raw.split(/\r?\n/).find(l=>l.startsWith('data:'))?.slice(5)||'{}');
 if(!result?.structuredContent||result.isError)throw Error('MCP');
 return result.structuredContent;
}
function nm(a,b){
 const r=Math.PI/180;
 return 6880.13*Math.asin(Math.sqrt(Math.min(1,Math.sin((a.latitude-b.latitude)*r/2)**2+Math.cos(a.latitude*r)*Math.cos(b.latitude*r)*Math.sin((a.longitude-b.longitude)*r/2)**2)));
}
export function fix(p,now){
 const q=normalize({latitude:p?.lat,longitude:p?.lon,dateTime:p?.at,sog:p?.speedKn,cog:p?.courseDeg,heading:p?.headingDeg,navStatus:p?.status},'Shiptrail',now);
 return q&&Date.parse(q.dateTime)<=now?{...q,source:'Shiptrail'}:null;
}
function plausible(a,b){return nm(a,b)<=1+30*Math.abs(Date.parse(a.dateTime)-Date.parse(b.dateTime))/H}
export function recover(track,history,now){
 if(track.mmsi!==M||track.columns?.slice(0,5).join()!=='at,lat,lon,speedKn,courseDeg')return [];
 const out=[];let j=1;
 for(const [at,lat,lon,speedKn,courseDeg] of track.points){
  const p=fix({at,lat,lon,speedKn,courseDeg},now);if(!p)continue;
  while(j<history.length&&history[j].dateTime<p.dateTime)j++;
  const a=history[j-1],b=history[j];
  if(a&&b&&Date.parse(b.dateTime)-Date.parse(a.dateTime)>6*H&&p.dateTime>a.dateTime&&p.dateTime<b.dateTime&&plausible(a,p)&&plausible(b,p)&&(!out.length||plausible(out.at(-1),p)))out.push(p);
 }
 return out;
}
export async function report(env){return await read(env,'st-report')||{status:'pending'}}
const shipView=s=>({name:s.name,mmsi:s.mmsi,imo:s.imo,draught:s.draughtM,at:s.position?.at||s.lastHeard,speed:s.position?.speedKn,destination:s.voyage?.destination,eta:s.voyage?.eta,url:s.url});
export async function sample(env,history,now=Date.now()){
 const d=await report(env);
 if(d.enabled===false||now-d.last<240000)return;
 if(!d.start)Object.assign(d,{start:now,end:now+360*H,stats:{},fleet:[],gaps:[]});
 const trial=now<d.end;

 d.last=now;d.status=trial?'parallel':'finished';
 const query=async(name,args)=>{
  if(d.retry>now)throw Error('cooldown');
  try{const out=await call(name,args);delete d.errors?.[name];return out}
  catch(err){
   const code=/^(HTTP [0-9]+|MCP)$/.test(err.message)?err.message:err.name;
   (d.errors??={})[name]=code;
   if(['HTTP 429','HTTP 403','HTTP 401'].includes(code))d.retry=Math.max(now+300000,Number(err.retry)>0?now+1000*Number(err.retry):Date.parse(err.retry)||0);
   throw err;
  }
 };
 let p=null;
 try{
  const s=await query('get_ship',{mmsi:M});
  if(+s.imo!==9453896||+s.mmsi!==M)throw Error('identity');
  p=fix(s.position,now);
  if(p){d.ship=shipView(s);d.point=p;d.locode=s.voyage?.boundFor?.locode||null}
 }catch{}
 d.available=!!p;
 // The trial uses the original independent feeds, never the merged track.
 const stream=await read(env,'shiptrail-fixes')||{points:[]};
 if(p&&admissible(p,stream.points,history,now)){
  const points=compact([...stream.points,p],now);
  await write(env,'shiptrail-fixes',{points});
  d.acceptedAt=p.dateTime;
 }
 if(trial){
  d.samples=(d.samples||0)+1;
  for(const name of ['Shiptrail','MarineTraffic','VesselAPI','SPOT']){
   const t=d.stats[name]??={fresh:0,updates:0,pairs:0,miles:0,observed:0,ageMin:0};
   const q=name==='Shiptrail'?p:history.findLast(x=>x.source===name);
   if(!q)continue;
   const age=(now-Date.parse(q.dateTime))/60000;
   if(age<0)continue;
   t.observed++;t.ageMin+=age;
   if(age<=30)t.fresh++;
   if(!t.latest||q.dateTime>t.latest){t.latest=q.dateTime;t.updates++}
   if(name!=='Shiptrail'&&p&&age<=30&&Math.abs(Date.parse(p.dateTime)-Date.parse(q.dateTime))<=300000){t.pairs++;t.miles+=nm(p,q)}
  }
 }
 if(!d.trackAt||now-d.trackAt>=6*H){
  try{
   const track=await query('get_track',{mmsi:M,hours:168});
   const gaps=recover(track,history,now);
   d.gaps=[...new Map([...d.gaps,...gaps].filter(x=>now-Date.parse(x.dateTime)<90*24*H).map(x=>[x.dateTime,x])).values()].slice(-10000);
   d.trackAt=now;d.trackCount=track.pointCount;
  }catch{}
 }
 if(!p&&d.point&&now-Date.parse(d.point.dateTime)>H)d.distance=null;
 if(!d.locode||d.port?.port?.locode!==d.locode)delete d.port;
 if(d.locode&&(!d.port||now-d.portAt>=H/2)){
  try{
   const a=await query('get_port',{locode:d.locode,limit:50});
   if(a.port.locode===d.locode){
    d.port={port:a.port,counts:a.counts,waiting:a.waitingAtAnchor,arrivals:a.arrivals.enRoute.filter(x=>x.kind==='tanker'),departures:a.departures?.slice?.(0,12)};
    d.portAt=now;
    d.distance=p?Math.round(nm(p,{latitude:a.port.lat,longitude:a.port.lon})):null;
   }
  }catch{}
 }
 if(!d.worldAt||now-d.worldAt>=6*H){
  try{d.trends=await query('get_trends',{limit:5});d.worldAt=now}catch{}
 }
 const i=d.next||0;
 if(!d.fleet[i]||now-d.fleet[i].checked>=H){
  try{const s=await query('get_ship',{mmsi:fleet[i]});if(+s.mmsi===fleet[i]&&s.kind==='tanker')d.fleet[i]={...shipView(s),checked:now}}catch{}
  }
 d.next=(i+1)%fleet.length;
 if(p&&now-Date.parse(p.dateTime)<H&&(!d.stsAt||now-d.stsAt>=H/2)){
  try{
   const area=await query('get_ships_near',{lat:p.latitude,lon:p.longitude,radiusKm:25,limit:50});
   const near=(area.ships||[]).filter(x=>x.kind==='tanker'&&+x.mmsi!==M);
   const ids=near.map(x=>x.mmsi);
   d.screen=ids.length?await query('screen_ships',{ships:ids}):null;
   d.near=near;d.stsAt=now;
  }catch{}
 }
 await write(env,'st-report',d);
}

export function admissible(p,prior,history,now){
 const t=Date.parse(p.dateTime);
 if(!normalize(p,'Shiptrail',now)||now-t>=H||prior.length&&Date.parse(prior.at(-1).dateTime)>=t)return false;
 const refs=[...prior.slice(-2),...history.filter(x=>x.source!=='Shiptrail'&&Date.parse(x.dateTime)<=now).slice(-4)];
 return refs.every(q=>nm(q,p)<=.6+23*Math.abs(t-Date.parse(q.dateTime))/H);
}
export function compact(points,now){
 const bins=new Map();
 for(const p of points){
  const t=Date.parse(p.dateTime),age=now-t;
  if(age<0||age>90*24*H)continue;
  const interval=age<24*H?0:age<7*24*H?H:6*H;
  bins.set(interval?interval+'-'+Math.floor(t/interval):p.dateTime,p);
 }
 return [...bins.values()];
}
