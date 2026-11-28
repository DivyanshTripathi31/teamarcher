import React from 'react'
import { SUPPORTED_FRAMEWORKS, frameworkLabel, type FrameworkScan } from './ZeroRoutesNotice'

// The frameworks the engine can read, in the order it lists them. An empty selection means "auto":
// the engine reads every supported framework and each file as the framework it actually uses.
export const FRAMEWORK_ORDER = SUPPORTED_FRAMEWORKS

const order = (names: string[]) => FRAMEWORK_ORDER.filter(name => names.includes(name))

/** What the uploaded Cargo.toml files declare, before anything is analysed. A hint only: the engine
 *  reads the source, and a project that depends on a framework indirectly may not list it here. */
export function DetectedFrameworks({ scan }: { scan: FrameworkScan | null }) {
  let body: React.ReactNode
  if (!scan) {
    body = <span className="framework-note">Reading Cargo manifests…</span>
  } else if (!scan.manifests) {
    body = <span className="framework-note">No Cargo.toml selected. Archer detects the framework from the source files.</span>
  } else if (!scan.frameworks.length) {
    body = <span className="framework-note">No web framework dependency found in Cargo.toml.</span>
  } else {
    const supported = scan.frameworks.filter(name => FRAMEWORK_ORDER.includes(name))
    const unsupported = scan.frameworks.filter(name => !FRAMEWORK_ORDER.includes(name))
    body = <>
      {supported.map(name => <span className="framework-chip supported" key={name}>{frameworkLabel(name)}</span>)}
      {unsupported.map(name => <span className="framework-chip unsupported" key={name} title="Archer cannot read routes from this framework yet">{frameworkLabel(name)} · not analysed yet</span>)}
    </>
  }
  return <div className="framework-detected" aria-label="Detected frameworks"><small>DETECTED</small><div>{body}</div></div>
}

/** Optional override. Collapsed and on Auto by default; a developer who knows better can restrict the
 *  analysis to some frameworks. A framework left out is not read, so its routes are not reported. */
export function FrameworkOverride({ value, scan, onChange }: { value: string[]; scan: FrameworkScan | null; onChange: (next: string[]) => void }) {
  const custom = value.length > 0
  const detected = order(scan?.frameworks ?? [])
  const toggle = (name: string) => onChange(order(value.includes(name) ? value.filter(item => item !== name) : [...value, name]))
  const missing = value.filter(name => scan?.manifests && !scan.frameworks.includes(name))
  return (
    <details className="framework-override">
      <summary><span>Frameworks</span><b>{custom ? `${order(value).map(frameworkLabel).join(', ')} only` : 'Auto'}</b></summary>
      <div className="framework-override-body">
        <label><input type="radio" name="framework-mode" checked={!custom} onChange={() => onChange([])} /> <span>Auto-detect <em>(recommended)</em></span></label>
        <label><input type="radio" name="framework-mode" checked={custom} onChange={() => onChange(detected.length ? detected : [...FRAMEWORK_ORDER])} /> <span>Only these frameworks</span></label>
        {custom && <div className="framework-options" role="group" aria-label="Frameworks to analyse">
          {FRAMEWORK_ORDER.map(name => (
            <label key={name}><input type="checkbox" checked={value.includes(name)} onChange={() => toggle(name)} /> <span>{frameworkLabel(name)}</span></label>
          ))}
        </div>}
        <p className="framework-note">{custom
          ? 'Files that use a framework you leave out are not read, so their routes are not reported.'
          : 'Archer reads every supported framework and treats each file as the framework it uses.'}</p>
        {custom && missing.length > 0 && <p className="framework-note warn">Cargo.toml does not list {missing.map(frameworkLabel).join(', ')}.</p>}
      </div>
    </details>
  )
}

/** After the run: what was actually analysed, so an empty result is never mistaken for a clean one. */
export function FrameworksAnalysed({ analysed, mode }: { analysed?: string[]; mode?: string }) {
  if (!analysed?.length) return null
  return <p className="framework-note framework-used">
    {mode === 'manual' ? 'Restricted to' : 'Auto-detected from'} {analysed.map(frameworkLabel).join(', ')}.
  </p>
}
