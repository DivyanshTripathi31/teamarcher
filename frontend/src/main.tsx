function ArcherResults({report,downloadReport}:{report:ArcherReport;downloadReport:()=>void}){return <section className="archer-report-panel"><ArcherReasoning report={report}/><ArcherResultsBody report={report} downloadReport={downloadReport}/></section>}
function ArcherEvidenceList({evidence}:{evidence?:ArcherEvidence[]}){if(!evidence?.length)return <p className="evidence-empty">No evidence details were supplied.</p>;return <ul className="evidence-list">{evidence.map((item,index)=><li key={`${item.kind}-${item.file}-${item.line}-${index}`}><span>{item.kind} · {item.strength}</span><strong>{item.mechanism}</strong>{item.symbol&&<code>{item.symbol}</code>}<small>{item.file}:{item.line}{item.handler?` · ${item.handler}`:''}</small></li>)}</ul>}
function ArcherRouteReferenceView({route,flagged=false}:{route:ArcherRouteReference;flagged?:boolean}){return <article className={`reasoning-route-card${flagged?' flagged':''}`}><div className="reasoning-route-heading"><div><b>{route.method}</b><strong>{route.path}</strong></div>{flagged&&<span className="route-flag">TRIGGERED FINDING</span>}<small>{route.handler||'Handler unavailable'} · {route.file}:{route.line}</small><span className={route.authorized?'route-auth-status':'route-auth-status absent'}>{route.authorized?'AUTHORIZATION EVIDENCE':'NO RECOGNIZED AUTHORIZATION'}</span></div><ArcherEvidenceList evidence={route.authorization}/></article>}
function ArcherReasoning({report}:{report:ArcherReport}){const groups=report.peer_groups||[],invariants=report.invariants||[],details=report.finding_details||[];if(!groups.length&&!invariants.length)return null;return <section className="archer-reasoning"><div className="archer-results-heading"><div><p className="eyebrow">05 / PEER-GROUP REASONING</p><h2>Patterns in<br/><em>context.</em></h2></div><span className="muted">{groups.length} peer group{groups.length===1?'':'s'} · {invariants.length} invariant{invariants.length===1?'':'s'}</span></div><div className="reasoning-flow"><span>Routes</span><b>→</b><span>Peer groups</span><b>→</b><span>Invariants</span><b>→</b><span>Potential drift</span></div><div className="reasoning-groups">{groups.map(group=>{const groupFindings=details.filter(item=>item.peer_group_id===group.id);const invariant=invariants.find(item=>item.peer_group_id===group.id)||groupFindings[0]?.invariant;return <details className="reasoning-group" key={group.id}><summary><span>{group.id}</span><strong>{group.description}</strong><small>{group.routes.length} routes</small></summary><div className="reasoning-group-body">{invariant?<div className="reasoning-invariant"><span>INFERRED AUTHORIZATION INVARIANT · {invariant.strength}</span><p>{invariant.description}</p><b>{invariant.routes_with_authorization} of {invariant.total_routes} routes have recognized authorization evidence · {invariant.routes_without_authorization} without</b>{invariant.evidence_patterns?.length>0&&<div className="invariant-patterns"><small>Observed peer patterns</small>{invariant.evidence_patterns.map(pattern=><code key={pattern}>{pattern}</code>)}</div>}</div>:<p className="muted">No invariant details were supplied for this peer group.</p>}<div className="reasoning-routes">{group.routes.map((route,index)=>{const flagged=groupFindings.some(item=>item.suspicious_route.method===route.method&&item.suspicious_route.path===route.path&&item.suspicious_route.file===route.file&&item.suspicious_route.line===route.line);return <ArcherRouteReferenceView key={`${route.file}-${route.line}-${index}`} route={route} flagged={flagged}/>})}</div></div></details>})}</div></section>}
function ArcherReasoningEmpty({report}:{report:ArcherReport}){const routeCount=report.routes?.length,parseErrorCount=report.parse_errors?.length||0;const title=routeCount===0?'No routes were extracted.':routeCount===undefined?'Route inventory is unavailable.':'No peer-group invariant was inferred.';const description=routeCount===0?`The engine scanned ${report.files_scanned} Rust file${report.files_scanned===1?'':'s'} and found no Actix-Web route candidates.${parseErrorCount?` ${parseErrorCount} file${parseErrorCount===1?'':'s'} could not be parsed.`:' No parse errors were reported.'}`:routeCount===undefined?'This report did not include route inventory data, so peer-group reasoning cannot be assessed.':`The engine extracted ${routeCount} route candidates but formed no qualifying peer group. This does not establish whether those routes are protected.`;return <section className="reasoning-empty"><span>05 / REASONING</span><strong>{title}</strong><p>{description}</p></section>}
import React, { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import './styles.css'
import { ArgGraph, type ArgGraphData } from './ArgGraph'
import { RouteInventory as AssessmentRouteInventory, type ArcherAssessment } from './RouteInventory'
import { printReportPdf, downloadReportJson, type PdfReport } from './reportDocument'
import { ZeroRoutesNotice, detectFrameworks, type FrameworkScan } from './ZeroRoutesNotice'
import { FrameworkOverride, FrameworksAnalysed } from './FrameworkChoice'
import { siteContent as fallbackContent, projectBrief } from './siteContent'

// The compact legacy report summary retains the reusable upstream inventory;
// the redesigned workspace has its own report-level explorer below.
const RouteInventory = AssessmentRouteInventory

let pdfjsModule:Promise<typeof import('pdfjs-dist')>|null=null
const loadPdfjs=()=>pdfjsModule??=import('pdfjs-dist').then(module=>{module.GlobalWorkerOptions.workerSrc=pdfWorkerUrl;return module})

const configuredApi = import.meta.env.VITE_API_BASE_URL?.trim().replace(/\/+$/, '')
const API = configuredApi || 'http://localhost:8000/api'
const staticDemoMode = import.meta.env.VITE_STATIC_DEMO === 'true'
const googleAuthEnabled = import.meta.env.VITE_GOOGLE_AUTH_ENABLED === 'true'
const googleWebClientId = import.meta.env.VITE_GOOGLE_WEB_CLIENT_ID?.trim() || ''
const usingConfiguredApi = Boolean(configuredApi) && !staticDemoMode
const staticPresentationPdf = `${import.meta.env.BASE_URL}presentations/archer-presentation.pdf`
type GoogleIdentityApi = {
  initialize: (configuration:{client_id:string; callback:(response:{credential?:string})=>void})=>void
  renderButton: (parent:HTMLElement, configuration:Record<string,string|number>)=>void
}
type GoogleWindow = Window & typeof globalThis & { google?:{accounts?:{id?:GoogleIdentityApi}} }
let googleIdentityScript:Promise<GoogleIdentityApi>|null=null
function loadGoogleIdentityServices(){
  const existing=(window as GoogleWindow).google?.accounts?.id
  if(existing)return Promise.resolve(existing)
  if(googleIdentityScript)return googleIdentityScript
  googleIdentityScript=new Promise((resolve,reject)=>{
    const script=document.getElementById('google-identity-services') as HTMLScriptElement|null || document.createElement('script')
    const ready=()=>{
      const api=(window as GoogleWindow).google?.accounts?.id
      if(api)resolve(api)
      else reject(new Error('Google sign-in is unavailable.'))
    }
    if(script.id){script.addEventListener('load',ready,{once:true});script.addEventListener('error',()=>reject(new Error('Google sign-in is unavailable.')),{once:true});return}
    script.id='google-identity-services';script.src='https://accounts.google.com/gsi/client';script.async=true;script.defer=true
    script.addEventListener('load',ready,{once:true});script.addEventListener('error',()=>reject(new Error('Google sign-in is unavailable.')),{once:true})
    document.head.append(script)
  })
  return googleIdentityScript
}
type Content = typeof fallbackContent
type SkillGroups = Record<string, string[]>
type User = { display_name:string; username:string; role:string; email?:string; must_change_password:boolean; avatar_url?:string|null; skills:string[]; skill_groups:SkillGroups; archer_focus:string[]; show_email_public:boolean }
type Member = {name:string;slug:string;role:string;skills:string[];skill_groups:SkillGroups; archer_focus:string[];avatar_url?:string|null;email?:string|null}
const skillCatalog: SkillGroups = {
  'Programming languages': ['Python','Rust','Java','C / C++','JavaScript','TypeScript','Go','Kotlin','Swift','R'],
  'Web & software engineering': ['React','Next.js','Node.js','FastAPI','Django','Spring Boot','REST APIs','GraphQL','Mobile development','Software testing','System design'],
  'Data & databases': ['SQL','PostgreSQL','MySQL','MongoDB','Redis','Data modelling','ETL','Data visualisation'],
  'AI, ML & data science': ['Machine learning','Deep learning','NLP','Computer vision','LLMs','Model evaluation','MLOps','Data analysis'],
  'Cybersecurity': ['Application security','Authentication','Authorization','Access control','Threat modelling','Secure coding','Vulnerability analysis','Penetration testing'],
  'Cloud, DevOps & platform': ['Docker','Kubernetes','AWS','Azure','GCP','CI/CD','Linux','Networking','Observability','Infrastructure as code'],
  'Systems & low-level engineering': ['Operating systems','Distributed systems','Embedded systems','Compilers','Static analysis','Performance engineering'],
  'Design & product': ['UI design','UX research','Prototyping','Accessibility','Product strategy','User testing'],
  'Research & delivery': ['Requirements analysis','Technical writing','Research methods','Documentation','Project management','Git / GitHub'],
}
const archerFocusOptions = ['Authorization drift research','Rust / Actix-Web analysis','Static program analysis','Route & guard graph extraction','CVEfixes dataset research','Data labelling','Detection logic','Benchmarking & evaluation','Product workflow & interface','Documentation & presentation']
const memberSlug = (name:string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')
const formatDate = (value:string) => { const [year,month,day]=value.split('-'); return year&&month&&day?`${day}/${month}.${year}`:value }
// Keeps the known public team visible while the separately deployed API is unavailable.
const fallbackMembers: Member[] = Object.entries(fallbackContent.roles).map(([name, role]) => ({ name, role, slug: memberSlug(name), skills: [], skill_groups: {}, archer_focus: [] })).sort((a, b) => a.name.localeCompare(b.name))
function groupedSkills(member: Member): SkillGroups {
  const groups = member.skill_groups || {}
  if (Object.keys(groups).length && !('Core skills' in groups)) return groups
  const skills = member.skills.length ? member.skills : (groups['Core skills'] || [])
  const categories: SkillGroups = {}
  const add = (category:string, skill:string) => (categories[category] ||= []).push(skill)
  skills.forEach(skill => /react|tailwind|css|typescript|javascript|ui/i.test(skill) ? add('Frontend', skill) : /python|postgres|database|api|fastapi/i.test(skill) ? add('Backend & data', skill) : /system design|architecture|security|performance/i.test(skill) ? add('Architecture', skill) : add('Tools & practices', skill))
  return categories
}
type Asset = {id:number;relative_path:string;file_name:string;content_type:string;size_bytes:number;file_url:string;download_url?:string}
type Presentation = { id:number; title:string; slug:string; version:string; presentation_date:string; authors:string; change_summary:string; file_name:string; published:boolean; created_by:string; file_url?:string; assets?:Asset[] }
type ArcherEvidence = {kind:string;mechanism:string;symbol?:string|null;file:string;line:number;handler?:string|null;strength:string}
type ArcherRoute = {method:string;path:string;scope_prefix:string;handler?:string|null;authorization:ArcherEvidence[];line:number;file:string}
type ArcherRouteReference = {method:string;path:string;handler?:string|null;file:string;line:number;authorized:boolean;authorization:ArcherEvidence[]}
type ArcherPeerGroup = {id:string;description:string;routes:ArcherRouteReference[]}
type ArcherInvariant = {peer_group_id:string;description:string;total_routes:number;routes_with_authorization:number;routes_without_authorization:number;evidence_patterns:string[];strength:string}
type ArcherFinding = {peer_group_id:string;invariant:ArcherInvariant;suspicious_route:ArcherRouteReference;suspicious_route_evidence:ArcherEvidence[];authorized_peer_routes:ArcherRouteReference[]}
type ArcherDiagnostic = {code?:string;file?:string;line?:number;message?:string}
type ArcherReport = {frameworks_analyzed?:string[];frameworks_mode?:string;graph?:ArgGraphData;security_assessments?:ArcherAssessment[];files_scanned:number;parse_errors?:string[];diagnostics?:ArcherDiagnostic[];routes?:ArcherRoute[];peer_groups?:ArcherPeerGroup[];invariants?:ArcherInvariant[];findings?:string[];finding_details?:ArcherFinding[];repository_files?:number;repository_bytes?:number}
const analysisSections = [
  {id:'report-evidence', number:'01', title:'Evidence summary', description:'What the analyzer extracted.'},
  {id:'report-drift', number:'02', title:'Potential drift', description:'Routes worth reviewing.'},
  {id:'report-routes', number:'03', title:'Route inventory', description:'Endpoints and evidence.'},
  {id:'report-peers', number:'04', title:'Peer-group reasoning', description:'Patterns in related routes.'},
  {id:'report-graph', number:'05', title:'Authorization graph', description:'Route relationships.'},
  {id:'report-outputs', number:'06', title:'Further evidence', description:'Outputs and diagnostics.'},
] as const

function scrollToAnalysisSection(id:string){
  const target=document.getElementById(id)
  if(!target)return
  const reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  target.scrollIntoView({behavior:reduced?'auto':'smooth',block:'start'})
}

function ReportBackToOverview(){return <button type="button" className="report-back" onClick={()=>scrollToAnalysisSection('analysis-report')}>← <span>Back to overview</span></button>}

function ResultsMetric({label,value,detail,icon}:{label:string;value:React.ReactNode;detail?:string;icon?:string}){return <article className="results-metric">{icon&&<i aria-hidden="true">{icon}</i>}<span>{label}</span><strong>{value}</strong>{detail&&<small>{detail}</small>}</article>}

function ReportSectionHeading({number,title,accent,children}:{number:string;title:string;accent:string;children?:React.ReactNode}){return <div className="results-section-heading"><div><p className="eyebrow">{number}</p><h2>{title} <em>{accent}</em></h2></div>{children}</div>}

function AnalysisDirectory({active,onSelect}:{active:string;onSelect:(id:string)=>void}){return <nav className="analysis-directory" aria-label="Analysis report sections">{analysisSections.map(section=><button key={section.id} type="button" className={active===section.id?'active':''} aria-current={active===section.id?'true':undefined} onClick={()=>onSelect(section.id)}><span>{section.number}</span><b>{section.title}</b><small>{section.description}</small><i aria-hidden="true">→</i></button>)}</nav>}

function EvidenceSummary({report}:{report:ArcherReport}){
  const routes=report.routes||[]
  const evidenceCount=routes.reduce((total,route)=>total+route.authorization.length,0)
  const methods=Object.entries(routes.reduce<Record<string,number>>((all,route)=>{all[route.method]=(all[route.method]||0)+1;return all},{})).sort(([left],[right])=>left.localeCompare(right))
  const totalRoutes=routes.length
  const formatPercent=(count:number)=>{const value=(count/totalRoutes)*100;return Number.isInteger(value)?`${value}%`:`${value.toFixed(1)}%`}
  const summary=totalRoutes?`${totalRoutes} route${totalRoutes===1?'':'s'} identified across ${methods.length} HTTP method${methods.length===1?'':'s'}, with ${evidenceCount} reported authorization evidence entr${evidenceCount===1?'y':'ies'}.`:'No extracted route data was supplied with this report.'
  return <section id="report-evidence" className="results-section results-evidence-summary"><div className="results-section-top"><ReportSectionHeading number="01 / EVIDENCE SUMMARY" title="The evidence" accent="collected."/><ReportBackToOverview/></div><p className="results-section-lede">A direct summary of the material Archer extracted from this repository snapshot. Counts are from this analysis only.</p><div className="results-metric-grid"><ResultsMetric icon="▥" label="Files scanned" value={report.files_scanned??'—'} detail="Repository files analysed"/><ResultsMetric icon="□" label="Repository files" value={report.repository_files??'Unavailable'} detail="Total files in repository"/><ResultsMetric icon="⌘" label="Routes extracted" value={report.routes?routes.length:'Unavailable'} detail="Distinct routes identified"/><ResultsMetric icon="◈" label="Authorization evidence" value={report.routes?evidenceCount:'Unavailable'} detail="Reported authorization-related evidence"/></div>{methods.length?<section className="method-breakdown" aria-label="Extracted route methods"><div><p className="eyebrow">ROUTE METHODS</p><h3>Methods <em>observed.</em></h3><div className="method-list">{methods.map(([method,count])=><article key={method}><b>{method}</b><span>{count} route{count===1?'':'s'}</span></article>)}</div></div><div className="method-distribution"><p>METHOD DISTRIBUTION</p><div className="method-distribution-bar" role="img" aria-label={methods.map(([method,count])=>`${method}: ${count} routes`).join(', ')}>{methods.map(([method,count],index)=><i key={method} className={`method-distribution-${index%4}`} style={{width:`${(count/totalRoutes)*100}%`}} title={`${method}: ${count} route${count===1?'':'s'} (${formatPercent(count)})`}/>)}</div><div className="method-distribution-legend">{methods.map(([method,count],index)=><span key={method}><i className={`method-distribution-${index%4}`}/>{method} · {formatPercent(count)}</span>)}</div></div></section>:<p className="results-empty">Route method data was not supplied for this report.</p>}<div className="analysis-summary-strip"><span aria-hidden="true">ⓘ</span><p>{summary}</p><b>ARCHER ANALYSIS</b></div></section>
}

function PotentialDrift({report}:{report:ArcherReport}){
  const details=report.finding_details||[], findings=report.findings||[], groups=report.peer_groups||[]
  return <section id="report-drift" className="results-section results-drift"><div className="results-section-top"><ReportSectionHeading number="02 / POTENTIAL DRIFT" title="Potential drift" accent="to review."/><ReportBackToOverview/></div><p className="results-section-lede">Potential differences are shown with the route and peer evidence supplied by the analyzer. They are review prompts, not security conclusions.</p>{details.length?<div className="results-findings">{details.map((finding,index)=>{const group=groups.find(candidate=>candidate.id===finding.peer_group_id);const invariant=finding.invariant;const peers=finding.authorized_peer_routes||[];return <article className="results-finding" key={`${finding.peer_group_id}-${finding.suspicious_route.file}-${finding.suspicious_route.line}-${index}`}><div className="results-finding-route"><span>POTENTIAL DRIFT / {String(index+1).padStart(2,'0')}</span><strong>{finding.suspicious_route.method} {finding.suspicious_route.path}</strong><small>{finding.suspicious_route.handler||'Handler unavailable'} · {finding.suspicious_route.file}:{finding.suspicious_route.line}</small></div><div className="results-finding-grid"><div><span>PEER CONTEXT</span><p>{group?.description||`Peer group ${finding.peer_group_id}`}</p></div><div><span>OBSERVATION</span><p>{invariant?.description||'The analyzer supplied a potential difference without an invariant description.'}</p></div><div><span>SUPPORTING ROUTES</span><p>{peers.length} related route{peers.length===1?'':'s'} supplied.</p></div></div><details className="results-finding-details"><summary>Review supporting evidence <span>↓</span></summary><div><ArcherEvidenceList evidence={finding.suspicious_route_evidence}/>{peers.length?<section className="results-peer-routes">{peers.map((route,peerIndex)=><ArcherRouteReferenceView key={`${route.file}-${route.line}-${peerIndex}`} route={route}/>)}</section>:<p className="muted">No supporting route details were supplied.</p>}</div></details></article>})}</div>:findings.length?<div className="results-findings results-findings-text">{findings.map((finding,index)=><article key={`${index}-${finding}`}><span>POTENTIAL DRIFT / {String(index+1).padStart(2,'0')}</span><p>{finding}</p></article>)}</div>:<p className="results-empty">No potential drift findings were reported for this repository snapshot.</p>}</section>
}

const routeInventoryId=(route:ArcherRoute)=>`${route.file}:${route.line}:${route.method}:${route.path}`
const routeSourceLabel=(route:ArcherRoute)=>`${route.file}:${route.line}`
const routeFileName=(route:ArcherRoute)=>route.file.split('/').filter(Boolean).pop()||route.file

type RouteFlowNode={label:string;value:string;kind:'scope'|'route'|'handler'|'evidence'}
function routeStructuralNodes(route:ArcherRoute):RouteFlowNode[]{
  return [
    ...(route.scope_prefix?[{label:'SCOPE',value:route.scope_prefix,kind:'scope' as const}]:[]),
    {label:'ROUTE',value:`${route.method} ${route.path}`,kind:'route' as const},
    ...(route.handler?[{label:'HANDLER',value:route.handler,kind:'handler' as const}]:[]),
  ]
}
function RouteEvidenceCards({evidence,expanded,onToggle}:{evidence:ArcherEvidence[];expanded:boolean;onToggle:()=>void}){
  const visible=expanded?evidence:evidence.slice(0,6)
  if(!evidence.length)return <article className="route-evidence-empty-card"><span>NO REPORTED EVIDENCE</span><p>No authorization evidence was supplied for this route.</p></article>
  return <>
    <div className="route-evidence-cards">{visible.map((item,index)=><article key={`${item.kind}-${item.file}-${item.line}-${index}`}><span>{item.kind} · {item.strength}</span><strong>{item.mechanism}</strong>{(item.symbol||item.handler)&&<code>{item.symbol||item.handler}</code>}<small>{item.file}:{item.line}{item.handler?` · ${item.handler}`:''}</small></article>)}</div>
    {evidence.length>6&&<button type="button" className="route-evidence-toggle" onClick={onToggle}>{expanded?'Show fewer entries':'Show all entries'} <span>{expanded?'↑':'↓'}</span></button>}
  </>
}

function RouteRelationshipView({route}:{route:ArcherRoute}){
  const structural=routeStructuralNodes(route)
  return <section className="route-relationship-view"><p className="eyebrow">ROUTE RELATIONSHIPS</p><p>Structural associations reported for this route.</p><div className="route-relationship-stack">{structural.map((node,index)=><React.Fragment key={`${node.kind}-${node.value}-${index}`}><article className={`route-relationship-node ${node.kind}`}><span>{node.label}</span><strong>{node.value}</strong></article>{index<structural.length-1&&<i aria-hidden="true">↓</i>}</React.Fragment>)}</div></section>
}

function ReportRouteInventory({report}:{report:ArcherReport}){
  const routes=report.routes||[]
  const [query,setQuery]=useState('')
  const [method,setMethod]=useState('all')
  const [selectedId,setSelectedId]=useState<string|null>(()=>routes[0]?routeInventoryId(routes[0]):null)
  const [showAllEvidence,setShowAllEvidence]=useState(false)
  const methods=useMemo(()=>Array.from(new Set(routes.map(route=>route.method))).sort(),[routes])
  const filtered=useMemo(()=>routes.filter(route=>{
    const value=`${route.method} ${route.path} ${route.handler||''} ${route.file} ${route.scope_prefix||''}`.toLowerCase()
    return (method==='all'||route.method===method)&&value.includes(query.trim().toLowerCase())
  }),[routes,method,query])
  useEffect(()=>{
    if(!filtered.length){setSelectedId(null);return}
    setSelectedId(current=>filtered.some(route=>routeInventoryId(route)===current)?current:routeInventoryId(filtered[0]))
  },[filtered])
  useEffect(()=>{setShowAllEvidence(false)},[selectedId])
  const selected=filtered.find(route=>routeInventoryId(route)===selectedId)||filtered[0]
  const selectedPosition=selected?filtered.findIndex(route=>routeInventoryId(route)===routeInventoryId(selected))+1:0
  const evidence=selected?.authorization||[]
  const classifications=new Set(evidence.map(item=>`${item.kind} · ${item.strength}`)).size
  const sourceReferences=new Set(evidence.map(item=>`${item.file}:${item.line}`)).size
  const description=selected?(evidence.length?`${evidence.length} reported authorization evidence entr${evidence.length===1?'y':'ies'} ${evidence.length===1?'is':'are'} associated with this route. Their classifications are shown below without ranking their significance.`:'No authorization evidence was supplied for this route; authorization enforcement is not established from the supplied route data.'):null
  const status=evidence.length?{title:`${evidence.length} reported evidence entr${evidence.length===1?'y':'ies'}`,meta:`${classifications} reported classification${classifications===1?'':'s'}`,detail:'The report associates authorization evidence with this route. Individual evidence details are shown in Key Evidence.'}:{title:'Authorization evidence not supplied',meta:'UNRESOLVED FROM REPORTED DATA',detail:'Authorization enforcement is not established from the supplied route data.'}
  return <section id="report-routes" className="results-section results-routes"><div className="results-section-top"><ReportSectionHeading number="03 / ROUTE INVENTORY" title="Route inventory" accent="at a glance."/><ReportBackToOverview/></div><p className="results-section-lede">Extracted endpoints and recognized authorization evidence from this report.</p>{routes.length?<><div className="route-explorer-tools"><label className="route-search-field"><span className="sr-only">Search routes</span><i aria-hidden="true">⌕</i><input value={query} onChange={event=>setQuery(event.target.value)} type="search" placeholder="Search path, handler, or file"/></label><label className="route-method-field"><span className="sr-only">Filter by method</span><select value={method} onChange={event=>setMethod(event.target.value)}><option value="all">All methods</option>{methods.map(item=><option value={item} key={item}>{item}</option>)}</select></label><small>{filtered.length} of {routes.length} route{routes.length===1?'':'s'}</small></div>{selected?<div className="route-inventory-explorer"><aside className="route-navigator" aria-label="Route navigator"><div className="route-panel-heading"><strong>ROUTES ({filtered.length})</strong></div><div className="route-navigator-list">{filtered.map(route=>{const active=routeInventoryId(route)===routeInventoryId(selected);return <button type="button" key={routeInventoryId(route)} className={active?'active':''} aria-pressed={active} onClick={()=>setSelectedId(routeInventoryId(route))}><span>{route.method}</span><strong>{route.path}</strong><small>{routeFileName(route)}:{route.line}</small><i aria-hidden="true">→</i></button>})}</div></aside><section className="route-spotlight" aria-live="polite"><div className="route-featured-heading"><strong>FEATURED ROUTE</strong><span>{selectedPosition} / {filtered.length}</span></div><p className="route-spotlight-method">{selected.method}</p><h3>{selected.path}</h3><p className="route-spotlight-source">{selected.handler||'Handler not supplied'} · {routeSourceLabel(selected)}</p>{description&&<p className="route-spotlight-description">{description}</p>}<section className="route-evidence-overview"><p className="eyebrow">EVIDENCE AT A GLANCE</p><div><article><span>REPORTED EVIDENCE</span><strong>{evidence.length}</strong></article><article><span>CLASSIFICATIONS</span><strong>{classifications}</strong></article><article><span>SOURCE REFERENCES</span><strong>{sourceReferences}</strong></article></div></section><section className="route-key-evidence"><p className="eyebrow">KEY EVIDENCE</p><RouteEvidenceCards evidence={evidence} expanded={showAllEvidence} onToggle={()=>setShowAllEvidence(value=>!value)}/></section></section><aside className="route-metadata"><div className="route-panel-heading"><strong>AUTHORIZATION EVIDENCE</strong></div><article className={`route-primary-evidence${evidence.length?'':' unresolved'}`}><span>{status.meta}</span><strong>{status.title}</strong><small>{status.detail}</small></article><section className="route-metadata-list"><p className="eyebrow">ROUTE METADATA</p><dl><div><dt>METHOD</dt><dd>{selected.method}</dd></div><div><dt>PATH</dt><dd>{selected.path}</dd></div><div><dt>HANDLER</dt><dd>{selected.handler||'Not supplied'}</dd></div><div><dt>SOURCE</dt><dd>{routeSourceLabel(selected)}</dd></div>{selected.scope_prefix&&<div><dt>SCOPE</dt><dd>{selected.scope_prefix}</dd></div>}</dl></section><RouteRelationshipView route={selected}/></aside></div>:<p className="results-empty">No extracted routes match this filter.</p>}</>:report.routes?.length===0?<p className="results-empty">No Actix-Web route candidates were found in this repository snapshot.</p>:<p className="results-empty">Route inventory was not supplied for this report.</p>}</section>
}

const peerRouteId=(route:ArcherRouteReference)=>`${route.file}:${route.line}:${route.method}:${route.path}`
const peerGroupNumber=(id:string,index:number)=>(id.match(/\d+/g)?.at(-1)||String(index+1)).padStart(3,'0')
const peerEvidenceKey=(evidence:ArcherEvidence)=>`${evidence.kind}\u0000${evidence.mechanism}\u0000${evidence.symbol||''}\u0000${evidence.strength}`
type SharedPeerEvidence={evidence:ArcherEvidence;routeIds:Set<string>}

function peerGroupIntroduction(description:string){
  const normalized=description.replace(/\s+/g,' ').trim(), divider=normalized.indexOf(':')
  if(divider<0)return {headline:'Related routes identified by Archer.',attributes:[] as string[]}
  const headline=normalized.slice(0,divider).trim().replace(/[;,:]+$/,'')
  const attributes=normalized.slice(divider+1).split(';').map(item=>item.trim().replace(/[.;]+$/,'')).filter(Boolean)
  return {headline:headline||'Related routes identified by Archer.',attributes:attributes.slice(0,4)}
}

function findSharedPeerEvidence(routes:ArcherRouteReference[]):SharedPeerEvidence|undefined{
  const entries=new Map<string,SharedPeerEvidence>()
  routes.forEach(route=>{
    const routeId=peerRouteId(route), seen=new Set<string>()
    route.authorization.forEach(evidence=>{
      const key=peerEvidenceKey(evidence)
      if(seen.has(key))return
      seen.add(key)
      const current=entries.get(key)||{evidence,routeIds:new Set<string>()}
      current.routeIds.add(routeId)
      entries.set(key,current)
    })
  })
  return [...entries.values()].filter(entry=>entry.routeIds.size>1).sort((left,right)=>right.routeIds.size-left.routeIds.size)[0]
}

const threadSlots=['top-left','top-right','bottom-left','bottom-right','middle-left','middle-right','top-center','bottom-center']
const threadPoints:[[number,number],[number,number],[number,number],[number,number],[number,number],[number,number],[number,number],[number,number]]=[[16,17],[84,17],[16,83],[84,83],[14,50],[86,50],[50,10],[50,90]]

function PeerThreadGallery({group,selectedRouteId,onSelect}:{group:ArcherPeerGroup;selectedRouteId:string;onSelect:(routeId:string)=>void}){
  const shared=findSharedPeerEvidence(group.routes)
  const visibleRoutes=group.routes.slice(0,8)
  return <section className="peer-thread-gallery" aria-label={`Relationship gallery for ${group.id}`}><div className="peer-thread-caption"><p className="eyebrow">THREAD GALLERY</p><span>{shared?`${shared.routeIds.size} routes share one reported evidence entry`:'Structural peer grouping'}</span></div><div className={`peer-thread-stage${shared?' has-shared-evidence':' structural-only'}`}><svg className="peer-thread-lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">{visibleRoutes.map((route,index)=>{const [x,y]=threadPoints[index],connected=!shared||shared.routeIds.has(peerRouteId(route));return <path className={connected?'active':''} key={peerRouteId(route)} d={`M ${x} ${y} Q ${50+(x-50)*.34} ${y} 50 50`}/>})}</svg><article className="peer-thread-central">{shared?<><span>SHARED REPORTED EVIDENCE</span><strong>{shared.evidence.mechanism}</strong><small>{shared.evidence.kind} · {shared.evidence.strength}{shared.evidence.symbol?` · ${shared.evidence.symbol}`:''}</small></>:<><span>STRUCTURAL PEER GROUP</span><strong>Group membership</strong><small>No shared reported evidence item is established across these routes.</small></>}</article>{visibleRoutes.map((route,index)=>{const routeId=peerRouteId(route),linked=!shared||shared.routeIds.has(routeId);return <button type="button" key={routeId} className={`peer-thread-route ${threadSlots[index]}${routeId===selectedRouteId?' active':''}${linked?' linked':' unlinked'}`} onClick={()=>onSelect(routeId)} aria-pressed={routeId===selectedRouteId}><span>{route.method}</span><strong>{route.path}</strong><small>{route.handler||'Handler not supplied'} · {route.file}:{route.line}</small></button>})}</div>{group.routes.length>visibleRoutes.length&&<p className="peer-thread-overflow">{group.routes.length-visibleRoutes.length} additional route{group.routes.length-visibleRoutes.length===1?'':'s'} remain available in the comparison below.</p>}</section>
}

function ReportPeerGroupReasoning({group,invariant}:{group:ArcherPeerGroup;invariant?:ArcherInvariant}){
  return <section className="peer-group-reasoning"><p className="eyebrow">GROUP REASONING</p><p>{group.description}</p>{invariant?<article><span>INFERRED PATTERN · {invariant.strength}</span><strong>{invariant.description}</strong><small>{invariant.routes_with_authorization} with recognized authorization evidence · {invariant.routes_without_authorization} without · {invariant.total_routes} total</small>{invariant.evidence_patterns?.length>0&&<div>{invariant.evidence_patterns.map(pattern=><code key={pattern}>{pattern}</code>)}</div>}</article>:<small className="peer-missing-invariant">No invariant details were supplied for this group.</small>}</section>
}

function PeerGroupStatus({group,shared,findings,findingsSupplied}:{group:ArcherPeerGroup;shared?:SharedPeerEvidence;findings:ArcherFinding[];findingsSupplied:boolean}){
  const evidenceCount=group.routes.reduce((count,route)=>count+route.authorization.length,0)
  return <section className="peer-group-status"><p className="eyebrow">GROUP STATUS</p><div><article><span>ROUTE MEMBERS</span><strong>{group.routes.length}</strong></article><article><span>REPORTED EVIDENCE</span><strong>{evidenceCount}</strong></article><article><span>POTENTIAL DRIFT</span><strong>{findingsSupplied?findings.length:'Not supplied'}</strong></article></div><p>{shared?`${shared.routeIds.size} members share the highlighted reported evidence entry.`:'No shared reported evidence item is established across these routes.'}</p></section>
}

function PeerGroupComparison({group,selectedRouteId,onSelect}:{group:ArcherPeerGroup;selectedRouteId:string;onSelect:(routeId:string)=>void}){
  const selected=group.routes.find(route=>peerRouteId(route)===selectedRouteId)||group.routes[0]
  return <section className="peer-group-comparison"><div className="peer-comparison-heading"><p className="eyebrow">ROUTE COMPARISON</p><span>Select a route to inspect its exact reported evidence.</span></div><div className="peer-comparison-table" role="list" aria-label="Peer group routes">{group.routes.map(route=>{const routeId=peerRouteId(route),active=routeId===peerRouteId(selected);return <button type="button" key={routeId} className={active?'active':''} onClick={()=>onSelect(routeId)} aria-pressed={active} role="listitem"><span>{route.method}</span><strong>{route.path}</strong><small>{route.handler||'Handler not supplied'}</small><em>{route.authorization.length?`${route.authorization.length} reported`:'No reported evidence'}</em><i aria-hidden="true">→</i></button>})}</div><section className="peer-selected-route" aria-live="polite"><p className="eyebrow">SELECTED ROUTE / EXACT REPORTED EVIDENCE</p><div><strong>{selected.method} {selected.path}</strong><small>{selected.handler||'Handler not supplied'} · {selected.file}:{selected.line}</small></div><RouteEvidenceCards evidence={selected.authorization} expanded onToggle={()=>undefined}/></section></section>
}

function PeerGroupCard({group,index,invariant,findings,findingsSupplied}:{group:ArcherPeerGroup;index:number;invariant?:ArcherInvariant;findings:ArcherFinding[];findingsSupplied:boolean}){
  const [selectedRouteId,setSelectedRouteId]=useState(()=>group.routes[0]?peerRouteId(group.routes[0]):'')
  const [expanded,setExpanded]=useState(false)
  const groupNumber=peerGroupNumber(group.id,index),shared=findSharedPeerEvidence(group.routes),introduction=peerGroupIntroduction(group.description),contentId=`peer-group-content-${index}`
  return <details className="peer-group-card" open={expanded} onToggle={event=>setExpanded((event.currentTarget as HTMLDetailsElement).open)}><summary aria-expanded={expanded} aria-controls={contentId}><span className="peer-group-ident">{group.id.toUpperCase()}</span><strong className="peer-group-number">{groupNumber}</strong><div className="peer-group-summary"><b>{introduction.headline}</b>{introduction.attributes.length?<small>{introduction.attributes.map((attribute,attributeIndex)=><React.Fragment key={attribute}><span>{attribute}</span>{attributeIndex<introduction.attributes.length-1&&<i aria-hidden="true">·</i>}</React.Fragment>)}</small>:<small>Reported structural grouping.</small>}</div><div className="peer-group-actions"><span className="peer-group-count">{group.routes.length} ROUTE{group.routes.length===1?'':'S'}</span><span className="peer-group-explore">{expanded?'COLLAPSE GROUP':'EXPLORE GROUP'} <i aria-hidden="true">{expanded?'↑':'↓'}</i></span></div></summary><div id={contentId} className="peer-group-expanded"><div className="peer-group-workspace"><ReportPeerGroupReasoning group={group} invariant={invariant}/><PeerThreadGallery group={group} selectedRouteId={selectedRouteId} onSelect={setSelectedRouteId}/><PeerGroupStatus group={group} shared={shared} findings={findings} findingsSupplied={findingsSupplied}/></div><PeerGroupComparison group={group} selectedRouteId={selectedRouteId} onSelect={setSelectedRouteId}/></div></details>
}

function PeerGroups({report}:{report:ArcherReport}){
  const groups=report.peer_groups||[], invariants=report.invariants||[], details=report.finding_details||[]
  const findingsSupplied=Array.isArray(report.finding_details)
  return <section id="report-peers" className="results-section results-peers"><div className="results-section-top"><ReportSectionHeading number="04 / PEER-GROUP REASONING" title="Peer-group" accent="reasoning."/><ReportBackToOverview/></div><p className="results-section-lede">Related routes are grouped by the analyzer’s structural rules. Expand a group to inspect the route relationships and report-provided evidence without treating structural similarity as authorization proof.</p>{groups.length?<div className="results-peer-groups">{groups.map((group,index)=>{const invariant=invariants.find(item=>item.peer_group_id===group.id)||details.find(item=>item.peer_group_id===group.id)?.invariant;return <PeerGroupCard key={group.id} group={group} index={index} invariant={invariant} findings={details.filter(item=>item.peer_group_id===group.id)} findingsSupplied={findingsSupplied}/>})}</div>:<p className="results-empty">No qualifying peer groups were returned for this report. This does not establish whether routes are protected.</p>}</section>
}

type GraphNodeKind='scope'|'route'|'handler'|'evidence'
type GraphNode={id:string;kind:GraphNodeKind;label:string;detail:string;route?:ArcherRoute;evidence?:ArcherEvidence;routeCount?:number}
type GraphEdge={id:string;from:string;to:string;kind:'structural'|'evidence'}
const graphRouteId=(route:ArcherRoute|ArcherRouteReference)=>`route:${route.file}:${route.line}:${route.method}:${route.path}`
const graphEvidenceId=(evidence:ArcherEvidence)=>`evidence:${evidence.kind}:${evidence.mechanism}:${evidence.symbol||''}`
const graphText=(value:string,limit=28)=>value.length>limit?`${value.slice(0,limit-1)}…`:value

function AuthorizationGraph({report}:{report:ArcherReport}){
  const routes=report.routes||[], peerGroups=report.peer_groups||[]
  const [group,setGroup]=useState('all'),[selected,setSelected]=useState<string|null>(null),[zoom,setZoom]=useState(.85),[pan,setPan]=useState({x:0,y:0}),[drag,setDrag]=useState<{pointer:number;x:number;y:number}|null>(null)
  const viewportRef=useRef<SVGSVGElement>(null)
  const groupRoutes=useMemo(()=>{
    if(group==='all')return routes
    const match=peerGroups.find(item=>item.id===group)
    if(!match)return routes
    const ids=new Set(match.routes.map(graphRouteId))
    return routes.filter(route=>ids.has(graphRouteId(route)))
  },[group,peerGroups,routes])
  const graph=useMemo(()=>{
    const nodes=new Map<string,GraphNode>(),edges:GraphEdge[]=[]
    const add=(node:GraphNode)=>{if(!nodes.has(node.id))nodes.set(node.id,node)}
    groupRoutes.forEach(route=>{
      const routeId=graphRouteId(route),scope=`scope:${route.scope_prefix||'Root scope'}`,handler=`handler:${routeId}`
      add({id:scope,kind:'scope',label:route.scope_prefix||'Root scope',detail:'Scope returned by the analyzer'})
      add({id:routeId,kind:'route',label:`${route.method} ${route.path}`,detail:`${route.file}:${route.line}`,route})
      add({id:handler,kind:'handler',label:route.handler||'Handler unavailable',detail:route.handler?'Reported route handler':'No handler was supplied',route})
      edges.push({id:`${scope}->${routeId}`,from:scope,to:routeId,kind:'structural'},{id:`${routeId}->${handler}`,from:routeId,to:handler,kind:'structural'})
      route.authorization.forEach(evidence=>{const evidenceId=graphEvidenceId(evidence);add({id:evidenceId,kind:'evidence',label:evidence.mechanism,detail:`${evidence.kind} · ${evidence.strength}`,evidence});edges.push({id:`${routeId}->${evidenceId}`,from:routeId,to:evidenceId,kind:'evidence'})})
    })
    const nodeList=Array.from(nodes.values())
    const usage=new Map<string,number>()
    edges.filter(edge=>edge.kind==='evidence').forEach(edge=>usage.set(edge.to,(usage.get(edge.to)||0)+1))
    nodeList.forEach(node=>{if(node.kind==='evidence')node.routeCount=usage.get(node.id)||0})
    return {nodes:nodeList,edges}
  },[groupRoutes])
  const columns:GraphNodeKind[]=['scope','route','handler','evidence'], columnNodes=columns.map(kind=>graph.nodes.filter(node=>node.kind===kind)), rows=Math.max(1,...columnNodes.map(nodes=>nodes.length)), height=Math.max(390,rows*86+116), width=1220
  const position=(node:GraphNode)=>{const column=columns.indexOf(node.kind),nodes=columnNodes[column],index=nodes.findIndex(item=>item.id===node.id);return {x:85+column*330,y:74+index*(Math.max(72,(height-146)/Math.max(1,nodes.length-1||1)))} }
  const graphBounds=graph.nodes.reduce((bounds,node)=>{const point=position(node);return {left:Math.min(bounds.left,point.x-114),right:Math.max(bounds.right,point.x+114),top:Math.min(bounds.top,point.y-29),bottom:Math.max(bounds.bottom,point.y+29)}},{left:Infinity,right:-Infinity,top:Infinity,bottom:-Infinity})
  const graphSignature=graph.nodes.map(node=>node.id).join('|')
  const fit=()=>{
    const viewport=viewportRef.current,rect=viewport?.getBoundingClientRect()
    if(!rect?.width||!rect.height||!Number.isFinite(graphBounds.left))return
    const renderedUnit=Math.min(rect.width/width,rect.height/height)
    const padding=46
    const graphWidth=graphBounds.right-graphBounds.left,graphHeight=graphBounds.bottom-graphBounds.top
    const availableWidth=Math.max(1,(rect.width-padding*2*renderedUnit)/renderedUnit)
    const availableHeight=Math.max(1,(rect.height-padding*2*renderedUnit)/renderedUnit)
    const nextZoom=Math.min(.85,availableWidth/graphWidth,availableHeight/graphHeight)
    const roundedZoom=Number(nextZoom.toFixed(2))
    setZoom(roundedZoom)
    setPan({x:Number((width/2-((graphBounds.left+graphBounds.right)/2)*roundedZoom).toFixed(2)),y:Number((height/2-((graphBounds.top+graphBounds.bottom)/2)*roundedZoom).toFixed(2))})
  }
  useLayoutEffect(()=>{fit()},[graphSignature,height])
  const selectedNode=graph.nodes.find(node=>node.id===selected)||null
  const connected=new Set<string>(selected?[selected]:[])
  if(selected)graph.edges.forEach(edge=>{if(edge.from===selected||edge.to===selected){connected.add(edge.from);connected.add(edge.to)}})
  const sharedEvidence=graph.nodes.filter(node=>node.kind==='evidence'&&(node.routeCount||0)>1)
  const highlighted=selectedNode?.kind==='evidence'?selectedNode.id:null
  const opacity=(id:string)=>!selected||connected.has(id)?1:.26
return <section id="report-graph" className="results-section results-graph"><div className="results-section-top"><ReportSectionHeading number="05 / AUTHORIZATION GRAPH" title="Authorization" accent="graph."/><ReportBackToOverview/></div><p className="results-section-lede">A complete relationship view built from the extracted scopes, routes, handlers, and recognized authorization evidence in this report. Solid lines are structural; dashed lines connect reported evidence.</p>{routes.length?<><div className="graph-toolbar"><label>Graph group<select value={group} onChange={event=>{setGroup(event.target.value);setSelected(null)}}><option value="all">All extracted routes</option>{peerGroups.map(item=><option key={item.id} value={item.id}>{item.id} · {item.routes.length} routes</option>)}</select></label>{sharedEvidence.length>0&&<label>Shared evidence<select value={highlighted||''} onChange={event=>setSelected(event.target.value||null)}><option value="">All relationships</option>{sharedEvidence.map(node=><option key={node.id} value={node.id}>{node.label} · {node.routeCount} routes</option>)}</select></label>}<div className="graph-controls" aria-label="Graph zoom controls"><button type="button" onClick={()=>setZoom(value=>Math.min(1.8,Number((value+.15).toFixed(2))))} aria-label="Zoom in">+</button><output>{Math.round(zoom*100)}%</output><button type="button" onClick={()=>setZoom(value=>Math.max(.25,Number((value-.15).toFixed(2))))} aria-label="Zoom out">−</button><button type="button" onClick={fit}>Fit view</button></div></div><div className="graph-legend"><span><i className="structural"/>Structural relationship</span><span><i className="evidence"/>Reported authorization evidence</span><span>Drag to pan · select a node to inspect connected relationships</span></div><div className="relationship-graph" aria-label="Authorization relationship graph"><svg ref={viewportRef} viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Scopes, routes, handlers, and authorization evidence" onPointerDown={event=>{if(event.target===event.currentTarget){event.currentTarget.setPointerCapture(event.pointerId);setDrag({pointer:event.pointerId,x:event.clientX,y:event.clientY})}}} onPointerMove={event=>{if(drag?.pointer===event.pointerId){const rect=event.currentTarget.getBoundingClientRect(),scaleX=width/rect.width,scaleY=height/rect.height;setPan(value=>({x:value.x+(event.clientX-drag.x)*scaleX,y:value.y+(event.clientY-drag.y)*scaleY}));setDrag({pointer:event.pointerId,x:event.clientX,y:event.clientY})}}} onPointerUp={event=>{if(drag?.pointer===event.pointerId){event.currentTarget.releasePointerCapture(event.pointerId);setDrag(null)}}}><g transform={`translate(${pan.x} ${pan.y}) scale(${zoom})`}>{graph.edges.map(edge=>{const start=position(graph.nodes.find(node=>node.id===edge.from)!),end=position(graph.nodes.find(node=>node.id===edge.to)!),active=!selected||connected.has(edge.from)&&connected.has(edge.to),curve=(start.x+end.x)/2;return <path key={edge.id} className={`graph-edge ${edge.kind} ${active?'active':''}`} d={`M ${start.x+114} ${start.y} C ${curve-28} ${start.y}, ${curve+28} ${end.y}, ${end.x-114} ${end.y}`}/>})}{graph.nodes.map(node=>{const point=position(node),active=opacity(node.id)===1;return <g className={`graph-node ${node.kind} ${node.id===selected?'selected':''} ${active?'active':''}`} style={{opacity:opacity(node.id)}} transform={`translate(${point.x-114} ${point.y-29})`} key={node.id} onClick={event=>{event.stopPropagation();setSelected(node.id)}} tabIndex={0} role="button" aria-label={`Select ${node.kind}: ${node.label}`} onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();setSelected(node.id)}}}><rect width="228" height="58" rx="11"/><text x="14" y="22" className="graph-node-kind">{node.kind.toUpperCase()}</text><text x="14" y="43" className="graph-node-label">{graphText(node.label)}</text></g>})}</g></svg></div><section className="graph-selection-details" aria-live="polite">{selectedNode?<><p className="eyebrow">SELECTED {selectedNode.kind.toUpperCase()}</p><h3>{selectedNode.label}</h3><p>{selectedNode.detail}</p>{selectedNode.route&&<dl><div><dt>Scope</dt><dd>{selectedNode.route.scope_prefix||'Root scope'}</dd></div><div><dt>Handler</dt><dd>{selectedNode.route.handler||'Not supplied'}</dd></div><div><dt>Source</dt><dd>{selectedNode.route.file}:{selectedNode.route.line}</dd></div><div><dt>Evidence</dt><dd>{selectedNode.route.authorization.length} reported item{selectedNode.route.authorization.length===1?'':'s'}</dd></div></dl>}{selectedNode.evidence&&<dl><div><dt>Kind</dt><dd>{selectedNode.evidence.kind}</dd></div><div><dt>Strength</dt><dd>{selectedNode.evidence.strength}</dd></div><div><dt>Related routes</dt><dd>{selectedNode.routeCount||0}</dd></div>{selectedNode.evidence.symbol&&<div><dt>Symbol</dt><dd>{selectedNode.evidence.symbol}</dd></div>}</dl>}</>:<p>Select a scope, route, handler, or evidence node to inspect its reported relationships.</p>}</section></>:<p className="results-empty">No route relationship data was supplied for this report.</p>}</section>
}

function FurtherEvidence({report,downloadPdf,downloadJson}:{report:ArcherReport;downloadPdf:()=>void;downloadJson:()=>void}){
  const parseErrors=report.parse_errors||[]
  const diagnostics=report.diagnostics||[]
  const diagnosticCount=parseErrors.length+diagnostics.length
  return <section id="report-outputs" className="results-section results-outputs">
    <div className="results-section-top"><ReportSectionHeading number="06 / FURTHER EVIDENCE" title="Further evidence" accent="in detail."/><ReportBackToOverview/></div>
    <p className="results-section-lede">Download a print-ready PDF or the structured JSON record, and inspect diagnostics returned with this analysis.</p>
    <div className="results-output-grid">
      <section className="results-download results-download-json"><div><span>STRUCTURED OUTPUT</span><strong>Analysis report JSON</strong><small>Complete, machine-readable results from this analysis.</small></div><button type="button" className="button secondary" onClick={downloadJson}>Download JSON <span>↓</span></button></section>
      <section className="results-download results-download-pdf"><div><span>EXECUTIVE REPORT</span><strong>Analysis report PDF</strong><small>A shareable, human-readable report with findings and supporting evidence.</small></div><button type="button" className="button" onClick={downloadPdf}>Download PDF <span>↓</span></button></section>
    </div>
    <section className="results-diagnostics"><div><span aria-hidden="true">⌁</span><div><strong>Parse diagnostics</strong><small>{diagnosticCount ? `${diagnosticCount} diagnostic${diagnosticCount===1?'':'s'} returned with this report.` : 'No parse diagnostics were supplied with this report.'}</small></div><b>{diagnosticCount}<em>REPORTED</em></b></div>{diagnosticCount?<details><summary>Inspect diagnostics <span>↓</span></summary><div>{parseErrors.map((error,index)=><p key={`parse-${index}`}>{error}</p>)}{diagnostics.map((diagnostic,index)=><p key={`diagnostic-${index}`}>{[diagnostic.code,diagnostic.file && `${diagnostic.file}${diagnostic.line?`:${diagnostic.line}`:''}`,diagnostic.message].filter(Boolean).join(' · ') || 'Diagnostic details were not supplied.'}</p>)}</div></details>:null}</section>
  </section>
}

function AnalysisResultsWorkspace({report,downloadPdf,downloadJson}:{report:ArcherReport;downloadPdf:()=>void;downloadJson:()=>void}){
  const [active,setActive]=useState('report-evidence')
  useEffect(()=>{const targets=analysisSections.map(section=>document.getElementById(section.id)).filter((section):section is HTMLElement=>Boolean(section));const observer=new IntersectionObserver(entries=>{const visible=entries.filter(entry=>entry.isIntersecting).sort((left,right)=>right.intersectionRatio-left.intersectionRatio)[0];if(visible)setActive(visible.target.id)},{rootMargin:'-24% 0px -60% 0px',threshold:[.05,.2,.5]});targets.forEach(target=>observer.observe(target));return()=>observer.disconnect()},[])
  const routes=report.routes||[], details=report.finding_details||[], findings=report.findings||[]
  const onSelect=(id:string)=>{setActive(id);scrollToAnalysisSection(id)}
  return <section id="analysis-report" className="analysis-results-workspace">
    <section className="analysis-results-hero"><div className="analysis-results-invitation"><p className="eyebrow">✦ EXPLORE THE ANALYSIS</p><h3>Where would you<br/><em>like to begin?</em></h3><span>Six analytical sections</span></div><div className="analysis-results-ready"><p className="eyebrow">ANALYSIS COMPLETE</p><h2>Your report<br/><em>is ready.</em></h2><p>Review the extracted evidence, related route patterns, and the raw record from this repository snapshot.</p></div></section>
    <AnalysisDirectory active={active} onSelect={onSelect}/>
    <div className="analysis-results-body"><EvidenceSummary report={report}/><PotentialDrift report={report}/><ReportRouteInventory report={report}/><PeerGroups report={report}/><AuthorizationGraph report={report}/><FurtherEvidence report={report} downloadPdf={downloadPdf} downloadJson={downloadJson}/></div>
    <p className="results-data-note">Report contents reflect {routes.length} extracted route{routes.length===1?'':'s'} and {details.length||findings.length} potential drift finding{(details.length||findings.length)===1?'':'s'} returned by this analysis.</p>
  </section>
}
const ContentContext = createContext<Content>(fallbackContent)
const useContent = () => useContext(ContentContext)
const ApiStatusContext = createContext<{error:string; setError:React.Dispatch<React.SetStateAction<string>>}>({error:'',setError:()=>{}})
const useApiStatus = () => useContext(ApiStatusContext)
const AuthContext = createContext<{user:User|null; setUser:React.Dispatch<React.SetStateAction<User|null>>; logout:()=>void}>({user:null,setUser:()=>{},logout:()=>{}})
const useAuth = () => useContext(AuthContext)
const auth = (): Record<string, string> => { const token = localStorage.getItem('token'); return token ? {Authorization:`Bearer ${token}`} : {} }
async function request(path:string, options:RequestInit={}) {
  const response=await fetch(API+path,{...options,headers:{...auth(),...options.headers}})
  if(!response.ok){const error=await response.json().catch(()=>({detail:'Request failed'}));throw new Error(error.detail||'Request failed')}
  if(response.status===204)return null
  const body=await response.text()
  return body?JSON.parse(body):null
}
function ContentProvider({children}:{children:React.ReactNode}) { const [content,setContent]=useState<Content>(fallbackContent),[error,setError]=useState(''); useEffect(()=>{request('/site-content').then(setContent).catch(reason=>{if(usingConfiguredApi)setError(`Live project content is unavailable: ${(reason as Error).message}`)})},[]); return <ApiStatusContext.Provider value={{error,setError}}><ContentContext.Provider value={content}>{children}</ContentContext.Provider></ApiStatusContext.Provider> }
function AuthProvider({children}:{children:React.ReactNode}) { const [user,setUser]=useState<User|null>(null); const logout=()=>{localStorage.removeItem('token');setUser(null)}; useEffect(()=>{if(localStorage.getItem('token'))request('/auth/me').then(setUser).catch(logout)},[]); return <AuthContext.Provider value={{user,setUser,logout}}>{children}</AuthContext.Provider> }
const homeSections = [{id:'project', label:'Project', number:'01'}, {id:'team', label:'Team', number:'02'}, {id:'archive', label:'Archive', number:'03'}]
function Layout({children}:{children:React.ReactNode}) {
  const content=useContent(), {user,logout}=useAuth(), {error}=useApiStatus(), location=useLocation(), nav=useNavigate()
  const [activeSection,setActiveSection]=useState('')
  const isHome=location.pathname==='/'
  useEffect(()=>{
    if(!isHome){setActiveSection('');return}
    const hashTarget=location.hash.replace('#','')
    if(hashTarget){requestAnimationFrame(()=>document.getElementById(hashTarget)?.scrollIntoView({behavior:'smooth',block:'start'}))}
    const sections=homeSections.map(({id})=>document.getElementById(id)).filter((section):section is HTMLElement=>Boolean(section))
    const observer=new IntersectionObserver(entries=>{
      const visible=entries.filter(entry=>entry.isIntersecting).sort((a,b)=>b.intersectionRatio-a.intersectionRatio)[0]
      if(visible)setActiveSection(visible.target.id)
    },{rootMargin:'-28% 0px -58% 0px',threshold:[.05,.2,.45,.7]})
    sections.forEach(section=>observer.observe(section))
    return ()=>observer.disconnect()
  },[isHome,location.hash])
  const handleLogout=()=>{logout();nav('/')}
  return <><header><Link aria-label="Archer home" className="home-icon" to="/">⌂</Link><nav className="site-nav" aria-label="Site sections">{!staticDemoMode&&<Link className={location.pathname==='/use'?'active':''} to="/use"><span>00</span>Use Archer</Link>}{homeSections.map(section=>isHome?<a href={`#${section.id}`} className={activeSection===section.id?'active':''} onClick={()=>setActiveSection(section.id)} key={section.id}><span>{section.number}</span>{section.label}</a>:<Link to={`/#${section.id}`} key={section.id}><span>{section.number}</span>{section.label}</Link>)}</nav><div className="header-account">{user?<div className="account-actions"><Link className="account-link" to={user.role==='USER'?'/admin/profile':'/admin'}>{user.display_name.split(' ')[0]}</Link><button className="logout-icon-button" type="button" onClick={handleLogout} aria-label="Log out" title="Log out"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M8 3H4.75A1.75 1.75 0 0 0 3 4.75v10.5C3 16.22 3.78 17 4.75 17H8"/><path d="M10 6.25 13.75 10 10 13.75M6.5 10h7.25"/></svg></button></div>:!staticDemoMode&&<Link className="nav-capsule" to="/login">Log in <span>→</span></Link>}</div></header>{error&&<p className="api-status error" role="alert">{error}</p>}<main><BackgroundLeaves/>{children}</main><footer><span>{content.projectName} / Software Engineering Lab</span><span>Versioned project archive</span></footer></>
}
function Info({title,children}:{title:string;children:React.ReactNode}){return <article className="fact"><span>{title}</span><p>{children}</p></article>}
function BackgroundLeaves(){return <div className="decorative-leaves" aria-hidden="true">{Array.from({length:12},(_,index)=><svg className={`background-leaf leaf-${index+1}`} viewBox="0 0 24 24" key={index}><path d="M12 1.5 14.2 8l5.8-2.6-2.8 6 5.3 2.4-5.9 1.2 1.7 6.4-5.3-3.6-4.6 4.7.4-6.7-6.5.5 4.4-5-4.2-4.9L9.8 8 12 1.5Z"/></svg>)}</div>}
function Home(){ const copy=useContent(),{setError}=useApiStatus(); const [items,setItems]=useState<Presentation[]>([]); useEffect(()=>{request('/presentations').then(setItems).catch(reason=>{if(usingConfiguredApi)setError(`Live archive data is unavailable: ${(reason as Error).message}`)})},[setError]); return <><section className="hero"><div className="hero-copy"><p className="eyebrow">SOFTWARE ENGINEERING LAB · 2026</p><h1>{copy.projectName}<i>.</i></h1><div className="hero-summary"><span>01 / PUBLIC RECORD</span><div aria-label="What Archer brings together"><strong>Plan.</strong><strong>People.</strong><strong>Progress.</strong></div><p>{copy.tagline}</p></div><div className="hero-actions"><a className="button" href="#archive">Browse archive <span>↓</span></a><Link className="text-link" to="/planning-v1">Planning V1</Link></div></div><aside className="hero-index" aria-label="Archer principles"><span>ARCHER / EDITION 01</span><strong>Living archive.</strong><strong>Public by design.</strong><strong>Progress, preserved.</strong></aside></section><section className="manifesto"><span>01</span><h2>Built in public.<br/>Tracked <em>properly.</em></h2><p>Every deliverable gets a permanent home, its own version, and a complete history.</p></section><section className="home-facts" aria-label="Why Archer exists"><article className="home-problem"><p className="eyebrow">THE PROBLEM</p><h2>Routes quietly<br/>lose their <em>checks.</em></h2><p>{projectBrief.problem}</p></article><div className="home-fact-stack"><article className="home-objectives"><p className="eyebrow">OUR OBJECTIVES</p><ol>{projectBrief.objectives.map((objective,index)=><li key={objective}><span>{String(index+1).padStart(2,'0')}</span><p>{objective}</p></li>)}</ol></article><div className="home-fact-pair"><article><p className="eyebrow">USERS</p><p>{projectBrief.intendedUsers}</p></article><article className="home-features"><p className="eyebrow">CORE FEATURES</p><ul>{projectBrief.coreFeatures.map(feature=><li key={feature}>{feature}</li>)}</ul></article></div></div></section><HomeProject/><HomeTeam/><HomeArchive items={items}/></> }
function HomeProject(){const system=[['Brief','Problem, scope, and objectives.'],['People','Team, roles, and contributions.'],['Progress','Plans, iterations, and current status.'],['Archive','Versioned work and past releases.']];return <section className="home-section home-project" id="project" data-home-section="project"><div className="home-editorial-grid"><div className="home-editorial-copy"><p className="eyebrow">01 / PROJECT</p><h2>All the context.<br/><em>One clear place.</em></h2><p className="lede">A living view of the project — its purpose, people, progress, and complete history.</p></div><div className="home-overview-canvas"><div className="overview-canvas-heading"><div><p className="eyebrow">CURRENT PROJECT</p><h3>Archer / Overview</h3><p>A continuously evolving project record.</p></div><Link className="button secondary" to="/project">Explore the project <span>↗</span></Link></div><ol className="overview-cards">{system.map(([title,description],index)=><li key={title}><span>0{index+1}</span><h4>{title}</h4><p>{description}</p></li>)}</ol></div></div></section>}
const featuredTeamOrder=['Divyansh Tripathi','Lavish Gambhir','Mehardeep Singh','Vidit Gupta']
const orderedFeaturedMembers=(members:Member[])=>[...members].sort((a,b)=>{const aIndex=featuredTeamOrder.indexOf(a.name),bIndex=featuredTeamOrder.indexOf(b.name);return (aIndex<0?featuredTeamOrder.length:aIndex)-(bIndex<0?featuredTeamOrder.length:bIndex)||a.name.localeCompare(b.name)})
const memberInitials=(name:string)=>name.split(/\s+/).map(part=>part[0]).join('').slice(0,2).toUpperCase()
function HomeTeam(){const [members,setMembers]=useState<Member[]>(usingConfiguredApi?[]:fallbackMembers),[selectedSlug,setSelectedSlug]=useState(''),{setError}=useApiStatus();useEffect(()=>{request('/team').then(setMembers).catch(reason=>{if(usingConfiguredApi)setError(`Live team data is unavailable: ${(reason as Error).message}`);else setMembers(fallbackMembers)})},[setError]);const ordered=orderedFeaturedMembers(members);useEffect(()=>{if(ordered.length&&!ordered.some(member=>member.slug===selectedSlug))setSelectedSlug(ordered[0].slug)},[ordered,selectedSlug]);const member=ordered.find(candidate=>candidate.slug===selectedSlug)||ordered[0];if(!member)return null;const highlights=[...member.skills,...member.archer_focus].slice(0,4);const contribution=member.archer_focus.length?member.archer_focus.slice(0,2).join(' · '):`${member.role} on the Archer project.`;return <section className="home-section home-team" id="team" data-home-section="team"><div className="home-editorial-grid"><div className="home-editorial-copy"><p className="eyebrow">02 / TEAM</p><h2>Made by people.<br/><em>Meet the team.</em></h2><p className="lede">Explore the people, their roles, contributions, and what they bring to Archer.</p><Link className="text-link team-directory-link" to="/team">Open team directory</Link></div><section className="team-canvas" aria-label="Featured Archer team member"><div className="team-canvas-copy"><p className="eyebrow">{String(ordered.findIndex(candidate=>candidate.slug===member.slug)+1).padStart(2,'0')} / MEMBER PROFILE</p><h3>{member.name}</h3><p className="team-role">{member.role}</p><p className="team-contribution">{contribution}</p>{highlights.length>0&&<div className="team-highlights" aria-label={`${member.name}'s areas of focus`}>{highlights.map(highlight=><span key={highlight}>{highlight}</span>)}</div>}<Link className="button secondary" to={`/team/${member.slug}`}>View profile <span>↗</span></Link></div><div className="team-portrait" aria-label={`${member.name} portrait`}>{member.avatar_url?<img src={member.avatar_url} alt={`${member.name} portrait`}/>:<span>{memberInitials(member.name)}</span>}</div><div className="team-selector" aria-label="Select a team member">{ordered.map((candidate,index)=><button type="button" className={candidate.slug===member.slug?'active':''} onClick={()=>setSelectedSlug(candidate.slug)} aria-pressed={candidate.slug===member.slug} key={candidate.slug}><span>{String(index+1).padStart(2,'0')}</span><b>{candidate.name}</b><i aria-hidden="true">↗</i></button>)}</div></section></div></section>}
function HomeArchive({items}:{items:Presentation[]}){const latest=items[0];return <section className="home-section home-archive" id="archive" data-home-section="archive"><div className="home-section-heading"><div><p className="eyebrow">03 / ARCHIVE</p><h2>Work that stays.<br/><em>Version by version.</em></h2></div><p className="lede">The most recent milestone is featured here. The archive is where every published version can be searched and opened.</p></div><div className="home-archive-overview"><div className="home-archive-list">{latest?<PresentationCard p={latest}/>:<div className="home-archive-empty"><span>00</span><p>The first published collection will appear here when it is ready.</p></div>}</div><aside className="home-archive-aside"><span>{String(items.length).padStart(2,'0')} PUBLISHED COLLECTION{items.length===1?'':'S'}</span><h3>Find the right<br/><em>version.</em></h3><p>Browse the full history by title, author, or version — then open the file you need.</p><Link className="button secondary" to="/presentations">Search the archive <span>→</span></Link></aside></div></section>}
function Team(){const copy=useContent();const [members,setMembers]=useState<Member[]>(usingConfiguredApi?[]:fallbackMembers),{setError}=useApiStatus();useEffect(()=>{request('/team').then(setMembers).catch(reason=>{if(usingConfiguredApi)setError(`Live team data is unavailable: ${(reason as Error).message}`);else setMembers(fallbackMembers)})},[setError]);return <section className="page team-page"><p className="eyebrow">TEAM DIRECTORY / {String(members.length).padStart(2,'0')} PEOPLE</p><h1>The people.<br/>Beh<span className="accent-i" aria-label="i">ı</span>nd <em>{copy.projectName}.</em></h1><p className="team-intro">This is the full team directory. Open a profile to see that person’s public skills, strengths, and contact information.</p><div className="team-list">{members.map((member,i)=><Link to={`/team/${member.slug}`} key={member.slug}><span>0{i+1}</span><h3>{member.name}</h3><p>{member.role}</p><b>Open profile →</b></Link>)}</div></section>}
function MemberProfile(){
  const {slug}=useParams()
  const fallbackMember=usingConfiguredApi?null:(fallbackMembers.find(candidate=>candidate.slug===slug) || null)
  const [member,setMember]=useState<Member|null>(fallbackMember)
  const [error,setError]=useState('')
  const [imageUnavailable,setImageUnavailable]=useState(false)
  useEffect(()=>{request(`/team/${slug}`).then(setMember).catch(reason=>{if(!fallbackMember)setError((reason as Error).message)})},[slug,fallbackMember])
  useEffect(()=>setImageUnavailable(false),[member?.avatar_url])
  if(error)return <section className="page"><h1>Member not found.</h1></section>
  if(!member)return <p>Loading profile…</p>
  const [firstName,...lastName]=member.name.split(' ')
  const categories=groupedSkills(member)
  const categoryCards=Object.entries(categories).filter(([,skills])=>skills.length)
  return <section className="member-showcase"><section className="member-profile-intro"><div className="member-public-photo">{member.avatar_url&&!imageUnavailable?<img src={member.avatar_url} alt={`${member.name}'s portrait`} onError={()=>setImageUnavailable(true)}/>:<div className="portrait-unavailable"><span>PORTRAIT / ARCHER</span><b>Image<br/>unavailable.</b><small>Image unavailable.</small></div>}<Link className="back-pill" to="/team">← Team</Link></div><div className="member-intro-side"><section className="member-public-identity"><p className="eyebrow">01 / PUBLIC PROFILE</p><h1><span>{firstName}</span>{lastName.length>0&&<em>{lastName.join(' ')}</em>}</h1><p className="member-public-role">{member.role}</p>{member.email&&<a className="member-public-contact" href={`mailto:${member.email}`}>Contact {firstName} <span>✉</span></a>}</section><section className="member-learning-panel"><p className="eyebrow">02 / LEARNING THROUGH ARCHER</p><h2>Learning through<br/><em>Archer.</em></h2><p>These are the areas {firstName} is exploring and developing through their work on Archer.</p>{member.archer_focus?.length?<div className="member-learning-tags">{member.archer_focus.map(focus=><span key={focus}>{focus}</span>)}</div>:<p className="member-learning-empty">No Archer contribution areas have been selected yet.</p>}</section></div></section><section className="member-skills-exhibition"><div className="member-skills-heading"><div><p className="eyebrow">SELECTED SKILL SET / {String(categoryCards.length).padStart(2,'0')} FIELDS</p><h2>An evolving <em>practice.</em></h2></div><p>Broader disciplines and skills selected by {firstName} across their public technical practice.</p></div>{categoryCards.length?<div className="category-track">{categoryCards.map(([category,skills],index)=><article className="category-skill-card" key={category}><span>{String(index+1).padStart(2,'0')} / {category}</span><div>{skills.map(skill=><b className={skill.length>18?'skill-long':''} key={skill}>{skill}</b>)}</div></article>)}</div>:<p className="category-empty">This member has not selected public skills yet.</p>}</section></section>
}
function ArcherFocus(){return <section className="page archer-focus-page"><p className="eyebrow">ARCHER / CURRENT FOCUS</p><h1>Work in<br/><em>formation.</em></h1><p className="lede">This space is being prepared for Archer’s project-specific research, technical direction, and the work currently being explored by the team.</p><Link className="button" to="/project">Explore the project <span>→</span></Link></section>}
function Project(){const copy=useContent();const system=['Browser','React interface','FastAPI service','PostgreSQL + object storage'];return <section className="page project-page"><div className="project-heading"><div><p className="eyebrow">PROJECT / {copy.projectName}</p><h1>A considered<br/><em>foundation.</em></h1></div><p className="lede">{copy.description}</p></div><div className="project-detail"><Info title="Architecture">Browser → React frontend → FastAPI API → PostgreSQL + S3-compatible object storage.</Info><Info title="Scope">The content and final product details are shaped by the team through Admin.</Info></div><section className="system-map"><div><p className="eyebrow">SYSTEM MAP / 01</p><h2>One continuous<br/><em>flow.</em></h2></div><ol>{system.map((item,index)=><li key={item}><span>0{index+1}</span><b>{item}</b></li>)}</ol></section></section>}
type AnalysisWorkspaceState='idle'|'selected'|'analysing'|'complete'
const analysisSteps=[
  ['CHOOSE SOURCE','Upload a Rust repository or project folder.'],
  ['ARCHER ANALYSES','Extracts routes, evidence, and peer patterns.'],
  ['REVIEW REPORT','Compare findings and download the record.'],
] as const
function AnalysisWorkflow({state}:{state:AnalysisWorkspaceState}){
  const active=state==='complete'?2:state==='analysing'?1:0
  return <ol className="analysis-workflow" aria-label="Analysis workflow">{analysisSteps.map(([title,description],index)=>{const complete=(state==='analysing'&&index===0)||(state==='complete'&&index<2);const current=index===active;return <li className={`${complete?'complete':''} ${current?'current':''}`} key={title}><span>{complete?'✓':String(index+1).padStart(2,'0')}</span><div><b>{title}</b><p>{description}</p></div>{index<analysisSteps.length-1&&<i aria-hidden="true"/>}</li>})}</ol>
}
const MAX_ARCHER_FILES=5000
function ArcherUse(){
  const {user}=useAuth()
  const [files,setFiles]=useState<File[]>([])
  const [report,setReport]=useState<ArcherReport|null>(null)
  const [message,setMessage]=useState('')
  const [busy,setBusy]=useState(false)
  const [detailsOpen,setDetailsOpen]=useState(false)
  const [frameworkScan,setFrameworkScan]=useState<FrameworkScan|null>(null)
  const [frameworks,setFrameworks]=useState<string[]>([])
  const filePath=(file:File)=>(file as File & {webkitRelativePath?:string}).webkitRelativePath||file.name
  const isAnalysisFile=(file:File)=>{const path=filePath(file).replaceAll('\\','/');if(/(^|\/)(\.git|target|node_modules|vendor|\.venv|venv|dist|build|__pycache__)(\/|$)/.test(path))return false;const name=file.name.toLowerCase();return name.endsWith('.rs')||name==='cargo.toml'||name==='cargo.lock'}
  const add=(incoming:FileList|null)=>{if(busy)return;const picked=Array.from(incoming||[]).filter(isAnalysisFile);if(picked.length>MAX_ARCHER_FILES){setFiles([]);setReport(null);setDetailsOpen(false);setMessage(`This folder has ${picked.length.toLocaleString()} analyzable files; the limit is ${MAX_ARCHER_FILES.toLocaleString()}. Choose a smaller folder or a single workspace member.`);return}setFiles(picked);setReport(null);setDetailsOpen(false);setMessage('');setFrameworkScan(null);const manifests=picked.filter(file=>file.name.toLowerCase()==='cargo.toml').slice(0,50);Promise.all(manifests.map(file=>file.text().catch(()=>''))).then(texts=>setFrameworkScan(detectFrameworks(texts)))}
  async function analyze(event:React.FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(busy)return
    if(!files.length){setMessage('Select a Rust repository folder first.');return}
    setReport(null);setDetailsOpen(false);setMessage('');setBusy(true)
    const form=new FormData();form.set('relative_paths',JSON.stringify(files.map(filePath)));if(frameworks.length)form.set('frameworks',frameworks.join(','));files.forEach(file=>form.append('files',file))
    try{const completedReport=await request('/archer/analyze',{method:'POST',body:form});setReport(completedReport);setDetailsOpen(true)}catch(error){const detail=(error as Error).message;setMessage(user?.role==='USER'&&/analyzer access is not available/i.test(detail)?'Repository analysis is not enabled for public Archer accounts yet. Your account remains private and ready.':detail)}finally{setBusy(false)}
  }
  function downloadReport(){if(report)printReportPdf(report as PdfReport,folderName)}
  function downloadJson(){if(report)downloadReportJson(report,folderName)}
  function analyzeAnother(){if(busy)return;setFiles([]);setReport(null);setDetailsOpen(false);setMessage('');window.scrollTo({top:0,behavior:'smooth'})}
  function viewReport(){setDetailsOpen(true);requestAnimationFrame(()=>document.getElementById('analysis-report')?.scrollIntoView({behavior:'smooth',block:'start'}))}
  function analyseAnotherRepository(){if(busy)return;setFiles([]);setReport(null);setDetailsOpen(false);setMessage('');requestAnimationFrame(()=>document.querySelector<HTMLElement>('.analysis-source-panel')?.scrollIntoView({behavior:'smooth',block:'start'}))}
  if(staticDemoMode)return <Navigate to="/"/>
  if(!user)return <section className="page archer-use-page"><p className="eyebrow">ARCHER / ANALYSIS WORKSPACE</p><h1>Bring a repo.<br/><em>Find the drift.</em></h1><p className="lede">Sign in to upload a Rust repository and run the deterministic Actix-Web analysis.</p><Link className="button" to="/login">Sign in to use Archer <span>→</span></Link></section>
  const state:AnalysisWorkspaceState=report?'complete':busy?'analysing':files.length?'selected':'idle'
  const folderName=files[0]?(filePath(files[0]).split('/')[0]||'Selected source files'):'No repository selected'
  const rustFiles=files.filter(file=>file.name.toLowerCase().endsWith('.rs')).length
  const cargoFile=files.some(file=>file.name==='Cargo.toml')
  const routes=report?.routes?.length??0
  const evidence=report?.routes?.reduce((total,route)=>total+route.authorization.length,0)??0
  const peers=report?.peer_groups?.length??0
  const drift=report?(report.finding_details?.length??report.findings?.length??0):0
  return <section className="archer-use-page analysis-workspace-page">
    <section className="analysis-intro"><div><p className="eyebrow">ARCHER / ANALYSIS WORKSPACE</p><h1>Read the<br/><em>repository.</em></h1></div><div className="analysis-intro-copy"><h2>A repository analysis engine<br/>for software evidence.</h2><p>Upload a source folder and Archer will extract routes, authorization evidence, peer patterns, and possible authorization drift for review.</p></div></section>
    <AnalysisWorkflow state={state}/>
    <div className={`analysis-workspace state-${state}`}>
      <form className="analysis-source-panel" onSubmit={analyze} aria-busy={busy}>
        {state==='complete'?<><div className="analysis-complete-heading"><p className="eyebrow">02 / ANALYSIS COMPLETE</p><button type="button" className="download-report-button" aria-label="Analyse another repository" title="Analyse another repository" onClick={analyzeAnother}>↺</button></div><h2>Analysis<br/><em>complete.</em></h2><RepositoryIdentity folderName={folderName} files={files.length} rustFiles={rustFiles} cargoFile={cargoFile}/>{report&&<FrameworksAnalysed analysed={report.frameworks_analyzed} mode={report.frameworks_mode}/>}<div className="analysis-complete-actions"><button type="button" className="button" onClick={viewReport}>View report <span>↓</span></button><button type="button" className="download-report-button" aria-label="Download analysis report" title="Download analysis report" onClick={downloadReport}>↓</button></div></>:state==='analysing'?<><p className="eyebrow">02 / ARCHER ANALYSES</p><h2>Analysing<span className="analysis-loading-dot">…</span></h2><RepositoryIdentity folderName={folderName} files={files.length} rustFiles={rustFiles} cargoFile={cargoFile}/><div className="analysis-indeterminate" aria-label="Analysis running"><i/><i/><i/></div><p className="analysis-status-copy">Archer is processing this repository. Progress is not estimated until the report is ready.</p></>:<><div className="analysis-panel-heading"><div><p className="eyebrow">01 / SOURCE REPOSITORY</p><h2>{state==='selected'?<>Source<br/><em>selected.</em></>:<>Choose the<br/><em>folder.</em></>}</h2></div>{state==='selected'&&<label className="replace-source">Replace<input type="file" multiple ref={node=>node?.setAttribute('webkitdirectory','')} onChange={event=>add(event.target.files)}/></label>}</div>{state==='selected'?<><RepositoryIdentity folderName={folderName} files={files.length} rustFiles={rustFiles} cargoFile={cargoFile}/><FrameworkOverride value={frameworks} scan={frameworkScan} onChange={setFrameworks}/><p className="analysis-ready-line">Ready to analyse this snapshot. Generated folders and unsupported files are excluded.</p></>:<label className="analysis-dropzone" onDragOver={event=>event.preventDefault()} onDrop={event=>{event.preventDefault();add(event.dataTransfer.files)}}><input type="file" multiple ref={node=>node?.setAttribute('webkitdirectory','')} onChange={event=>add(event.target.files)}/><span aria-hidden="true">↥</span><strong>Drop or choose a Rust repository</strong><small>Rust source and Cargo manifests · 5,000 files maximum</small></label>}<button className="analysis-run-button" disabled={!files.length}>Run Archer <span>↗</span></button></>}
        {message&&<p className="error" role="alert">{message}</p>}
      </form>
      <section className="analysis-report-surface" aria-live={busy?'polite':undefined}>
        {state==='complete'?<><p className="eyebrow">03 / YOUR REPORT</p><h2>Your report<br/><em>is ready.</em></h2><button className="explain-coming-soon" type="button" disabled>Explain findings <span>Coming soon</span></button><div className="report-metrics"><ReportMetric label="Routes" value={routes}/><ReportMetric label="Evidence" value={evidence}/><ReportMetric label="Peers" value={peers}/><ReportMetric label="Drift candidates" value={drift}/></div></>:state==='analysing'?<><p className="eyebrow">02 / ANALYSIS IN PROGRESS</p><h2>Analysis<br/><em>in progress…</em></h2><div className="report-activity-bars" aria-hidden="true"><i/><i/><i/><i/><i/></div><p>Archer is processing your repository.</p><div className="analysis-process-labels"><span>Scanning code</span><span>Analysing routes</span><span>Checking evidence</span><span>Comparing patterns</span></div></>:<><p className="eyebrow">02 / YOUR REPORT</p><h2>Your report<br/><em>will land here.</em></h2><p>Review the evidence, compare peer routes, and download the report for your project record.</p><ReportPaperStack/></>}
      </section>
    </div>
    {state==='complete'&&report&&report.routes?.length===0&&<ZeroRoutesNotice scan={frameworkScan} filesScanned={report.files_scanned} parseErrors={report.parse_errors?.length||0}/>}
    {detailsOpen&&report&&<AnalysisResultsWorkspace report={report} downloadPdf={downloadReport} downloadJson={downloadJson}/>}
  </section>
}
function RepositoryIdentity({folderName,files,rustFiles,cargoFile}:{folderName:string;files:number;rustFiles:number;cargoFile:boolean}){
  const titleParts=folderName.split(/[-_.\s]+/).filter(Boolean)
  return <section className="repository-identity" aria-label={`Selected repository: ${folderName}`}><p>SELECTED REPOSITORY</p><div className="repository-identity-title" title={folderName}>{(titleParts.length?titleParts:[folderName]).map((part,index)=><span key={`${part}-${index}`} className={`repository-identity-word word-${index%3}`}>{part}</span>)}</div><div className="repository-identity-meta"><span>{files} ANALYSABLE FILE{files===1?'':'S'}</span><span>{rustFiles} RUST FILE{rustFiles===1?'':'S'}</span><span>{cargoFile?'CARGO MANIFEST PRESENT':'NO CARGO MANIFEST'}</span></div></section>
}
function ReportMetric({label,value}:{label:string;value:number}){return <article><span>{label}</span><b>{value}</b></article>}
function ReportPaperStack(){return <div className="report-paper-stack" aria-hidden="true"><i/><i/><i/><div><span>Routes</span><span>Authorization</span><span>Peer matches</span><span>Drift candidates</span></div></div>}
function LegacyArcherUse(){
    const ArcherResultsContent = ({report,downloadReport}:{report:ArcherReport;downloadReport:()=>void})=><section className="archer-report-panel"><ArcherResultsBody report={report} downloadReport={downloadReport}/>{!report.peer_groups?.length&&!report.invariants?.length&&!report.finding_details?.length&&<ArcherReasoningEmpty report={report}/>}<ArcherReasoning report={report}/><ArgGraph graph={report.graph}/></section>
  const {user}=useAuth();
  const [files,setFiles]=useState<File[]>([]),[report,setReport]=useState<ArcherReport|null>(null),[message,setMessage]=useState(''),[busy,setBusy]=useState(false)
  const filePath=(file:File)=>(file as File & {webkitRelativePath?:string}).webkitRelativePath||file.name
  const isAnalysisFile=(file:File)=>{const path=filePath(file).replaceAll('\\','/');if(/(^|\/)(target|node_modules|\.venv|venv|dist|build|__pycache__)(\/|$)/.test(path))return false;return ['.rs','.toml','.lock','.md','.txt','.json','.yaml','.yml'].some(extension=>file.name.toLowerCase().endsWith(extension))}
  const add=(incoming:FileList|null)=>{if(busy)return;setFiles(Array.from(incoming||[]).filter(isAnalysisFile));setReport(null);setMessage('')}
  async function analyze(event:React.FormEvent<HTMLFormElement>){
      event.preventDefault();if(busy)return;if(!files.length){setMessage('Select a Rust repository folder first.');return}setReport(null);setMessage('');setBusy(true)
    const form=new FormData();form.set('relative_paths',JSON.stringify(files.map(filePath)));files.forEach(file=>form.append('files',file))
    try{setReport(await request('/archer/analyze',{method:'POST',body:form}))}catch(error){setMessage((error as Error).message)}finally{setBusy(false)}
  }
  function downloadReport(){if(!report)return;const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));const link=document.createElement('a');link.href=url;link.download='archer-analysis-report.json';link.click();URL.revokeObjectURL(url)}
  if(staticDemoMode)return <Navigate to="/"/>
  if(!user)return <section className="page archer-use-page"><p className="eyebrow">ARCHER / ANALYSIS WORKSPACE</p><h1>Bring a repo.<br/><em>Find the drift.</em></h1><p className="lede">Sign in with a team account to upload a Rust repository and run the deterministic Actix-Web analysis.</p><Link className="button" to="/login">Sign in to use Archer <span>→</span></Link></section>
  return <section className="archer-use-page"><div className="archer-use-heading"><div><p className="eyebrow">ARCHER / ANALYSIS WORKSPACE</p><h1>Read the<br/><em>repository.</em></h1></div><p className="lede">Upload a source folder and Archer will extract routes, authorization evidence, peer patterns, and possible authorization drift for review.</p></div><div className="archer-use-grid"><form className="archer-upload-panel" onSubmit={analyze}><div className="form-section-heading"><span>01</span><div><p className="eyebrow">SOURCE REPOSITORY</p><h2>Choose the <em>folder.</em></h2></div></div><label className="drop"><input type="file" multiple disabled={busy} ref={node=>node?.setAttribute('webkitdirectory','')} onChange={event=>add(event.target.files)}/><span className="upload-icon">↥</span><strong>{files.length?`${files.length} source files ready`:'Drop or choose a Rust repository'}</strong><small>Rust source and Cargo manifests · 5,000 files maximum</small></label>{files.length>0&&<div className="selected-files">{files.slice(0,6).map(file=><div className="selected-file" key={filePath(file)}><span className="file-glyph">▰</span><span>{filePath(file)}</span><small>{Math.max(1,Math.round(file.size/1024))} KB</small></div>)}{files.length>6&&<p>+ {files.length-6} more files selected</p>}</div>}<div className="publish-action"><span className="muted">Analysis runs on the uploaded snapshot.</span><button disabled={busy}>{busy?'Analyzing…':'Run Archer'} <span>↗</span></button></div>{message&&<p className="error" role="alert">{message}</p>}</form>{report?<ArcherResultsContent report={report} downloadReport={downloadReport}/>:busy?<section className="archer-empty" role="status"><span>02</span><h2>Analysis<br/><em>in progress.</em></h2><p>Archer is analyzing the selected repository snapshot.</p></section>:<section className="archer-empty"><span>02</span><h2>Your report<br/><em>will land here.</em></h2><p>Archer keeps the decision with the developer. Review the evidence, compare peer routes, and download the report for your project record.</p></section>}</div></section>
}
  function ArcherResultsBody({report,downloadReport,repoName='repository'}:{report:ArcherReport;downloadReport:()=>void;repoName?:string}){const routes=report.routes||[],groups=report.peer_groups||[],invariants=report.invariants||[],findings=report.findings||[],details=report.finding_details||[],parseErrors=report.parse_errors||[];return <section className="archer-results"><div className="archer-results-heading"><div><p className="eyebrow">02 / REPORT SUMMARY</p><h2>Evidence, not<br/><em>verdicts.</em></h2></div><div className="report-downloads"><button className="button secondary" onClick={downloadReport}>Download report (PDF) <span>↓</span></button><button className="text-link" type="button" onClick={()=>downloadReportJson(report,repoName)}>Raw data (JSON)</button></div></div><div className="archer-stats"><Info title="Files scanned">{report.files_scanned??'—'}</Info><Info title="Routes extracted">{report.routes?routes.length:'—'}</Info><Info title="Peer groups">{report.peer_groups?groups.length:'—'}</Info><Info title="Invariants">{report.invariants?invariants.length:'—'}</Info><Info title="Potential drift">{report.findings?findings.length:report.finding_details?details.length:'—'}</Info><Info title="Parse errors">{report.parse_errors?parseErrors.length:'—'}</Info></div><div className="archer-findings-section"><div className="archer-results-heading"><div><p className="eyebrow">03 / POTENTIAL DRIFT</p><h2>What differs<br/><em>and why.</em></h2></div><span className="muted">{details.length||findings.length} finding{(details.length||findings.length)===1?'':'s'}</span></div>{details.length?<div className="archer-findings">{details.map((finding,index)=>{const group=groups.find(item=>item.id===finding.peer_group_id);const peers=finding.authorized_peer_routes||[];const evidence=finding.suspicious_route_evidence||[];const invariant=finding.invariant;return <article className="finding-card" key={`${finding.peer_group_id}-${finding.suspicious_route.file}-${finding.suspicious_route.line}-${index}`}><div className="finding-route"><span>POTENTIAL DRIFT · {String(index+1).padStart(2,'0')}</span><strong>{finding.suspicious_route.method} {finding.suspicious_route.path}</strong><small>{finding.suspicious_route.handler||'Handler unavailable'} · {finding.suspicious_route.file}:{finding.suspicious_route.line}</small></div><div className="finding-explanation"><span>WHY IT WAS FLAGGED</span><p>This route has no recognized authorization evidence, while {invariant.routes_with_authorization} of {invariant.total_routes} routes in its peer group do.</p></div><div className="finding-invariant"><span>EXPECTED AUTHORIZATION PATTERN · {invariant.strength} INVARIANT</span><p>{invariant.description}</p>{invariant.evidence_patterns?.length>0?<div className="invariant-patterns">{invariant.evidence_patterns.map(pattern=><code key={pattern}>{pattern}</code>)}</div>:<small>No evidence patterns were supplied.</small>}<small>{invariant.routes_with_authorization} authorized · {invariant.routes_without_authorization} without · {invariant.total_routes} total</small></div><div className="finding-observed"><span>OBSERVED ON SUSPICIOUS ROUTE</span><p className="no-auth-evidence">No recognized authorization evidence was found.</p>{evidence.length>0&&<><p className="muted">Other recognized route signals:</p><ArcherEvidenceList evidence={evidence}/></>}</div><div className="finding-group"><span>PEER GROUP</span><strong>{finding.peer_group_id}</strong><small>{group?.description||'Structural route pattern unavailable.'}</small></div><details className="finding-support"><summary>Supporting authorized routes · {peers.length}</summary><div className="supporting-routes">{peers.length?peers.map((route,peerIndex)=><ArcherRouteReferenceView key={`${route.file}-${route.line}-${peerIndex}`} route={route}/>):<p className="muted">No supporting route details were supplied.</p>}</div></details></article>})}</div>:findings.length?<div className="archer-findings">{findings.map((finding,index)=><article key={`${index}-${finding}`}><span>POTENTIAL DRIFT · {String(index+1).padStart(2,'0')}</span><p>{finding}</p></article>)}</div>:<p className="notice">No potential drift findings were reported for this repository snapshot.</p>}</div><details className="archer-routes report-dropdown"><summary className="report-dropdown-summary"><div className="archer-results-heading"><div><p className="eyebrow">04 / ROUTE INVENTORY</p><h2>What Archer<br/><em>recognised.</em></h2></div><span className="muted">{report.routes?routes.length:'—'} route candidates</span></div><span className="dropdown-chevron" aria-hidden="true">▾</span></summary>{routes.length?<RouteInventory routes={routes} assessments={report.security_assessments}/>:report.routes?.length===0?<p className="muted">No Actix-Web route candidates were found.</p>:<p className="muted">Route inventory was not supplied.</p>}</details>{parseErrors.length>0&&<details className="archer-errors"><summary>{parseErrors.length} files could not be parsed</summary>{parseErrors.map(error=><p key={error}>{error}</p>)}</details>}</section>}
function Planning(){let topics=['Project scope and objectives','Proposed functions','Intended users','System features','External interfaces','Frontend architecture','Backend architecture','Storage architecture','Deployment architecture','Performance goals','Security measures','Reliability requirements','Usability requirements','Maintainability requirements','Technical risks','Expected challenges'];return <section className="page planning-page"><div className="planning-heading"><div><p className="eyebrow">PLANNING PRESENTATION / V1</p><h1>Making the<br/><em>case for Archer.</em></h1></div><p className="notice">This public outline can be refined by an administrator in Site content.</p></div><div className="outline">{topics.map((x,i)=><Info key={x} title={String(i+1).padStart(2,'0')}>{x}</Info>)}</div><div className="timeline-heading"><p className="eyebrow">DELIVERY / 02</p><h2>From plan to<br/><em>presentation.</em></h2></div><div className="timeline">{['Requirements & planning','System design','Implementation','Testing & presentation'].map((x,i)=><div key={x}><b>Phase 0{i+1}</b><span>{x}</span><small>Dates, dependencies, owner, and status to be finalized.</small></div>)}</div></section>}
function PresentationCard({p,onDelete}:{p:Presentation;onDelete?:()=>Promise<void>}){const [confirming,setConfirming]=useState(false),[busy,setBusy]=useState(false);async function remove(){if(!confirming){setConfirming(true);return}setBusy(true);try{await onDelete?.()}catch{}finally{setBusy(false)}}return <article className="archive-card"><div className="archive-card-meta"><span>{formatDate(p.presentation_date)}</span><span>ARCHIVE / {String(p.id).padStart(2,'0')}</span></div><h3>{p.title}</h3><div className="archive-card-actions"><Link to={'/presentations/'+p.slug}>Open <span>↗</span></Link>{onDelete&&<button className={confirming?'confirm-delete':''} onClick={remove} onBlur={()=>setConfirming(false)} disabled={busy}>{busy?'Deleting…':confirming?'Confirm delete':'Delete'}</button>}</div></article>}
function StaticPresentationCard(){return <article className="archive-card"><div className="archive-card-meta"><span>Presentation</span><span>ARCHER / TODAY</span></div><h3>Archer<br/>presentation.</h3><div className="archive-card-actions"><a href={staticPresentationPdf} target="_blank" rel="noreferrer">Open PDF <span>↗</span></a></div></article>}
function Presentations(){const {user}=useAuth();const [items,setItems]=useState<Presentation[]>([]),[message,setMessage]=useState(''),[query,setQuery]=useState('');useEffect(()=>{request('/presentations').then(setItems).catch(e=>{if(!staticDemoMode)setMessage((e as Error).message)})},[]);const visibleItems=items.filter(item=>`${item.title} ${item.version} ${item.authors} ${formatDate(item.presentation_date)}`.toLowerCase().includes(query.trim().toLowerCase()));const displayedCount=items.length+(staticDemoMode?1:0);async function remove(item:Presentation){try{await request('/presentations/'+item.id,{method:'DELETE'});setItems(current=>current.filter(candidate=>candidate.id!==item.id));setMessage(`${item.title} was deleted from the archive.`)}catch(e){setMessage((e as Error).message);throw e}}return <section className="page archive"><div className="archive-heading"><div><p className="eyebrow">ARCHIVE / COMPLETE HISTORY</p><h1>Published<br/><em>work.</em></h1></div><p>Every release lives here. Search the published history, open a collection, or manage it when signed in.</p></div>{displayedCount>0&&<div className="archive-tools"><div><span>{String(displayedCount).padStart(2,'0')} PUBLISHED COLLECTION{displayedCount===1?'':'S'}</span><p>Search title, author, version, or date.</p></div>{!staticDemoMode&&<label className="archive-search"><span>Find a version</span><input value={query} onChange={event=>setQuery(event.target.value)} placeholder="Search the archive" type="search"/></label>}</div>}{message&&<p className={message.includes('deleted')?'notice':'error'}>{message}</p>}{staticDemoMode?<div className="archive-grid"><StaticPresentationCard/></div>:items.length?(visibleItems.length?<div className="archive-grid">{visibleItems.map(p=><PresentationCard key={p.id} p={p} onDelete={user?.role==='ADMIN'?()=>remove(p):undefined}/>)}</div>:<p className="muted archive-empty">No published collections match “{query}”.</p>):<p className="muted archive-empty">No published files yet.</p>}</section>}
function PdfPresentationMode({open=true,url,fileName,rootRef,onClose}:{open?:boolean;url:string;fileName:string;rootRef:React.RefObject<HTMLDivElement|null>;onClose:()=>void}){
  const stageRef=useRef<HTMLDivElement>(null),canvasRef=useRef<HTMLCanvasElement>(null)
  const [pdf,setPdf]=useState<PDFDocumentProxy|null>(null),[pageCount,setPageCount]=useState(0),[page,setPage]=useState(1),[error,setError]=useState(''),[size,setSize]=useState({width:0,height:0})
  const sessionRef=useRef(0)
  useEffect(()=>{
    if(!open)return
    const session=++sessionRef.current
    let disposed=false
    let loadingTask:{promise:Promise<PDFDocumentProxy>;destroy:()=>Promise<void>}|null=null
    setPdf(null);setPage(1);setPageCount(0);setError('')
    void (async()=>{
      try {
        const {getDocument}=await loadPdfjs()
        if(disposed||session!==sessionRef.current)return
        loadingTask=getDocument({url})
        const document=await loadingTask.promise
        if(disposed||session!==sessionRef.current)return
        setPdf(document);setPageCount(document.numPages)
      } catch(reason) {
        if(!disposed&&session===sessionRef.current)setError(`This PDF could not be prepared for presentation: ${reason instanceof Error?reason.message:'Unknown loading error'}`)
      }
    })()
    return ()=>{disposed=true;sessionRef.current++;void loadingTask?.destroy().catch(()=>undefined)}
  },[open,url])
  useEffect(()=>{
    if(!open||!stageRef.current)return
    const target=stageRef.current
    const observe=()=>setSize({width:target.clientWidth,height:target.clientHeight})
    observe()
    const observer=new ResizeObserver(observe)
    observer.observe(target)
    return()=>observer.disconnect()
  },[open])
  useEffect(()=>{
    if(!open||!pdf||!canvasRef.current||!size.width||!size.height)return
    let cancelled=false
    let renderTask:RenderTask|null=null
    void (async()=>{
      try {
        const pdfPage=await pdf.getPage(page)
        if(cancelled)return
        const baseViewport=pdfPage.getViewport({scale:1})
        const scale=Math.min(Math.max((size.width-48)/baseViewport.width,.1),Math.max((size.height-48)/baseViewport.height,.1))
        const pixelRatio=Math.min(window.devicePixelRatio||1,2)
        const viewport=pdfPage.getViewport({scale:scale*pixelRatio})
        const canvas=canvasRef.current
        const context=canvas?.getContext('2d',{alpha:false})
        if(!canvas||!context)throw new Error('Canvas rendering is unavailable in this browser.')
        canvas.width=Math.floor(viewport.width);canvas.height=Math.floor(viewport.height)
        canvas.style.width=`${Math.floor(viewport.width/pixelRatio)}px`;canvas.style.height=`${Math.floor(viewport.height/pixelRatio)}px`
        renderTask=pdfPage.render({canvas,canvasContext:context,viewport})
        await renderTask.promise
      } catch(reason) {
        if(!cancelled&&!(reason instanceof Error&&reason.name==='RenderingCancelledException'))setError(`This slide could not be rendered: ${reason instanceof Error?reason.message:'Unknown rendering error'}`)
      }
    })()
    return()=>{cancelled=true;renderTask?.cancel()}
  },[open,pdf,page,size])
  useEffect(()=>{
    if(!open)return
    const onKeyDown=(event:KeyboardEvent)=>{
      const next=['ArrowRight','ArrowDown',' ','Spacebar','PageDown'].includes(event.key)
      const previous=['ArrowLeft','ArrowUp','PageUp'].includes(event.key)
      const exit=event.key==='Escape'
      if(!next&&!previous&&!exit&&event.key!=='Home'&&event.key!=='End')return
      event.preventDefault()
      if(exit){onClose();return}
      if(!pageCount)return
      if(next)setPage(current=>Math.min(pageCount,current+1))
      else if(previous)setPage(current=>Math.max(1,current-1))
      else if(event.key==='Home')setPage(1)
      else if(event.key==='End')setPage(pageCount)
    }
    window.addEventListener('keydown',onKeyDown)
    rootRef.current?.focus()
    return()=>window.removeEventListener('keydown',onKeyDown)
  },[open,onClose,pageCount,rootRef])
  if(!open)return null
  return <section ref={rootRef} className="pdf-presentation" role="dialog" aria-modal="true" aria-label={`${fileName} presentation mode`} tabIndex={-1}><div className="pdf-slide-stage" ref={stageRef}>{error?<div className="pdf-presentation-message"><strong>Presentation unavailable.</strong><p>{error}</p><button onClick={onClose}>Return to preview</button></div>:!pdf?<div className="pdf-presentation-message" role="status"><span>Preparing presentation…</span></div>:<canvas ref={canvasRef} aria-label={`Slide ${page} of ${pageCount}`}/>}</div>{!error&&<p className="pdf-page-count" aria-live="polite">{String(page).padStart(2,'0')} / {String(pageCount).padStart(2,'0')}</p>}</section>
}
function PublicPresentation(){
  const {slug}=useParams()
  const [presentation,setPresentation]=useState<Presentation|null>(null),[selected,setSelected]=useState<Asset|null>(null),[error,setError]=useState(''),[presentationOpen,setPresentationOpen]=useState(false)
  const presentButtonRef=useRef<HTMLButtonElement>(null),presentationRef=useRef<HTMLDivElement>(null)
  useEffect(()=>{request('/presentations/'+slug).then((item:Presentation)=>{setPresentation(item);setSelected(item.assets?.[0]||null)}).catch(reason=>setError(reason.message))},[slug])
  useEffect(()=>{
    if(!presentationOpen)return
    const onFullscreenChange=()=>{
      if(document.fullscreenElement!==presentationRef.current){setPresentationOpen(false);window.setTimeout(()=>presentButtonRef.current?.focus(),0)}
    }
    document.addEventListener('fullscreenchange',onFullscreenChange)
    return()=>document.removeEventListener('fullscreenchange',onFullscreenChange)
  },[presentationOpen])
  useEffect(()=>setPresentationOpen(false),[selected?.id])
  if(error)return <section><h1>Not found</h1><p>{error}</p></section>
  if(!presentation||!selected)return <p>Loading presentation…</p>
  const activeAsset=selected
  const isPdf=activeAsset.content_type.includes('pdf')||/\.pdf$/i.test(activeAsset.file_name)
  const previewable=isPdf||activeAsset.content_type.startsWith('image/')||activeAsset.content_type.startsWith('text/')
  const extension=activeAsset.file_name.split('.').pop()?.toUpperCase()||'FILE'
  function closePresentation(){
    if(document.fullscreenElement===presentationRef.current)void document.exitFullscreen().catch(()=>undefined)
    setPresentationOpen(false)
    window.setTimeout(()=>presentButtonRef.current?.focus(),0)
  }
  function present(){
    if(!isPdf){window.open(activeAsset.file_url,'_blank','noopener,noreferrer');return}
    flushSync(()=>setPresentationOpen(true))
    const root=presentationRef.current
    if(root&&document.fullscreenElement!==root&&typeof root.requestFullscreen==='function')void root.requestFullscreen().catch(()=>undefined)
  }
  return <><section className="viewer"><aside className="viewer-sidebar"><Link className="text-link" to="/presentations">← Archive</Link><div className="viewer-title"><p className="eyebrow">{presentation.version} / PUBLISHED WORK</p><h2>{presentation.title}</h2><p>{presentation.change_summary}</p></div><dl className="viewer-meta"><div><dt>Date</dt><dd>{formatDate(presentation.presentation_date)}</dd></div><div><dt>Authors</dt><dd>{presentation.authors}</dd></div></dl><div className="file-tree"><p>{presentation.assets?.length||1} FILE{(presentation.assets?.length||1)===1?'':'S'} / COLLECTION</p>{presentation.assets?.map(asset=><button className={asset.id===activeAsset.id?'active':''} key={asset.id} onClick={()=>setSelected(asset)}><span><i className="file-glyph" aria-hidden="true"/>{asset.relative_path}</span><small>{asset.file_name.split('.').pop()?.toUpperCase()}</small></button>)}</div></aside><div className="document-stage"><div className="document-bar"><div><span>{previewable?'PREVIEW':'PRESENTATION FILE'} / {extension}</span><b>{activeAsset.relative_path}</b></div><div className="document-actions"><button ref={presentButtonRef} onClick={present}>Present <span>↗</span></button>{!previewable&&<a href={activeAsset.download_url||activeAsset.file_url} download={activeAsset.file_name}>Download if needed <span>↓</span></a>}</div></div>{previewable?(isPdf?<iframe title={activeAsset.file_name} src={activeAsset.file_url}/>:activeAsset.content_type.startsWith('image/')?<img src={activeAsset.file_url} alt={activeAsset.file_name}/>:<iframe title={activeAsset.file_name} src={activeAsset.file_url}/>):<div className="no-preview"><span className="preview-format">{extension}</span><p className="eyebrow">READY TO PRESENT</p><h3>Open in your presentation application.</h3><p>This format cannot be previewed inside the browser. Present launches the file directly; use Download only when you need another local copy.</p></div>}</div></section>{presentationOpen&&<PdfPresentationMode url={activeAsset.file_url} fileName={activeAsset.file_name} rootRef={presentationRef} onClose={closePresentation}/>}</>
}
function LegacyPdfPresentationMode({open,url,fileName,rootRef,onClose}:{open:boolean;url:string;fileName:string;rootRef:React.RefObject<HTMLDivElement|null>;onClose:()=>void}){
  const stageRef=useRef<HTMLDivElement>(null),canvasRef=useRef<HTMLCanvasElement>(null),renderTaskRef=useRef<RenderTask|null>(null)
  const [pdf,setPdf]=useState<PDFDocumentProxy|null>(null),[pageCount,setPageCount]=useState(0),[page,setPage]=useState(1),[error,setError]=useState(''),[size,setSize]=useState({width:0,height:0})
  useEffect(()=>{if(!open)return;let disposed=false;let loadingTask:ReturnType<typeof import('pdfjs-dist')['getDocument']>|null=null;setPdf(null);setPage(1);setPageCount(0);setError('');void loadPdfjs().then(({getDocument})=>{if(disposed)return;loadingTask=getDocument({url});return loadingTask.promise.then(document=>{if(disposed){void loadingTask?.destroy();return}setPdf(document);setPageCount(document.numPages)})}).catch(reason=>{if(!disposed)setError(`This PDF could not be prepared for presentation: ${reason instanceof Error?reason.message:'Unknown loading error'}`)});return()=>{disposed=true;void loadingTask?.destroy()}},[open,url])
  useEffect(()=>{if(!open||!stageRef.current)return;const target=stageRef.current;const observe=()=>setSize({width:target.clientWidth,height:target.clientHeight});observe();const observer=new ResizeObserver(observe);observer.observe(target);return()=>observer.disconnect()},[open])
  useEffect(()=>{if(!open||!pdf||!canvasRef.current||!size.width||!size.height)return;let cancelled=false;const canvas=canvasRef.current,documentProxy=pdf;async function render(){try{const pdfPage=await documentProxy.getPage(page);if(cancelled)return;const baseViewport=pdfPage.getViewport({scale:1});const scale=Math.min(Math.max((size.width-48)/baseViewport.width,.1),Math.max((size.height-48)/baseViewport.height,.1));const pixelRatio=Math.min(window.devicePixelRatio||1,2);const viewport=pdfPage.getViewport({scale:scale*pixelRatio});const context=canvas.getContext('2d',{alpha:false});if(!context)throw new Error('Canvas rendering is unavailable in this browser.');canvas.width=Math.floor(viewport.width);canvas.height=Math.floor(viewport.height);canvas.style.width=`${Math.floor(viewport.width/pixelRatio)}px`;canvas.style.height=`${Math.floor(viewport.height/pixelRatio)}px`;renderTaskRef.current=pdfPage.render({canvas,canvasContext:context,viewport});await renderTaskRef.current.promise}catch(reason){if(!cancelled&&!(reason instanceof Error&&reason.name==='RenderingCancelledException'))setError(`This slide could not be rendered: ${reason instanceof Error?reason.message:'Unknown rendering error'}`)}}void render();return()=>{cancelled=true;renderTaskRef.current?.cancel();renderTaskRef.current=null}},[open,pdf,page,size])
  useEffect(()=>{if(!open)return;const onKeyDown=(event:KeyboardEvent)=>{const next=['ArrowRight',' ','Spacebar','PageDown'].includes(event.key),previous=['ArrowLeft','PageUp'].includes(event.key);if(next||previous||['Escape','Home','End'].includes(event.key))event.preventDefault();if(event.key==='Escape'){onClose();return}if(!pageCount)return;if(next)setPage(current=>Math.min(pageCount,current+1));else if(previous)setPage(current=>Math.max(1,current-1));else if(event.key==='Home')setPage(1);else if(event.key==='End')setPage(pageCount)};window.addEventListener('keydown',onKeyDown);rootRef.current?.focus();return()=>window.removeEventListener('keydown',onKeyDown)},[open,onClose,pageCount,rootRef])
  if(!open)return null
  const previous=()=>setPage(current=>Math.max(1,current-1)),next=()=>setPage(current=>Math.min(pageCount,current+1))
  return <section ref={rootRef} className="pdf-presentation" role="dialog" aria-modal="true" aria-label={`${fileName} presentation mode`} tabIndex={-1}><div className="pdf-slide-stage" ref={stageRef}>{error?<div className="pdf-presentation-message"><strong>Presentation unavailable.</strong><p>{error}</p><button onClick={onClose}>Return to preview</button></div>:!pdf?<div className="pdf-presentation-message" role="status"><span>Preparing presentation…</span></div>:<canvas ref={canvasRef} aria-label={`Slide ${page} of ${pageCount}`}/>}</div>{!error&&<><p className="pdf-page-count" aria-live="polite">{String(page).padStart(2,'0')} / {String(pageCount).padStart(2,'0')}</p><div className="pdf-presentation-controls" aria-label="Presentation controls"><button onClick={previous} disabled={page<=1} aria-label="Previous slide">←</button><button onClick={next} disabled={page>=pageCount} aria-label="Next slide">→</button><button onClick={onClose} aria-label="Exit presentation">Exit</button></div></>}</section>
}
function LegacyPublicPresentation(){const {slug}=useParams();const [p,setP]=useState<Presentation|null>(null);const [selected,setSelected]=useState<Asset|null>(null);const [err,setErr]=useState(''),[presentationOpen,setPresentationOpen]=useState(false);const presentButtonRef=useRef<HTMLButtonElement>(null),presentationRef=useRef<HTMLDivElement>(null);useEffect(()=>{request('/presentations/'+slug).then((item:Presentation)=>{setP(item);setSelected(item.assets?.[0]||null)}).catch(e=>setErr(e.message))},[slug]);useEffect(()=>{if(!presentationOpen)return;const onFullscreenChange=()=>{if(document.fullscreenElement!==presentationRef.current){setPresentationOpen(false);window.setTimeout(()=>presentButtonRef.current?.focus(),0)}};document.addEventListener('fullscreenchange',onFullscreenChange);return()=>document.removeEventListener('fullscreenchange',onFullscreenChange)},[presentationOpen]);useEffect(()=>setPresentationOpen(false),[selected?.id]);if(err)return <section><h1>Not found</h1><p>{err}</p></section>;if(!p||!selected)return <p>Loading presentation…</p>;const activeAsset=selected;const isPdf=activeAsset.content_type.includes('pdf')||/\.pdf$/i.test(activeAsset.file_name);const previewable=isPdf||activeAsset.content_type.startsWith('image/')||activeAsset.content_type.startsWith('text/');const extension=activeAsset.file_name.split('.').pop()?.toUpperCase()||'FILE';async function closePresentation(){if(document.fullscreenElement===presentationRef.current)await document.exitFullscreen().catch(()=>undefined);setPresentationOpen(false);window.setTimeout(()=>presentButtonRef.current?.focus(),0)}async function present(){if(!isPdf){window.open(activeAsset.file_url,'_blank','noopener,noreferrer');return}flushSync(()=>setPresentationOpen(true));try{await presentationRef.current?.requestFullscreen?.()}catch{/* The viewport-filling overlay remains available when fullscreen is denied. */}}return <><section className="viewer"><aside className="viewer-sidebar"><Link className="text-link" to="/presentations">← Archive</Link><div className="viewer-title"><p className="eyebrow">{p.version} / PUBLISHED WORK</p><h2>{p.title}</h2><p>{p.change_summary}</p></div><dl className="viewer-meta"><div><dt>Date</dt><dd>{formatDate(p.presentation_date)}</dd></div><div><dt>Authors</dt><dd>{p.authors}</dd></div></dl><div className="file-tree"><p>{p.assets?.length||1} FILE{(p.assets?.length||1)===1?'':'S'} / COLLECTION</p>{p.assets?.map(asset=><button className={asset.id===activeAsset.id?'active':''} key={asset.id} onClick={()=>setSelected(asset)}><span><i className="file-glyph" aria-hidden="true"/>{asset.relative_path}</span><small>{asset.file_name.split('.').pop()?.toUpperCase()}</small></button>)}</div></aside><div className="document-stage"><div className="document-bar"><div><span>{previewable?'PREVIEW':'PRESENTATION FILE'} / {extension}</span><b>{activeAsset.relative_path}</b></div><div className="document-actions"><button ref={presentButtonRef} onClick={present}>Present <span>↗</span></button>{!previewable&&<a href={activeAsset.download_url||activeAsset.file_url} download={activeAsset.file_name}>Download if needed <span>↓</span></a>}</div></div>{previewable?(isPdf?<iframe title={activeAsset.file_name} src={activeAsset.file_url}/>:activeAsset.content_type.startsWith('image/')?<img src={activeAsset.file_url} alt={activeAsset.file_name}/>:<iframe title={activeAsset.file_name} src={activeAsset.file_url}/>):<div className="no-preview"><span className="preview-format">{extension}</span><p className="eyebrow">READY TO PRESENT</p><h3>Open in your presentation application.</h3><p>This format cannot be previewed inside the browser. Present launches the file directly; use Download only when you need another local copy.</p></div>}</div></section><PdfPresentationMode open={presentationOpen} url={activeAsset.file_url} fileName={activeAsset.file_name} rootRef={presentationRef} onClose={closePresentation}/></>}
function GoogleSignIn({onCredential,onFailure}:{onCredential:(credential:string)=>void;onFailure:(message:string)=>void}){
  const host=useRef<HTMLDivElement>(null),credentialHandler=useRef(onCredential),failureHandler=useRef(onFailure)
  credentialHandler.current=onCredential;failureHandler.current=onFailure
  useEffect(()=>{
    if(!googleAuthEnabled||!googleWebClientId||staticDemoMode)return
    let cancelled=false
    void loadGoogleIdentityServices().then(api=>{
      if(cancelled||!host.current)return
      api.initialize({client_id:googleWebClientId,callback:response=>{
        if(!response.credential){failureHandler.current('Google sign-in was cancelled. Try again when you are ready.');return}
        credentialHandler.current(response.credential)
      }})
      host.current.replaceChildren()
      api.renderButton(host.current,{type:'standard',theme:'outline',size:'large',text:'continue_with',shape:'pill',logo_alignment:'left',width:Math.min(400,Math.floor(host.current.clientWidth))})
    }).catch(()=>{if(!cancelled)failureHandler.current('Google sign-in is unavailable right now. Please use Archer credentials or try again later.')})
    return()=>{cancelled=true}
  },[])
  if(!googleAuthEnabled||!googleWebClientId||staticDemoMode)return <button className="google-coming-soon" type="button" disabled aria-disabled="true"><span className="google-mark" aria-hidden="true">G</span><span>Google sign-in is not configured</span></button>
  return <div ref={host} className="google-signin-host" aria-label="Continue with Google"/>
}
function Login(){
  const nav=useNavigate(),{user,setUser}=useAuth()
  const [username,setUsername]=useState(''),[password,setPassword]=useState(''),[error,setError]=useState(''),[googleBusy,setGoogleBusy]=useState(false)
  if(user)return <Navigate to={user.role==='USER'?'/use':'/admin'}/>
  const finish=(data:{access_token:string;user:User})=>{localStorage.setItem('token',data.access_token);setUser(data.user);nav(data.user.role==='USER'?'/use':'/admin')}
  async function submit(e:React.FormEvent){e.preventDefault();setError('');try{finish(await request('/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username,password})}))}catch(e){setError((e as Error).message)}}
  async function googleLogin(credential:string){setError('');setGoogleBusy(true);try{finish(await request('/auth/google',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({credential})}))}catch(e){setError((e as Error).message||'Google sign-in could not be completed.')}finally{setGoogleBusy(false)}}
  return <section className="login-page"><section className="login-copy"><p className="eyebrow">YOUR ARCHER WORKSPACE</p><h1>Private<br/>work.<br/><em>Public record.</em></h1><p>Your workspace for analysing code, managing project work, and keeping progress connected.</p><span>ONE ACCOUNT. YOUR OWN ACCESS.</span></section><div className="login-auth-stack"><section className="google-auth-panel"><div className="google-content"><p className="eyebrow">SIGN IN WITH GOOGLE</p><div className="google-heading"><h2>Continue with your<br/><em>Google account.</em></h2></div><div className="google-button-alignment"><GoogleSignIn onCredential={googleLogin} onFailure={setError}/></div><p className="google-help" role="status">{googleBusy?'Signing you in securely…':'Use your Google account to enter your Archer workspace.'}</p></div></section><form className="credentials-panel" onSubmit={submit}><p className="eyebrow">OR USE ARCHER CREDENTIALS</p><div className="credential-row"><label><span className="sr-only">Username</span><span className="credential-field"><svg aria-hidden="true" viewBox="0 0 16 16"><circle cx="8" cy="5" r="2.5"/><path d="M3.5 13c.5-2.2 2-3.5 4.5-3.5s4 1.3 4.5 3.5"/></svg><input value={username} onChange={e=>setUsername(e.target.value)} placeholder="Username" autoComplete="username" required/></span></label><label><span className="sr-only">Password</span><span className="credential-field"><svg aria-hidden="true" viewBox="0 0 16 16"><rect x="3.25" y="7" width="9.5" height="6.25" rx="1"/><path d="M5.25 7V5.25a2.75 2.75 0 0 1 5.5 0V7"/></svg><input type="password" value={password} onChange={e=>setPassword(e.target.value)} placeholder="Password" autoComplete="current-password" required/></span></label><button className="credential-submit">Enter <span>↗</span></button></div>{error&&<p className="error" role="alert">{error}</p>}</form></div></section>
}
function Admin(){const nav=useNavigate();const {user,logout}=useAuth();const [data,setData]=useState<{published_count:number,recent:Presentation[]}|null>(null);useEffect(()=>{if(user&&user.role!=='USER')request('/admin/dashboard').then(setData).catch(()=>nav('/login'))},[user,nav]);if(!user)return <p>Loading dashboard…</p>;if(user.role==='USER')return <Navigate to="/admin/profile" replace/>;const actions=[{to:'/admin/upload',number:'01',title:<>Add files<br/><em>& folders.</em></>,text:'Publish a versioned collection for visitors to explore.'},{to:'/admin/profile',number:user.role==='ADMIN'?'03':'02',title:<>Your<br/><em>profile.</em></>,text:'Update your public identity, skills, image, and private account settings.'}];if(user.role==='ADMIN')actions.splice(1,0,{to:'/admin/content',number:'02',title:<>Edit site<br/><em>content.</em></>,text:'Replace public placeholders and assign team roles.'});return <section className="page admin"><p className="eyebrow">{user.role} / CHANGES</p><h1>What would you<br/><em>like to shape?</em></h1>{user.must_change_password&&<p className="notice">Change your temporary password before publishing files.</p>}<div className="change-grid">{actions.map(action=><Link to={action.to} key={action.to}><span>{action.number}</span><h2>{action.title}</h2><p>{action.text}</p><b>Open →</b></Link>)}</div><section className="admin-footer"><div><span>Published presentations</span><b>{data?.published_count ?? '—'}</b></div><button className="logout-button" onClick={()=>{logout();nav('/')}}>Log out <span>→</span></button></section></section>}
function Upload(){
  const nav=useNavigate(); const [files,setFiles]=useState<File[]>([]),[message,setMessage]=useState(''),[busy,setBusy]=useState(false)
  const add=(incoming:FileList|null)=>setFiles(Array.from(incoming||[]))
  const filePath=(file:File)=>(file as File & {webkitRelativePath?:string}).webkitRelativePath||file.name
  async function submit(e:React.FormEvent<HTMLFormElement>){e.preventDefault();if(!files.length)return setMessage('Select files or a folder first.');setBusy(true);const form=new FormData(e.currentTarget);form.delete('files');form.set('relative_paths',JSON.stringify(files.map(filePath)));files.forEach(f=>form.append('files',f));try{const p=await request('/presentations/upload',{method:'POST',body:form});await request('/presentations/'+p.id+'/publish',{method:'POST'});nav('/presentations/'+p.slug)}catch(e){setMessage((e as Error).message)}finally{setBusy(false)}}
  return <section className="workspace upload-page"><div className="workspace-intro"><p className="eyebrow">NEW PUBLISHED VERSION</p><h1>Add a <em>folder.</em></h1><p>Build a public collection from files or a complete folder. Paths stay organised for visitors.</p></div><form onSubmit={submit} className="workspace-form"><section className="upload-zone"><label className="drop" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();add(e.dataTransfer.files)}}><input type="file" multiple onChange={e=>add(e.target.files)} accept=".pdf,.ppt,.pptx,.png,.jpg,.jpeg,.doc,.docx,.txt,.md"/><span className="upload-icon" aria-hidden="true">↥</span><strong>{files.length?`${files.length} file${files.length===1?'':'s'} ready`:'Drop a collection here'}</strong><small>PDF, PPT/PPTX, images, documents, text · 100 files maximum</small></label><div className="file-buttons"><label className="button secondary">Add files<input type="file" multiple onChange={e=>add(e.target.files)} accept=".pdf,.ppt,.pptx,.png,.jpg,.jpeg,.doc,.docx,.txt,.md"/></label><label className="button secondary">Add folder<input type="file" multiple ref={node=>node?.setAttribute('webkitdirectory','')} onChange={e=>add(e.target.files)}/></label></div>{files.length>0&&<div className="selected-files">{files.slice(0,8).map(file=><div className="selected-file" key={filePath(file)}><span className="file-glyph" aria-hidden="true">▰</span><span>{filePath(file)}</span><small>{Math.max(1,Math.round(file.size/1024))} KB</small></div>)}{files.length>8&&<p>+ {files.length-8} more files selected</p>}</div>}</section><section className="publish-details"><div className="form-section-heading"><span>01</span><div><p className="eyebrow">COLLECTION DETAILS</p><h2>Give it a clear <em>identity.</em></h2></div></div><div className="field-grid"><label>Title<input name="title" required/></label><label>Version<input name="version" placeholder="V1" required/></label><label>Presentation date<input name="presentation_date" type="date" required/></label><label>Authors<input name="authors" required/></label></div><label>Change summary<textarea name="change_summary" required placeholder="What changed in this version?"/></label><div className="publish-action">{message&&<p className="error">{message}</p>}<button disabled={busy}>{busy?'Publishing…':'Publish to the archive'} <span>↗</span></button></div></section></form></section>}
const roleOptions=['Project & Product Lead','Security Research Lead','Program Analysis Lead','Detection & Evaluation Lead','Platform & Integration Lead','Research & Dataset Lead','Documentation & Communication Lead','Team Member']
function ContentEditor(){const nav=useNavigate();const [copy,setCopy]=useState<Content|null>(null),[message,setMessage]=useState('');useEffect(()=>{request('/site-content').then(setCopy).catch(()=>nav('/login'))},[]);if(!copy)return <p>Loading content…</p>;const content=copy;async function save(e:React.FormEvent<HTMLFormElement>){e.preventDefault();const f=new FormData(e.currentTarget);const roles=Object.keys(content.roles).reduce((all,name)=>({...all,[name]:String(f.get(`role-${name}`))}),{});try{await request('/admin/site-content',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({project_name:f.get('project_name'),tagline:f.get('tagline'),description:f.get('description'),problem:content.problem,objectives:content.objectives,intended_users:content.intendedUsers,core_features:content.coreFeatures,roles})});setMessage('Site content saved. Refresh a public page to see it.')}catch(e){setMessage((e as Error).message)}}return <section className="workspace content-editor"><div className="workspace-intro"><p className="eyebrow">ADMIN / SITE CONTENT</p><h1>Make it<br/><em>yours.</em></h1><p>Shape the public voice of Archer and keep every team role clear.</p></div><form onSubmit={save} className="workspace-form"><section className="content-core"><div className="form-section-heading"><span>01</span><div><p className="eyebrow">PROJECT VOICE</p><h2>Set the <em>foundation.</em></h2></div></div><div className="field-grid"><label>Project name<input name="project_name" defaultValue={content.projectName} required/></label><label>Tagline<input name="tagline" defaultValue={content.tagline} required/></label></div><label>Description<textarea name="description" defaultValue={content.description} required/></label><p className="muted content-note">The problem, objectives, intended users and core features are written directly into the home page, so they are not edited here.</p></section><section className="roles-panel"><div className="form-section-heading"><span>02</span><div><p className="eyebrow">TEAM ROLES</p><h2>Give credit<br/><em>clearly.</em></h2></div></div><div className="role-fields">{Object.entries(content.roles).sort(([a],[b])=>a.localeCompare(b)).map(([name,role],index)=><label key={name}><span>0{index+1} / {name}</span><select name={`role-${name}`} defaultValue={role}>{roleOptions.map(option=><option key={option}>{option}</option>)}</select></label>)}</div></section><div className="publish-action">{message&&<p className={message.includes('saved')?'notice':'error'}>{message}</p>}<button>Save public content <span>↗</span></button></div></form></section>}
function Profile(){
  const {user,setUser}=useAuth()
  const [message,setMessage]=useState('')
  const [passwordOpen,setPasswordOpen]=useState(false)
  const [skillGroups,setSkillGroups]=useState<SkillGroups>(()=>Object.fromEntries(Object.entries(skillCatalog).map(([category,skills])=>[category,skills.filter(skill=>user?.skills.some(current=>current.toLowerCase()===skill.toLowerCase()))]).filter(([,skills])=>skills.length)))
  const [archerFocus,setArcherFocus]=useState<string[]>(user?.archer_focus || [])
  if(!user)return <Navigate to="/login"/>
  const profileUser=user
  const photoStyle=profileUser.avatar_url?{backgroundImage:`linear-gradient(0deg, rgba(0,0,0,.42), transparent 48%), url("${profileUser.avatar_url}")`}:undefined
  async function profile(e:React.FormEvent<HTMLFormElement>){
    e.preventDefault()
    const f=new FormData(e.currentTarget)
    try{
      const updated=await request('/users/me',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({display_name:f.get('display_name'),email:f.get('email')||null,skill_groups:skillGroups,archer_focus:archerFocus,show_email_public:f.get('show_email_public')==='on'})})
      setUser(updated);setMessage('Public profile saved.')
    }catch(e){setMessage((e as Error).message)}
  }
  async function avatar(e:React.ChangeEvent<HTMLInputElement>){
    const file=e.target.files?.[0];if(!file)return
    const form=new FormData();form.append('file',file)
    try{const updated=await request('/users/me/avatar',{method:'POST',body:form});setUser(updated);setMessage('Profile image updated.')}catch(e){setMessage((e as Error).message)}
  }
  async function pass(e:React.FormEvent<HTMLFormElement>){
    e.preventDefault()
    const form=e.currentTarget
    const f=new FormData(form)
    try{
      await request('/users/me/password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(f))})
      setUser({...profileUser,must_change_password:false})
      form.reset();setPasswordOpen(false);setMessage('Password updated successfully. Use your new password the next time you log in.')
    }catch(e){setMessage((e as Error).message)}
  }
  const toggleSkill=(category:string,skill:string)=>setSkillGroups(current=>{
    const selected=current[category] || []
    const next=selected.includes(skill)?selected.filter(item=>item!==skill):[...selected,skill]
    if(next.length)return {...current,[category]:next}
    const {[category]:_,...remaining}=current
    return remaining
  })
  const toggleFocus=(focus:string)=>setArcherFocus(current=>current.includes(focus)?current.filter(item=>item!==focus):[...current,focus])
  const [firstName,...surname]=profileUser.display_name.trim().split(/\s+/)
  return <section className="profile-studio"><div className="profile-studio-heading"><Link className="text-link" to={profileUser.role==='USER'?'/':'/admin'}>← {profileUser.role==='USER'?'Archer':'Changes'}</Link><p className="eyebrow">PROFILE STUDIO / PUBLIC VIEW</p><h1>Build your<br/><em>profile.</em></h1></div><form className="profile-form" onSubmit={profile}><div className="profile-upper"><section className="profile-photo" style={photoStyle} aria-label="Profile photograph"><label className="avatar-change">{profileUser.avatar_url?'Replace profile picture':'Add profile picture'}<input type="file" accept=".png,.jpg,.jpeg,.webp" onChange={avatar}/></label></section><div className="profile-sidepanels"><section className="profile-identity-card"><div className="profile-nameplate"><p className="eyebrow">01 / PUBLIC IDENTITY · {profileUser.role}</p><h2><span>{firstName}</span>{surname.length>0&&<em>{surname.join(' ')}</em>}</h2></div><div className="profile-basics"><label>Display name<input name="display_name" defaultValue={profileUser.display_name} required/></label><label>Email <small>Private unless enabled below</small><input name="email" type="email" defaultValue={profileUser.email}/></label><label className="privacy-toggle"><input name="show_email_public" type="checkbox" defaultChecked={profileUser.show_email_public}/><span>Show email publicly</span></label></div></section><section className="profile-contribution"><div className="profile-selection-heading"><span>02</span><div><p className="eyebrow">ARCHER CONTRIBUTION</p><h2>What you are<br/><em>exploring here.</em></h2></div></div><p>These are contribution areas for Archer, not claims of expertise.</p><div className="focus-picker">{archerFocusOptions.map(focus=><button type="button" className={archerFocus.includes(focus)?'selected':''} key={focus} onClick={()=>toggleFocus(focus)} aria-pressed={archerFocus.includes(focus)}>{focus}</button>)}</div></section></div></div><section className="profile-skill-library"><div className="profile-library-heading"><div><p className="eyebrow">03 / YOUR SKILL LIBRARY</p><h2>Choose what you<br/><em>actually practice.</em></h2></div><p>Pick from any domain. Only your selected skills become public, grouped by their field.</p></div><div className="skill-picker">{Object.entries(skillCatalog).map(([category,skills],index)=><section key={category}><p><span>{String(index+1).padStart(2,'0')}</span>{category}</p><div>{skills.map(skill=><button type="button" className={skillGroups[category]?.includes(skill)?'selected':''} key={skill} onClick={()=>toggleSkill(category,skill)} aria-pressed={skillGroups[category]?.includes(skill)}>{skill}</button>)}</div></section>)}</div></section><button className="profile-save">Save public profile <span>↗</span></button></form>{message&&<p className={message.includes('saved')||message.includes('updated')?'notice':'error'}>{message}</p>}<div className="private-settings"><p className="eyebrow">PRIVATE SETTINGS</p><div className="private-settings-heading"><div><h3>Account security</h3><p>Change your password only when you need to.</p></div><button className="password-toggle" type="button" onClick={()=>setPasswordOpen(open=>!open)} aria-expanded={passwordOpen}>{passwordOpen?'Cancel':'Change password'} <span>{passwordOpen?'×':'→'}</span></button></div>{passwordOpen&&<form onSubmit={pass}><label>Current password<input name="current_password" type="password" autoComplete="current-password" required/></label><label>New password<input name="new_password" type="password" autoComplete="new-password" minLength={10} required/></label><label>Confirm new password<input name="confirm_password" type="password" autoComplete="new-password" minLength={10} required/></label><button>Update password</button></form>}</div></section>
}
function App(){return <AuthProvider><ContentProvider><Layout><Routes><Route path="/" element={<Home/>}/><Route path="/use" element={<ArcherUse/>}/><Route path="/project" element={<Project/>}/><Route path="/team" element={<Team/>}/><Route path="/team/:slug" element={<MemberProfile/>}/><Route path="/archer-focus" element={<ArcherFocus/>}/><Route path="/planning-v1" element={<Planning/>}/><Route path="/presentations" element={<Presentations/>}/><Route path="/presentations/:slug" element={<PublicPresentation/>}/><Route path="/login" element={<Login/>}/><Route path="/admin" element={<Admin/>}/><Route path="/admin/upload" element={<Upload/>}/><Route path="/admin/content" element={<ContentEditor/>}/><Route path="/admin/profile" element={<Profile/>}/><Route path="*" element={<Navigate to="/"/>}/></Routes></Layout></ContentProvider></AuthProvider>};createRoot(document.getElementById('root')!).render(<BrowserRouter basename={import.meta.env.BASE_URL}><App/></BrowserRouter>)
