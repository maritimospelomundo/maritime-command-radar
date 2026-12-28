import test from 'node:test';
import assert from 'node:assert/strict';
import {changeMode,allowed,visible} from './spot-mode.mjs';
import {recover} from './shiptrail.mjs';
test('personal and disabled intervals remain excluded when reboarding',()=>{
 let c=changeMode({enabled:true},'personal','a'.repeat(64),10000);
 c=changeMode(c,'off',undefined,20000);c=changeMode(c,'ship',undefined,30000);
 for(const t of [9999,10000,15000,25000,30000])assert.equal(allowed(c,{source:'SPOT',dateTime:new Date(t).toISOString()}),t<10000||t>=30000);
 assert.equal(visible(c).windyHash,undefined);
});
test('only plausible observed fixes inside gaps over six hours',()=>{
 const at=h=>new Date(h*3600000).toISOString();
 const track={mmsi:710032990,columns:['at','lat','lon','speedKn','courseDeg'],points:[[at(3),0,0],[at(9),0,1],[at(10),0,60]]};
 assert.deepEqual(recover(track,[0,6,14].map(h=>({dateTime:at(h),latitude:0,longitude:0})),Date.now()).map(p=>p.dateTime),[at(9)]);
});
import {admissible,compact,fix} from './shiptrail.mjs';
import {consolidate,prefer} from './position-policy.mjs';
test('Shiptrail complements ship only, rejects jumps, repeated or future observations',()=>{
 const now=Date.now(),p=fix({lat:-33,lon:18,at:new Date(now-60000).toISOString(),speedKn:.1,status:'Moored'},now);
 const old={...p,source:'SPOT',dateTime:new Date(now-600000).toISOString()};
 assert.equal(p.navStatus,'Moored');assert.ok(admissible(p,[],[old],now));
 assert.equal(admissible(p,[p],[],now),false);
 assert.equal(admissible({...p,latitude:32},[],[old],now),false);
 assert.equal(fix({lat:1,lon:1,at:new Date(now+1).toISOString()},now),null);
 assert.equal(consolidate([old,p],now).sort(prefer)[0].source,'Shiptrail');
 assert.equal(consolidate([{...p,source:'MarineTraffic'},p],now)[0].source,'MarineTraffic');
 assert.equal(compact([old,p],now).length,2);
});
