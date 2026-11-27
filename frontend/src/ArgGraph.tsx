import React, { useMemo, useRef, useState } from 'react'

export type ArgNode = { id: string; label: string; kind: string; file?: string | null; line?: number | null; count?: number }
export type ArgEdge = { from: string; to: string; relation: string }
export type ArgGraphData = { nodes: ArgNode[]; edges: ArgEdge[] }

const ROW_H = 44, NODE_H = 30, PAD = 20, COL_GAP = 70, CHAR_W = 6.7
// A non-route node linked to this many others is "shared" (app-wide middleware, a scope
// covering dozens of routes). Drawing every edge makes an unreadable bundle, so shared
// nodes are listed as chips and their links appear when selected.
const HUB_DEGREE = 8

type Tone = 'observed' | 'potential' | 'unresolved' | 'structure' | 'finding'
// Controlled kind -> column/tone mapping. Unknown kinds fall back to a neutral style.
const KINDS: Record<string, { col: number; tone: Tone }> = {
  Scope: { col: 0, tone: 'structure' },
  Route: { col: 1, tone: 'structure' },
  Middleware: { col: 2, tone: 'structure' },
  Guard: { col: 2, tone: 'observed' },
  Handler: { col: 3, tone: 'structure' },
  AuthorizationCheck: { col: 4, tone: 'observed' },
  IdentityExtraction: { col: 4, tone: 'potential' },
  UnresolvedCheck: { col: 4, tone: 'unresolved' },
  InvariantContract: { col: 5, tone: 'structure' },
  Finding: { col: 6, tone: 'finding' },
}
const RELATIONS: Record<string, { tone: Tone; dashed: boolean }> = {
  EnforcesCheck: { tone: 'observed', dashed: false },
  GuardedBy: { tone: 'observed', dashed: false },
  WrappedBy: { tone: 'observed', dashed: false },
  PotentialEvidence: { tone: 'potential', dashed: true },
  ExtractsIdentity: { tone: 'potential', dashed: true },
  UnresolvedEvidence: { tone: 'unresolved', dashed: true },
  ViolatesContract: { tone: 'finding', dashed: false },
  FlagsRoute: { tone: 'finding', dashed: false },
}
const COLUMN_TITLES: Record<number, string> = { 0: 'Scope', 1: 'Route', 2: 'Middleware / guard', 3: 'Handler', 4: 'Checks & identity', 5: 'Contract', 6: 'Finding' }
const kindInfo = (k: string) => KINDS[k] || { col: 3, tone: 'structure' as Tone }
const relInfo = (r: string) => RELATIONS[r] || { tone: 'structure' as Tone, dashed: false }
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

type Group = { key: string; title: string; nodes: ArgNode[]; edges: ArgEdge[]; routes: number; findings: number; unresolved: number }
const PAGE = 8
const labelOf = (n: ArgNode) => `${String(n.label)}${n.count && n.count > 1 ? ` ×${n.count}` : ''}`

// Splits the graph into connected components so each app/file is laid out on its own.
function buildGroups(graph: ArgGraphData) {
  const rawNodes = graph.nodes
  const rawIds = new Set(rawNodes.map(n => n.id))
  // Nodes for the same evidence (same kind, label and source location) are merged and
  // counted, so app-wide middleware appears once instead of once per route.
  const canonical = new Map<string, string>(), merged = new Map<string, ArgNode>()
  rawNodes.forEach(n => {
    const key = n.file && n.line ? `${n.kind}|${n.label}|${n.file}|${n.line}` : `id|${n.id}`
    const keep = merged.get(key)
    if (keep) { keep.count = (keep.count || 1) + 1; canonical.set(n.id, keep.id) }
    else { merged.set(key, { ...n }); canonical.set(n.id, n.id) }
  })
  const nodes = [...merged.values()]
  const seenEdges = new Set<string>()
  const edges = graph.edges.filter(e => rawIds.has(e.from) && rawIds.has(e.to))
    .map(e => ({ from: canonical.get(e.from)!, to: canonical.get(e.to)!, relation: e.relation }))
    .filter(e => { const k = `${e.from}|${e.to}|${e.relation}`; if (seenEdges.has(k) || e.from === e.to) return false; seenEdges.add(k); return true })
  const parent = new Map<string, string>(nodes.map(n => [n.id, n.id]))
  const find = (x: string): string => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x)!)!); x = parent.get(x)! } return x }
  edges.forEach(e => parent.set(find(e.from), find(e.to)))
  const byRoot = new Map<string, ArgNode[]>()
  nodes.forEach(n => { const r = find(n.id); byRoot.set(r, [...(byRoot.get(r) || []), n]) })
  const files = nodes.map(n => n.file).filter((f): f is string => !!f).map(f => f.split('/'))
  let common = 0
  if (files.length) while (files.every(f => f.length > common + 1 && f[common] === files[0][common])) common++
  const groups: Group[] = [...byRoot.entries()].map(([root, list], idx) => {
    const set = new Set(list.map(n => n.id))
    const counts = new Map<string, number>()
    list.forEach(n => { if (n.file) { const f = n.file.split('/').slice(common).join('/'); counts.set(f, (counts.get(f) || 0) + 1) } })
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]
    return {
      key: root, title: top ? top[0] : `Graph ${idx + 1}`, nodes: list, edges: edges.filter(e => set.has(e.from)),
      routes: list.filter(n => n.kind === 'Route').reduce((t, n) => t + (n.count || 1), 0),
      findings: list.filter(n => n.kind === 'Finding').length,
      unresolved: list.filter(n => n.kind === 'UnresolvedCheck').length,
    }
  })
  groups.sort((a, b) => b.findings - a.findings || b.unresolved - a.unresolved || b.routes - a.routes || a.title.localeCompare(b.title))
  return { groups, nodeCount: nodes.length, edgeCount: edges.length }
}

function GroupGraph({ group }: { group: Group }) {
  const [selected, setSelected] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [zoom, setZoom] = useState(1)
  const scrollRef = useRef<HTMLDivElement>(null)
  const pan = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const layout = useMemo(() => {
    const deg = new Map<string, number>()
    group.edges.forEach(e => { deg.set(e.from, (deg.get(e.from) || 0) + 1); deg.set(e.to, (deg.get(e.to) || 0) + 1) })
    let hubs = new Set(group.nodes.filter(n => n.kind !== 'Route' && n.kind !== 'Handler' && (deg.get(n.id) || 0) >= HUB_DEGREE).map(n => n.id))
    if (hubs.size >= group.nodes.length) hubs = new Set()
    const flow = group.nodes.filter(n => !hubs.has(n.id))
    const flowEdges = group.edges.filter(e => !hubs.has(e.from) && !hubs.has(e.to))
    const cols = new Map<number, ArgNode[]>()
    flow.forEach(n => { const c = kindInfo(n.kind).col; cols.set(c, [...(cols.get(c) || []), n]) })
    const used = [...cols.keys()].sort((a, b) => a - b)
    const ci = new Map(flow.map(n => [n.id, used.indexOf(kindInfo(n.kind).col)]))
    const left = new Map<string, string[]>(), right = new Map<string, string[]>()
    flowEdges.forEach(e => {
      const a = ci.get(e.from)!, b = ci.get(e.to)!
      if (a === b) return
      const [lo, hi] = a < b ? [e.from, e.to] : [e.to, e.from]
      right.set(lo, [...(right.get(lo) || []), hi]); left.set(hi, [...(left.get(hi) || []), lo])
    })
    // y in row units. When the group has routes, each route owns a row block holding its
    // handler, checks and findings, and scopes are centred on their routes: compact and
    // free of long crossing edges. Otherwise fall back to barycenter sweeps.
    const y = new Map<string, number>()
    const routes = flow.filter(n => n.kind === 'Route')
    const place = (list: ArgNode[], neighbours: Map<string, string[]>) => {
      if (!list.length) return
      const desired = list.map((n, idx) => {
        const ns = (neighbours.get(n.id) || []).filter(id => y.has(id))
        return { n, idx, d: ns.length ? ns.reduce((t, id) => t + y.get(id)!, 0) / ns.length : y.get(n.id)! }
      }).sort((a, b) => a.d - b.d || a.idx - b.idx)
      const placed: number[] = []
      desired.forEach((it, k) => placed.push(k === 0 ? it.d : Math.max(it.d, placed[k - 1] + 1)))
      const shift = desired.reduce((t, it, k) => t + (it.d - placed[k]), 0) / desired.length
      desired.forEach((it, k) => y.set(it.n.id, placed[k] + shift))
    }
    if (routes.length) {
      const nbr = new Map<string, string[]>()
      flowEdges.forEach(e => { nbr.set(e.from, [...(nbr.get(e.from) || []), e.to]); nbr.set(e.to, [...(nbr.get(e.to) || []), e.from]) })
      const scopeOf = new Map<string, string>()
      group.edges.forEach(e => { if (e.relation === 'BelongsToScope') scopeOf.set(e.from, e.to) })
      const firstSeen = new Map<string, number>()
      routes.forEach((r, i) => { const k = scopeOf.get(r.id) || ''; if (!firstSeen.has(k)) firstSeen.set(k, i) })
      const ordered = routes.map((r, i) => ({ r, i })).sort((a, b) => firstSeen.get(scopeOf.get(a.r.id) || '')! - firstSeen.get(scopeOf.get(b.r.id) || '')! || a.i - b.i).map(o => o.r)
      const owned = new Map<string, string[]>()
      const taken = new Set<string>()
      ordered.forEach(r => {
        const q = [r.id], mine: string[] = []
        while (q.length) {
          const cur = q.shift()!
          for (const nx of nbr.get(cur) || []) {
            if (taken.has(nx) || ci.get(nx)! <= ci.get(cur)!) continue
            taken.add(nx); mine.push(nx); q.push(nx)
          }
        }
        owned.set(r.id, mine)
      })
      let cursor = 0
      ordered.forEach(r => {
        const byCol = new Map<number, string[]>()
        owned.get(r.id)!.forEach(id => byCol.set(ci.get(id)!, [...(byCol.get(ci.get(id)!) || []), id]))
        const h = Math.max(1, ...[...byCol.values()].map(a => a.length))
        const center = cursor + (h - 1) / 2
        y.set(r.id, center)
        byCol.forEach(ids => ids.forEach((id, k) => y.set(id, center - (ids.length - 1) / 2 + k)))
        cursor += h + 0.35
      })
      // Anything not reached from a route (orphans) gets its own rows at the bottom.
      flow.filter(n => !y.has(n.id) && ci.get(n.id)! > ci.get(routes[0].id)!).forEach(n => { y.set(n.id, cursor); cursor += 1 })
      // Columns left of routes (scopes): centre on their routes, then separate overlaps.
      flow.filter(n => !y.has(n.id)).forEach((n, k) => y.set(n.id, cursor + k))
      used.forEach(c => { const list = cols.get(c)!; if (list.some(n => n.kind !== 'Route' && ci.get(n.id)! < ci.get(routes[0].id)!)) place(list, right) })
    } else {
      used.forEach(c => cols.get(c)!.forEach((n, r) => y.set(n.id, r)))
      for (let pass = 0; pass < 4; pass++) {
        for (let k = 1; k < used.length; k++) place(cols.get(used[k])!, left)
        for (let k = used.length - 2; k >= 0; k--) place(cols.get(used[k])!, right)
      }
    }
    const ys = [...y.values()], minY = ys.length ? Math.min(...ys) : 0, maxY = ys.length ? Math.max(...ys) : 0
    // Column widths follow the longest label so routes and handlers are readable in full.
    const widths = used.map(c => Math.min(420, Math.max(150, Math.max(...cols.get(c)!.map(n => labelOf(n).length)) * CHAR_W + 26)))
    const xs: number[] = []
    widths.reduce((x, w, i) => { xs[i] = x; return x + w + COL_GAP }, PAD)
    const pos = new Map<string, { x: number; y: number; w: number }>()
    flow.forEach(n => { const i = ci.get(n.id)!; pos.set(n.id, { x: xs[i], y: PAD + 22 + (y.get(n.id)! - minY) * ROW_H, w: widths[i] }) })
    const hubNodes = group.nodes.filter(n => hubs.has(n.id)).sort((a, b) => (deg.get(b.id) || 0) - (deg.get(a.id) || 0))
    return {
      pos, flow, flowEdges, hubNodes, deg,
      width: Math.max(300, (xs.length ? xs[xs.length - 1] + widths[widths.length - 1] : PAD) + PAD),
      height: PAD * 2 + 22 + (maxY - minY) * ROW_H + NODE_H,
      headers: used.map((c, i) => ({ x: xs[i], name: COLUMN_TITLES[c] || 'Other' })),
    }
  }, [group])
  const node = group.nodes.find(n => n.id === selected)
  const related = new Set<string>()
  if (selected) group.edges.forEach(e => { if (e.from === selected) related.add(e.to); if (e.to === selected) related.add(e.from) })
  const dim = (id: string) => !!selected && id !== selected && !related.has(id)
  const nodeEdges = node ? group.edges.filter(e => e.from === node.id || e.to === node.id) : []
  const toggle = (id: string) => setSelected(selected === id ? null : id)
  return <>
    {layout.hubNodes.length > 0 && <div className="arg-hubs">
      <span className="arg-hubs-label">Shared across many routes · select one to highlight where it applies</span>
      <div>{layout.hubNodes.map(n => <button type="button" key={n.id} className={`arg-hub ${kindInfo(n.kind).tone}${selected === n.id ? ' selected' : ''}`} aria-pressed={selected === n.id} onClick={() => toggle(n.id)} title={`${n.kind}: ${n.label}`}>
        <b>{clip(String(n.label), 44)}</b><small>{n.file ? `${n.file.split('/').pop()}${n.line ? `:${n.line}` : ''} · ` : ''}{layout.deg.get(n.id)} links</small></button>)}</div>
    </div>}
    <div className="arg-tools" role="group" aria-label="Graph zoom">
      <button type="button" onClick={() => setZoom(z => Math.max(0.3, +(z - 0.15).toFixed(2)))} aria-label="Zoom out" disabled={zoom <= 0.3}>−</button>
      <span aria-live="polite">{Math.round(zoom * 100)}%</span>
      <button type="button" onClick={() => setZoom(z => Math.min(2, +(z + 0.15).toFixed(2)))} aria-label="Zoom in" disabled={zoom >= 2}>+</button>
      <button type="button" onClick={() => { const w = scrollRef.current?.clientWidth || layout.width; setZoom(Math.max(0.3, Math.min(1, +((w - 8) / layout.width).toFixed(2)))); scrollRef.current?.scrollTo({ left: 0 }) }}>Fit width</button>
      <button type="button" onClick={() => setZoom(1)} disabled={zoom === 1}>100%</button>
      <small>Drag to pan</small>
    </div>
    <div className="arg-scroll" ref={scrollRef}
      onPointerDown={e => { if ((e.target as Element).closest('.arg-node')) return; pan.current = { x: e.clientX, y: e.clientY, left: e.currentTarget.scrollLeft, top: e.currentTarget.scrollTop }; e.currentTarget.setPointerCapture(e.pointerId); e.currentTarget.classList.add('panning') }}
      onPointerMove={e => { const p = pan.current; if (!p) return; e.currentTarget.scrollLeft = p.left - (e.clientX - p.x); e.currentTarget.scrollTop = p.top - (e.clientY - p.y) }}
      onPointerUp={e => { pan.current = null; e.currentTarget.classList.remove('panning') }}
      onPointerCancel={e => { pan.current = null; e.currentTarget.classList.remove('panning') }}>
      <svg role="img" aria-label={`Authorization graph for ${group.title}`} width={layout.width * zoom} height={layout.height * zoom} viewBox={`0 0 ${layout.width} ${layout.height}`}>
        {layout.headers.map(h => <text key={h.x} x={h.x} y={PAD} className="arg-colhead">{clip(h.name, 40)}</text>)}
        {layout.flowEdges.map((e, i) => {
          const a = layout.pos.get(e.from)!, b = layout.pos.get(e.to)!, r = relInfo(e.relation)
          const forward = b.x >= a.x
          const x1 = forward ? a.x + a.w : a.x, x2 = forward ? b.x : b.x + b.w
          const y1 = a.y + NODE_H / 2, y2 = b.y + NODE_H / 2, mx = (x1 + x2) / 2
          const faded = !!selected && e.from !== selected && e.to !== selected
          return <path key={i} d={`M${x1} ${y1}C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`} className={`arg-edge ${r.tone}${r.dashed ? ' dashed' : ''}${faded ? ' faded' : ''}${selected && !faded ? ' lit' : ''}`} markerEnd="url(#arg-arrow)"><title>{e.relation}</title></path>
        })}
        {layout.flow.map(n => {
          const p = layout.pos.get(n.id)!, k = kindInfo(n.kind), full = labelOf(n)
          return <g key={n.id} className={`arg-node ${k.tone}${selected === n.id ? ' selected' : ''}${dim(n.id) ? ' faded' : ''}${related.has(n.id) && layout.hubNodes.some(h => h.id === selected) ? ' lit' : ''}`} transform={`translate(${p.x} ${p.y})`} tabIndex={0} role="button" aria-label={`${n.kind}: ${full}`} aria-pressed={selected === n.id}
            onClick={() => toggle(n.id)} onKeyDown={ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggle(n.id) } }}>
            <rect width={p.w} height={NODE_H} rx={6} />
            <text x={9} y={19}>{clip(full, Math.floor((p.w - 18) / CHAR_W))}</text>
            <title>{`${n.kind}: ${full}${n.file ? `\n${n.file}${n.line ? `:${n.line}` : ''}` : ''}`}</title>
          </g>
        })}
      </svg>
    </div>
    <div className="arg-detail" aria-live="polite">
      {node ? <>
        <span>{node.kind}</span><strong>{labelOf(node)}</strong>
        {node.file && <small>{node.file}{node.line ? `:${node.line}` : ''}</small>}
        <ul>{nodeEdges.slice(0, showAll ? 500 : 8).map((e, i) => {
          const other = group.nodes.find(n => n.id === (e.from === node.id ? e.to : e.from))
          return <li key={i}>{e.from === node.id ? '→' : '←'} <b>{e.relation}</b> {other ? clip(other.label, 60) : ''}</li>
        })}</ul>
        {nodeEdges.length > 8 && <button type="button" className="text-link" onClick={() => setShowAll(v => !v)}>{showAll ? 'Show fewer' : `Show all ${nodeEdges.length} relations`}</button>}
      </> : <small className="muted">Select a node to highlight its relations.</small>}
    </div>
  </>
}

export function ArgGraph({ graph }: { graph?: ArgGraphData }) {
  const [visible, setVisible] = useState(PAGE)
  const [query, setQuery] = useState('')
  const [opened, setOpened] = useState<Set<string>>(new Set())
  const built = useMemo(() => (graph && Array.isArray(graph.nodes) && Array.isArray(graph.edges) ? buildGroups(graph) : null), [graph])
  if (!built) return null
  const q = query.trim().toLowerCase()
  const filtered = q ? built.groups.filter(g => g.title.toLowerCase().includes(q) || g.nodes.some(n => String(n.label).toLowerCase().includes(q))) : built.groups
  const shown = filtered.slice(0, visible)
  return (
    <section className="arg-graph" aria-label="Authorization relationship graph">
      <div className="archer-results-heading">
        <div><p className="eyebrow">06 / AUTHORIZATION RELATIONSHIP GRAPH</p><h2>How routes<br /><em>connect.</em></h2></div>
        <span className="muted">{built.nodeCount} nodes · {built.edgeCount} edges · {built.groups.length} group{built.groups.length === 1 ? '' : 's'}</span>
      </div>
      {built.nodeCount === 0 ? <p className="muted">The analyzer returned no graph nodes for this snapshot.</p> : <>
        <svg width="0" height="0" aria-hidden="true" style={{ position: 'absolute' }}><defs><marker id="arg-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L8 4L0 8z" className="arg-arrowhead" /></marker></defs></svg>
        <div className="arg-legend" aria-label="Legend">
          <span className="arg-key observed">Observed enforcement</span>
          <span className="arg-key potential">Potential evidence (not authorization)</span>
          <span className="arg-key unresolved">Unresolved</span>
          <span className="arg-key finding">Potential drift finding</span>
          <span className="arg-key structure">Structure</span>
        </div>
        {built.groups.length > 3 && <input className="arg-search" type="search" placeholder="Filter groups by file or route…" value={query} aria-label="Filter graph groups" onChange={e => { setQuery(e.target.value); setVisible(PAGE) }} />}
        <div className="arg-groups">
          {shown.map((g, i) => {
            const startOpen = built.groups.length <= 2 || (!q && i === 0 && built.groups.length <= 4)
            return (
              <details className="arg-group" key={g.key} open={startOpen || undefined} onToggle={e => { if ((e.currentTarget as HTMLDetailsElement).open) setOpened(prev => (prev.has(g.key) ? prev : new Set(prev).add(g.key))) }}>
                <summary><strong>{g.title}</strong><small>{g.routes} route{g.routes === 1 ? '' : 's'}{g.findings ? ` · ${g.findings} finding${g.findings === 1 ? '' : 's'}` : ''}{g.unresolved ? ` · ${g.unresolved} unresolved` : ''}</small></summary>
                {(startOpen || opened.has(g.key)) && <GroupGraph group={g} />}
              </details>
            )
          })}
          {filtered.length === 0 && <p className="muted">No groups match that filter.</p>}
        </div>
        {filtered.length > visible && <button type="button" className="button secondary" onClick={() => setVisible(v => v + PAGE)}>Show more groups ({filtered.length - visible} left)</button>}
      </>}
    </section>
  )
}
