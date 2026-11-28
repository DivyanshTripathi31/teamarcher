# CLAUDE.md

Read [ARCHER_CONTEXT.md](ARCHER_CONTEXT.md) before substantial work. Status lives in [docs/current-status.md](docs/current-status.md), architecture in [docs/architecture.md](docs/architecture.md). When these disagree with the code, the code wins.

## What this repo is
A combined working copy of two things:
- **Portal**: `frontend/` (React + TypeScript + Vite, mostly in `src/main.tsx`) and `backend/` (FastAPI + SQLAlchemy + Alembic, in `app/main.py`). Postgres holds metadata and S3/MinIO holds files.
- **ARCHER engine**: `archer-starter/`, a Rust CLI that finds *potential authorization drift* in Actix-Web apps. It is a **git submodule** (its own repo, `Viditgupta-official/archer`).

Flow: browser → `POST /api/archer/analyze` → FastAPI runs the Rust binary with `--json` → the report is path-scrubbed → the frontend renders it.

## Non-negotiable rules
1. The Rust engine (`archer-starter/src/analyzer.rs` and `src/analyzer/`) is the **only** detector. Never reimplement route extraction, peer grouping or invariant inference in Python or JS.
2. Call results "potential drift", never "vulnerability". "No recognized authorization evidence" is not "confirmed absence". UI wording must only restate the engine's assessment.
3. Never fabricate reports, evidence, benchmark numbers or test results. Never weaken detection thresholds or ground truth to pass a test. Fix integration failures at the root, not with mocks or silent fallbacks.
4. Keep the historical synthetic benchmark (20 repos; fixtures are **not** in this checkout, so the numbers are unverified) separate from live analysis.
5. Do not commit, push, force-push or discard work without explicit authorization.
6. Add regression tests for meaningful changes. Run the relevant tests and builds and report the actual output.
7. After meaningful milestones, update `docs/current-status.md` and `docs/development-log.md`.

## Commands
```bash
make setup      # backend venv + pip install, frontend npm install
make infra      # docker compose up -d (Postgres + MinIO)
make archer     # cargo build (DEBUG only)
make backend    # uvicorn app.main:app --reload (needs backend/.env)
make frontend   # vite dev server, http://localhost:5173
make test       # cargo test + backend pytest
cd archer-starter && cargo build --release --locked   # release binary
cd backend && .venv/bin/python -m pytest              # backend tests
cd frontend && npm run build                          # tsc -b && vite build (type-checks; there is no frontend test runner)
```

## Gotchas that have bitten before
- **Stale release binary.** `backend/app/config.py` prefers `archer-starter/target/release/archer` over debug, and `make archer` builds only debug. After engine changes, rebuild release, or the portal silently serves an old report shape (for example no `graph`). `ARCHER_BINARY` overrides.
- **Submodule pointer.** The parent records a submodule commit. Push the submodule commit to its own remote *before* pointing the parent at it. A local-only pointer already broke once (see git log). The submodule is currently on a detached HEAD.
- **Upload limits.** `ARCHER_MAX_FILES` (5000) and `ARCHER_MAX_TOTAL_MB` (45) must stay below Nginx `client_max_body_size`. The analyze endpoint parses the multipart form itself to avoid Starlette's 1000-file cap. Only `.rs`, `Cargo.toml` and `Cargo.lock` are uploaded.
- **Path scrubbing.** The backend must strip the temp upload dir from *every* string in the report, recursively. A new report field that holds paths is covered only if the scrub stays recursive (`backend/tests/test_archer_report_paths.py`).
- **Engine scope.** Actix-Web, Axum, Rocket and Poem. Warp, Salvo and library crates give zero routes. Axum and Poem share one evaluator in `archer-starter/src/analyzer/axum.rs` (a `Dialect` maps each framework's method names), Rocket lives in `rocket.rs`, and all emit the same `Route` model; a framework-specific file skips the Actix visitor, which would misread it. Authorization helper recognition is name-based, and handler resolution does not follow `impl` methods, `#[path]` modules, macros or cross-crate deps.
- **Frontend report fields.** `security_assessments` drives the route inventory (`RouteInventory.tsx`) and `graph` drives `ArgGraph.tsx`. Other fields (`diagnostics`, `review_observations`, `check_comparisons`, `summary`) are returned but not yet rendered.
- **Auth.** Argon2 + stateless JWT. There is no revocation endpoint, which is intentional. Initial users are seeded from env (`SEED_INITIAL_USERS`, `INITIAL_USER_PASSWORDS_JSON`). Never commit passwords, `.env` or AWS keys. Production uses the EC2 IAM role, not static keys.
- **Production DB.** Production uses Alembic migrations with `DATABASE_AUTO_CREATE=false`. Local dev auto-creates the schema. Schema changes need a migration in `backend/alembic/`.
- **LLM explanation layer** is design-only ([docs/llm-explanation-layer.md](docs/llm-explanation-layer.md)). The Explain button is disabled and no provider exists. Do not wire one in without being asked.

## Known doc drift (code is authoritative)
- README says public copy lives only in `frontend/src/siteContent.ts` and that there are no delete endpoints. In the code, `GET /api/site-content` and `PATCH /api/admin/site-content` (project name, tagline, description, team roles) are DB-backed, with a `ContentEditor` in `main.tsx`. `siteContent.ts` is the fallback, and the home-page brief (problem, objectives, users, features) is hard-coded there. `DELETE /api/presentations/{id}` exists (`content_admin` role, removes S3 objects first).
- `docs/development-log.md` stops at 2026-10-18 and has no entries for the later engine and portal work.
- Test counts in the docs are point-in-time. Re-run before quoting them.
