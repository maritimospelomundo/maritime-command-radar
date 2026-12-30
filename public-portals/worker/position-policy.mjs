const excluded = new Set(['2493309049','2493489592','2493511950']);
const excludedTimes = new Set([1788355502000,1788382076000,1788385534000]);
export function normalize(raw,source,now=Date.now()){
 if(!raw||raw.suspected_glitch||!['SPOT','MarineTraffic','VesselAPI','Shiptrail','Android GPS'].includes(source))return null;
 const time=Date.parse(raw.dateTime),{latitude,longitude}=raw;
 if(!Number.isFinite(time)||time>now+300000||!Number.isFinite(latitude)||!Number.isFinite(longitude)||Math.abs(latitude)>90||Math.abs(longitude)>180)return null;
 if(source==='SPOT'&&(excluded.has(String(raw.id))||excludedTimes.has(time)))return null;
 if(source==='Shiptrail'&&(time>now||raw.estimated||raw.interpolated||latitude===0&&longitude===0||raw.sog>23||raw.sog<0))return null;
 const accuracy=raw.accuracyMeters;
 if(source==='Android GPS'&&(time>now+15000||!Number.isFinite(accuracy)||accuracy<=0||accuracy>250||raw.sog>25||raw.sog<0||raw.heading!=null||latitude===0&&longitude===0))return null;
 return {source,...(source==='Shiptrail'&&typeof raw.navStatus==='string'?{navStatus:raw.navStatus.slice(0,60)}:{}),dateTime:new Date(time).toISOString(),latitude,longitude,...Object.fromEntries([['sog',102.2],['cog',359.9],['heading',359]].filter(([k,max])=>typeof raw[k]==='number'&&Number.isFinite(raw[k])&&raw[k]>=0&&raw[k]<=max).map(([k])=>[k,raw[k]])),...(Number.isFinite(accuracy)&&accuracy>=0?{accuracyMeters:accuracy}:{})};
}
export function prefer(a,b){return Date.parse(b.dateTime)-Date.parse(a.dateTime)||(a.accuracyMeters??Infinity)-(b.accuracyMeters??Infinity)||({VesselAPI:3,MarineTraffic:2,SPOT:1,Shiptrail:0,'Android GPS':4}[b.source]-{VesselAPI:3,MarineTraffic:2,SPOT:1,Shiptrail:0,'Android GPS':4}[a.source]);}
export function consolidate(points,now=Date.now()){
 const seen=new Map();for(const p of points.map(p=>normalize(p,p?.source,now)).filter(Boolean).sort(prefer)){
 if(Date.parse(p.dateTime)<now-90*86400000)continue;
 const key=[p.dateTime,p.latitude,p.longitude].join('|');if(!seen.has(key))seen.set(key,p);
 }return [...seen.values()].sort((a,b)=>Date.parse(a.dateTime)-Date.parse(b.dateTime));
}

