import test from 'node:test'
import assert from 'node:assert/strict'
import {schedule,effect,vector,fromFix,readPlan,forecast} from './ocean.mjs'
const now=Date.now(),hour=3600000
test('temporal and spatial interpolation before set/drift',()=>{
 const uv=Buffer.alloc(32)
 for(let i=0;i<8;i++)uv.writeInt16LE(i*200,4*i)
 const grid={source:'cmems_mod_glo_phy_anfc_0.083deg_PT1H-m',created:now,tiles:[{t:[now,now+hour],w:2,h:2,x:0,y:0,uv:uv.toString('base64')}]}
 const p={lat:1/24,lon:1/24,course:90,time:now+hour/2}
 const v=vector(grid,p)
 assert.ok(Math.abs(v.u-.7)<1e-8)
 assert.equal(effect(p,v).set,90)
 assert.equal(effect({...p,course:270},v).label,'Contra')
 assert.equal(effect({...p,course:0},v).label,'Través')
 assert.equal(vector(grid,{...p,time:now-hour}),undefined)
 assert.equal(vector({...grid,created:now-49*hour},p),undefined)
})
test('passage UTC follows legs and arrival, including antimeridian',()=>{
 const plan=schedule([{lat:0,lon:179,hours:0},{lat:0,lon:-179,hours:2},{lat:1,lon:-179,hours:3}],now-hour/2,now)
 assert.deepEqual(plan.map(p=>p.hours),[0,1,2,2.5])
 assert.equal(plan[0].lon,179.5);assert.equal(plan[2].course,0)
 assert.deepEqual(readPlan(JSON.stringify(plan)),plan)
 assert.throws(()=>readPlan('[{"lat":1}]'))
})
test('valid fix, stale fix and stopped vessel',()=>{
 const p={latitude:-30,longitude:4,dateTime:new Date(now).toISOString(),sog:13,cog:90}
 assert.equal(fromFix(p,[],now).length,121)
 assert.equal(fromFix(p,[],now+13*hour).length,0)
 assert.equal(fromFix({...p,sog:0},[],now).length,0)
})
test('backup uses each ETA, missing data never become calm',async()=>{
 global.fetch=async url=>url.includes('github')?{ok:false}:{ok:true,json:async()=>[0,1,2].map(()=>({hourly_units:{ocean_current_velocity:'m/s'},hourly:{time:[now/1000,now/1000+3600,now/1000+7200],ocean_current_velocity:[1,1,null],ocean_current_direction:[90,270,0]}}))}
 const rows=await forecast([0,1,2].map(h=>({lat:0,lon:0,course:90,time:now+h*hour})))
 assert.deepEqual(rows.map(r=>r.label),['A favor','Contra',undefined])
})