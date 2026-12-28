import {read,write,allowed as allowedFix,visible,collectSpot,changeMode,modeOf} from './spot-mode.mjs';
import {sample,report} from './shiptrail.mjs';
import {baseline,collectAis,collectorState} from './ais-collector.mjs';
import {radarPositions} from './radar-sources.mjs';
import {syncMembers,trackingLogin,trackingSession,trackingStats} from './tracking-access';
import {shoreSchema} from './shore-schema';
import {normalize,consolidate,prefer} from './position-policy.mjs';
const SPOT='https://spot-vessel-position.maritimospelomundo.workers.dev/api/positions?days=90&limit=2000';
async function authorized(request:Request,expected:string){
 const value=request.headers.get('Authorization')||'';
 if(!expected||!/^Bearer [A-Za-z0-9_-]{40,100}$/.test(value))return false;
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value.slice(7)));
 return Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('')===expected;
}
async function shortcutId(code:string){
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(code));
 return 'shortcut:'+Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('');
}
async function shortcutTarget(data:any,env:any){
 if(!data||!['tracking','shore'].includes(data.portal)||typeof data.key!=='string')return null;
 const scope=data.portal==='tracking'?'TRACK_HASH':'SHORE_HASH';
 if(!await authorized(new Request('https://internal.invalid',{headers:{Authorization:'Bearer '+data.key}}),env[scope]))return null;
 return 'https://maritimospelomundo.github.io/maritime-command-radar/abdias/'+data.portal+'/#'+(data.portal==='tracking'?'chave':'acesso')+'='+encodeURIComponent(data.key);
}
async function save(env:any,points:any[]){
 const control=await spotControl(env);const accepted=consolidate(points).filter(p=>p.source!=='Shiptrail'&&allowedFix(control,p));const statements=accepted.map((p:any)=>env.DB.prepare('INSERT INTO vessel_positions(id,data,recorded_ms) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').bind([p.source,p.dateTime,p.latitude,p.longitude].join('|'),JSON.stringify(p),Date.parse(p.dateTime)));
 for(let i=0;i<statements.length;i+=50)await env.DB.batch(statements.slice(i,i+50));
 await env.DB.prepare('DELETE FROM vessel_positions WHERE recorded_ms < ?').bind(Date.now()-90*86400000).run();
 return accepted.length;
}
async function trailPoints(env:any){
 try{return (await read(env,'shiptrail-fixes'))?.points||[]}catch{return []}
}
async function positions(env:any,includeTrail=true){const rows=await env.DB.prepare('SELECT data FROM vessel_positions WHERE recorded_ms >= ? ORDER BY recorded_ms ASC').bind(Date.now()-90*86400000).all();const base=rows.results.map((r:any)=>JSON.parse(r.data));return consolidate(includeTrail?base.concat(await trailPoints(env)):base);}
async function spotControl(env:any){
 const row=await env.DB.prepare("SELECT data FROM publications WHERE id='spot-control'").first();
 return row?.data?JSON.parse(row.data):{enabled:true,updatedAt:null};
}
async function sync(env:any){
 const enabled=(await spotControl(env)).enabled!==false;
 const sources=await Promise.allSettled([radarPositions(),(enabled?env.SPOT_WORKER.fetch(new Request(SPOT,{signal:AbortSignal.timeout(15000)})).then(async r=>{if(!r.ok)throw Error('spot HTTP '+r.status);const d:any=await r.json();if(!Array.isArray(d.points))throw Error('spot');return d.points.map((p:any)=>normalize(p,'SPOT')).filter(Boolean)}):Promise.resolve([]))]);
 for(const result of sources)if(result.status==='fulfilled')await save(env,result.value);
 await env.DB.prepare('INSERT INTO sync_state(id,checked_at,unavailable) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET checked_at=excluded.checked_at,unavailable=excluded.unavailable').bind(new Date().toISOString(),Number(sources.some(s=>s.status==='rejected'))).run();
 return sources.map((s,i)=>({source:i===0?'radar':'spot',ok:s.status==='fulfilled',...(s.status==='rejected'?{error:String(s.reason?.message||'unavailable')}:{points:s.value.length})}));
}
export default {
 async scheduled(event:any,env:any,ctx:any){ctx.waitUntil((async()=>{if(event.cron!=='21,51 * * * *'){try{await collectSpot(env,await spotControl(env))}catch{console.error('SPOT collector RPC unavailable')}}await sync(env);if(event.cron!=='21,51 * * * *')try{await baseline(env);await sample(env,await positions(env,false))}catch{console.error('Shiptrail unavailable')}if(event.cron==='21,51 * * * *')await collectAis(env,await positions(env,false),save);await env.DB.batch([env.DB.prepare('DELETE FROM tracking_visits WHERE visited_ms<?').bind(Date.now()-90*86400000),env.DB.prepare('DELETE FROM tracking_sessions WHERE expires_ms<?').bind(Date.now()),env.DB.prepare('DELETE FROM tracking_attempts WHERE expires_ms<?').bind(Date.now())]);})())},
 async fetch(request:Request,env:any){
 const path=new URL(request.url).pathname;
 // Anonymous read-only data already published by the Radar. Never collects on GET.
 if(['/api/ais','/api/shiptrail','/api/shiptrail-fixes'].includes(path)&&['GET','OPTIONS'].includes(request.method)){
  const headers={'Access-Control-Allow-Origin':'*','Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow'};
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
  try{if(path==='/api/shiptrail-fixes')return Response.json({points:(await trailPoints(env)).slice(-24)},{headers});
   if(path==='/api/shiptrail')return Response.json(await report(env),{headers});
   const state=await collectorState(env);const points=(await positions(env)).filter((p:any)=>p.source==='VesselAPI');
   return Response.json({collector:'cloudflare-cron',schedule:'21,51 * * * *',health:state?.health||null,lastDecision:state?.lastDecision||null,points}, {headers});
  }catch{return Response.json({error:'Collector status unavailable'}, {status:503,headers});}
 }
 const origin=request.headers.get('Origin');
 // This cookie-free read route accepts native WebViews; bearer auth remains mandatory.
 const windyRead=path==='/api/position'&&['GET','OPTIONS'].includes(request.method);
 const allowed=origin===env.PAGES_ORIGIN||windyRead;
 const headers:Record<string,string>={'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'no-referrer','Vary':'Origin'};
 if(allowed){headers['Access-Control-Allow-Origin']=windyRead?'*':origin!;headers['Access-Control-Max-Age']='600';headers['Access-Control-Allow-Headers']='Authorization, Content-Type, X-Tracking-Session';headers['Access-Control-Allow-Methods']=windyRead?'GET, OPTIONS':'GET, POST, OPTIONS';}
 const json=(data:any,status=200)=>Response.json(data,{status,headers});
 if(origin&&!allowed)return json({error:'Origem não autorizada.'},403);
 if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
 if(path.startsWith('/r/')){
  if(!['GET','HEAD'].includes(request.method))return json({error:'Método não permitido.'},405);
  const code=path.slice(3);if(!/^[A-Za-z0-9_-]{22}$/.test(code))return json({error:'Atalho inválido.'},404);
  try{const row=await env.DB.prepare('SELECT data FROM publications WHERE id=?').bind(await shortcutId(code)).first();
   const target=row?await shortcutTarget(JSON.parse(row.data),env):null;
   if(!target)return json({error:'Atalho indisponível.'},404);
   return new Response(null,{status:302,headers:{...headers,Location:target}});
  }catch{return json({error:'Atalho temporariamente indisponível.'},503)}
 }
 const scope=['/api/tracking','/api/tracking/login','/api/position'].includes(path)?'TRACK_HASH':path==='/api/tracking/stats'?'SYNC_HASH':path==='/api/shore'?'SHORE_HASH':path==='/api/import'?'SYNC_HASH':null;
 if(!scope)return json({error:'Não encontrado.'},404);
 if(!await authorized(request,env[scope])){
  if(path==='/api/position'&&request.method==='GET'&&env.DB&&request.headers.get('Authorization')?.startsWith('Bearer wnd_')){
   const c=await spotControl(env);
   if(await authorized(request,c.windyHash)){
    if(modeOf(c)==='personal'){
     const d=await read(env,'windy-only'),history=d?.session===c.updatedAt?d.history:[];
     return json({history,position:history.at(-1)||null,personal:true,checkedAt:new Date().toISOString()});
    }
    const history=await positions(env);return json({history,position:history.at(-1)||null,personal:false});
   }
  }
  return json({error:'Link inválido ou incompleto.'},401);
 }
 try{
 if(path==='/api/tracking/login')return await trackingLogin(request,env,json);
 if(path==='/api/tracking/stats'){if(request.method!=='GET')return json({error:'Método não permitido.'},405);return json(await trackingStats(env));}
 if(path==='/api/tracking'&&!await trackingSession(request,env))return json({error:'Informe sua matrícula para acessar.'},403);
 if(path==='/api/import'){
  if(request.method!=='POST')return json({error:'Método não permitido.'},405);
  const raw=await request.text();if(raw.length>3500000)return json({error:'Limite excedido.'},413);
  const data=JSON.parse(raw);
  if(data.spotControl){
   const {mode,windyHash,enabled}=data.spotControl;
   if(!['ship','off','personal'].includes(mode)||enabled!==(mode==='ship')||(windyHash!==undefined&&!/^[a-f0-9]{64}$/.test(windyHash)))return json({error:'Estado SPOT inválido.'},400);
   const old=await spotControl(env);
   if(data.spotControl.previous!==old.updatedAt)return json({error:'Atualize o controle.'},409);
   if(mode==='personal'&&!windyHash&&!old.windyHash)return json({error:'Configure o Windy.'},400);
   const control=changeMode(old,mode,windyHash);
   await write(env,'spot-control',control);
   await write(env,'windy-only',{history:[],session:control.updatedAt});
   return json({ok:true,spotControl:visible(control)});
  }
  if(data.shortcut){
   const entry=data.shortcut;
   if(typeof entry.code!=='string'||!/^[A-Za-z0-9_-]{22}$/.test(entry.code)||!await shortcutTarget(entry,env))return json({error:'Atalho inválido.'},400);
   await env.DB.prepare('INSERT INTO publications(id,data,captured_at) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,captured_at=excluded.captured_at').bind(await shortcutId(entry.code),JSON.stringify({portal:entry.portal,key:entry.key}),new Date().toISOString()).run();
   return json({ok:true});
  }
  if(data.mapConfig){
   if(typeof data.mapConfig.token!=='string'||!/^pk\.[A-Za-z0-9_.-]{20,500}$/.test(data.mapConfig.token))return json({error:'Configuração de mapa inválida.'},400);
   await env.DB.prepare('INSERT INTO publications(id,data,captured_at) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,captured_at=excluded.captured_at').bind('map-config',JSON.stringify({token:data.mapConfig.token}),new Date().toISOString()).run();
  }
  if(data.trackingMembers)await syncMembers(env,data.trackingMembers,data.membersCapturedAt);
  if(data.shore){const shore=shoreSchema.parse(data.shore);await env.DB.prepare('INSERT INTO publications(id,data,captured_at) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,captured_at=excluded.captured_at WHERE excluded.captured_at > publications.captured_at').bind('shore',JSON.stringify(shore),shore.capturedAt).run();}
  if(data.positions&&!Array.isArray(data.positions))return json({error:'Posições inválidas.'},400);
  const accepted=await save(env,(data.positions||[]).slice(0,5000));const sourceStatus=data.refresh===true?await sync(env):undefined;return json({ok:true,accepted,sourceStatus});
 }
 if(request.method!=='GET')return json({error:'Método não permitido.'},405);
 const history=await positions(env),position=[...history].sort(prefer)[0]||null;
 const state=await env.DB.prepare('SELECT checked_at,unavailable FROM sync_state WHERE id=1').first();
 const unavailable=!state||!!state.unavailable||Date.now()-Date.parse(state.checked_at)>2*3600000;
 const mapConfig=path==='/api/tracking'||path==='/api/shore'?await env.DB.prepare("SELECT data FROM publications WHERE id='map-config'").first():null;
 const mapboxToken=mapConfig?JSON.parse(mapConfig.data).token:null;
 if(path==='/api/tracking'){const pub=await env.DB.prepare("SELECT data FROM publications WHERE id='shore'").first();const schedule=pub?JSON.parse(pub.data).schedule:null;return json({mapboxToken,history,position,sources:['VesselAPI','MarineTraffic','SPOT','Shiptrail'].map(s=>[...history].filter(p=>p.source===s).sort(prefer)[0]).filter(Boolean),schedule:schedule?{port:schedule.port,eta:schedule.eta,nextPort:schedule.nextPort}:null,unavailable,storageUnavailable:false,checkedAt:new Date().toISOString()});}
 if(path==='/api/position')return json({spotControl:visible(await spotControl(env)),history,position,sources:['VesselAPI','MarineTraffic','SPOT','Shiptrail'].map(s=>[...history].filter(p=>p.source===s).sort(prefer)[0]).filter(Boolean),retentionDays:90,unavailable,storageUnavailable:false,lastSyncAt:state?.checked_at||null,checkedAt:new Date().toISOString()});
 const pub=await env.DB.prepare("SELECT data FROM publications WHERE id='shore'").first();
 if(!pub)return json({error:'Aguardando a primeira publicação do Comandante.'},503);
 return json({mapboxToken,data:JSON.parse(pub.data),positions:history.filter(p=>Date.parse(p.dateTime)>=Date.now()-15*86400000),position,positionUnavailable:unavailable,checkedAt:new Date().toISOString()});
 }catch{return json({error:'Consulta ou atualização indisponível.'},503)}
 }
};

