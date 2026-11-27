# Current status

## Implemented and tested

- Canonical Rust analyzer implemented in `archer-starter/src/analyzer.rs`
- CLI JSON-emitting interface implemented in `archer-starter/src/main.rs`
- Rust test suite passes in the current environment (`157 passed, 0 failed`)
- Release build succeeds for the engine (`cargo build --release --locked`); three dead-code warnings and nine `cargo fmt --check` hunks are pre-existing in the committed baseline
- Backend health endpoint responds successfully
- Backend tests pass for the current project scope (`10 passed, 0 failed` for the verified backend subset)
- Frontend production build succeeds
- Analyzer report UI renders structured Rust findings, peer groups, invariants, route evidence, and the six report summary counts
- Sibling Actix-Web `.service(...)` registrations are traversed with scope context restored between siblings
- Authorization-style free-function calls produce typed role, permission, or ownership evidence; authentication-only calls remain weak identity evidence
- Token-validation and access-log helpers such as `verify_access_token` and `check_access_log` are not promoted to permission checks; `access` counts only as the final word of a check helper (`check_access`, `verify_resource_access`)
- Cross-file handler resolution: every free function is indexed by crate and module path, and each route's handler is resolved through local definitions, explicit/renamed/re-exported imports, unambiguous globs, and module-qualified paths (`handlers::x`, `crate::`, `self::`, `super::`)
- Each route reports additive `handler_path` and `handler_resolution` JSON fields; `Ambiguous` and `Unresolved` handlers carry no evidence, and evidence from same-named functions is never merged
- Nested handler functions resolve within their own lexical block, local bindings (`let`, parameters, closure/loop/match/`if let` patterns, block `const`/`static`) shadow handler names in statement order, and functions declared inside a handler body no longer lend it their evidence
- Controlled integration fixture passes through the current release engine CLI and the authenticated `POST /api/archer/analyze` endpoint (HTTP `200`) for all 16 routes, zero parse errors, three peer groups/invariants, and the single expected `GET /api/admin/payments` finding supported by the users, orders, and reports admin routes; structured API report fields match the CLI (see `docs/testing/archer-integration-test-report.md`, section K). The previous engine version also passed through the browser UI
- Frontend clears old reports at scan start and distinguishes zero routes from failed analysis
- Backend binary selection now prefers the release binary and falls back to debug
- Authorization Relationship Graph renderer in the portal (`frontend/src/ArgGraph.tsx`): grouped per project, merged evidence, shared-node chips, text-only labels, no node or edge limits. Verified in headless Chrome against real engine output (`archer-benchmark-20`, `rustrak-main`); not exercised in a full signed-in browser session
- Analysis uploads of up to 5000 files / 45 MB (configurable); a 3200-file, 18.5 MB upload was analysed through the real endpoint in about 3 seconds, and a 5200-file upload was refused with a clear message
- Per-route security verdicts in the route inventory (`frontend/src/RouteInventory.tsx`): Protected, Identity required (unverified), Unverified, or No authorization found, with requirement chips, counts and a filter. The wording only restates the engine's assessment and never claims a route is open or vulnerable. Verified in headless Chrome against real engine output for the Auth0 Actix sample
- Backend now scrubs the temporary upload directory from every string in the report, not only selected fields (a check against the Auth0 sample found 74 leaked occurrences in routes, assessments, diagnostics and evidence fields before this change, and 0 after)
- Engine: a method check such as `claims.validate_permissions(..)` is verified (`Protected`, `Medium` strength) when its result directly selects a rejection branch ending in `Err(..)` among the handler's top-level statements, in either the `if check { .. } else { Err(..) }` or `if !check { return Err(..) }` form; ignored results, nested checks, non-rejecting `else` branches and compound conditions stay unverified. The method body is not inspected, so what it enforces is taken from its name
- Engine: a `.wrap(helper())` call is no longer reported as `UnresolvedMiddleware` when the helper's declared return type is a known response-shaping type (`Cors`, `Logger`, `DefaultHeaders`, `ErrorHandlers`, `Compress`, `NormalizePath`); the `validate_` prefix now counts as an enforcement-check name, so `claims.validate_permissions(..)` is recognized as a permission check

## Implemented but not fully verified

- End-to-end application stack using PostgreSQL and MinIO
- Browser UI with the current engine binary: not rerun since the handler-resolution changes
- Deployment and EC2 startup scripts under `deploy/`
- Benchmark artifact validation against actual fixture data

## Known limitations (observed)

- The engine analyzes Actix-Web only; Axum, Rocket, Warp and library crates (for example `casbin-rs`) produce zero routes
- Extractor-only authentication (a `Claims` parameter) is kept as weak potential evidence, and a recognized check whose failure path cannot be proven stays unresolved enforcement, so such routes report `Unknown` or `Unprotected` in the engine summary rather than verified protection; the portal labels them "Identity required · unverified" or "Unverified"
- Method checks are verified only for the simple top-level `if`/`else` rejection shapes; `match`, `?`-propagated method results, guards inside closures and checks whose body would need to be inspected remain unverified
- The backend prefers the release binary; a stale `target/release/archer` silently omits newer report fields such as `graph`

## In progress

- Documentation alignment between the parent project and the canonical engine
- Benchmark artifact audit and historical result reconciliation

## Not implemented

- A separate Python or JavaScript detector reimplementation
- Benchmark artifact directory or expected fixture set in this checkout
- Verified production deployment against live cloud infrastructure in this environment
- LLM explanation layer: deferred future scope; design in [llm-explanation-layer.md](llm-explanation-layer.md). The Explain findings button is disabled and no model provider is configured

## Blocked

- Benchmark fixture set not present in the current checkout
- Authorization helper recognition remains a name-based heuristic; arbitrary project-specific helper semantics still require review and must not be inferred from missing evidence
- Handler resolution does not model `use` inside function bodies, macro-generated bindings, `#[path]` modules, `impl`-method handlers, or cross-crate workspace dependencies; calls into helper bodies are not followed

## Current judgment

The current engine passes its expected 16-route integration fixture scenario and admin drift finding through the release CLI and the authenticated analysis API. This is synthetic-fixture validation of a single-file repository, not evidence of real-world accuracy or generalization. Production deployment and broader evidence-recognition behavior remain unverified; lack of recognized evidence must not be reported as proof of missing authorization.
