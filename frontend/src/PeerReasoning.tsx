import React, { useMemo, useState } from 'react'

type RouteLike = { method: string; path: string; file: string; line: number; authorized?: boolean }
export type PeerGroupLike<R extends RouteLike> = { id: string; description: string; routes: R[] }
export type InvariantLike = { peer_group_id: string; description: string; total_routes: number; routes_with_authorization: number; routes_without_authorization: number; evidence_patterns: string[]; strength: string }
export type FindingLike<R extends RouteLike> = { peer_group_id: string; invariant: InvariantLike; suspicious_route: R }

const PAGE = 20
const sameRoute = (a: RouteLike, b: RouteLike) => a.method === b.method && a.path === b.path && a.file === b.file && a.line === b.line

type Filter = 'all' | 'invariant' | 'finding'

export function PeerGroupReasoning<R extends RouteLike>({ groups, invariants, findings, renderRoute }: {
  groups: PeerGroupLike<R>[]
  invariants: InvariantLike[]
  findings: FindingLike<R>[]
  renderRoute: (route: R, flagged: boolean, key: string) => React.ReactNode
}) {
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [visible, setVisible] = useState(PAGE)
  const [opened, setOpened] = useState<Set<string>>(new Set())

  const rows = useMemo(() => {
    const invariantOf = new Map(invariants.map(i => [i.peer_group_id, i]))
    const findingsOf = new Map<string, FindingLike<R>[]>()
    findings.forEach(f => findingsOf.set(f.peer_group_id, [...(findingsOf.get(f.peer_group_id) || []), f]))
    return groups.map(group => {
      const groupFindings = findingsOf.get(group.id) || []
      return { group, groupFindings, invariant: invariantOf.get(group.id) || groupFindings[0]?.invariant }
    }).sort((a, b) =>
      b.groupFindings.length - a.groupFindings.length
      || Number(!!b.invariant) - Number(!!a.invariant)
      || b.group.routes.length - a.group.routes.length
      || a.group.id.localeCompare(b.group.id, undefined, { numeric: true }))
  }, [groups, invariants, findings])

  const withInvariant = rows.filter(r => r.invariant)
  const withFinding = rows.filter(r => r.groupFindings.length)
  const q = query.trim().toLowerCase()
  const filtered = rows.filter(r =>
    (filter === 'all' || (filter === 'invariant' && r.invariant) || (filter === 'finding' && r.groupFindings.length))
    && (!q || r.group.id.toLowerCase().includes(q) || r.group.description.toLowerCase().includes(q) || r.group.routes.some(x => x.path.toLowerCase().includes(q))))
  const shown = filtered.slice(0, visible)

  return (
    <details className="archer-reasoning report-dropdown">
      <summary className="report-dropdown-summary">
        <div className="archer-results-heading">
          <div><p className="eyebrow">05 / PEER-GROUP REASONING</p><h2>Patterns in<br /><em>context.</em></h2></div>
          <span className="muted">{groups.length} peer group{groups.length === 1 ? '' : 's'} · {invariants.length} invariant{invariants.length === 1 ? '' : 's'}</span>
        </div>
        <span className="dropdown-chevron" aria-hidden="true">▾</span>
      </summary>
      <div className="reasoning-flow"><span>Routes</span><b>→</b><span>Peer groups</span><b>→</b><span>Invariants</span><b>→</b><span>Potential drift</span></div>

      <section className="invariant-summary" aria-label="Inferred invariants">
        <h3>Inferred invariants <small>{invariants.length}</small></h3>
        {withInvariant.length === 0
          ? <p className="muted">No invariant was inferred. An invariant needs a peer group whose routes share a recognised, verified authorization pattern; peer groups on their own are only structural similarity. This is not evidence that the routes are unprotected.</p>
          : <div className="invariant-cards">{withInvariant.map(({ group, invariant, groupFindings }) => invariant && (
            <article key={group.id} className="invariant-card">
              <span>{group.id} · {invariant.strength} · {group.routes.length} route{group.routes.length === 1 ? '' : 's'}{groupFindings.length ? ` · ${groupFindings.length} finding${groupFindings.length === 1 ? '' : 's'}` : ''}</span>
              <p>{invariant.description}</p>
              <b>{invariant.routes_with_authorization} of {invariant.total_routes} routes have recognised authorization evidence · {invariant.routes_without_authorization} without</b>
              {invariant.evidence_patterns?.length > 0 && <div className="invariant-patterns"><small>Observed peer patterns</small>{invariant.evidence_patterns.map(p => <code key={p}>{p}</code>)}</div>}
              <small className="invariant-routes">{group.routes.slice(0, 4).map(r => `${r.method} ${r.path}`).join(' · ')}{group.routes.length > 4 ? ` · +${group.routes.length - 4} more` : ''}</small>
            </article>))}</div>}
      </section>

      <section aria-label="Peer groups">
        <h3>Peer groups <small>{groups.length}</small></h3>
        <div className="verdict-filters" role="group" aria-label="Filter peer groups">
          <button type="button" className={`verdict-filter${filter === 'all' ? ' active' : ''}`} aria-pressed={filter === 'all'} onClick={() => { setFilter('all'); setVisible(PAGE) }}>All <b>{rows.length}</b></button>
          {withInvariant.length > 0 && <button type="button" className={`verdict-filter${filter === 'invariant' ? ' active' : ''}`} aria-pressed={filter === 'invariant'} onClick={() => { setFilter(filter === 'invariant' ? 'all' : 'invariant'); setVisible(PAGE) }}>With invariant <b>{withInvariant.length}</b></button>}
          {withFinding.length > 0 && <button type="button" className={`verdict-filter${filter === 'finding' ? ' active' : ''}`} aria-pressed={filter === 'finding'} onClick={() => { setFilter(filter === 'finding' ? 'all' : 'finding'); setVisible(PAGE) }}>With finding <b>{withFinding.length}</b></button>}
        </div>
        {rows.length > 8 && <input className="arg-search" type="search" placeholder="Filter groups by route or description…" value={query} aria-label="Filter peer groups" onChange={e => { setQuery(e.target.value); setVisible(PAGE) }} />}
        <div className="reasoning-groups">
          {shown.map(({ group, invariant, groupFindings }) => {
            const authorizedCount = group.routes.filter(r => r.authorized).length
            return (
              <details className="reasoning-group" key={group.id} onToggle={e => { if ((e.currentTarget as HTMLDetailsElement).open) setOpened(prev => (prev.has(group.id) ? prev : new Set(prev).add(group.id))) }}>
                <summary>
                  <span>{group.id}</span>
                  <strong title={group.description}>{group.description.length > 190 ? `${group.description.slice(0, 189)}…` : group.description}</strong>
                  <small>
                    {invariant && <em className="group-badge invariant">Invariant · {invariant.strength}</em>}
                    {groupFindings.length > 0 && <em className="group-badge finding">{groupFindings.length} finding{groupFindings.length === 1 ? '' : 's'}</em>}
                    {group.routes.length} routes
                  </small>
                </summary>
                {opened.has(group.id) && <div className="reasoning-group-body">
                  {group.description.length > 190 && <p className="muted group-description">{group.description}</p>}
                  {invariant
                    ? <div className="reasoning-invariant"><span>INFERRED AUTHORIZATION INVARIANT · {invariant.strength}</span><p>{invariant.description}</p><b>{invariant.routes_with_authorization} of {invariant.total_routes} routes have recognised authorization evidence · {invariant.routes_without_authorization} without</b>{invariant.evidence_patterns?.length > 0 && <div className="invariant-patterns"><small>Observed peer patterns</small>{invariant.evidence_patterns.map(p => <code key={p}>{p}</code>)}</div>}</div>
                    : <p className="muted">No invariant was inferred for this group: its routes do not share a verified authorization pattern ({authorizedCount} of {group.routes.length} route{group.routes.length === 1 ? '' : 's'} carry recognised evidence). This does not establish whether they are protected.</p>}
                  <div className="reasoning-routes">{group.routes.map((route, i) => renderRoute(route, groupFindings.some(f => sameRoute(f.suspicious_route, route)), `${route.file}-${route.line}-${i}`))}</div>
                </div>}
              </details>
            )
          })}
          {filtered.length === 0 && <p className="muted">No peer groups match.</p>}
        </div>
        {filtered.length > visible && <button type="button" className="button secondary" onClick={() => setVisible(v => v + PAGE)}>Show more groups ({filtered.length - visible} left)</button>}
      </section>
    </details>
  )
}
