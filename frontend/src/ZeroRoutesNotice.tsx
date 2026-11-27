import React from 'react'

export type FrameworkScan = { frameworks: string[]; manifests: number }

const WEB_FRAMEWORKS = ['actix-web', 'axum', 'rocket', 'warp', 'poem', 'tide', 'salvo', 'gotham', 'rouille']

// Reads Cargo.toml text for web-framework dependencies. Lexical only: it names what the manifest
// declares and never claims anything about the code.
export function detectFrameworks(manifests: string[]): FrameworkScan {
  const found = new Set<string>()
  manifests.forEach(text => WEB_FRAMEWORKS.forEach(name => {
    const escaped = name.replace(/-/g, '\\-')
    if (new RegExp(`^\\s*${escaped}\\s*(=|\\.)`, 'm').test(text) || new RegExp(`^\\[[\\w.-]*dependencies\\.${escaped}\\]`, 'm').test(text)) found.add(name)
  }))
  return { frameworks: [...found], manifests: manifests.length }
}

// Shown when an analysis extracted no routes, so "0" is never mistaken for a clean result.
export function ZeroRoutesNotice({ scan, filesScanned, parseErrors }: { scan: FrameworkScan | null; filesScanned: number; parseErrors: number }) {
  const others = scan?.frameworks.filter(name => name !== 'actix-web') || []
  const hasActix = !!scan?.frameworks.includes('actix-web')
  let title: string, body: string
  if (hasActix) {
    title = 'Actix-Web found, but no routes were extracted'
    body = 'Cargo.toml declares actix-web, but Archer found no route registrations it can follow. Routes may be registered through macros or modules it does not model, live in a workspace crate that was not uploaded, or sit in files that failed to parse.'
  } else if (others.length) {
    title = `This project uses ${others.join(', ')}, which Archer does not analyse yet`
    body = 'Archer currently analyses Actix-Web services only. Routes defined with other frameworks are not read, so an empty result says nothing about this project.'
  } else if (scan && scan.manifests > 0) {
    title = 'No web framework dependency found'
    body = 'None of the uploaded Cargo.toml files declare a supported web framework. This looks like a library, command-line tool or other non-web crate, so there are no HTTP routes to analyse.'
  } else {
    title = 'No routes were found'
    body = 'No Cargo.toml was uploaded to identify the framework. Archer analyses Rust services built on Actix-Web; choose the service folder that contains its Cargo.toml.'
  }
  return (
    <section className="zero-routes" role="note">
      <span>NOTHING TO ANALYSE</span>
      <strong>{title}</strong>
      <p>{body}</p>
      <small>{filesScanned} Rust file{filesScanned === 1 ? '' : 's'} scanned{parseErrors ? ` · ${parseErrors} could not be parsed` : ' · no parse errors'}. Zero routes means nothing was assessed. It is not evidence that the code is secure.</small>
    </section>
  )
}
