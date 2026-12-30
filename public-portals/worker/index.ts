import {read,write,allowed as allowedFix,visible,collectSpot,changeMode,modeOf} from './spot-mode.mjs';
import {sample,report} from './shiptrail.mjs';
import {baseline,collectAis,collectorState} from './ais-collector.mjs';
import {radarPositions} from './radar-sources.mjs';
import {syncMembers,trackingLogin,trackingSession,trackingStats} from './tracking-access';
import {shoreSchema} from './shore-schema';
import {normalize,consolidate,prefer} from './position-policy.mjs';
import {ANDROID,assessAndroid,selectConsumerHistory,androidControlAllows,controlledAndroidState,androidMode,androidApproved,usableAndroid,checkedPolicy,policyOf,corroborated,DEFAULT_POLICY,POLICY_VERSION} from './android-policy.mjs';
const ANDROID_HASH='39392f8a2718f273b95831e4469bd163fd93ef15a496a313d96779e301ee0725';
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
 const control=await spotControl(env);const accepted=consolidate(points).filter(p=>p.source!=='Shiptrail'&&p.source!==ANDROID&&allowedFix(control,p));const statements=accepted.map((p:any)=>env.DB.prepare('INSERT INTO vessel_positions(id,data,recorded_ms) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').bind([p.source,p.dateTime,p.latitude,p.longitude].join('|'),JSON.stringify(p),Date.parse(p.dateTime)));
 for(let i=0;i<statements.length;i+=50)await env.DB.batch(statements.slice(i,i+50));
 await env.DB.prepare('DELETE FROM vessel_positions WHERE recorded_ms < ?').bind(Date.now()-90*86400000).run();
 return accepted.length;
}
async function trailPoints(env:any){
 try{return (await read(env,'shiptrail-fixes'))?.points||[]}catch{return []}
}
async function positions(env:any,includeTrail=true){const rows=await env.DB.prepare('SELECT data FROM vessel_positions WHERE recorded_ms >= ? ORDER BY recorded_ms ASC').bind(Date.now()-90*86400000).all();const base=rows.results.map((r:any)=>JSON.parse(r.data));return consolidate(includeTrail?base.concat(await trailPoints(env)):base.filter(p=>p.source!==ANDROID));}
async function androidState(env:any){try{return await read(env,'android-gps-state')}catch{return null}}
async function androidControl(env:any){
 let stored=await read(env,'android-control');
 if(stored&&stored.policyVersion!==POLICY_VERSION){
  const oldRevision=typeof stored.updatedAt==='string'?stored.updatedAt:null,mode=androidMode(stored)==='desativado'?'desativado':'automatico';
  const rev=controlRevision({updatedAt:oldRevision});
  const migrated={policyVersion:POLICY_VERSION,policy:DEFAULT_POLICY,mode,enabled:mode!=='desativado',updatedAt:rev,modeSince:stored.modeSince===undefined?oldRevision:stored.modeSince,approvedGpsMs:null,approvedRollMs:null,approvedGpsRecord:null,approvedRollRecord:null};
  if(await persistAndroidControl(env,{updatedAt:oldRevision},migrated))stored=migrated;
  else {stored=await read(env,'android-control');if(stored?.policyVersion!==POLICY_VERSION)throw Error('Controle Android em atualização');}
 }
 const mode=stored?androidMode(stored):'automatico',updatedAt=typeof stored?.updatedAt==='string'?stored.updatedAt:null;
 return {policyVersion:POLICY_VERSION,policy:policyOf(stored),mode,enabled:mode!=='desativado',updatedAt,modeSince:stored?.modeSince===undefined?updatedAt:stored.modeSince,approvedGpsMs:mode==='manual'&&Number.isSafeInteger(stored?.approvedGpsMs)?stored.approvedGpsMs:null,approvedRollMs:mode==='manual'&&Number.isSafeInteger(stored?.approvedRollMs)?stored.approvedRollMs:null,approvedGpsRecord:mode==='manual'?stored?.approvedGpsRecord??null:null,approvedRollRecord:mode==='manual'?stored?.approvedRollRecord??null:null};
}
function visibleAndroidControl(c:any){const {approvedGpsRecord,approvedRollRecord,...rest}=c;return rest;}
function androidReport(control:any,state:any,operational:any,usable:boolean,technical:boolean,privateDetails=false){
 const fresh=!!state&&Number.isFinite(state.observedMs)&&Date.now()-state.observedMs<=control.policy.gpsMaxAgeSec*1000&&state.observedMs<=Date.now()+15000;
 const approved=control.enabled&&usable&&androidApproved(control,'gps',operational?.observedMs);
 const local=state?.localCandidate;const candidate=(technical||privateDetails&&!!local)&&fresh&&androidControlAllows(control,state?.observedMs);const point=technical?state.position:local;
 const status=!control.enabled?'desativado':approved?'validado':state&&!androidControlAllows(control,state.observedMs)?'aguardando':candidate?'aguardando_aprovacao':!fresh&&state?'desatualizado_ou_divergente':state?.status==='validado'?'desatualizado_ou_divergente':state?.status||'aguardando';
 const approvalReason=control.mode==='manual'?(technical?'GPS consistente; aguardando aprovação do Comandante':'Confira com o GPS de bordo: '+(state?.reason||'aguardando leitura')):'Precisão acima do limite automático; avaliação manual disponível';
 return {status,reason:!control.enabled?'Uso do Android desativado pelo Comandante':status==='aguardando'?(state?.reason||'Aguardando nova medição após reativação'):status==='aguardando_aprovacao'?approvalReason:approved?null:!fresh&&state?'Última posição GPS excedeu o limite de '+control.policy.gpsMaxAgeSec+' s':state?.reason||'Aguardando GPS atual e coerente',receivedAt:state?.receivedAt||null,reference:approved?operational.reference:null,accuracyMeters:approved?operational.position.accuracyMeters:null,measuredAt:approved?operational.position.dateTime:null,control:visibleAndroidControl(control),candidate:candidate?{measurementMs:state.observedMs,measuredAt:point.dateTime,accuracyMeters:point.accuracyMeters,reference:state.reference,reference_at:state.reference_at,quality:point.accuracyMeters>50?'moderada':state.reference?.startsWith('Android')?'informativa':'boa',eligible:true,requiresReference:!technical,...(privateDetails?{position:point}:{})}:null,diagnostic:{measuredAt:Number.isFinite(state?.observedMs)?new Date(state.observedMs).toISOString():null,receivedAt:state?.receivedAt||null,accuracyMeters:Number.isFinite(state?.observedAccuracyMeters)?state.observedAccuracyMeters:null,sampleCount:state?.sampleCount??null,sog:Number.isFinite(state?.observedSog)?state.observedSog:null,cog:Number.isFinite(state?.observedCog)?state.observedCog:null,fresh},position:approved?operational.position:null};
}
async function consumerPositions(env:any,privateDetails=false){
 const [history,state,control]=await Promise.all([positions(env),androidState(env),androidControl(env)]);
 const samePolicy=!state?.policyKey?JSON.stringify(control.policy)===JSON.stringify(DEFAULT_POLICY):state.policyKey===JSON.stringify(control.policy);
 const activeState=samePolicy?state:state?{...state,status:'aguardando',localCandidate:null,reason:'Limites alterados; aguardando próximo lote GPS'}:state;
 const operational=controlledAndroidState(activeState,control),result=selectConsumerHistory(history,operational,Date.now(),control.policy);
 const technical=usableAndroid(activeState,history.filter(p=>p.source!==ANDROID),Date.now(),control.policy);
 return {history:consolidate(result.rows),android:androidReport(control,activeState,operational,result.usable,technical,privateDetails)};
}
function controlRevision(old:any){return new Date(Math.max(Date.now(),old.updatedAt?Date.parse(old.updatedAt)+1:0)).toISOString();}
async function persistAndroidControl(env:any,old:any,next:any){
 const result=old.updatedAt===null?await env.DB.prepare("INSERT OR IGNORE INTO publications(id,data,captured_at) VALUES('android-control',?,?)").bind(JSON.stringify(next),next.updatedAt).run():await env.DB.prepare("UPDATE publications SET data=?,captured_at=? WHERE id='android-control' AND captured_at=?").bind(JSON.stringify(next),next.updatedAt,old.updatedAt).run();
 return result.meta?.changes===1;
}
async function changeAndroidControl(env:any,data:any){
 const mode=data?.mode??(typeof data?.enabled==='boolean'?(data.enabled?'automatico':'desativado'):null);
 if(!['automatico','manual','desativado'].includes(mode)||!(data.previous===null||typeof data.previous==='string'))return {ok:false,status:400,error:'Controle Android inválido'};
 const old=await androidControl(env);
 if(data.previous!==old.updatedAt)return {ok:false,status:409,error:'Estado alterado. Atualize antes de repetir.'};
 const policy=data.policy===undefined?old.policy:checkedPolicy(data.policy);if(!policy)return {ok:false,status:400,error:'Limites inválidos: reveja os intervalos e a ordem dos valores.'};
 if(mode===old.mode&&JSON.stringify(policy)===JSON.stringify(old.policy))return {ok:true,control:old};
 const rev=controlRevision(old),next={policyVersion:POLICY_VERSION,policy,mode,enabled:mode!=='desativado',updatedAt:rev,modeSince:old.enabled&&mode!=='desativado'?old.modeSince:rev,approvedGpsMs:null,approvedRollMs:null,approvedGpsRecord:null,approvedRollRecord:null};
 if(!await persistAndroidControl(env,old,next))return {ok:false,status:409,error:'Estado alterado. Atualize antes de repetir.'};
 return {ok:true,control:next};
}
async function approveAndroid(env:any,data:any){
 const sensor=data?.sensor,measurementMs=data?.measurementMs,now=Date.now();
 if(!['gps','roll'].includes(sensor)||!Number.isSafeInteger(measurementMs)||measurementMs>now+15000||now-measurementMs>180000||!(data.previous===null||typeof data.previous==='string'))return {ok:false,status:400,error:'Leitura inválida ou antiga. Atualize antes de aprovar.'};
 const old=await androidControl(env);
 if(now-measurementMs>old.policy[sensor==='gps'?'gpsMaxAgeSec':'rollMaxAgeSec']*1000)return {ok:false,status:409,error:'Leitura excedeu a validade configurada.'};
 if(old.mode!=='manual'||old.updatedAt!==data.previous||!androidControlAllows(old,measurementMs))return {ok:false,status:409,error:'Modo ou leitura alterados. Atualize antes de aprovar.'};
 let record:any;
 if(sensor==='gps'){
  const [state,history]=await Promise.all([androidState(env),positions(env)]);
  const key=JSON.stringify(old.policy),samePolicy=state&&(state.policyKey?state.policyKey===key:key===JSON.stringify(DEFAULT_POLICY));
  const latest=samePolicy&&state.status==='validado'?{measurementMs:state.observedMs,position:state.position,reference:state.reference,reference_at:state.reference_at,autoEligible:state.autoEligible,policyKey:key}:null;
  record=[latest,...(state?.candidates||[])].find(x=>x?.measurementMs===measurementMs&&(x.policyKey?x.policyKey===key:key===JSON.stringify(DEFAULT_POLICY)));
  const refs=history.filter(p=>p.source!==ANDROID);
  if(!record||!usableAndroid({status:'validado',position:record.position},refs,now,old.policy))return {ok:false,status:409,error:'GPS antigo ou incompatível com os limites atuais. Aguarde nova leitura.'};
  const reference=corroborated(record.position,refs,now,true,old.policy);
  record={...record,reference:reference.reference,reference_at:reference.reference_at,requiresReference:false};
 }else{
  try{
   const r=await fetch('https://abdias-estacao-balanco.gps-seafarer.chatgpt.site/api/candidate?measurementMs='+measurementMs,{signal:AbortSignal.timeout(10000),headers:{'Cache-Control':'no-cache'}});
   const v:any=await r.json();
   if(!r.ok||v.control?.mode!=='manual'||v.control?.updatedAt!==old.updatedAt||!v.candidate?.eligible||v.candidate.measurementMs!==measurementMs||v.stale||!['boa','provisória'].includes(v.candidate.quality))return {ok:false,status:409,error:'Balanço não é mais candidato válido; aguarde nova leitura.'};
   record=v.candidate;
  }catch{return {ok:false,status:503,error:'Estação indisponível. Tente novamente.'}}
 }
 const field=sensor==='gps'?'approvedGpsMs':'approvedRollMs';
 if(old[field]===measurementMs)return {ok:true,control:old};
 const next={...old,updatedAt:controlRevision(old),[field]:measurementMs,[sensor==='gps'?'approvedGpsRecord':'approvedRollRecord']:record};
 if(!await persistAndroidControl(env,old,next))return {ok:false,status:409,error:'Estado alterado. Atualize antes de repetir.'};
 await env.DB.prepare('INSERT OR IGNORE INTO publications(id,data,captured_at) VALUES(?,?,?)').bind('android-approval-'+sensor+'-'+measurementMs,JSON.stringify({sensor,measurementMs,approvedAt:next.updatedAt,record}),next.updatedAt).run();
 if(sensor==='gps'&&record.position){
  const point=record.position;
  await env.DB.prepare('INSERT INTO vessel_positions(id,data,recorded_ms) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').bind([point.source,point.dateTime,point.latitude,point.longitude].join('|'),JSON.stringify(point),measurementMs).run();
 }
 return {ok:true,control:next};
}
async function receiveAndroid(request:Request,env:any){
 const json=(x:any,status=200)=>Response.json(x,{status,headers:{'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow'}});
 if(request.method!=='POST')return json({error:'Método não permitido'},405);
 if(!await authorized(request,ANDROID_HASH))return json({error:'Não autorizado'},401);
 const raw=await request.text();if(raw.length>20000)return json({error:'Limite excedido'},413);
 let data:any;try{data=JSON.parse(raw)}catch{return json({error:'Dados inválidos'},400)}
 const latest=Array.isArray(data.fixes)?data.fixes.at(-1):null,stamp=Date.parse(latest?.dateTime||''),now=Date.now();
 if(!Number.isFinite(stamp)||stamp>now+15000||stamp<now-7*86400000)return json({error:'Horário inválido'},400);
 const [old,androidUsage]=await Promise.all([androidState(env),androidControl(env)]);
 const allowedUsage=androidControlAllows(androidUsage,stamp);
 if(old&&stamp<=Number(old.observedMs||0))return json({ok:true,accepted:allowedUsage&&stamp===old.observedMs&&old.status==='validado'&&(androidUsage.mode==='manual'||old.autoEligible!==false)&&androidApproved(androidUsage,'gps',stamp),reason:!allowedUsage?'Uso do Android desativado ou leitura anterior à ativação':stamp===old.observedMs?old.reason||null:'Lote antigo',reference:allowedUsage&&stamp===old.observedMs?old.reference:null});
 if(now-stamp>180000)return json({ok:true,accepted:false,reason:'Registro histórico; não é posição atual'});
 const query=await env.DB.prepare('SELECT data FROM vessel_positions WHERE recorded_ms >= ? ORDER BY recorded_ms DESC LIMIT 2400').bind(now-6*3600000).all();
 const refs=[...query.results.map((r:any)=>JSON.parse(r.data)),...await trailPoints(env)].filter(p=>p.source!==ANDROID);
 const control=await spotControl(env);
 const validRefs=refs.filter(p=>allowedFix(control,p)),prior=androidControlAllows(androidUsage,Number(old?.observedMs))?old:null;
 const policy=androidUsage.policy,policyKey=JSON.stringify(policy);
 const result=allowedUsage?assessAndroid(data.fixes,validRefs,prior,now,policy.gpsManualAccuracyM,policy):{ok:false,reason:androidUsage.enabled?'Leitura anterior à ativação':'Uso do Android desativado pelo Comandante',position:null,reference:null,reference_at:null};
 const autoEligible=result.ok&&assessAndroid(data.fixes,validRefs,prior,now,policy.gpsAutoAccuracyM,policy).ok;
 const candidates=(old?.candidates||[]).filter((x:any)=>now-x.measurementMs<=180000).slice(-8);if(result.ok)candidates.push({measurementMs:stamp,position:result.position,reference:result.reference,reference_at:result.reference_at,autoEligible,policyKey});else if(result.localCandidate)candidates.push({measurementMs:stamp,position:result.localCandidate,reference:null,reference_at:null,autoEligible:false,policyKey,requiresReference:true});
 const state={policyKey,localCandidate:result.localCandidate||null,autoEligible,candidates,status:result.ok?'validado':androidUsage.enabled?'rejeitado':'desativado',reason:result.ok?null:result.reason,observedMs:stamp,observedAccuracyMeters:Number.isFinite(latest?.accuracyMeters)&&latest.accuracyMeters>=0&&latest.accuracyMeters<=100000?latest.accuracyMeters:null,observedSog:Number.isFinite(latest?.sog)&&latest.sog>=0&&latest.sog<=1000?latest.sog:null,observedCog:Number.isFinite(latest?.cog)&&latest.cog>=0&&latest.cog<360?latest.cog:null,sampleCount:Array.isArray(data.fixes)?Math.min(8,data.fixes.length):null,receivedAt:new Date(now).toISOString(),position:result.ok?result.position:old?.position||null,reference:result.ok?result.reference:null,reference_at:result.ok?result.reference_at:null,archivedMs:old?.archivedMs||0};
 if(result.ok&&autoEligible&&androidUsage.mode==='automatico'&&stamp-state.archivedMs>=300000){
  const point=result.position;
  await env.DB.prepare('INSERT INTO vessel_positions(id,data,recorded_ms) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').bind([point.source,point.dateTime,point.latitude,point.longitude].join('|'),JSON.stringify(point),stamp).run();
  state.archivedMs=stamp;
 }
 await env.DB.prepare("INSERT INTO publications(id,data,captured_at) VALUES('android-gps-state',?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,captured_at=excluded.captured_at WHERE excluded.captured_at > publications.captured_at").bind(JSON.stringify(state),new Date(stamp).toISOString()).run();
 return json({ok:true,accepted:result.ok&&androidUsage.mode==='automatico'&&autoEligible,reason:result.ok&&(androidUsage.mode==='manual'||!autoEligible)?'GPS consistente; aguardando aprovação manual':result.reason||null,reference:result.reference||null});
}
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
 if(path==='/api/android-control'){try{if(request.method!=='GET'||!await authorized(request,ANDROID_HASH))return Response.json({error:'Não autorizado'},{status:401});return Response.json((({approvedGpsRecord,...rest})=>rest)(await androidControl(env)),{headers:{'Cache-Control':'private, no-store'}})}catch{return Response.json({error:'Controle indisponível'},{status:503})}}
 if(path==='/api/android-ingest'){try{return await receiveAndroid(request,env)}catch{return Response.json({error:'Central temporariamente indisponível'},{status:503})}}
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
 const scope=['/api/tracking','/api/tracking/login','/api/position','/api/android-status'].includes(path)?'TRACK_HASH':path==='/api/tracking/stats'?'SYNC_HASH':path==='/api/shore'?'SHORE_HASH':path==='/api/import'?'SYNC_HASH':null;
 if(!scope)return json({error:'Não encontrado.'},404);
 if(!await authorized(request,env[scope])){
  if(path==='/api/position'&&request.method==='GET'&&env.DB&&request.headers.get('Authorization')?.startsWith('Bearer wnd_')){
   const c=await spotControl(env);
   if(await authorized(request,c.windyHash)){
    if(modeOf(c)==='personal'){
     const d=await read(env,'windy-only'),history=d?.session===c.updatedAt?d.history:[];
     return json({history,position:history.at(-1)||null,personal:true,checkedAt:new Date().toISOString()});
    }
    const {history,android}=await consumerPositions(env);return json({history,position:[...history].sort(prefer)[0]||null,personal:false,android});
   }
  }
  return json({error:'Link inválido ou incompleto.'},401);
 }
 try{
 if(path==='/api/android-status'){if(request.method!=='GET')return json({error:'Método não permitido'},405);const {android}=await consumerPositions(env,true);return json(android);}
 if(path==='/api/tracking/login')return await trackingLogin(request,env,json);
 if(path==='/api/tracking/stats'){if(request.method!=='GET')return json({error:'Método não permitido.'},405);return json(await trackingStats(env));}
 if(path==='/api/tracking'&&!await trackingSession(request,env))return json({error:'Informe sua matrícula para acessar.'},403);
 if(path==='/api/import'){
  if(request.method!=='POST')return json({error:'Método não permitido.'},405);
  const raw=await request.text();if(raw.length>3500000)return json({error:'Limite excedido.'},413);
  const data=JSON.parse(raw);
  if(data.androidApproval!==undefined){const result=await approveAndroid(env,data.androidApproval);return result.ok?json({ok:true,androidControl:visibleAndroidControl(result.control)}):json({error:result.error},result.status);}
  if(data.androidControl!==undefined){const result=await changeAndroidControl(env,data.androidControl);return result.ok?json({ok:true,androidControl:result.control}):json({error:result.error},result.status);}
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
 const {history,android}=await consumerPositions(env),position=[...history].sort(prefer)[0]||null;
 const state=await env.DB.prepare('SELECT checked_at,unavailable FROM sync_state WHERE id=1').first();
 const unavailable=!state||!!state.unavailable||Date.now()-Date.parse(state.checked_at)>2*3600000;
 const mapConfig=path==='/api/tracking'||path==='/api/shore'?await env.DB.prepare("SELECT data FROM publications WHERE id='map-config'").first():null;
 const mapboxToken=mapConfig?JSON.parse(mapConfig.data).token:null;
 if(path==='/api/tracking'){const pub=await env.DB.prepare("SELECT data FROM publications WHERE id='shore'").first();const schedule=pub?JSON.parse(pub.data).schedule:null;return json({mapboxToken,history,position,android,sources:['VesselAPI','MarineTraffic','SPOT','Shiptrail','Android GPS'].map(s=>[...history].filter(p=>p.source===s).sort(prefer)[0]).filter(Boolean),schedule:schedule?{port:schedule.port,eta:schedule.eta,nextPort:schedule.nextPort}:null,unavailable,storageUnavailable:false,checkedAt:new Date().toISOString()});}
 if(path==='/api/position')return json({spotControl:visible(await spotControl(env)),history,position,android,sources:['VesselAPI','MarineTraffic','SPOT','Shiptrail','Android GPS'].map(s=>[...history].filter(p=>p.source===s).sort(prefer)[0]).filter(Boolean),retentionDays:90,unavailable,storageUnavailable:false,lastSyncAt:state?.checked_at||null,checkedAt:new Date().toISOString()});
 const pub=await env.DB.prepare("SELECT data FROM publications WHERE id='shore'").first();
 if(!pub)return json({error:'Aguardando a primeira publicação do Comandante.'},503);
 return json({mapboxToken,data:JSON.parse(pub.data),positions:history.filter(p=>Date.parse(p.dateTime)>=Date.now()-15*86400000),position,android,positionUnavailable:unavailable,checkedAt:new Date().toISOString()});
 }catch{return json({error:'Consulta ou atualização indisponível.'},503)}
 }
};



