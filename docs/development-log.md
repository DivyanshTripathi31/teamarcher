# Development log

## Date: 2026-11-29

### Benchmark regression, peer comparison, and middleware and extractor resolution

- Re-scored the 20-repository controlled benchmark by building historical engine commits from `git archive` into a scratch directory and scoring each (the fixtures live in `~/Desktop/archer-benchmark-20`, outside this repository; `expected.json` lists paths without the mount prefix, so matching is by path suffix). Commits `8e85c3f` through `95aedab` scored TP=5, FP=0, FN=1 (precision 100%, recall 83.33%). Commit `5309de5` and every later commit, including the then-current HEAD, scored zero true positives. The numbers in the docs had stopped being reproducible. A first bisect was wrong because `git archive` stamps files with their commit dates and cargo reused a stale binary; it was redone with fresh timestamps.
- Cause: in `policy_drift.rs`, a route pair must be `contract_eligible` (same normalized path, or a shared resolved resource with the same path shape) to share a policy. Static siblings such as `/admin/users` and `/admin/payments` were still related but marked "does not justify transferring a policy", and the benchmark helpers (`fn require_admin() {}`) are name-only, so they stay unresolved evidence. Four engine tests asserted this as a deliberate rule.
- Decision (the project owner chose to restore peer comparison): same-method, same-scope static siblings can form a peer group, and a Low-confidence "unverified convention" pass reports a route with no recognized authorization evidence when two or more comparable peers, and a strict majority, carry the same authorization evidence whose enforcement is unverified. Those four tests were rewritten to the new behavior, and boundaries (a different HTTP method, an operational route such as `/health`) were added. The benchmark returned to TP=5, FP=0, FN=1; `rustrak-main` and `archer-starter/demo/src` produced no new findings. This was recorded as a trade-off: the benchmark ground truth is name-based, so recall on it does not show that the logic generalizes, and the injected-drift set is the held-out check.
- `rustrak-main` read 228 of 236 routes as Unknown. My first suggestion (follow helper bodies) was wrong: 193 of the 228 were Unknown only because of two app-wide middlewares, and unresolved handler helpers explained about 23 routes. Engine: an in-crate middleware whose `Transform`/`Service` impl only forwards to the inner service is non-security (syntactic, one-sided proof), and `SessionMiddleware`, `IdentityMiddleware` and `TracingLogger` are recognized only through their resolved import, after a first version that matched by bare name broke an existing test and would have hidden a custom rejecting middleware.
- Resolving the middleware exposed a blind spot: `ApiActor` and `AuthenticatedUser` (`FromRequest` impls written as `Box::pin(async move { .. })`) were silently ignored, so 192 correctly protected routes would have read "No authorization found". A local `FromRequest` type the engine cannot model is now unresolved evidence, and an async extractor whose every success exit follows an unconditional `Unauthorized`-class rejection is required authentication (otherwise `Potential`). Result on `rustrak-main`: Protected 8 -> 17, Unknown 228 -> 200, 19 public-by-design routes surfaced, no findings. `actor.require(..)?` is still unverified, which keeps 201 `ApiActor` routes at `Potential`.
- Two existing tests shared one temp directory name and raced; about 1 in 8 runs of the original suite failed. Each call now gets its own directory.
- Method: every new behavior was checked by deliberately disabling it and confirming the intended tests failed. Several first-run passes proved nothing until this was done (a mutation that did not compile looked like a pass; a test that could not distinguish the old and new behavior).

### Framework coverage: Axum, Rocket and Poem

- Axum (`axum.rs`): routers are evaluated from `Router::new()` builder chains (`route`, `get(h).post(h2)`, `any`, `on`, `:id`/`{id}`/`*rest`, `nest`, `merge`, routers returned by functions, nested and `async` blocks). A `.layer()` covers only the routes registered before it, unlike Actix `wrap`. `ServiceBuilder` chains, layer tuples and `handler.layer(..)` are split into layers; `ValidateRequestHeaderLayer::bearer/basic` is verified authentication through its resolved import. Checked against the 55 `tokio-rs/axum` examples (98 routes, no duplicates). Real code found bugs fixtures had not: phantom Actix-style routes on Axum files, a router function counted twice when `main` called it, a `ServiceBuilder` ending in `.into_inner()` misread as unresolved, and a `.into_make_service_with_connect_info()` hiding the router.
- Rocket (`rocket.rs`): attribute routes are joined to every `mount(prefix, routes![..])`, including lists returned by a called function (resolved in that function's own scope), handlers declared inside the mounting function, and mounts inside impl methods of external traits such as `Fairing::on_ignite`. Request guards are required authentication when every exit is `Success` or a rejection and one is `Unauthorized`/`Forbidden`. Checked against the 19 official Rocket examples (route counts equal attribute counts, no duplicates). Corrections made on the way: handlers listed by `session::routes()` were resolved in `main.rs`'s scope; out-of-line `#[cfg(test)] mod tests;` files were analyzed as production code (now excluded for every framework, collecting the declarations before the walker strips them); `#[route("/p")]` means any method; and I wrongly concluded the Actix visitor emits nothing for Rocket attributes (it reads a bare `#[get(..)]` in the `#[macro_use] extern crate rocket;` style as an Actix route), which a macro-use test now pins.
- Poem (shares the Axum evaluator through a `Dialect`): `Route::new().at(..)`, `RouteMethod`, `nest`, `RouteScheme`, `.with(m)`, routers built inline where they are served, and handlers declared in `main`. A middleware body gates its callers when every forwarding call is inside a conditional or preceded by an `Unauthorized`-class rejection, and such a rejection exists; this verifies an in-crate Poem `Middleware`/`Endpoint` pair and now also Axum's `from_fn(auth)`. Checked against 39 `poem-web/poem` examples (55 routes, no duplicates; `basic-auth` is Protected).
- Shared: `#[protect(..)]` from the `*-grants` library family is a verified gate through its resolved import (exercised on Rocket and Poem).
- Not done: Warp, Salvo, Tide and `poem-openapi` (`#[OpenApi]`) routes; parameterised router helpers in Axum; `Route::new(..)`, `FileServer` and `Vec<Route>` mounts in Rocket. Salvo's design notes: `.hoop()` applies to the whole subtree regardless of call order, `JwtAuth` rejects only when `force_passed` is false, and a hoop can reject through `ctrl.skip_rest()`. There is no labeled ground truth for Axum or Rocket authorization results.

### Portal: PDF report and framework selection, and housekeeping

- The report now downloads as a printable PDF analysis report (overview, potential-drift findings, scope and limitations, per-route status, peer groups) generated by the browser print dialog, with the raw JSON as a secondary link. A first version repeated app-wide middleware text on every route and printed 114 sheets for `rustrak-main`; shared evidence is now printed once and routes are grouped by status. The synthetic stress case prints at 20 pages; the real report was not re-counted.
- Framework selection: `archer --frameworks actix-web,axum,rocket,poem` (aliases and case accepted; unknown names, an empty list and `--diff` are errors), a validated optional `frameworks` form field on `POST /api/archer/analyze`, and `frameworks_analyzed`/`frameworks_mode` in the report. The upload screen lists the frameworks the Cargo manifests declare (unsupported ones flagged) and offers a collapsed override that defaults to Auto. An unselected framework's files produce no routes and are never read as Actix. The first layout was wrong in the real page because the site's global `label` and `input` rules stretched the controls; it was fixed and rendered with the real stylesheet. The interactive logic was driven by real clicks in headless Chrome; the full signed-in upload flow was not exercised.
- Backend tests: two path-scrubbing tests had been failing since the upload-limit change because their settings stub lacked `archer_max_files` and `archer_max_total_mb`; fixed, and 7 tests added for the framework field (19 passing).
- Added `CLAUDE.md`; updated `docs/current-status.md`. Engine changes were merged through submodule PRs #4 to #7 and the parent pointer updated after each merge; commits carry no attribution trailers at the owner's request.
- Not verified: Safari and Firefox for the PDF; the signed-in browser flow with any of this; the engine on a labeled ground truth beyond the controlled benchmark.

## Date: 2026-11-27

### Graph renderer, large uploads and middleware resolution

- Portal: added `frontend/src/ArgGraph.tsx`, an inline-SVG renderer for `report.graph`. It groups the graph per project/file, merges identical evidence with counts, lists widely shared nodes as chips instead of drawing hundreds of converging edges, and sizes columns to their labels. It has no node or edge limits and lazily renders only opened groups. The report page also gained collapsible route-inventory and peer-group sections, an "Analyse another repository" button, and a fix for a grid column that let a wide graph push the page off-center.
- Backend: analysis uploads now allow up to `ARCHER_MAX_FILES` (5000) files and `ARCHER_MAX_TOTAL_MB` (45) of source. The endpoint parses the multipart form itself because Starlette caps forms at 1000 files by default, empty `.rs` files are accepted, and `.git`/`vendor` are ignored. Graph node ids, labels, files and edge endpoints have the temporary upload root removed. The engine itself had no file cap; it scanned 1,443 files of rust-analyzer in about 3 seconds.
- Frontend upload: only `.rs`, `Cargo.toml` and `Cargo.lock` are sent, and an oversized selection is reported instead of being silently truncated at 500 files.
- Engine: helper functions whose declared return type is a known non-security middleware type are no longer reported as `UnresolvedMiddleware`, and `validate_*` names are recognized as enforcement checks. Two regression tests were added.
- Diagnosis notes: a missing `graph` in the portal was caused by a stale `target/release/archer` (built before the graph existed) that the backend prefers over the debug build. `casbin-rs` yields zero routes because it is not an Actix-Web application.
- Engine: a method check whose result directly selects a rejection branch (`if claims.validate_permissions(..) { .. } else { Err(..) }` or `if !check { return Err(..) }`) among the handler's top-level statements is now verified instead of "unresolved enforcement". Four tests cover both shapes and four non-gating shapes (ignored result, nested under another condition, non-rejecting `else`, compound condition). On the Auth0 sample `/admin` is now `Protected` while `/protected` (extractor only) and `/public` are unchanged; the full suite (157 tests) passes and the benchmark and rustrak summaries are unchanged.
- Portal: route inventory now shows a per-route verdict (Protected, Identity required · unverified, Unverified, No authorization found) with requirement chips and a filter, built only from the engine's `security_assessments`.
- Privacy fix: the backend previously cleaned only selected fields, so the temporary upload path still reached the browser in `routes[].application`, `security_assessments`, `diagnostics` and two evidence fields (74 occurrences on the Auth0 sample). It now scrubs every string in the report recursively (0 occurrences after).
- Decision: the LLM explanation layer is deferred; the design is in `docs/llm-explanation-layer.md`.
- Not verified: the full signed-in browser flow with these changes, and the engine on repositories beyond the benchmark folders, `rustrak-main` and the Auth0 Actix sample.

## Date: 2026-10-19

### Authenticated API integration with the current engine

- Ran the documented section K procedure against the running local API (not restarted), which resolved the release binary built from engine commit `118d2b7`. The account owner obtained the session token through the normal `POST /api/auth/login` flow; no credential or token was printed or logged, and the temporary header file was deleted after use.
- `POST /api/archer/analyze` with `Cargo.toml` and `src/main.rs` returned HTTP `200`: 16 routes, 0 parse errors, 3 peer groups, and exactly one potential finding, `GET /api/admin/payments`, supported by `/api/admin/users`, `/api/admin/orders`, and `/api/admin/reports` (`require_admin`).
- All structured report fields matched the release CLI after path normalization. The one difference was a pre-existing leading slash on embedded paths in the human-readable `findings` text (`/src/main.rs:87`); no temporary-root or host path was exposed.
- This is synthetic-fixture validation of a single-file repository, not evidence of real-world accuracy or generalization. The browser UI was not rerun for this engine version.

## Date: 2026-10-19

### Cross-file handler resolution and lexical scoping

- Evidence classification: `access` now counts as a permission subject only as the final word of a check helper, so `verify_access_token` and `check_access_log` produce no authorization evidence while `check_access`, `verify_resource_access`, and `check_permission` remain `PermissionCheck`/`Strong`.
- Cross-file resolution: the engine now parses every file, indexes all free functions (including ones without evidence) by crate and Cargo module path, then resolves each `.to(...)` handler through local definitions, explicit/renamed/grouped/`self` imports and re-exports, unambiguous globs, and qualified paths. Previously evidence was looked up by bare name within the registering file only, so handlers in other files contributed nothing and same-named functions could overwrite each other.
- Each route now reports additive `handler_path` and `handler_resolution` fields (`Definition`, `Local`, `Imported`, `GlobImported`, `Qualified`, `UniqueName`, `Ambiguous` with candidates, `Unresolved`). Ambiguous and unresolved handlers carry no evidence. The `UniqueName` fallback applies only when path rules find nothing and exactly one compatible definition exists in the crate. `handler` now holds the last segment of qualified paths instead of `null`.
- Nested functions declared in a block resolve only within that block (including before their declaration); siblings never share them, duplicates are `Unresolved`, and function-local modules do not see enclosing block items. This fixed a case where a nested unprotected `health` borrowed a protected module-level `health`'s evidence.
- Local bindings now shadow handler names in lexical and statement order: `let` (after its statement), function/closure parameters, `for`/`match`/`if let`/`while let` patterns, and block `const`/`static`. A shadowed name is `Unresolved` and never reaches the index or the `UniqueName` fallback. Before this, eight compiled shadowing forms attached a protected module-level handler's evidence to unprotected routes.
- Functions, `impl` methods, and `trait` methods declared inside a handler body no longer lend it their evidence. A handler that calls such a helper with an unrecognized name now has no recognized evidence, because calls are not followed.
- Shadowing and nested-handler behavior was checked against Rust's actual rules with offline `actix-web 4.17.0` scratch crates (compile-error oracles for statement order, inner-item precedence, closures, parameters, and block constants).
- Validation: `cargo test --offline --locked` 35 passed; `cargo check --offline --locked` and `cargo build --release --locked` succeeded. The three dead-code warnings and nine `cargo fmt --check` hunks are identical in the committed baseline and were not reformatted. Each new safeguard was mutation-checked in a scratch copy.
- Release CLI scan of `archer-integration-test-repo`: 16 routes, 0 parse errors, 3 peer groups/invariants, 1 potential finding for `GET /api/admin/payments` supported by `/api/admin/users`, `/api/admin/orders`, and `/api/admin/reports` (`require_admin`). The JSON matches the previous engine apart from the two additive fields.
- Not verified: the authenticated `POST /api/archer/analyze` run with this binary is pending a valid admin/instructor session; an unauthenticated request returned `401 Authentication required`. Backend and frontend code were not changed and their suites were not rerun.
- Remaining limitations: `use` inside function bodies, macro-generated bindings, `#[path]` modules, `impl`-method handlers, cross-crate workspace dependencies, and scope-level `.wrap(...)` after routes are not modeled. The fixture is synthetic and single-file; it does not establish real-world accuracy or generalization.

## Date: 2026-10-19

### Adapt branch authorization-call idea

- Reviewed engine commit `05561a31d8fc34ff4d936bc27bcec5b80837aa29`. Adapted its free-function call-name recognition and negative-test intent into the current typed `AuthEvidence` model instead of importing its string-only report schema.
- Free-function calls now recognize role helpers (`require_manager`), permission helpers (`check_permission`, `verify_finance_permission`), ownership helpers (`check_resource_owner`), and explicit authorization checks. `require_authenticated_user` remains `IdentityExtraction` with weak strength and does not satisfy `Route::is_authorized()`.
- Added regression coverage for these evidence kinds and for benign admin-looking names plus error-only/error-match handlers; thresholds and peer logic are unchanged.
- Rebuilt fixture result through direct CLI and live API/UI: 16 routes, 3 peer groups/invariants (finance, manager, admin), 1 potential finding for `GET /api/admin/payments`; browser counts and supporting admin peers matched the API.
- Validation: Rust tests 19 passed; locked release build, backend tests (10 passed, 44 existing deprecation warnings), and frontend production build passed.

## Date: 2026-10-19

### Integration defect fixes

- Updated the Rust route visitor to traverse sibling `.service(...)` receiver chains after restoring the prior scope context; added a regression test for 16 total routes (13 scoped and three attribute routes) across five nested scope families, evidence association, and the admin finding.
- Updated the analysis page to clear old reports when a scan starts, guard duplicate submissions and source changes while busy, and show an explicit loading state.
- Replaced the zero-route assertion with report-driven messaging that distinguishes no routes, absent inventory, and routes without a qualifying peer group; parse error counts are included.
- Direct release engine scan and real API/browser scan of `archer-integration-test-repo`: 16 routes, 1 `/api/admin` peer group, 1 strong invariant, and 1 potential finding for `GET /api/admin/payments`, supported by three `require_admin` routes.
- Failure-state verification: connection-refused rescan clears the prior report. Empty-state verification: malformed and valid no-route repositories produce distinct parse diagnostics and accurate UI copy.
- Rust tests: 18 passed. Locked release build succeeded. Backend tests: 10 passed (44 existing deprecation warnings). Frontend production build passed.
- Remaining limitation: several fixture helpers outside `require_admin` are not recognized as handler authorization evidence; thresholds and evidence rules were not changed.

## Date: 2026-10-19

### Evidence-first analyzer report UI

- Updated `frontend/src/main.tsx` to render the Rust engine's structured finding details, associated invariant and peer group, supporting authorized routes, route handlers, source locations, and evidence mechanisms/symbols.
- Added report counts for files scanned, routes extracted, peer groups, invariants, potential drift findings, and parse errors using API-provided report fields.
- Kept potential drift distinct from confirmed vulnerabilities and distinguished `RouteReference.authorized` from raw route evidence signals.
- FastAPI returns the Rust report structures and normalizes paths; no backend or detector changes were needed.
- Frontend production build: `npm run build` passed. No frontend test script or test files are present.
- Docker services had been started locally, but the complete browser-driven flow was not verified as part of this change.

## Date: 2026-10-18

### Repository audit and integration status

- Confirmed that the checkout is a combined working copy containing both the parent web application and the canonical Rust engine.
- Verified that the canonical detection logic lives in `archer-starter/src/analyzer.rs`.
- Verified the backend integration in `backend/app/main.py` and the frontend consumption in `frontend/src/main.tsx`.
- Confirmed that the repository is in a merge/rebase-in-progress state, but no actual file-level unresolved conflict markers were present in the tracked source files.
- Confirmed the current working tree includes integration edits and the canonical engine changes.

### Verified evidence

- Rust tests: `cargo test --locked` passed with 17 passing tests.
- Rust release build: `cargo build --release --locked` succeeded.
- Backend configuration regression: release binary path precedence was fixed and verified by tests.
- Backend tests: Python backend tests passed in the selected subset.
- Frontend build: `npm run build` succeeded.
- Backend health endpoint: successfully responded with `{"status":"ok"}`.

### Current blockers

- Docker daemons are unavailable in this environment, so the local DB-backed runtime stack cannot be started here.
- Benchmark artifact files such as `expected.json` were not present in this checkout, so historical benchmark values remain unverified in this repository state.

### Next steps

- Run the complete end-to-end local stack once Docker is available.
- Validate the actual analyzer flow through the browser and backend with a real fixture.
- Audit benchmark fixtures and reconcile historical results with the actual artifact set if it is later restored.
- Keep future ARCHER work aligned with the canonical Rust engine and the current integration contract.

## Date: unknown

### Historical project context

- The project originated as a parent web application with a backend and frontend.
- The canonical engine was later incorporated or merged into the working copy as a Rust analysis component.
- Earlier project documentation described a controlled benchmark and a historical result set that is not present in this repository snapshot.

This log will continue to be updated as the implementation status changes. The canonical source of truth remains the current code and the verified test/build results.
