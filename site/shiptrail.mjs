const host=document.querySelector('#st-board');
const time=t=>t&&Number.isFinite(+new Date(t))?new Date(t).toISOString().slice(5,16).replace('T',' ')+' UTC':'sem horário';
function add(parent,tag,text,cls){
 const node=document.createElement(tag);if(cls)node.className=cls;node.textContent=text;parent.append(node);return node
}
function group(title){
 const g=add(host,'details','','complete-only');add(g,'summary',title);return g
}
function link(parent,label,url){
 if(!/^https:\/\/shiptrail\.io\//.test(url))return;
 const a=add(parent,'a',label);a.href=url;a.rel='noreferrer';a.target='_blank'
}
function line(parent,s){add(parent,'p',s)}
function show(d){
 host.replaceChildren();
 const a=d.port,c=a?.counts;
 if(!d.start){line(host,'Shiptrail · aguardando coleta da central');return}
 const top=add(host,'div','',d.distance!=null&&d.distance<=500?'':'complete-only');
 if(c){
  link(top,a.port.name,a.port.url);
  add(top,'span',' · '+c.inPort+' no porto · '+c.enRoute+' em demanda · '+c.departed+' saídas em 48 h · '+(a.waiting?.ships??'—')+' em espera · '+time(d.portAt));
  if(Date.now()-d.portAt>3600000)add(top,'strong',' · Dados antigos');
  const port=group('Porto de destino · petroleiros e fundeio');
  for(const s of a.arrivals||[])line(port,s.name+' · ETA AIS '+time(s.eta));
  for(const s of a.waiting?.waitingShips||[])line(port,s.name+' · '+(s.atLeast?'≥ ':'')+(s.hoursWaited??'—')+' h');
  for(const s of a.departures||[])line(port,'Saída · '+s.name+' · '+time(s.departed||s.at));
  line(port,'A cobertura AIS pode ser parcial. Confirme a programação com o agente.');
 }
 const g=group('Shiptrail · '+(d.status==='parallel'?'comparação em andamento':'comparação concluída')+' · '+d.samples+' coletas');
 line(g,time(d.start)+' até '+time(d.end)+' · última consulta '+time(d.last)+(d.available?'':' · sem nova resposta válida'));
 for(const [name,t] of Object.entries(d.stats)){
  line(g,name+' · '+t.updates+' registros distintos · '+Math.round(100*t.fresh/d.samples)+'% das leituras até 30 min · idade média '+(t.observed?Math.round(t.ageMin/t.observed)+' min':'—')+(t.pairs?' · diferença média '+(t.miles/t.pairs).toFixed(2)+' MN em '+t.pairs+' pares':''));
 }
 line(g,'Comparação com o Shiptrail em horários separados por até 5 minutos. A posição válida mais recente tem prioridade. A comparação mantém cada fonte separada.');
 line(g,'Derrota · '+(d.trackCount??'—')+' posições na consulta de 7 dias · '+d.gaps.length+' pontos recuperados em lacunas acima de 6 h · '+time(d.trackAt));
 if(d.gaps.length){
  const b=add(g,'button','Baixar posições recuperadas (CSV)');
  b.onclick=()=>{
   const csv=['UTC,latitude,longitude,SOG,COG,fonte',...d.gaps.map(p=>[p.dateTime,p.latitude,p.longitude,p.sog,p.cog,'Shiptrail'].join(','))].join('\n');
   const url=URL.createObjectURL(new Blob([csv],{type:'text/csv'})),a=document.createElement('a');a.href=url;a.download='Abdias-Shiptrail.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
 }
 const f=group('Frota · últimas posições AIS');
 for(const x of [d.ship,...d.fleet].filter(Boolean)){
  const row=add(f,'p','');link(row,x.name,x.url);add(row,'span',' · '+(x.speed??'—')+' kn · '+(x.destination||'destino ausente')+' · ETA '+time(x.eta)+' · observado '+time(x.at));
 }
 const s=group('STS · petroleiros em até 25 km');
 line(s,'Consulta '+time(d.stsAt)+' · '+(d.near?.length??'—')+' petroleiros detectados. Triagem por IMO, sujeita a confirmação pelo vetting.');
 for(const x of d.near||[]){
  const v=d.screen?.ships?.find(y=>Number(y.asked)===x.mmsi);
  line(s,x.name+' · '+x.distanceKm+' km · '+(x.lengthM??'—')+' m · IMO '+(v?.imo??'—')+' · '+({listed:'Correspondência na lista','not listed':'Sem correspondência'}[v?.status]||'Sem verificação'));
 }
 for(const l of d.screen?.lists||[])line(s,l.list+' · '+l.date);
 const w=group('Tráfego mundial · filas e estreitos');
 for(const x of d.trends?.queues||[])line(w,x.name+' · '+x.tankers+' petroleiros · espera mediana '+(x.medianWaitHours??'—')+' h');
 for(const x of d.trends?.straits||[])line(w,x.name+' · '+x.ships+' embarcações');
 link(w,'Tendências e anomalias AIS · '+time(d.trends?.at),'https://shiptrail.io/trends');
 link(g,'Fonte · Shiptrail · uso informativo, impróprio para navegação','https://shiptrail.io/vessel/710032990-abdias-nascimento');
}
async function load(){
 try{
  const r=await fetch('https://abdias-public-portals.maritimospelomundo.workers.dev/api/shiptrail',{cache:'no-store',signal:AbortSignal.timeout(15000)});
  if(!r.ok)throw Error();const data=await r.json();
  if(!host.querySelector('details[open]'))show(data);
 }catch{if(!host.children.length)line(host,'Shiptrail indisponível · demais fontes preservadas')}
}
load();setInterval(load,300000);
