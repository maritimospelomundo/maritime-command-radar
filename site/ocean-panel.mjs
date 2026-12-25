import {forecast,describe,impact,readPlan} from './ocean.mjs'
export function mount(el,points,mode,allowImport=false){
 let seq=0
 el.style.cssText='padding:14px 16px;margin:10px 0;border:1px solid #6895a555;border-radius:12px;line-height:1.55;overflow-wrap:anywhere'
 const make=(tag,t,parent=el)=>{const v=document.createElement(tag);v.textContent=t;parent.append(v);return v}
 el.replaceChildren()
 make('strong','Corrente na passagem · superfície')
 const info=make('div',''),box=make('div','')
 if(allowImport){
  const label=make('label','Abrir plano do Portal Geral · ')
  const file=make('input','',label);file.type='file';file.accept='.json';file.style.maxWidth='100%'
  file.onchange=async()=>{try{const f=file.files[0];if(!f)return;if(f.size>60000)throw Error('Arquivo grande demais');const plan=readPlan(await f.text());if(!plan.length)throw Error('Plano vencido');show(plan,'Plano importado · horários originais')}catch(e){++seq;box.replaceChildren();info.textContent=e.message}}
 }else if(points.length){
  const link=make('a','Exportar horários para Radar e Windy')
  link.download='passagem.json';link.href='data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(points));link.style.textDecoration='underline'
 }
 async function show(ps,title){
  const id=++seq;box.replaceChildren();info.textContent=title
  if(!ps.length){make('small','Sem projeção válida. Confira a posição, a velocidade e a derrota.',box);return}
  info.textContent+=' · consultando '+ps.length+' horários'
  const rows=await forecast(ps)
  if(id!==seq)return
  info.textContent=title+' · '+rows.filter(p=>p.label).length+'/'+rows.length+' horários'
  const main=rows.find(p=>p.label)
  if(main)make('div',describe(main),box)
  const details=make('details','',box)
  make('summary','Ver horários e efeito no avanço',details).style.cursor='pointer'
  make('div',impact(rows),details)
  make('small','Mês-dia UTC · set / drift · projeção no rumo. Cenário indicativo, sem alterar o ETA oficial.',details)
  const list=make('div','',details);list.style.cssText='max-height:300px;overflow:auto;font-size:13px'
  rows.forEach(r=>{const row=make('div',describe(r),list);row.style.cssText='padding:6px 0;border-bottom:1px solid #7896aa44';row.title=r.lat.toFixed(3)+' / '+r.lon.toFixed(3)+' · '+Math.round(r.course)+'°'})
 }
 show(points,mode)
 return ()=>{++seq;el.replaceChildren()}
}
