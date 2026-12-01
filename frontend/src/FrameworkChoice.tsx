import React, { useEffect, useId, useRef, useState } from 'react'
import { SUPPORTED_FRAMEWORKS, frameworkLabel, type FrameworkScan } from './ZeroRoutesNotice'

// The frameworks the engine can read, in the order it lists them. An empty selection means "auto":
// the engine reads every supported framework and each file as the framework it actually uses.
export const FRAMEWORK_ORDER = SUPPORTED_FRAMEWORKS

const order = (names: string[]) => FRAMEWORK_ORDER.filter(name => names.includes(name))

/** What the uploaded Cargo.toml files declare, before anything is analysed. A hint only: the engine
 *  reads the source, and a project that depends on a framework indirectly may not list it here. */
function detectionSummary(scan: FrameworkScan | null): React.ReactNode {
  if (!scan) return 'Reading Cargo manifests…'
  if (!scan.manifests) return 'No Cargo.toml selected — Archer will inspect supported source patterns.'
  if (!scan.frameworks.length) return 'No web framework dependency found in Cargo.toml.'
  const supported = scan.frameworks.filter(name => FRAMEWORK_ORDER.includes(name))
  const unsupported = scan.frameworks.filter(name => !FRAMEWORK_ORDER.includes(name))
  return <>{supported.length ? supported.map(name => <span className="framework-chip supported" key={name}>{frameworkLabel(name)}</span>) : null}{unsupported.map(name => <span className="framework-chip unsupported" key={name} title="Archer cannot read routes from this framework yet">{frameworkLabel(name)} · not analysed yet</span>)}</>
}

export function DetectedFrameworks({ scan }: { scan: FrameworkScan | null }) {
  return <div className="framework-detected" aria-label="Detected frameworks"><small>DETECTED</small><div>{detectionSummary(scan)}</div></div>
}

/** Optional override. Collapsed and on Auto by default; a developer who knows better can restrict the
 *  analysis to some frameworks. A framework left out is not read, so its routes are not reported. */
export function FrameworkOverride({ value, scan, onChange }: { value: string[]; scan: FrameworkScan | null; onChange: (next: string[]) => void }) {
  const [open, setOpen] = useState(false)
  const [manualMemory, setManualMemory] = useState<string[]>([])
  const trigger = useRef<HTMLButtonElement>(null)
  const expansionId = useId()
  const custom = value.length > 0
  const detected = order(scan?.frameworks ?? [])
  const toggle = (name: string) => {
    if (value.includes(name) && value.length === 1) return
    const next = order(value.includes(name) ? value.filter(item => item !== name) : [...value, name])
    setManualMemory(next)
    onChange(next)
  }
  const missing = value.filter(name => scan?.manifests && !scan.frameworks.includes(name))
  const selectionLabel = !custom ? 'Auto-detect' : value.length === 1 ? `Only ${frameworkLabel(value[0])}` : `${frameworkLabel(value[0])} + ${value.length - 1}`
  const enableManual = () => {
    const next = manualMemory.length ? manualMemory : (detected.length ? detected : [...FRAMEWORK_ORDER])
    setManualMemory(next)
    onChange(next)
  }
  const selectAuto = () => { if (value.length) setManualMemory(value); onChange([]) }

  useEffect(() => {
    if (!open) return
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); trigger.current?.focus() } }
    document.addEventListener('keydown', closeOnEscape)
    return () => document.removeEventListener('keydown', closeOnEscape)
  }, [open])

  return (
    <section className="framework-override" aria-label="Framework configuration">
      <div className="framework-configuration-heading"><span>FRAMEWORK CONFIGURATION</span><b>{custom ? 'MANUAL' : 'AUTO-DETECT'}</b></div>
      <div className="framework-detection-row"><span>Detected framework</span><div>{detectionSummary(scan)}</div></div>
      <div className="framework-selection-row"><div><strong>Framework selection</strong><small>{custom ? 'Only selected frameworks will be sent to Archer.' : 'Archer will use the framework patterns it finds in the source.'}</small></div><button ref={trigger} className="framework-select-trigger" type="button" aria-expanded={open} aria-controls={expansionId} onClick={() => setOpen(current => !current)}>{selectionLabel} <span aria-hidden="true">▾</span></button></div>
      <div id={expansionId} className={`framework-override-expansion${open ? ' open' : ''}`} aria-hidden={!open}><div><div className="framework-override-menu" aria-label="Framework selection configuration">
        <section className="framework-mode-zone"><p>ANALYSIS MODE</p><div role="radiogroup" aria-label="Analysis mode"><label className={!custom ? 'selected' : ''}><input type="radio" name="framework-mode" disabled={!open} checked={!custom} onChange={selectAuto}/><span><b>Auto-detect</b><small>Recommended</small></span></label><label className={custom ? 'selected' : ''}><input type="radio" name="framework-mode" disabled={!open} checked={custom} onChange={enableManual}/><span><b>Only these frameworks</b><small>Choose which supported frameworks Archer reads.</small></span></label></div></section>
        <section className={`framework-supported-zone${custom ? '' : ' disabled'}`} aria-disabled={!custom}><p>SUPPORTED FRAMEWORKS</p><div className="framework-options" role="group" aria-label="Supported frameworks">{FRAMEWORK_ORDER.map(name => { const detectedHere=scan?.frameworks.includes(name); return <label key={name}><input type="checkbox" checked={value.includes(name)} disabled={!open || !custom || (value.includes(name) && value.length === 1)} onChange={() => toggle(name)}/><span>{frameworkLabel(name)}</span>{scan?.manifests ? <em>{detectedHere ? 'DETECTED' : 'NOT DETECTED'}</em> : null}</label> })}</div>{custom && missing.length > 0 && <p className="framework-warning">⚠ Cargo.toml does not list {missing.map(frameworkLabel).join(', ')}. This is advisory; source files may still use it.</p>}</section>
        <p className="framework-execution-summary">{custom ? 'Archer will analyze files matching the selected frameworks.' : 'Archer will inspect the repository using its supported framework detection.'}</p>
      </div></div></div>
    </section>
  )
}

/** After the run: what was actually analysed, so an empty result is never mistaken for a clean one. */
export function FrameworksAnalysed({ analysed, mode }: { analysed?: string[]; mode?: string }) {
  if (!analysed?.length) return null
  return <p className="framework-note framework-used">
    {mode === 'manual' ? 'Restricted to' : 'Auto-detected from'} {analysed.map(frameworkLabel).join(', ')}.
  </p>
}
