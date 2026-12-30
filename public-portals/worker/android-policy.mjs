// GPS Android: independent validation, never accepts estimated or uncorroborated positions.
export const ANDROID='Android GPS', FRESH=180000, MAX_KNOTS=23;
const stamp=p=>Date.parse(p?.dateTime||'');
const rad=x=>x*Math.PI/180;
export function distance(a,b){const h=Math.sin(rad(a.latitude-b.latitude)/2)**2+Math.cos(rad(a.latitude))*Math.cos(rad(b.latitude))*Math.sin(rad(a.longitude-b.longitude)/2)**2;return 6880.13*Math.asin(Math.sqrt(Math.min(1,Math.max(0,h))));}
export function fix(p,maxAccuracy=50){const t=stamp(p);if(!Number.isFinite(t)||typeof p.latitude!=='number'||typeof p.longitude!=='number'||!Number.isFinite(p.latitude)||!Number.isFinite(p.longitude)||Math.abs(p.latitude)>90||Math.abs(p.longitude)>180||p.latitude===0&&p.longitude===0||!Number.isFinite(p.accuracyMeters)||p.accuracyMeters<=0||p.accuracyMeters>maxAccuracy||p.sog!=null&&(!Number.isFinite(p.sog)||p.sog<0||p.sog>MAX_KNOTS)||p.cog!=null&&(!Number.isFinite(p.cog)||p.cog<0||p.cog>=360))return null;
 return {source:ANDROID,latitude:p.latitude,longitude:p.longitude,dateTime:new Date(t).toISOString(),accuracyMeters:p.accuracyMeters,...(Number.isFinite(p.sog)?{sog:p.sog}:{}),...(Number.isFinite(p.cog)&&p.sog>=1?{cog:p.cog}:{})};}
const independent=p=>p&&['SPOT','VesselAPI','MarineTraffic','Shiptrail'].includes(p.source)&&!p.estimated&&!p.interpolated&&!p.suspected_glitch&&Number.isFinite(p.latitude)&&Number.isFinite(p.longitude)&&Math.abs(p.latitude)<=90&&Math.abs(p.longitude)<=180&&!(p.latitude===0&&p.longitude===0)&&Number.isFinite(stamp(p));
const plausible=(a,b,base)=>distance(a,b)<=base+MAX_KNOTS*Math.abs(stamp(a)-stamp(b))/3600000;
export function corroborated(p,refs,now=Date.now(),continuity=false){
 const ordered=refs.filter(independent).filter(r=>stamp(r)<=now+15000&&Math.abs(stamp(p)-stamp(r))<=(continuity?6:2)*3600000).sort((a,b)=>Math.abs(stamp(p)-stamp(a))-Math.abs(stamp(p)-stamp(b)));
 if(!ordered.length)return {ok:false,reason:'Sem referência marítima independente recente'};
 // Any equally recent independent source that meaningfully disagrees quarantines the GPS.
 const nearest=ordered[0];if(p.accuracyMeters>50){const age=Math.abs(stamp(p)-stamp(nearest));const speed=Number.isFinite(nearest.sog)?Math.min(MAX_KNOTS,Math.max(0,nearest.sog)):Number.isFinite(p.sog)?p.sog:MAX_KNOTS;const bound=Math.min(.9,.28+p.accuracyMeters/1852+(speed+3)*age/3600000);if(age>300000)return {ok:false,reason:'GPS de precisão moderada: referência '+nearest.source+' a '+(age/60000).toFixed(1)+' min; limite de 5 min'};const separation=distance(p,nearest);if(separation>bound)return {ok:false,reason:'GPS diverge '+separation.toFixed(2)+' MN de '+nearest.source+' (limite '+bound.toFixed(2)+' MN, referência a '+(age/60000).toFixed(1)+' min)'};}if(!plausible(p,nearest,.4))return {ok:false,reason:'Divergência da posição marítima independente'};
 const recent=ordered.filter(r=>Math.abs(stamp(p)-stamp(r))<=600000);
 if(recent.some(r=>!plausible(p,r,.4)))return {ok:false,reason:'Fontes marítimas recentes em conflito'};
 return {ok:true,reference:nearest.source,reference_at:nearest.dateTime};
}
export function assessAndroid(raw,refs,prior,now=Date.now(),maxAccuracy=50){
 if(!Array.isArray(raw)||raw.length<3||raw.length>8)return {ok:false,reason:'Aguardando três leituras GPS consecutivas'};
 const mapped=raw.map(x=>fix(x,maxAccuracy));if(!mapped.at(-1))return {ok:false,reason:'Precisão GPS acima de '+maxAccuracy+' m ou dados inválidos'};const lastBad=mapped.lastIndexOf(null),samples=mapped.slice(lastBad+1);if(samples.length<3)return {ok:false,reason:'Aguardando três leituras recentes consecutivas com precisão até '+maxAccuracy+' m'};
 const p=samples.at(-1),t=stamp(p);if(t>now+15000||now-t>FRESH)return {ok:false,reason:'GPS antigo ou relógio incorreto'};
 let runStart=0;
 for(let i=0;i<samples.length;i++){const q=samples[i];if(stamp(q)>t||t-stamp(q)>180000){runStart=i+1;continue;}if(i>runStart){const a=samples[i-1],dt=stamp(q)-stamp(a),margin=(a.accuracyMeters+q.accuracyMeters)/1852+.03;if(dt<=0||dt>120000||!plausible(a,q,margin))runStart=i;}}
 const run=samples.slice(runStart);
 if(run.length<3||t-stamp(run[0])<10000)return {ok:false,reason:runStart>0?'Salto GPS ou intervalo inválido; aguardando três novas posições consecutivas coerentes':'Aguardando três posições consecutivas e ao menos 10 s de continuidade'};
 const previous=prior?.position;const continuous=!!previous&&stamp(p)>stamp(previous)&&stamp(p)-stamp(previous)<=300000;
 if(continuous&&!plausible(p,previous,.10+(p.accuracyMeters+previous.accuracyMeters)/1852))return {ok:false,reason:'Salto em relação ao último GPS aceito'};
 const ref=corroborated(p,refs,now,continuous);if(!ref.ok)return ref;
 return {...ref,position:p};
}
export function usableAndroid(state,refs,now=Date.now()){
 const p=state?.position;if(state?.status!=='validado'||!fix(p,250)||stamp(p)>now+15000||now-stamp(p)>FRESH)return false;
 return corroborated(p,refs,now,true).ok;
}
export function selectConsumerHistory(history,state,now=Date.now()){
 const external=history.filter(p=>p.source!==ANDROID);
 const newestExternal=external.reduce((m,p)=>Math.max(m,stamp(p)),0);
 const ok=usableAndroid(state,external,now);
 const rows=history.filter(p=>p.source!==ANDROID||stamp(p)<newestExternal||ok&&stamp(p)<=stamp(state.position));
 if(ok)rows.push(state.position);
 return {rows,usable:ok};
}

// Approval never bypasses quality.
export function androidMode(control){return ['automatico','manual','desativado'].includes(control?.mode)?control.mode:control?.enabled===true?'automatico':'desativado';}
export function androidControlAllows(control,stamp){const since=control?.modeSince===undefined?control?.updatedAt:control.modeSince;return androidMode(control)!=='desativado'&&Number.isFinite(stamp)&&(!since||stamp>=Date.parse(since));}
export function androidApproved(control,sensor,stamp){return androidControlAllows(control,stamp)&&(androidMode(control)==='automatico'||control?.[sensor==='gps'?'approvedGpsMs':'approvedRollMs']===stamp);}
export function controlledAndroidState(state,control){if(androidMode(control)==='manual'&&control?.approvedGpsRecord?.position&&androidApproved(control,'gps',control.approvedGpsRecord.measurementMs)){const r=control.approvedGpsRecord;return {status:'validado',observedMs:r.measurementMs,position:r.position,reference:r.reference,reference_at:r.reference_at};}if(!state)return null;if(!androidControlAllows(control,Number(state.observedMs)))return {...state,status:androidMode(control)==='desativado'?'desativado':'aguardando'};if(state.status==='validado'&&(androidMode(control)==='automatico'&&(state.autoEligible===false||state.position?.accuracyMeters>100)||!androidApproved(control,'gps',state.observedMs)))return {...state,status:'aguardando_aprovacao'};return state;}
