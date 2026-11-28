# Current status

## Implemented and tested

- Canonical Rust analyzer implemented in `archer-starter/src/analyzer.rs`
- CLI JSON-emitting interface implemented in `archer-starter/src/main.rs`
- Rust test suite passes in the current environment (`205 passed, 0 failed`, engine at `5e23ebe`; stable across repeated runs, after two tests that shared one temp directory were fixed)
- Release build succeeds for the engine (`cargo build --release --locked`) with no compiler warnings; `cargo fmt --check` was not re-run, so the earlier note about pre-existing formatting hunks is unverified
- Backend health endpoint responds successfully
- Backend tests pass (`12 passed, 0 failed`, re-run 2026-11-29). Two path-scrubbing tests in `backend/tests/test_archer_report_paths.py` had been failing since the upload-limit change (`ddce305`) because their settings stub lacked `archer_max_files` and `archer_max_total_mb`; the stub now carries the configured defaults
- Frontend production build succeeds
- Analyzer report UI renders structured Rust findings, peer groups, invariants, route evidence, and the six report summary counts
- Sibling Actix-Web `.service(...)` registrations are traversed with scope context restored between siblings
- Authorization-style free-function calls produce typed role, permission, or ownership evidence; authentication-only calls remain weak identity evidence
- Token-validation and access-log helpers such as `verify_access_token` and `check_access_log` are not promoted to permission checks; `access` counts only as the final word of a check helper (`check_access`, `verify_resource_access`)
- Cross-file handler resolution: every free function is indexed by crate and module path, and each route's handler is resolved through local definitions, explicit/renamed/re-exported imports, unambiguous globs, and module-qualified paths (`handlers::x`, `crate::`, `self::`, `super::`)
- Each route reports additive `handler_path` and `handler_resolution` JSON fields; `Ambiguous` and `Unresolved` handlers carry no evidence, and evidence from same-named functions is never merged
- Nested handler functions resolve within their own lexical block, local bindings (`let`, parameters, closure/loop/match/`if let` patterns, block `const`/`static`) shadow handler names in statement order, and functions declared inside a handler body no longer lend it their evidence
- Controlled integration fixture passes through the current release engine CLI and the authenticated `POST /api/archer/analyze` endpoint (HTTP `200`) for all 16 routes, zero parse errors, three peer groups/invariants, and the single expected `GET /api/admin/payments` finding supported by the users, orders, and reports admin routes; structured API report fields match the CLI (see `docs/testing/archer-integration-test-report.md`, section K). The previous engine version also passed through the browser UI; not rerun since the sibling-convention, middleware and extractor changes below
- Frontend clears old reports at scan start and distinguishes zero routes from failed analysis
- Backend binary selection now prefers the release binary and falls back to debug
- Authorization Relationship Graph renderer in the portal (`frontend/src/ArgGraph.tsx`): grouped per project, merged evidence, shared-node chips, text-only labels, no node or edge limits. Verified in headless Chrome against real engine output (`archer-benchmark-20`, `rustrak-main`); not exercised in a full signed-in browser session
- Analysis uploads of up to 5000 files / 45 MB (configurable); a 3200-file, 18.5 MB upload was analysed through the real endpoint in about 3 seconds, and a 5200-file upload was refused with a clear message
- Per-route security verdicts in the route inventory (`frontend/src/RouteInventory.tsx`): Protected, Identity required (unverified), Unverified, or No authorization found, with requirement chips, counts and a filter. The wording only restates the engine's assessment and never claims a route is open or vulnerable. Verified in headless Chrome against real engine output for the Auth0 Actix sample
- Backend now scrubs the temporary upload directory from every string in the report, not only selected fields (a check against the Auth0 sample found 74 leaked occurrences in routes, assessments, diagnostics and evidence fields before this change, and 0 after)
- Engine: a method check such as `claims.validate_permissions(..)` is verified (`Protected`, `Medium` strength) when its result directly selects a rejection branch ending in `Err(..)` among the handler's top-level statements, in either the `if check { .. } else { Err(..) }` or `if !check { return Err(..) }` form; ignored results, nested checks, non-rejecting `else` branches and compound conditions stay unverified. The method body is not inspected, so what it enforces is taken from its name
- Engine: a `.wrap(helper())` call is no longer reported as `UnresolvedMiddleware` when the helper's declared return type is a known response-shaping type (`Cors`, `Logger`, `DefaultHeaders`, `ErrorHandlers`, `Compress`, `NormalizePath`); the `validate_` prefix now counts as an enforcement-check name, so `claims.validate_permissions(..)` is recognized as a permission check
- Engine, peer comparison: same-method, same-scope static sibling routes can form a peer group. Verified policy comparison keeps its rules (two agreeing peers and a strict majority). A lower-confidence pass reports a route with no recognized authorization evidence when two or more comparable peers, and a strict majority, carry the same authorization evidence whose enforcement is unverified; such findings are `Low` confidence, carry a `Weak` invariant, and say the convention is unverified and that absence of evidence is not confirmed absence. This restored the controlled 20-repository benchmark, which scored zero true positives from commit `5309de5` until then (measured 2026-11-29 with an external scorer: TP=5, FP=0, FN=1, precision 100%, recall 83.33%; the fixtures live outside this repository). Tests that asserted the earlier rule were rewritten to the new behavior
- Engine, middleware: an in-crate middleware whose `Transform` impl yields a service whose `call` provably only forwards to the inner service is treated as non-security (syntactic and one-sided: any early `return`, `?` on a non-awaited value, response or error construction, unknown macro, authorization-looking name, ambiguous impl, or a `call` that never forwards makes it abstain). `SessionMiddleware`, `IdentityMiddleware`, `TracingLogger` and common tower/tower-http layers are recognized only through their resolved import, never by bare type name
- Engine, request extractors: a local `FromRequest` type the engine cannot model is recorded as unresolved evidence, so the route reads `Unknown` and not `Unprotected`. An async extractor (`Box::pin(async move { .. })`), an Axum `FromRequestParts`/`FromRequest` impl, or a Rocket `FromRequest` guard whose every success exit follows an unconditional rejection with an `Unauthorized`-class error (`Status::Unauthorized`, `StatusCode::UNAUTHORIZED`, `.or_forward(Status::Unauthorized)`) is required authentication; one with such rejection paths that not every success path passes is `Potential`; a proven extractor replaces the weaker name-based requirement for the same parameter. `Option<T>` and `Result<T, _>` parameters are never gates
- Engine, Axum (`archer-starter/src/analyzer/axum.rs`): routes are extracted by evaluating `Router::new()` builder chains (`route` with `get(h).post(h2)`, `any`, `on(MethodFilter)`, `:id`/`{id}`/`*rest` paths, `nest` prefixes, `merge`, routers returned by functions and followed across files, routers built in nested or `async` blocks). A `.layer()` covers only the routes registered before it, unlike Actix `wrap`. `ServiceBuilder` chains, layer tuples and `handler.layer(..)` wrappers are split into their layers; `ValidateRequestHeaderLayer::bearer/basic` is verified authentication through its resolved `tower_http` import. Checked against the 55 `tokio-rs/axum` examples (98 routes, no duplicates)
- Engine, Rocket (`archer-starter/src/analyzer/rocket.rs`): attribute routes (`get`/`post`/…, `route(..)`, qualified forms; query part dropped, `<id>` normalized to `{id}`) are joined to every `.mount(prefix, routes![..])` found anywhere, including lists returned by a called function (resolved in that function's own scope), handlers declared inside the mounting function and mounts inside impl methods such as `Fairing::on_ignite`. Unmounted handlers are reported with a `missing_route_context` diagnostic; unsupported mounts are diagnosed and never reported as public routes. Fairings add no evidence because they cannot reject a request. Checked against the 19 official Rocket examples: route counts equal attribute counts, no duplicates
- Engine, authorization attribute macros: `#[protect(..)]` from rocket-grants, actix-web-grants, poem-grants, protect-axum and protect-salvo is a verified gate, recognized only through its resolved import. Authority names containing "role" are recorded as roles, the rest as permissions (a naming heuristic). Exercised on Rocket only
- Engine: out-of-line `#[cfg(test)] mod x;` files are excluded from analysis for every framework; their declarations are collected before the walker strips them. Axum-only and Rocket-only files skip the Actix visitor, which matches `.route(..)` calls by name and reads a bare `#[get(..)]` as an Actix attribute route
- Real-code results on `rustrak-main` (Actix): Protected 8 -> 17, Unknown 228 -> 200 (201 `ApiActor` routes are `Potential`), 19 routes surfaced as public by design, no findings. `archer-starter/demo/src` is unchanged (8 Protected, 4 Unprotected)
- Portal report download: the report downloads as a printable PDF analysis report (overview, potential-drift findings, scope and limitations, per-route status, peer groups; app-wide evidence printed once, routes grouped by status) generated by the browser's print dialog, with the raw JSON kept as a secondary link (`frontend/src/reportDocument.ts`). The zero-routes notice and the report name Actix-Web, Axum and Rocket as the analysed frameworks
- `CLAUDE.md` records the project rules, commands and known gotchas for Claude Code sessions

## Implemented but not fully verified

- End-to-end application stack using PostgreSQL and MinIO
- Browser UI with the current engine binary: not rerun since the handler-resolution changes. The PDF download was verified by rendering real engine reports in headless Chrome and by a Chromium print preview; Safari and Firefox were not tried
- Deployment and EC2 startup scripts under `deploy/`
- Benchmark artifact validation: the 20-repository benchmark was rerun from `~/Desktop/archer-benchmark-20` on 2026-11-29 (see above), but its fixtures and the injected-drift set are not in this repository and the injected-drift set was not rerun
- Axum and Rocket authorization correctness: route extraction was checked against upstream example counts, and statuses were read by hand for a handful of examples (`key-value-store`, `jwt`, `cookies`, the rocket-grants examples). There is no labeled ground truth for either framework

## Known limitations (observed)

- The engine analyzes Actix-Web, Axum and Rocket. Warp, Poem, Salvo, Tide and library crates (for example `casbin-rs`) produce zero routes
- Extractor-only authentication (a `Claims` parameter) is kept as weak potential evidence unless the extractor is a local `FromRequest`/`FromRequestParts` impl the engine can prove, and a recognized check whose failure path cannot be proven stays unresolved enforcement, so such routes report `Unknown` or `Unprotected` in the engine summary rather than verified protection; the portal labels them "Identity required · unverified" or "Unverified". An extractor that rejects through a custom error type (for example `AuthError::InvalidToken`, whose status lives in an `IntoResponse` impl) cannot be read as an authorization failure and stays unverified
- Method checks are verified only for the simple top-level `if`/`else` rejection shapes; `match`, `?`-propagated method results (for example `actor.require(..)?`, which is what keeps the 201 `ApiActor` routes in `rustrak-main` at `Potential`), guards inside closures and checks whose body would need to be inspected remain unverified
- The backend prefers the release binary; a stale `target/release/archer` silently omits newer report fields such as `graph`
- Unverified-convention findings rest on names: they say two or more peers carry the same authorization-looking evidence the engine could not verify, and the benchmark ground truth that restored recall is itself name-based. Treat them as `Low` confidence prompts for review, and use the injected-drift set as the held-out check on whether the logic generalizes
- Axum: helper functions that take the route path as a parameter (`fn route(path, method_router)`), in-crate `from_fn(auth)` middleware bodies, `nest_service`/`route_service`, and non-literal paths are not followed (each reports a diagnostic and no route)
- Rocket: `Route::new(..)`, `FileServer` mounts and `Vec<Route>` builders are not followed; an application assembled across several functions gets one application id per function, so its routes do not form peer groups with each other; a custom fairing that stores state later read by a guard is not modeled

## In progress

- Documentation alignment between the parent project and the canonical engine
- Benchmark artifact audit: the historical numbers are reproducible again on the current engine (2026-11-29) but the artifacts are still outside this repository

## Not implemented

- A separate Python or JavaScript detector reimplementation
- Benchmark artifact directory or expected fixture set in this checkout
- Warp, Poem and Salvo route extraction
- Verified production deployment against live cloud infrastructure in this environment
- LLM explanation layer: deferred future scope; design in [llm-explanation-layer.md](llm-explanation-layer.md). The Explain findings button is disabled and no model provider is configured

## Blocked

- Benchmark fixture set not present in the current checkout
- Authorization helper recognition remains a name-based heuristic; arbitrary project-specific helper semantics still require review and must not be inferred from missing evidence
- Handler resolution does not model `use` inside function bodies, macro-generated bindings, `#[path]` modules, `impl`-method handlers (methods of impls for external traits are not indexed at all), or cross-crate workspace dependencies; calls into helper bodies are followed only to decide whether a helper can reject

## Current judgment

The engine reproduces the controlled 20-repository benchmark again (TP=5, FP=0, FN=1) after a regression that had reduced it to zero true positives, and it extracts routes from Actix-Web, Axum and Rocket applications. All of this is validation against synthetic fixtures and upstream example repositories, not evidence of real-world accuracy or generalization: the benchmark's ground truth is name-based, the Axum and Rocket authorization results have no labeled ground truth. Production deployment and broader evidence-recognition behavior remain unverified; lack of recognized evidence must not be reported as proof of missing authorization.
