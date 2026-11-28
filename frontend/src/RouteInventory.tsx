import React, { useState } from 'react'

export type ArcherEvidenceItem = {kind:string;mechanism:string;symbol?:string|null;file:string;line:number;handler?:string|null;strength:string}
export type InventoryRoute = {method:string;path:string;handler?:string|null;authorization:ArcherEvidenceItem[];line:number;file:string}
export type ArcherRequirement = {dimension:string;values?:string[];mechanism:string;enforcement:string;confidence:string;symbol?:string;explanation?:string}
export type ArcherAssessment = {route:{method:string;path:string;file:string;line:number;status:{status:string;reason?:string}};requirements?:ArcherRequirement[];uncertainty?:string[]}
export type RouteVerdictKey = 'protected'|'identity'|'unverified'|'none'|'unknown'
export type RouteVerdict = {key:RouteVerdictKey;label:string;detail:string}
export const VERDICT_ORDER:RouteVerdictKey[]=['protected','identity','unverified','none','unknown']
export const VERDICT_LABEL:Record<RouteVerdictKey,string>={protected:'Protected',identity:'Identity required · unverified',unverified:'Unverified',none:'No authorization found',unknown:'Status unavailable'}
// Maps the engine's per-route assessment onto a plain-language verdict. It only restates what the
// engine reported; "no authorization found" is deliberately not worded as "open" or "vulnerable".
export function routeVerdict(assessment?:ArcherAssessment):RouteVerdict{
  if(!assessment)return {key:'unknown',label:VERDICT_LABEL.unknown,detail:'This report has no per-route security assessment (older engine build).'}
  const status=assessment.route.status.status,requirements=assessment.requirements||[]
  const observed=[...new Set(requirements.filter(item=>item.enforcement==='Observed'&&item.dimension!=='authentication').map(item=>item.dimension))]
  const identity=requirements.filter(item=>item.dimension==='authentication'&&item.enforcement!=='Unresolved')
  const identityNames=identity.flatMap(item=>item.values?.length?item.values:[item.symbol||item.mechanism]).slice(0,3).join(', ')
  if(status==='Protected')return {key:'protected',label:VERDICT_LABEL.protected,detail:observed.length?`Recognised ${observed.join(', ')} check on the request path.`:'Recognised authorization evidence.'}
  if(status==='Unknown')return {key:'unverified',label:VERDICT_LABEL.unverified,detail:`${assessment.route.status.reason||'Contains evidence the engine could not classify.'}${identity.length?` It also takes ${identityNames}, which is not proof of rejection.`:''}`}
  if(identity.length)return {key:'identity',label:VERDICT_LABEL.identity,detail:`Takes ${identityNames}. The engine cannot confirm the request is rejected without it, and no authorization check was verified.`}
  return {key:'none',label:VERDICT_LABEL.none,detail:'No recognised authorization evidence. This is not proof the route is unprotected by other means.'}
}
// The engine prints symbols as raw token streams (`A :: b (x . y , )`); tidy them for reading.
export const compact=(text:string,max=110)=>{const t=text.replace(/\s+::\s+/g,'::').replace(/\s+\.\s+/g,'.').replace(/\s+\(/g,'(').replace(/\(\s+/g,'(').replace(/\s+\)/g,')').replace(/\s+,/g,',').replace(/,\)/g,')').replace(/\s{2,}/g,' ').trim();return t.length>max?`${t.slice(0,max-1)}…`:t}
const evidenceKey=(e:ArcherEvidenceItem)=>`${e.mechanism}|${e.symbol||''}|${e.file}|${e.line}`
const requirementKey=(r:ArcherRequirement&{file?:string;line?:number})=>`${r.dimension}|${r.mechanism}|${r.symbol||''}|${r.file||''}|${r.line||0}`
export const requirementLabel=(r:ArcherRequirement)=>`${r.dimension==='unresolved'?`unresolved ${r.mechanism}`:r.dimension} · ${r.enforcement.toLowerCase()}${r.values?.length?` · ${r.values.join(', ')}`:r.symbol?` · ${compact(r.symbol,70)}`:''}`
export function RouteInventory({routes,assessments}:{routes:InventoryRoute[];assessments?:ArcherAssessment[]}){
  const [filter,setFilter]=useState<RouteVerdictKey|'all'>('all')
  const byKey=new Map((assessments||[]).map(item=>[`${item.route.method}|${item.route.path}|${item.route.file}|${item.route.line}`,item]))
  const rows=routes.map(route=>{const assessment=byKey.get(`${route.method}|${route.path}|${route.file}|${route.line}`);return {route,assessment,verdict:routeVerdict(assessment)}})
  const counts=VERDICT_ORDER.map(key=>({key,count:rows.filter(row=>row.verdict.key===key).length})).filter(item=>item.count>0)
  const shown=filter==='all'?rows:rows.filter(row=>row.verdict.key===filter)
  // Evidence repeated on most routes (app-wide middleware) is shown once instead of on every row.
  const threshold=Math.max(3,Math.ceil(rows.length*0.6))
  const evidenceCount=new Map<string,number>(),requirementCount=new Map<string,number>()
  rows.forEach(row=>{new Set(row.route.authorization.map(evidenceKey)).forEach(k=>evidenceCount.set(k,(evidenceCount.get(k)||0)+1));new Set((row.assessment?.requirements||[]).map(r=>requirementKey(r as any))).forEach(k=>requirementCount.set(k,(requirementCount.get(k)||0)+1))})
  const sharedEvidence=new Map<string,ArcherEvidenceItem>()
  rows.forEach(row=>row.route.authorization.forEach(e=>{if((evidenceCount.get(evidenceKey(e))||0)>=threshold)sharedEvidence.set(evidenceKey(e),e)}))
  const isSharedRequirement=(r:ArcherRequirement)=>(requirementCount.get(requirementKey(r as any))||0)>=threshold
  return <>
    <div className="verdict-filters" role="group" aria-label="Filter routes by security status">
      <button type="button" className={`verdict-filter${filter==='all'?' active':''}`} aria-pressed={filter==='all'} onClick={()=>setFilter('all')}>All <b>{rows.length}</b></button>
      {counts.map(item=><button type="button" key={item.key} className={`verdict-filter ${item.key}${filter===item.key?' active':''}`} aria-pressed={filter===item.key} onClick={()=>setFilter(filter===item.key?'all':item.key)}>{VERDICT_LABEL[item.key]} <b>{item.count}</b></button>)}
    </div>
    {sharedEvidence.size>0&&<div className="route-shared" role="note"><b>Applies to {Math.min(rows.length,Math.max(...[...sharedEvidence.keys()].map(k=>evidenceCount.get(k)||0)))} routes · app-wide, shown once</b><ul>{[...sharedEvidence.values()].map(e=><li key={evidenceKey(e)} title={e.symbol||e.mechanism}><span className={`auth-present${e.kind==='Unknown'?' unknown':''}`}>{e.kind} · {e.strength}</span> {e.mechanism}{e.symbol&&e.symbol!==e.mechanism?` · ${compact(e.symbol,120)}`:''} <small>{e.file}:{e.line}</small></li>)}</ul></div>}
    <div className="route-table">{shown.map(({route,assessment,verdict},index)=><article key={`${route.file}-${route.line}-${index}`}>
      <div className="route-summary"><b>{route.method}</b><strong>{route.path}</strong><small>{route.handler||'Handler unavailable'} · {route.file}:{route.line}</small></div>
      <div className="route-verdict-row"><span className={`route-verdict ${verdict.key}`}>{verdict.label}</span><small>{verdict.detail}</small></div>
      {(assessment?.requirements||[]).filter(item=>!isSharedRequirement(item)).length>0&&<div className="route-requirements">{assessment!.requirements!.filter(item=>!isSharedRequirement(item)).map((item,reqIndex)=><span key={reqIndex} className={`requirement-chip ${item.enforcement.toLowerCase()}`} title={item.explanation||item.symbol||''}>{requirementLabel(item)}</span>)}</div>}
      {route.authorization.filter(evidence=>!sharedEvidence.has(evidenceKey(evidence))).length>0&&<div className="route-evidence">{route.authorization.filter(evidence=>!sharedEvidence.has(evidenceKey(evidence))).map((evidence,evidenceIndex)=><div className="route-evidence-item" key={`${evidence.kind}-${evidence.line}-${evidenceIndex}`}><span className={`auth-present${evidence.kind==='Unknown'?' unknown':''}`}>{evidence.kind} · {evidence.strength}</span><b title={evidence.symbol||''}>{evidence.mechanism}{evidence.symbol&&evidence.symbol!==evidence.mechanism?` · ${compact(evidence.symbol)}`:''}</b><small>{evidence.file}:{evidence.line}{evidence.handler?` · ${evidence.handler}`:''}</small></div>)}</div>}
    </article>)}{shown.length===0&&<p className="muted">No routes match this filter.</p>}</div>
  </>
}
