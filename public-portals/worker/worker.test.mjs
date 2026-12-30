// The integration test consumes the temporary bundle built by the verification command.
// Run PORTALS_WORKER_BUNDLE=/absolute/path/to/bundle.mjs node --test worker/worker.test.mjs
import{test}from'node:test';import assert from'node:assert/strict';
test('API rejects missing/wrong keys before touching D1; allowed CORS does not grant access',{skip:!process.env.PORTALS_WORKER_BUNDLE},async()=>{
 const {default:worker}=await import(process.env.PORTALS_WORKER_BUNDLE);
 const env={PAGES_ORIGIN:'https://maritimospelomundo.github.io',TRACK_HASH:'f'.repeat(64),SHORE_HASH:'e'.repeat(64)};
 for(const path of ['/api/position','/api/shore']){
  for(const authorization of ['',`Bearer ${'a'.repeat(43)}`]){
   const r=await worker.fetch(new Request('https://example.com'+path,{headers:{Origin:env.PAGES_ORIGIN,Authorization:authorization}}),env);
   assert.equal(r.status,401);assert.equal(r.headers.get('Cache-Control'),'private, no-store');assert.equal(r.headers.get('Access-Control-Allow-Origin'),path==='/api/position'?'*':env.PAGES_ORIGIN);
  }
 }
 const r=await worker.fetch(new Request('https://example.com/api/position',{headers:{Origin:'https://other.example'}}),env);assert.equal(r.status,401);
});

test('Windy can read positions with a valid key but cannot access shore or import', {skip:!process.env.PORTALS_WORKER_BUNDLE}, async()=>{
 const {default:worker}=await import(process.env.PORTALS_WORKER_BUNDLE);
 const key='a'.repeat(43), hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key))),b=>b.toString(16).padStart(2,'0')).join('');
 const env={PAGES_ORIGIN:'https://maritimospelomundo.github.io',TRACK_HASH:hash,DB:{prepare:()=>({bind:()=>({all:async()=>({results:[]}),first:async()=>null}),first:async()=>({checked_at:new Date().toISOString(),unavailable:0})})}};
 for(const origin of ['https://www.windy.com','https://windy.com','null','capacitor://localhost','https://other.example']){
  const headers={Origin:origin,Authorization:`Bearer ${key}`};
  const r=await worker.fetch(new Request('https://example.com/api/position',{headers}),env);
  assert.equal(r.status,200);assert.equal(r.headers.get('Access-Control-Allow-Origin'),'*');assert.equal(r.headers.get('Access-Control-Allow-Credentials'),null);assert.deepEqual((await r.json()).history,[]);
  const preflight=await worker.fetch(new Request('https://example.com/api/position',{method:'OPTIONS',headers:{Origin:origin}}),env);
  assert.equal(preflight.status,204);assert.equal(preflight.headers.get('Access-Control-Allow-Methods'),'GET, OPTIONS');
  assert.equal((await worker.fetch(new Request('https://example.com/api/position',{headers:{Origin:origin}}),env)).status,401);
  for(const path of ['/api/shore','/api/import'])assert.equal((await worker.fetch(new Request('https://example.com'+path,{headers}),env)).status,403);
  assert.equal((await worker.fetch(new Request('https://example.com/api/position',{method:'POST',headers}),env)).status,403);
 }
});

test('SPOT control requires service authorization and persists without deleting positions',{skip:!process.env.PORTALS_WORKER_BUNDLE},async()=>{
 const {default:worker}=await import(process.env.PORTALS_WORKER_BUNDLE);let control=null;
 const key='s'.repeat(43),hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key))),b=>b.toString(16).padStart(2,'0')).join('');
 const env={SYNC_HASH:hash,DB:{prepare(sql){assert.ok(!sql.startsWith('DELETE'));return {first:async()=>control?{data:JSON.stringify(control)}:null,bind(...v){return {run:async()=>{if(v[0]==="spot-control")control=JSON.parse(v[1]);}}}}}}};
 const request=(body,auth=true)=>new Request('https://example.com/api/import',{method:'POST',headers:auth?{Authorization:'Bearer '+key}:{},body:JSON.stringify(body)});
 assert.equal((await worker.fetch(request({spotControl:{enabled:false}},false),env)).status,401);
 assert.equal((await worker.fetch(request({spotControl:{enabled:'false'}}),env)).status,400);
 for(const enabled of [false,true]){const r=await worker.fetch(request({spotControl:{enabled,mode:enabled?"ship":"off",previous:control?.updatedAt??null}}),env);assert.equal(r.status,200);assert.equal((await r.json()).spotControl.enabled,enabled);assert.equal(control.enabled,enabled)}
});
test('SPOT disabled prevents both RPC collection and source fetch on scheduled run',{skip:!process.env.PORTALS_WORKER_BUNDLE},async()=>{
 const {default:worker}=await import(process.env.PORTALS_WORKER_BUNDLE);let rpc=0,source=0,pending;
 const old=globalThis.fetch;globalThis.fetch=async()=>Response.json({spotPosition:{history:[]}});
 const stmt={bind(){return this},first:async()=>({data:JSON.stringify({enabled:false})}),all:async()=>({results:[]}),run:async()=>({meta:{changes:1}})};
 const env={DB:{prepare:()=>stmt,batch:async()=>[]},SPOT_COLLECTOR:{collect:async()=>{rpc++}},SPOT_WORKER:{fetch:async()=>{source++;return Response.json({points:[]})}}};
 try{await worker.scheduled({cron:'*/5 * * * *'},env,{waitUntil:p=>pending=p});await pending;assert.equal(rpc,0);assert.equal(source,0);}finally{globalThis.fetch=old}
});

test('Android control persists, requires sync authorization, and excludes the disabled source',{skip:!process.env.PORTALS_WORKER_BUNDLE},async()=>{
 const {default:worker}=await import(process.env.PORTALS_WORKER_BUNDLE);let row=null;
 const key='u'.repeat(43),hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key))),b=>b.toString(16).padStart(2,'0')).join('');
 const env={SYNC_HASH:hash,TRACK_HASH:hash,DB:{prepare(sql){assert.ok(!sql.startsWith('DELETE'));return {first:async()=>null,bind(...v){return {first:async()=>v[0]==='android-control'?row:null,all:async()=>({results:[]}),run:async()=>{if(sql.includes("'android-control'")){if(sql.startsWith('INSERT')&&row||sql.startsWith('UPDATE')&&row?.captured_at!==v[2])return {meta:{changes:0}};row={data:v[0],captured_at:v[1]};return {meta:{changes:1}}}return {meta:{changes:0}}}}}}}}};
 const req=(path,body,auth=true)=>new Request('https://example.com'+path,{method:body?'POST':'GET',headers:auth?{Authorization:'Bearer '+key}:{},...(body?{body:JSON.stringify(body)}:{})});
 assert.equal((await worker.fetch(req('/api/import',{androidControl:{enabled:false,previous:null}},false),env)).status,401);
 const prior=await(await worker.fetch(req('/api/android-status'),env)).json();assert.equal(prior.control.enabled,true);
 const off=await worker.fetch(req('/api/import',{androidControl:{enabled:false,previous:null}}),env);assert.equal(off.status,200);
 const disabled=(await off.json()).androidControl;assert.equal(disabled.enabled,false);
 const report=await(await worker.fetch(req('/api/android-status'),env)).json();assert.equal(report.status,'desativado');assert.equal(report.position,null);
 assert.equal((await worker.fetch(req('/api/import',{androidControl:{enabled:true,previous:null}}),env)).status,409);
 const on=await worker.fetch(req('/api/import',{androidControl:{enabled:true,previous:disabled.updatedAt}}),env);assert.equal(on.status,200);const auto=(await on.json()).androidControl;assert.equal(auto.mode,'automatico');
 const manual=await worker.fetch(req('/api/import',{androidControl:{mode:'manual',previous:auto.updatedAt}}),env);assert.equal(manual.status,200);
 const m=(await manual.json()).androidControl;assert.equal(m.mode,'manual');assert.equal(m.approvedGpsMs,null);
 const bad=await worker.fetch(req('/api/import',{androidApproval:{sensor:'gps',measurementMs:Date.now(),previous:m.updatedAt}}),env);assert.equal(bad.status,409);
 const now=Date.now()+1,oldFetch=globalThis.fetch;
 globalThis.fetch=async()=>Response.json({control:m,candidate:{eligible:true,quality:'boa',measurementMs:now},stale:false});
 try{
 const accept=await worker.fetch(req('/api/import',{androidApproval:{sensor:'roll',measurementMs:now,previous:m.updatedAt}}),env);assert.equal(accept.status,200);const approved=(await accept.json()).androidControl;assert.equal(approved.approvedRollMs,now);assert.equal(approved.approvedGpsMs,null);assert.equal(approved.modeSince,m.modeSince);
 const invalid=await worker.fetch(req('/api/import',{androidControl:{mode:'manual',previous:approved.updatedAt,policy:{gpsManualAccuracyM:500}}}),env);assert.equal(invalid.status,400);
 const save=await worker.fetch(req('/api/import',{androidControl:{mode:'manual',previous:approved.updatedAt,policy:{...approved.policy,gpsMaxAgeSec:90}}}),env);assert.equal(save.status,200);const changed=(await save.json()).androidControl;assert.equal(changed.policy.gpsMaxAgeSec,90);assert.equal(changed.approvedRollMs,null);assert.equal(changed.modeSince,m.modeSince);
 const read=await(await worker.fetch(req('/api/android-status'),env)).json();assert.equal(read.control.policy.gpsMaxAgeSec,90);

 const stale=await worker.fetch(req('/api/import',{androidApproval:{sensor:'roll',measurementMs:now,previous:m.updatedAt}}),env);assert.equal(stale.status,409);
 // Upgrade legacy restrictive settings once; preserve explicit disabled mode
 // and never reset a new manual selection after migration.
 let legacy={mode:'manual',enabled:true,updatedAt:changed.updatedAt,modeSince:m.modeSince,policy:{...changed.policy,gpsMinSpanSec:90}};
 row={data:JSON.stringify(legacy),captured_at:legacy.updatedAt};
 const migration=(await(await worker.fetch(req('/api/android-status'),env)).json()).control;
 assert.equal(migration.policyVersion,2);assert.equal(migration.mode,'automatico');assert.equal(migration.policy.gpsMinSpanSec,5);assert.equal(migration.policy.gpsAutoAccuracyM,250);
 const manualAgain=await worker.fetch(req('/api/import',{androidControl:{mode:'manual',previous:migration.updatedAt}}),env);assert.equal(manualAgain.status,200);
 assert.equal((await(await worker.fetch(req('/api/android-status'),env)).json()).control.mode,'manual');
 const oldDisabled={mode:'desativado',enabled:false,updatedAt:new Date(Date.now()+100).toISOString(),modeSince:m.modeSince};
 row={data:JSON.stringify(oldDisabled),captured_at:oldDisabled.updatedAt};
 assert.equal((await(await worker.fetch(req('/api/android-status'),env)).json()).control.mode,'desativado');

 }finally{globalThis.fetch=oldFetch}
});


