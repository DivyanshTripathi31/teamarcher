// Builds a self-contained, print-ready HTML document from an Archer analysis report, so the end user
// can save a readable PDF instead of raw JSON. It only restates what the engine reported: no extra
// detection, no verdicts such as "secure" or "vulnerable", and absent evidence is never presented as
// confirmed absence. Every value from the report is HTML-escaped because repository text is untrusted.
import { routeVerdict, VERDICT_LABEL, VERDICT_ORDER, compact, requirementLabel, type ArcherAssessment, type ArcherRequirement, type RouteVerdictKey } from './RouteInventory'

type Evidence = { kind: string; mechanism: string; symbol?: string | null; file: string; line: number; strength: string }
type RouteRef = { method: string; path: string; handler?: string | null; file: string; line: number; authorized?: boolean }
type Invariant = { description: string; total_routes: number; routes_with_authorization: number; routes_without_authorization: number; evidence_patterns?: string[]; strength: string }
type Finding = { peer_group_id: string; invariant: Invariant; suspicious_route: RouteRef; suspicious_route_evidence?: Evidence[]; authorized_peer_routes?: RouteRef[] }
type Diagnostic = { code: string; file?: string; line?: number; message: string }
type Summary = { total_routes?: number; peer_compared_routes?: number; routes_without_peer_comparison?: number }
export type PdfReport = {
  frameworks_analyzed?: string[]
  frameworks_mode?: string
  files_scanned: number
  parse_errors?: string[]
  routes?: { method: string; path: string; handler?: string | null; file: string; line: number }[]
  peer_groups?: { id: string; description: string; routes: RouteRef[] }[]
  invariants?: (Invariant & { peer_group_id: string })[]
  findings?: string[]
  finding_details?: Finding[]
  security_assessments?: ArcherAssessment[]
  diagnostics?: Diagnostic[]
  summary?: Summary
}

const esc = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] as string))
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const loc = (ref: { file: string; line: number }) => `${esc(ref.file)}:${ref.line}`

const LABELS: Record<string, string> = { 'actix-web': 'Actix-Web', axum: 'Axum', rocket: 'Rocket', poem: 'Poem' }

// Which frameworks the engine read, so a restricted run is never mistaken for a full one.
function frameworkLine(report: PdfReport) {
  const names = (report.frameworks_analyzed || []).map(name => LABELS[name] || name)
  if (!names.length) return 'Actix-Web, Axum, Rocket and Poem analysis'
  return report.frameworks_mode === 'manual' ? `Restricted to ${names.join(', ')}` : `Auto-detected from ${names.join(', ')}`
}

export function reportFileStem(repoName: string, date = new Date()) {
  const safe = repoName.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'repository'
  return `archer-report-${safe}-${date.toISOString().slice(0, 10)}`
}

export function buildReportHtml(report: PdfReport, repoName: string, generated = new Date()): string {
  const assessments = report.security_assessments || []
  const details = report.finding_details || []
  const groups = report.peer_groups || []
  const invariants = report.invariants || []
  const diagnostics = report.diagnostics || []
  const parseErrors = report.parse_errors || []
  const routeCount = report.routes ? report.routes.length : (report.summary?.total_routes ?? 0)
  const driftCount = details.length || (report.findings || []).length

  const rows = assessments.map(item => ({ item, verdict: routeVerdict(item) }))
  const counts = Object.fromEntries(VERDICT_ORDER.map(key => [key, rows.filter(r => r.verdict.key === key).length])) as Record<RouteVerdictKey, number>
  const noPeer = report.summary?.routes_without_peer_comparison
  const compared = report.summary?.peer_compared_routes

  // --- Overview -----------------------------------------------------------------------------------
  const lead = routeCount === 0
    ? `<p class="callout warn"><b>No routes were extracted, so this is not a clean result.</b> Archer reads Actix-Web, Axum, Rocket and Poem route declarations only. Repositories using Warp, Salvo or other frameworks, and library crates, report zero routes even when they contain authorization logic.</p>`
    : `<p>Archer scanned <b>${plural(report.files_scanned ?? 0, 'Rust file')}</b> and extracted <b>${plural(routeCount, 'route')}</b>. ` +
      (assessments.length
        ? `For each route it recorded the authorization evidence it could recognise: <b>${counts.protected}</b> with a verified check, <b>${counts.identity + counts.unverified}</b> where evidence was found but could not be verified, and <b>${counts.none}</b> with no recognised authorization evidence. `
        : `Per-route security assessments were not included in this report, so routes are listed without a status. `) +
      (driftCount
        ? `It flagged <b>${plural(driftCount, 'route')}</b> as potential authorization drift: routes that lack evidence their closest peers share.`
        : `It flagged <b>no potential drift</b>. This means no route stood out against its peers; it does not show that the routes are secure.`) + `</p>`

  const tiles = assessments.length
    ? VERDICT_ORDER.filter(key => counts[key] > 0).map(key => `<div class="tile ${key}"><b>${counts[key]}</b><span>${esc(VERDICT_LABEL[key])}</span></div>`).join('')
    : ''
  const peerNote = compared !== undefined && noPeer !== undefined && routeCount > 0
    ? `<p class="muted">Drift detection compares a route with structurally similar peers. ${plural(compared, 'route')} had enough peers to be compared; ${plural(noPeer, 'route')} had none, so drift could not be assessed for ${noPeer === 1 ? 'it' : 'them'}.</p>`
    : ''

  // --- Findings -----------------------------------------------------------------------------------
  let findingsHtml: string
  if (details.length) {
    findingsHtml = details.map((f, i) => {
      const inv = f.invariant, peers = f.authorized_peer_routes || [], other = f.suspicious_route_evidence || []
      return `<article class="finding">
        <div class="tag">POTENTIAL DRIFT · ${String(i + 1).padStart(2, '0')}</div>
        <h3>${esc(f.suspicious_route.method)} ${esc(f.suspicious_route.path)}</h3>
        <p class="muted">${esc(f.suspicious_route.handler || 'Handler unavailable')} · ${loc(f.suspicious_route)}</p>
        <p><b>Why it was flagged.</b> No recognised authorization evidence was found on this route, while ${inv.routes_with_authorization} of ${inv.total_routes} routes in its peer group (<code>${esc(f.peer_group_id)}</code>) do.</p>
        <p><b>Expected pattern</b> (${esc(inv.strength)} invariant): ${esc(inv.description)}</p>
        ${inv.evidence_patterns?.length ? `<p>${inv.evidence_patterns.map(p => `<code>${esc(compact(p, 90))}</code>`).join(' ')}</p>` : ''}
        ${other.length ? `<p class="muted">Other signals on this route: ${other.map(e => esc(`${e.kind} · ${compact(e.mechanism, 60)}`)).join('; ')}.</p>` : ''}
        ${peers.length ? `<p class="muted"><b>Peers that carry the pattern (${peers.length}):</b> ${peers.slice(0, 8).map(p => `${esc(p.method)} ${esc(p.path)}`).join(', ')}${peers.length > 8 ? `, and ${peers.length - 8} more` : ''}.</p>` : ''}
        <p class="next"><b>To review:</b> confirm whether this route is intentionally open or protected by something Archer does not recognise (for example a proxy, a custom guard or a helper with a non-standard name).</p>
      </article>`
    }).join('')
  } else if ((report.findings || []).length) {
    findingsHtml = (report.findings || []).map((text, i) => `<article class="finding"><div class="tag">POTENTIAL DRIFT · ${String(i + 1).padStart(2, '0')}</div><p>${esc(text)}</p></article>`).join('')
  } else {
    findingsHtml = `<p class="callout">No potential drift findings were reported for this repository snapshot.</p>`
  }

  // --- Route table --------------------------------------------------------------------------------
  // Large repositories repeat the same app-wide evidence (for example middleware) on every route, so
  // anything present on most routes is printed once, and each status group states its explanation once.
  const reqKey = (r: ArcherRequirement & { file?: string; line?: number }) => `${r.dimension}|${r.mechanism}|${r.symbol || ''}|${r.file || ''}|${r.line || 0}`
  const threshold = Math.max(3, Math.ceil(rows.length * 0.6))
  const reqCount = new Map<string, number>(), reqSample = new Map<string, ArcherRequirement>()
  rows.forEach(({ item }) => new Set((item.requirements || []).map(r => reqKey(r))).forEach(k => reqCount.set(k, (reqCount.get(k) || 0) + 1)))
  rows.forEach(({ item }) => (item.requirements || []).forEach(r => { if ((reqCount.get(reqKey(r)) || 0) >= threshold) reqSample.set(reqKey(r), r) }))
  const isShared = (r: ArcherRequirement) => reqSample.has(reqKey(r))
  const sharedHtml = reqSample.size
    ? `<div class="callout"><b>Applies to ${plural(Math.max(...[...reqSample.keys()].map(k => reqCount.get(k) || 0)), 'route')} · app-wide, shown once</b><ul>${[...reqSample.values()].slice(0, 12).map(r => `<li>${esc(compact(requirementLabel(r), 150))}</li>`).join('')}</ul>${reqSample.size > 12 ? `<p class="muted">…and ${reqSample.size - 12} more.</p>` : ''}</div>`
    : ''
  const routeGroups = VERDICT_ORDER.map(key => ({ key, list: rows.filter(r => r.verdict.key === key) })).filter(g => g.list.length)
  const routeRows = rows.length
    ? routeGroups.map(({ key, list }) => {
        const tally = new Map<string, number>()
        list.forEach(r => tally.set(r.verdict.detail, (tally.get(r.verdict.detail) || 0) + 1))
        const common = [...tally].sort((x, y) => y[1] - x[1])[0][0]
        const head = `<tr class="grp"><td colspan="3"><span class="pill ${key}">${esc(VERDICT_LABEL[key])}</span> <b>${plural(list.length, 'route')}</b><br><span class="muted">${esc(common)}</span></td></tr>`
        const body = list.map(({ item, verdict }) => {
          const own = (item.requirements || []).filter(r => !isShared(r))
          const reqs = own.slice(0, 3).map(r => esc(compact(requirementLabel(r), 90))).join('<br>') + (own.length > 3 ? `<br>+${own.length - 3} more` : '')
          const detail = verdict.detail === common ? '' : `<span class="muted">${esc(verdict.detail)}</span>`
          return `<tr><td class="m">${esc(item.route.method)}</td><td><b>${esc(item.route.path)}</b><br><span class="muted">${loc(item.route)}</span></td><td>${detail}${detail && reqs ? '<br>' : ''}${reqs ? `<span class="reqs">${reqs}</span>` : ''}</td></tr>`
        }).join('')
        return head + body
      }).join('')
    : (report.routes || []).map(r => `<tr><td class="m">${esc(r.method)}</td><td><b>${esc(r.path)}</b><br><span class="muted">${loc(r)}</span></td><td><span class="pill unknown">${esc(VERDICT_LABEL.unknown)}</span></td></tr>`).join('')
  const routeSection = routeRows
    ? `${sharedHtml}<table><thead><tr><th>Method</th><th>Route</th><th>Route-specific evidence</th></tr></thead><tbody>${routeRows}</tbody></table>`
    : `<p class="muted">No routes to list.</p>`

  // --- Peer groups --------------------------------------------------------------------------------
  const groupSection = groups.length
    ? `<table><thead><tr><th>Peer group</th><th>Routes</th><th>Inferred invariant</th></tr></thead><tbody>${groups.map(g => {
        const inv = invariants.find(i => i.peer_group_id === g.id)
        return `<tr><td><b>${esc(g.id)}</b><br><span class="muted">${esc(g.description)}</span></td><td>${g.routes.length}</td>
          <td>${inv ? `${esc(inv.description)}<br><span class="muted">${inv.routes_with_authorization} with evidence · ${inv.routes_without_authorization} without · ${esc(inv.strength)}</span>` : '<span class="muted">None inferred</span>'}</td></tr>`
      }).join('')}</tbody></table>`
    : `<p class="muted">No peer groups were formed, so no authorization pattern could be inferred.</p>`

  // --- Limits and diagnostics ---------------------------------------------------------------------
  const byCode = new Map<string, number>()
  diagnostics.forEach(d => byCode.set(d.code, (byCode.get(d.code) || 0) + 1))
  const diagHtml = byCode.size
    ? `<p>The engine raised ${plural(diagnostics.length, 'diagnostic')}: ${[...byCode].map(([code, n]) => `<code>${esc(code)}</code> ×${n}`).join(', ')}. These mean some route context (such as the mounted scope or middleware) may be incomplete.</p>`
    : ''
  const parseHtml = parseErrors.length
    ? `<p><b>${plural(parseErrors.length, 'file')} could not be parsed</b> and ${parseErrors.length === 1 ? 'was' : 'were'} skipped:</p><ul>${parseErrors.slice(0, 15).map(e => `<li>${esc(e)}</li>`).join('')}</ul>${parseErrors.length > 15 ? `<p class="muted">…and ${parseErrors.length - 15} more.</p>` : ''}`
    : ''

  const css = `
    :root{color-scheme:light}*{box-sizing:border-box}
    body{font:11pt/1.5 -apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:#1b1f24;margin:0;padding:0}
    main{max-width:780px;margin:0 auto;padding:28px 24px}
    header{border-bottom:2px solid #1b1f24;padding-bottom:12px;margin-bottom:18px}
    .eyebrow{font-size:8.5pt;letter-spacing:.14em;color:#5b6570;font-weight:600}
    h1{font-size:22pt;line-height:1.15;margin:4px 0 4px}h2{font-size:14pt;margin:26px 0 8px;padding-bottom:4px;border-bottom:1px solid #d5d9de}h3{font-size:11.5pt;margin:2px 0}
    p{margin:6px 0}.muted{color:#5b6570;font-size:9.5pt}code{font:9pt ui-monospace,Menlo,Consolas,monospace;background:#eef1f4;padding:1px 4px;border-radius:3px;overflow-wrap:anywhere}
    .tiles{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0}.tile{flex:1 1 110px;border:1px solid #d5d9de;border-left-width:4px;border-radius:4px;padding:8px 10px}
    .tile b{display:block;font-size:18pt;line-height:1.1}.tile span{font-size:9pt;color:#5b6570}
    .tile.protected,.pill.protected{border-color:#1f8a4c}.tile.identity,.tile.unverified,.pill.identity,.pill.unverified{border-color:#b7791f}.tile.none,.pill.none{border-color:#a33a3a}.tile.unknown,.pill.unknown{border-color:#8a929b}
    .callout{border:1px solid #d5d9de;border-left:4px solid #1b1f24;padding:8px 12px;border-radius:4px;background:#f6f7f9}.callout.warn{border-left-color:#b7791f;background:#fff8ec}
    .finding{border:1px solid #d5d9de;border-left:4px solid #a33a3a;border-radius:4px;padding:10px 14px;margin:10px 0;break-inside:avoid}.tag{font-size:8pt;letter-spacing:.12em;color:#a33a3a;font-weight:700}.next{border-top:1px dashed #d5d9de;padding-top:6px}
    table{width:100%;border-collapse:collapse;font-size:9.5pt;margin:8px 0}th{text-align:left;font-size:8.5pt;letter-spacing:.06em;color:#5b6570;border-bottom:2px solid #1b1f24;padding:4px 6px}td{vertical-align:top;border-bottom:1px solid #e3e6ea;padding:6px;overflow-wrap:anywhere}tr{break-inside:avoid}tr.grp td{background:#f6f7f9;border-top:2px solid #d5d9de;padding:8px 6px}thead{display:table-header-group}.m{font-weight:700;width:72px;white-space:nowrap}
    .pill{display:inline-block;border:1px solid;border-left-width:4px;border-radius:3px;padding:0 6px;font-size:9pt;font-weight:600}.reqs{font-size:8.5pt;color:#3d4650}
    ul{margin:4px 0 4px 18px;padding:0}li{font-size:9.5pt;overflow-wrap:anywhere}
    footer{margin-top:28px;padding-top:10px;border-top:1px solid #d5d9de;font-size:8.5pt;color:#5b6570}
    @media print{main{max-width:none;padding:0}@page{margin:16mm 14mm}h2{break-after:avoid}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}}`

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(reportFileStem(repoName, generated))}</title><style>${css}</style></head><body><main>
<header><div class="eyebrow">ARCHER · AUTHORIZATION DRIFT ANALYSIS</div><h1>${esc(repoName)}</h1>
<div class="muted">Generated ${esc(generated.toISOString().slice(0, 16).replace('T', ' '))} UTC · ${esc(frameworkLine(report))} · deterministic engine output</div></header>
<h2 style="margin-top:0">1. Overview</h2>${lead}<div class="tiles"><div class="tile"><b>${report.files_scanned ?? 0}</b><span>Files scanned</span></div><div class="tile"><b>${routeCount}</b><span>Routes extracted</span></div><div class="tile"><b>${groups.length}</b><span>Peer groups</span></div><div class="tile ${driftCount ? 'none' : ''}"><b>${driftCount}</b><span>Potential drift</span></div></div>
${tiles ? `<div class="eyebrow">ROUTES BY STATUS</div><div class="tiles">${tiles}</div>` : ''}${peerNote}
<h2>2. Potential drift</h2>${findingsHtml}
<h2>3. Scope and limitations</h2>${diagHtml}${parseHtml}
<ul><li><b>Potential drift is not a confirmed vulnerability.</b> A flagged route differs from its peers' authorization pattern and warrants review.</li>
<li><b>No recognised evidence is not proof of no authorization.</b> Routes may be protected by a proxy, gateway, custom guard or helper Archer does not recognise.</li>
<li><b>No findings is not proof of security.</b> Routes without peers cannot be compared, and unverified checks are reported as unverified.</li>
<li>Only Actix-Web, Axum, Rocket and Poem are analysed. Authorization helper recognition is name-based, and calls into helper bodies are not followed.</li></ul>
<h2>4. Route security status</h2>${routeSection}
<h2>5. Peer groups and inferred patterns</h2>${groupSection}
<footer>Produced by ARCHER from the uploaded source snapshot. Counts and statuses restate the engine's JSON report; nothing here was inferred beyond it.</footer></main></body></html>`
}

// Opens the browser's print dialog on the report (choose "Save as PDF"). A hidden iframe avoids
// pop-up blockers and keeps the app page untouched.
export function printReportPdf(report: PdfReport, repoName: string) {
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'
  const cleanup = () => setTimeout(() => frame.remove(), 1000)
  frame.onload = () => {
    const win = frame.contentWindow
    if (!win) { cleanup(); return }
    win.addEventListener('afterprint', cleanup)
    win.focus()
    win.print()
  }
  frame.srcdoc = buildReportHtml(report, repoName)
  document.body.appendChild(frame)
}

export function downloadReportJson(report: unknown, repoName: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `${reportFileStem(repoName)}.json`
  link.click()
  URL.revokeObjectURL(url)
}
