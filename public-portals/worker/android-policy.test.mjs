import test from 'node:test';import assert from 'node:assert/strict';import {assessAndroid,usableAndroid,selectConsumerHistory,androidControlAllows,controlledAndroidState,androidApproved,checkedPolicy,DEFAULT_POLICY,bridgeMatches} from './android-policy.mjs';
const now=Date.parse('2026-12-30T12:00:00Z'),base={latitude:-33,longitude:18,accuracyMeters:10,sog:1,cog:90},fix=(dt,delta=0)=>({...base,longitude:18+delta,dateTime:new Date(now+dt).toISOString()});
const refs=[{...fix(-60000),source:'Shiptrail'}],samples=[fix(-22000),fix(-11000,.00001),fix(0,.00002)];
test('valid independently corroborated fix and expiry',()=>{let r=assessAndroid(samples,refs,null,now);assert.equal(r.ok,true);const s={status:'validado',position:r.position};assert.equal(usableAndroid(s,refs,now),true);assert.equal(usableAndroid(s,refs,now+181000),false);assert.equal(selectConsumerHistory([...refs,r.position],s,now+181000).rows.length,1);});
test('quarantine grossly inaccurate, jumps, stale and incompatible independent fixes',()=>{for(const [a,ref] of [[samples.map(x=>({...x,accuracyMeters:300})),refs],[[samples[0],samples[1],fix(0,8)],refs],[samples,[{...fix(-10000,5),source:'MarineTraffic'}]],[samples.map(x=>({...x,dateTime:new Date(Date.parse(x.dateTime)-190000).toISOString()})),refs]])assert.equal(assessAndroid(a,ref,null,now).ok,false);});
test('rejected or stale never controls current position',()=>{let r=assessAndroid(samples,refs,null,now);assert.equal(selectConsumerHistory([...refs,r.position],{status:'rejeitado',position:r.position},now).rows.length,1);});

test('disabled Android and readings before reactivation never become latest operational position',()=>{const r=assessAndroid(samples,refs,null,now);assert.equal(r.ok,true);const state={status:'validado',position:r.position,observedMs:now};assert.equal(androidControlAllows({enabled:false,updatedAt:null},now),false);let off=controlledAndroidState(state,{enabled:false,updatedAt:null});assert.equal(selectConsumerHistory([...refs,r.position],off,now).usable,false);let on={enabled:true,updatedAt:new Date(now+1000).toISOString()};assert.equal(androidControlAllows(on,now),false);assert.equal(selectConsumerHistory([...refs,r.position],controlledAndroidState(state,on),now).usable,false);assert.equal(androidControlAllows(on,now+2000),true);});

test('manual approval gates exact measurement and never bypasses quality or validity',()=>{const r=assessAndroid(samples,refs,null,now);const state={status:'validado',position:r.position,observedMs:now};const c={mode:'manual',enabled:true,modeSince:new Date(now-5000).toISOString(),updatedAt:new Date(now-5000).toISOString(),approvedGpsMs:null};assert.equal(androidControlAllows(c,now),true);assert.equal(controlledAndroidState(state,c).status,'aguardando_aprovacao');assert.equal(selectConsumerHistory(refs,controlledAndroidState(state,c),now).usable,false);const approved={...c,approvedGpsMs:now,updatedAt:new Date(now+1000).toISOString()};assert.equal(androidApproved(approved,'gps',now),true);assert.equal(androidApproved(approved,'gps',now+1000),false);assert.equal(androidApproved(approved,'roll',now),false);assert.equal(selectConsumerHistory(refs,controlledAndroidState(state,approved),now).usable,true);assert.equal(selectConsumerHistory(refs,controlledAndroidState({...state,status:'rejeitado'},approved),now).usable,false);assert.equal(selectConsumerHistory(refs,controlledAndroidState(state,approved),now+181000).usable,false);});

test('moderate precision is permitted in informational mode without a recent independent match; configurable automatic limit',()=>{const a=samples.map(x=>({...x,accuracyMeters:200}));assert.equal(assessAndroid(a,refs,null,now,100).ok,false);assert.equal(assessAndroid(a,refs,null,now,250).ok,true);assert.equal(assessAndroid(a,[{...refs[0],dateTime:new Date(now-600000).toISOString()}],null,now,250).ok,true);assert.equal(assessAndroid([{...a[0],accuracyMeters:500},...a],refs,null,now,250).ok,true);const r=assessAndroid(a,refs,null,now,250);const entry={status:'validado',observedMs:now,position:r.position,autoEligible:false};assert.equal(selectConsumerHistory(refs,controlledAndroidState(entry,{mode:'automatico',enabled:true}),now).usable,false);const approved={mode:'manual',enabled:true,modeSince:null,approvedGpsMs:now,approvedGpsRecord:{measurementMs:now,position:r.position,reference:r.reference}};assert.equal(selectConsumerHistory(refs,controlledAndroidState({...entry,observedMs:now+1000},approved),now+1000).usable,true);assert.equal(selectConsumerHistory(refs,controlledAndroidState(entry,approved),now+181000).usable,false);});

test('old bad jump is quarantined without poisoning a later corroborated run',()=>{const a=samples.map(x=>({...x,accuracyMeters:200}));assert.equal(assessAndroid([{...fix(-35000,2),accuracyMeters:200},...a],refs,null,now,250).ok,true);assert.equal(assessAndroid([a[0],{...a[1],longitude:20},a[2]],refs,null,now,250).ok,false);});


test('configurable policy and manual independent bridge reference are bounded and expire',()=>{
 const a=samples.map(x=>({...x,accuracyMeters:200}));
 const policy=checkedPolicy({...DEFAULT_POLICY,gpsMaxAgeSec:60,gpsAutoAccuracyM:180,gpsManualAccuracyM:220,gpsMinSpanSec:20});
 assert.ok(policy);assert.equal(checkedPolicy({...policy,gpsManualAccuracyM:300}),null);assert.equal(checkedPolicy({...policy,rollMinPeriodSec:30,rollMaxPeriodSec:10}),null);
 const r=assessAndroid(a,[],null,now,policy.gpsManualAccuracyM,policy);
 assert.equal(r.ok,true);assert.ok(r.position);assert.match(r.reference,/sem confirmação/);
 const reference={latitude:-33,longitude:18,measuredMs:now};
 assert.equal(bridgeMatches(r.position,reference,now,policy),true);
 assert.equal(usableAndroid({status:'validado',position:r.position},[],now,policy),true);
 const c={mode:'manual',enabled:true,policy,approvedGpsMs:now,approvedGpsRecord:{measurementMs:now,position:r.position,manualReference:reference}};
 assert.equal(selectConsumerHistory([],controlledAndroidState(null,c),now,policy).usable,true);
 assert.equal(selectConsumerHistory([],controlledAndroidState(null,c),now+61000,policy).usable,false);
 assert.equal(bridgeMatches(r.position,{...reference,longitude:19},now,policy),false);
 assert.equal(assessAndroid(a,refs,null,now,policy.gpsManualAccuracyM,{...policy,gpsMinFixes:4}).ok,false);
});


test('consultation defaults admit 200m and two coherent fixes without AIS, retain gross jump restrictions, and consolidate up to 250m',async()=>{
 const {consolidate}=await import('./position-policy.mjs');
 const two=[{...fix(-6000),accuracyMeters:200},{...fix(0,.00001),accuracyMeters:200}];
 const r=assessAndroid(two,[],null,now,DEFAULT_POLICY.gpsAutoAccuracyM,DEFAULT_POLICY);assert.equal(r.ok,true);
 const c={mode:'automatico',enabled:true,policy:DEFAULT_POLICY};
 const state={status:'validado',observedMs:now,position:r.position,autoEligible:true};
 const out=selectConsumerHistory([],controlledAndroidState(state,c),now,DEFAULT_POLICY);assert.equal(out.usable,true);assert.equal(consolidate(out.rows,now)[0].accuracyMeters,200);
 assert.equal(assessAndroid([two[0],{...two[1],longitude:40}],[],null,now,250,DEFAULT_POLICY).ok,false);
 assert.equal(assessAndroid(two,[{...fix(-10000,5),source:'MarineTraffic'}],null,now,250,DEFAULT_POLICY).ok,false);
 assert.equal(assessAndroid(two,[{...fix(-7*3600000,5),source:'MarineTraffic'}],null,now,250,DEFAULT_POLICY).ok,true);
});
