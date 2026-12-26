import {normalize} from './position-policy.mjs';
export async function read(env,id){
 const row=await env.DB.prepare('SELECT data FROM publications WHERE id=?').bind(id).first();
 return row?.data?JSON.parse(row.data):null;
}
export async function write(env,id,value){
 await env.DB.prepare('INSERT INTO publications(id,data,captured_at) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,captured_at=excluded.captured_at').bind(id,JSON.stringify(value),new Date().toISOString()).run();
}
export function modeOf(c){return c.mode??(c.enabled===false?'off':'ship')}
export function allowed(c,p){
 if(p.source!=='SPOT')return true;
 const time=Date.parse(p.dateTime);
 return !c.blocks?.some(([start,end])=>time>=start&&time<(end??Infinity))&&(modeOf(c)==='ship'||time<Date.parse(c.updatedAt));
}
export function changeMode(old,mode,windyHash,now=Date.now()){
 const blocks=(old.blocks||[]).filter(([,end])=>!end||end>now-90*86400000);
 if(mode!=='ship'&&!blocks.some(b=>!b[1]))blocks.push([now,null]);
 if(mode==='ship')for(const block of blocks)if(!block[1])block[1]=now;
 return {mode,enabled:mode==='ship',updatedAt:new Date(now).toISOString(),blocks,windyHash:windyHash||old.windyHash,shipSince:mode==='ship'&&modeOf(old)!=='ship'?now:old.shipSince||0};
}
export function visible(c){return {enabled:c.enabled,mode:modeOf(c),updatedAt:c.updatedAt,hasWindy:!!c.windyHash}}
export async function collectSpot(env,c){
 const mode=modeOf(c);
 if(mode==='off')return;
 const since=mode==='personal'?Date.parse(c.updatedAt):c.shipSince||0;
 if(mode==='ship'&&!since)return env.SPOT_COLLECTOR.collect();
 const result=await env.SPOT_COLLECTOR.collectScoped(mode,since);
 if(mode!=='personal'||!result?.points?.length)return;
 const points=result.points.map(p=>normalize(p,'SPOT')).filter(p=>p&&Date.parse(p.dateTime)>=since);
 if(!points.length)return;
 const current=await read(env,'spot-control');
 if(current?.updatedAt!==c.updatedAt)return;
 const last=await read(env,'windy-only');
 const history=[...new Map([...(last?.session===c.updatedAt?last.history:[]),...points].map(p=>[p.dateTime,p])).values()].sort((a,b)=>Date.parse(a.dateTime)-Date.parse(b.dateTime)).slice(-500);
 await write(env,'windy-only',{history,session:c.updatedAt});
}
