import {describe,utc} from './ocean.mjs'
const messages={'off-route':'Posição a mais de 8 MN da derrota','no-route':'Sem derrota ativa','old-position':'Posição ausente ou com mais de 12 h',stopped:'Sem projeção com velocidade abaixo de 2 kn',arrived:'Fim do trecho previsto'}
export function mount(el,url){
 let serial=0,closed=false
 const add=(parent,tag,s)=>{const v=document.createElement(tag);v.textContent=s;parent.append(v);return v}
 el.style.cssText='padding:14px 16px;margin:10px 0;border:1px solid #6895a555;border-radius:12px;line-height:1.55;overflow-wrap:anywhere'
 el.textContent='Consultando a derrota ativa…'
 const refresh=async()=>{
  const id=++serial
  try{
   const res=await fetch(url,{cache:'no-store',credentials:url.startsWith('/')?'same-origin':'omit',signal:AbortSignal.timeout(45000)})
   if(!res.ok)throw Error()
   const d=await res.json()
   if(closed||id!==serial)return
   if(!Array.isArray(d.rows)||Math.abs(Date.now()-d.asOf)>900000)throw Error()
   const expanded=el.querySelector('details')?.open,scroll=el.querySelector('details div')?.scrollTop||0
   el.replaceChildren()
   const op=d.operation
   if(op)add(el,'strong',op.label+' · '+op.source+(op.source==='Posições'&&!op.confirmed?' · estimativa':'')+(op.confirmed?' · confirmado pelo SOF':'')+(op.stale?' · posição antiga':''))
   if(['anchored','moored','maneuver'].includes(d.status)){
    add(el,'div','Previsão local · derrota preservada')
    if(!d.rows.length){add(el,'p','Sem posição recente para a previsão.');return}
    const local=r=>utc(r.time)+' UTC · '+(Number.isFinite(r.speed)?r.speed.toFixed(1)+' kn '+(Number.isFinite(r.set)?'para '+Math.round(r.set)+'° V':'')+' · '+r.source:'Sem dados')
    add(el,'div',local(d.rows[0]))
    const block=add(el,'details','');add(block,'summary','Ver horários no local')
    for(const r of d.rows)add(block,'div',local(r))
    block.open=!!expanded
    return
   }
   if(op)add(el,'br','')
   add(el,'strong','Corrente na passagem · '+(d.name||'Derrota ativa')+' · rev. '+d.revision)
   if(d.status!=='active'||!d.rows.length){add(el,'div',messages[d.status]||'Previsão indisponível');return}
   const rows=d.rows,n=rows.filter(r=>r.label&&r.source.startsWith('Copernicus')).length,m=rows.filter(r=>r.label&&r.source.startsWith('Open-Meteo')).length
   add(el,'div',describe(rows[0]))
   add(el,'small','Posição '+utc(Date.parse(d.fixAt))+' UTC · '+n+' diretos · '+m+' reserva · '+(rows.length-n-m)+' sem dados')
   const details=add(el,'details','')
   add(details,'summary','Ver '+rows.length+' horários da derrota').style.cursor='pointer'
   if(d.scenario)add(details,'p',d.scenario)
   add(details,'small','Mês-dia UTC · set / drift · efeito no avanço. Estimativa sem alteração do ETA oficial.')
   const list=add(details,'div','');list.style.cssText='max-height:290px;overflow:auto;font-size:13px'
   for(const row of rows){const line=add(list,'div',describe(row));line.style.cssText='padding:6px 0;border-bottom:1px solid #7896aa44'}
   details.open=!!expanded;list.scrollTop=scroll
  }catch{if(!closed&&id===serial)el.textContent='Corrente na passagem · sincronização indisponível. Nova tentativa automática.'}
 }
 refresh()
 const timer=setInterval(refresh,300000)
 window.addEventListener('route-saved',refresh)
 return ()=>{closed=true;clearInterval(timer);window.removeEventListener('route-saved',refresh)}
}