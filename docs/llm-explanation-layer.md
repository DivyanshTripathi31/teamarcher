# LLM explanation layer (future scope)

**Status: not implemented. Deferred by decision.** Nothing in this document is built, and no model provider, API key, network call or explanation endpoint exists in the portal or the engine.

Today the report page shows a disabled **Explain findings · Coming soon** button, and the engine's analysis results carry `llm_enabled: false`. The analysis is fully deterministic. This page records the agreed design so it can be picked up later without re-deriving it.

## Current state

- The portal path is React → FastAPI `POST /api/archer/analyze` → Archer CLI (`--json`) → report back to the browser. The Rust `archer-api` is a separate service and is not used by the portal.
- `archer-starter/src/api/explanation.rs` defines only a Rust trait (`ExplanationProvider`), a privacy-projected evidence type and a separate `ExplanationSupplement` (`summary`, `evidence_references`, `limitations`). No provider implements it.
- Related engine docs: `archer-starter/docs/frontend-integration.md` (LLM explanation boundary) and `archer-starter/docs/backend.md` (LLM extension boundary).

## Principles (non-negotiable)

1. **The deterministic report stays authoritative.** Generated prose is stored, shown and downloaded separately and is always labelled AI-generated.
2. **Never upgrade evidence.** An exploratory review observation must not be presented as a confirmed finding, and no finding may be invented when the findings list is empty.
3. **No verdicts.** The explanation must not call a repository "secure" or "vulnerable". Zero findings, especially with zero compared routes, is not proof of security.
4. **Repository text is untrusted.** Route paths, symbols and file names are data, never instructions.
5. **Opt-in and consented.** Disabled by default, with explicit per-run user consent naming what is sent.

## Recommended architecture

Implement the layer in **FastAPI (Python)**, because the portal only talks to FastAPI and auth already lives there. Leave the Rust trait unchanged.

```
React ── POST /api/archer/explain {analysis_id} ──▶ FastAPI (admin auth)
                                                      1. load cached report
                                                      2. build evidence pack
                                                      3. call model (server-side key)
                                                      4. validate output
◀── ExplanationSupplement (separate from report) ◀────┘
```

- **Short-lived report cache.** `/analyze` returns an `analysis_id` and keeps the report server-side for about an hour. Explain takes only that ID, so the browser cannot supply fabricated evidence and does not re-upload a large report.
- **Evidence pack.** A compact projection with stable IDs per item (`R12` route, `F3` finding, `G2` peer group). Includes method, path, handler, security status, authorization evidence, peer groups, invariants, findings, review observations and diagnostics. Never includes source code, absolute or temporary paths, or credentials. Large reports send findings and statistics in full and sample routes to stay within a size cap.
- **Prompt-injection defence.** Repository strings go in a JSON data block the system prompt marks as data. The model gets no tools and no web access, strings are length-capped and cleaned, and output is schema-constrained.
- **Output schema.** `summary`; per-finding explanation with review steps and evidence references; `limitations`.
- **Validation.** Every cited ID must exist in the pack, and every finding reference must exist in the report. On failure return a clear "explanation unavailable" result, never partial prose.
- **Model.** Configurable; the default is `claude-sonnet-5-5`. The API key lives only in the server environment and never reaches the browser.

## Privacy and operations

- Off by default: `ARCHER_LLM_ENABLED=false`.
- Per-run consent dialog stating that route paths, handler names and authorization evidence are sent to the provider, and that source code is not.
- Admin-only like Analyze, rate-limited, with a timeout of about 45 s, one retry and a payload size cap.
- Logs record metadata only, never payloads.
- Cache explanations by report hash to control cost. Keep results in the browser session unless a decision is made to persist them.

## Frontend behaviour

- Enable the button only when the server reports the feature as on.
- Consent step, loading state, then a separate "AI-generated explanation" panel with the summary, per-finding notes and limitations.
- Evidence chips scroll to and highlight the referenced route or finding.
- Render all text as plain text (no HTML or markdown). Provide clear error and disabled states.

## Phases

1. **Backend skeleton (no network):** config flag, `analysis_id` cache, evidence-pack builder, provider interface, fake provider, validator, endpoint, tests.
2. **Model provider:** structured output, timeouts and retries.
3. **Frontend:** button, consent dialog, results panel.
4. **Hardening:** injection fixture, evaluation on the benchmark folders, docs.

## Tests to write

- Pack builder: no absolute paths and no source text.
- Validator: rejects unknown or missing references.
- A malicious route-name fixture to check injection handling.
- Mocked-client integration test; all tests run offline by default.
- Evaluation: on the `*_drift` benchmark folders the explanation must mention the flagged route and no others.

## Open decisions (to settle before building)

1. **Provider and key.** Anthropic API with a project-owned key is the assumption.
2. **Data policy.** Whether route paths and handler names may be sent. They are needed for useful output; opaque IDs only gives much weaker explanations.
3. **Scope.** Explain findings only (cheapest, recommended) or also summarise the whole report.
4. **Persistence.** Browser session only (recommended) or stored on the server.
5. **Access.** Admin-only like Analyze (assumed).
