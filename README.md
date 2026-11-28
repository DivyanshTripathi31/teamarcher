# Archer Software Engineering Lab Portal

A deployable MVP for a university software engineering project: a public project site plus a protected interface for uploading, publishing, and retaining immutable presentation versions.

## Architecture

`Browser → React/Vite frontend → FastAPI REST API → PostgreSQL (metadata) + S3-compatible object storage (files)`

The frontend is independently buildable and communicates only with the API. The backend owns authentication, role checks, validation, database records, and S3 uploads. Files never enter Git or PostgreSQL.

## Stack

- Frontend: React, TypeScript, Vite
- Backend: Python, FastAPI, SQLAlchemy
- Database: PostgreSQL
- Storage: AWS S3 or any S3-compatible service (MinIO locally)
- Auth: Argon2 password hashes and signed, expiring JWT bearer tokens

## Local setup

Prerequisites: Python 3.11+, Node 20+, Docker Desktop.

If Docker Desktop is not available, MinIO can also run directly as a local S3-compatible development server. Download the official binary for your architecture, start it bound to `127.0.0.1:9000`, and set the S3 endpoint and matching credentials in `backend/.env`. The current local development environment uses this approach.

1. Create a root `.env` file containing non-default local `POSTGRES_PASSWORD`, `MINIO_ROOT_USER`, and `MINIO_ROOT_PASSWORD` values. This file is ignored by Git. Then start local PostgreSQL and MinIO:

   ```bash
   docker compose up -d
   ```

2. Configure the backend. Copy `backend/.env.example` to `backend/.env`. Set a unique `JWT_SECRET`. For initial account seeding, set `SEED_INITIAL_USERS=true` and supply a JSON mapping in `INITIAL_USER_PASSWORDS_JSON`, for example `{"1024030283":"temporary-password"}`. Include every listed account, then set `SEED_INITIAL_USERS=false` after the first start. Do not commit this file.

3. Create a virtual environment and run the API:

   ```bash
   cd backend
   python -m venv .venv
   source .venv/bin/activate
   pip install -r requirements.txt
   uvicorn app.main:app --reload
   ```

   The API creates its minimum schema on startup and will create the configured S3/MinIO bucket when the first file is uploaded. Interactive API docs are at `http://localhost:8000/docs`.

4. Run the frontend in another terminal:

   ```bash
   cd frontend
   cp .env.example .env
   npm install
   npm run dev
   ```

   Open the displayed local Vite URL, normally `http://localhost:5173`.

## Environment variables

Backend values are documented in `backend/.env.example`:

- `DATABASE_URL` — PostgreSQL SQLAlchemy URL
- `JWT_SECRET` — long, random production secret
- `CORS_ORIGINS` — comma-separated permitted frontend origins
- `S3_BUCKET`, `AWS_REGION` — object storage configuration in production; EC2 uses its instance role
- `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` — local MinIO development only; never set these in production
- `S3_ENDPOINT_URL` — set for MinIO/other compatible storage; omit for AWS S3
- `SEED_INITIAL_USERS`, `INITIAL_USER_PASSWORDS_JSON` — one-time secure initial-user bootstrap only
- `MAX_UPLOAD_MB` — server-enforced file size limit
- `ARCHER_BINARY` — absolute path of the Archer engine binary (defaults to `archer-starter/target/release/archer` if present, otherwise `target/debug/archer`)
- `ARCHER_MAX_FILES` — maximum files accepted per analysis upload (default `5000`)
- `ARCHER_MAX_TOTAL_MB` — maximum total source size per analysis upload (default `45`; keep below the Nginx `client_max_body_size`)

For AWS, create a private bucket and attach a least-privilege IAM role to EC2. The role needs bucket-scoped list/head access and object `PutObject`, `GetObject`, and `DeleteObject` permissions. Do not make the bucket public: download access is delivered by short-lived presigned URLs.

## Updating public website copy

The project name, tagline, description and team roles are stored in the database. A student `ADMIN` edits them in the portal (**Site content**); `GET /api/site-content` serves them publicly and `PATCH /api/admin/site-content` saves them, for `ADMIN` only (the `INSTRUCTOR` cannot). `frontend/src/siteContent.ts` is the fallback shown until the API answers or when it is unreachable.

The home-page brief (problem, objectives, intended users and core features) is written into the layout and is edited in `frontend/src/siteContent.ts`, so changes go through Git and review. The portal editor does not edit it, although the API still requires those four fields to be non-empty. Planning V1’s required section structure is in `frontend/src/main.tsx`.

## Initial users

Initial identifiers are uppercase full names (for example, `DIVYANSH TRIPATHI` and `SUKHPAL SINGH`). Their supplied IDs are temporary passwords only and must be changed after first login. The seed script contains names and roles only; it deliberately contains no passwords. Provide temporary passwords through the environment JSON, never source control. The four student accounts are ADMIN. The instructor is INSTRUCTOR and can upload/publish and manage their profile, but cannot edit public site content.

## Upload and version workflow

1. Sign in and change the temporary password.
2. Use **Add files / folder** to drag files, select files, or select a folder. Folder uploads preserve safe relative paths.
3. Enter complete metadata and choose **Publish to the archive**. The API validates every type, filename, relative path, size and the unique title/version pair, then uploads files to S3.
4. Only after successful storage it writes a database record; the dashboard then publishes it.
5. A published version gets a stable public route: `/presentations/{title-version}`.

The unique `(title, version)` constraint prevents overwriting an old version. Published pages include an in-site file browser and preview PDFs, images and text files in the document stage. Publishing only changes the new record’s published state. A version cannot be replaced or edited. An `ADMIN` can delete a whole version (`DELETE /api/presentations/{id}`), which removes its stored objects first and keeps the database record if storage deletion fails.

## API

Roles: `ADMIN` is a student admin, `INSTRUCTOR` can upload, publish and analyse but not edit site content or delete versions.

- Health: `GET /health` and `GET /api/health` (database-independent).
- Auth and profile: `POST /api/auth/login`, `GET /api/auth/me`, `PATCH /api/users/me`, `POST /api/users/me/password`, `POST /api/users/me/avatar` (PNG, JPG or WEBP).
- Public: `GET /api/team`, `GET /api/team/{slug}`, `GET /api/site-content`, `GET /api/presentations`, `GET /api/presentations/{slug}`, and `GET /api/files/{object_key}` (serves locally stored files when object storage is the local fallback).
- `ADMIN` or `INSTRUCTOR`: `POST /api/presentations/upload`, `POST /api/presentations/{id}/publish`, `GET /api/admin/dashboard`, `POST /api/archer/analyze`.
- `ADMIN` only: `PATCH /api/admin/site-content`, `DELETE /api/presentations/{id}`.
- `POST /api/archer/analyze` accepts a repository folder and returns the JSON Archer analysis report. It reads Actix-Web, Axum, Rocket and Poem services. The optional `frameworks` form field (comma-separated: `actix-web`, `axum`, `rocket`, `poem`; `auto` or empty for the default) restricts the analysis to those frameworks; unknown names are rejected with `422`. By default every supported framework is analysed and each file is read as the framework it uses.

The analysis service runs the Rust binary configured by `ARCHER_BINARY`. For local development, build it with `cd archer-starter && cargo build`; production deployments should use `cargo build --release` and set the absolute release-binary path in the backend environment.

The backend prefers `target/release/archer` whenever it exists, and `make archer` only builds the debug binary. After changing the engine, rebuild the release binary (`cd archer-starter && cargo build --release`) or the portal will keep running the old one; a stale release binary is the usual reason a new report field, such as `graph`, is missing.

The analysis page uploads only `.rs` files, `Cargo.toml` and `Cargo.lock` (skipping `.git`, `target`, `node_modules`, `vendor` and similar folders). Uploads are limited to `ARCHER_MAX_FILES` files and `ARCHER_MAX_TOTAL_MB` of source; larger folders are rejected with a message instead of being truncated. For very large monorepos, select a single workspace member.

## Deployment on a normal server

Build the frontend with `npm run build`, serve `frontend/dist` from Nginx, and proxy `/api` to a Gunicorn/Uvicorn FastAPI process running under systemd. Use managed or self-hosted PostgreSQL, an S3 bucket, HTTPS certificates at Nginx, a dedicated non-root service account, and production-only environment values in a protected systemd environment file. Point `CORS_ORIGINS` at the deployed site URL. This project does not rely on Vercel, Render, Firebase, Supabase, or GitHub Pages.

### EC2 backend foundation (Phase 1)

The repository includes safe templates for the first EC2 phase:

- `deploy/systemd/teamarcher-backend.service` runs Uvicorn as the non-root `teamarcher` account and binds it only to `127.0.0.1:8000`.
- `deploy/nginx/teamarcher-backend.conf` exposes only `/health` and `/api/` through Nginx on port 80.
- `deploy/teamarcher-backend.env.example` documents the private `/etc/teamarcher/backend.env` file. The real file must remain on the server with restrictive permissions and must never be committed.

For this phase, `GET /health` is intentionally database-independent. If PostgreSQL has not yet been provisioned, the service starts in health-only mode; database-backed routes remain unavailable until the separate PostgreSQL phase. Object storage is likewise disabled until the separate S3 phase supplies real configuration. This is deliberate: do not add placeholder production users, database data, or AWS credentials solely to make the process start.

On the new EC2 host, after cloning the repository and installing `nginx` and `python3-venv`, run the idempotent foundation script as `ubuntu`:

```bash
bash /opt/teamarcher/deploy/phase1-ec2-backend.sh ec2-65-2-74-233.ap-south-1.compute.amazonaws.com
```

It creates the virtual environment, generates the JWT only in `/etc/teamarcher/backend.env` on first run, starts the non-root service, installs the Nginx site, and verifies loopback, Nginx, and public `/health`. It never changes the EC2 security group or opens port 8000/5432.

### RDS database setup (Phase 2)

The existing backend models are now captured in `backend/alembic/` as the initial Alembic migration. On production, application startup uses migrations rather than `create_all`; `DATABASE_AUTO_CREATE=false` is enforced by the Phase 2 script.

After confirming private RDS reachability from EC2 and creating the administrative `teamarcher_admin` role, pull the current checkout and run this **only from the EC2 SSH session**:

```bash
sudo git -C /opt/teamarcher pull --ff-only origin main
bash /opt/teamarcher/deploy/phase2-rds-database.sh your-rds-endpoint.ap-south-1.rds.amazonaws.com
```

The script securely prompts on EC2 for the `teamarcher_admin` password. It confirms TLS, applies Alembic migrations, creates a separate least-privilege `teamarcher_app` role, writes only that application connection URL to `/etc/teamarcher/backend.env`, optionally prompts for the five existing seed-account passwords, restarts the non-root service, and verifies both a real database query and `/health`. Passwords are never printed or added to this repository. It refuses to overwrite an existing unversioned schema or unknown application credential.

### Production authentication verification (Phase 3)

`deploy/phase3-auth-verification.py` is an interactive, EC2-only verification script. It calls the production API through local Nginx (`http://127.0.0.1/api`) and keeps passwords and JWTs only in process memory. It checks rejected and successful login, authenticated identity, temporary-password enforcement, password change, old-password rejection, ADMIN/INSTRUCTOR authorization boundaries, and the current stateless JWT behavior.

```bash
python3 /opt/teamarcher/deploy/phase3-auth-verification.py
```

The current frontend clears its JWT from browser `localStorage` on logout. There is no backend logout or token-revocation endpoint, so an issued JWT remains valid until its configured expiry, including after a password change. This is the current intended implementation and should be revisited only if server-side session revocation becomes a product requirement.

### Private S3 storage (Phase 4)

Production files are stored in a private S3 bucket. The backend generates collision-safe object keys, retains the original filename and content type in PostgreSQL, returns short-lived presigned read/download URLs, and deletes stored objects only through the existing authorized delete route. The EC2 application uses its attached IAM role through boto3's default credential provider chain; no AWS access keys belong in Git or `/etc/teamarcher/backend.env`.

After the EC2 role has bucket-scoped `ListBucket`, `GetObject`, `PutObject`, and `DeleteObject` permissions, run the idempotent verification from the EC2 SSH session:

```bash
sudo git -C /opt/teamarcher pull --ff-only origin main
bash /opt/teamarcher/deploy/phase4-s3-storage.sh teamarcher-production-files-271643857266-ap-south-1-an ap-south-1
```

It updates only `S3_BUCKET` and `AWS_REGION` in the protected runtime file, removes any static credential or development endpoint variables without printing them, restarts FastAPI, and verifies a temporary private object can be put, read, and deleted using the `teamarcher` service account. The temporary object is removed before the script finishes.

### Production frontend integration and end-to-end verification (Phase 5)

The frontend reads `VITE_API_BASE_URL` at build time (without a trailing slash) and stores only the signed bearer token in browser `localStorage`. Every authoritative profile, archive, upload, and download value is obtained from the API; production API failures are shown in the interface instead of silently replacing live team/archive data with sample records.

Until the custom domain and HTTPS are ready, use the temporary EC2 HTTP API only from an HTTP local frontend session:

```bash
cd frontend
VITE_API_BASE_URL=http://ec2-65-2-74-233.ap-south-1.compute.amazonaws.com/api npm run dev
```

Do **not** deploy a build using that HTTP API URL to GitHub Pages: the Pages site is HTTPS and browsers will block its mixed-content requests. The existing Pages workflow must continue to use the future HTTPS API URL until TLS is configured.

For a safe real-data verification, pull the current backend checkout on EC2 and run:

```bash
sudo git -C /opt/teamarcher pull --ff-only origin main
python3 /opt/teamarcher/deploy/phase5-production-verification.py
```

The script securely prompts for an already password-changed ADMIN account and an INSTRUCTOR account. It verifies CORS, login, `/me`, temporary-password status, role boundaries, a real one-file upload/publish/read/delete cycle through RDS and private S3, and persistence across a service restart. It never prints or persists passwords, JWTs, database URLs, or AWS credentials. Its uniquely named temporary archive is deleted automatically, including its S3 object.

## GitHub Pages frontend preparation

The repository includes `.github/workflows/deploy-frontend-pages.yml`, which builds only `frontend/dist` on pushes to `main` and uploads it through the official GitHub Pages Actions workflow. It does not deploy FastAPI, PostgreSQL, MinIO, S3, or authentication infrastructure.

GitHub Actions currently builds Vite with `VITE_BASE_PATH=/teamarcher/`, appropriate for the standard project URL `https://divyanshtripathi31.github.io/teamarcher/`. React Router uses Vite's generated base path, so navigation and refreshes remain inside `/teamarcher/`. The build copies `index.html` to `404.html`, allowing GitHub Pages to serve the React application for direct requests to browser routes such as `/teamarcher/team` and `/teamarcher/presentations/example`.

When registrar verification is complete, switch the workflow's `VITE_BASE_PATH` to `/` before enabling the `teamarcher.in` custom domain. Do not add a `CNAME` file or configure custom-domain DNS until then.

Set the public `VITE_API_BASE_URL` at build time. GitHub Actions is prepared to use `https://api.teamarcher.in`; this is a public API location, not a secret, and it does not require the backend to be live during the static build. Never put credentials or private values in a `VITE_*` variable.

## Future scope

None of this is implemented. Each item says what is missing and where the notes live.

### LLM explanation layer

The optional LLM explanation layer is deferred. The design, privacy rules and open decisions are recorded in [docs/llm-explanation-layer.md](docs/llm-explanation-layer.md); nothing is implemented and no model provider is configured.

### More framework coverage

The engine reads Actix-Web, Axum, Rocket and Poem. Not yet covered:

- **Salvo.** Routers are a tree where `.hoop()` applies to the whole subtree regardless of call order. The upstream `jwt-auth` example uses `JwtAuth` with `.force_passed(true)`, so whether `JwtAuth` rejects depends on that setting (confirm against the library before modelling it). A hoop can also reject through `ctrl.skip_rest()` with an Unauthorized rendering, which needs a different proof from the forwarding one used for Poem and Axum. Names pulled in through `use salvo::prelude::*` cannot be recognised by resolved import path today.
- **Warp.** Routes are built by composing filters (`path("x").and(get()).and_then(handler)`), a different model from the builder chains and attributes handled so far.
- **`poem-openapi`.** Operations declared with `#[OpenApi]` and `#[oai(path = .., method = ..)]` on an `impl`, mounted through `OpenApiService`, are not followed. This is a large part of the Poem ecosystem.
- **Known gaps inside supported frameworks.** Axum helper functions that take the route path as a parameter; Axum `nest_service` and `route_service` (mounted tower services); Rocket `Route::new(..)`, `FileServer` and `Vec<Route>` mounts; Rocket applications assembled across several functions (each function currently gets its own application id, so their routes do not form peer groups with each other).

Design notes for these are in the 2026-11-29 entry of [docs/development-log.md](docs/development-log.md); the current limits are in [docs/current-status.md](docs/current-status.md).

### Authorization evidence the engine cannot verify yet

- `?`-propagated method checks such as `actor.require(..)?`, whose body must reject for the check to count. This is what keeps the 201 `ApiActor` routes in `rustrak-main` at `Potential`.
- Extractors and middleware that reject through a custom error type (for example `AuthError::InvalidToken`, whose status lives in an `IntoResponse` impl).
- Matching authority names to roles or permissions (the `#[protect(..)]` family uses a naming heuristic).

### Evaluation and verification

- **Held-out check of the restored peer comparison.** The injected-drift set was not found in this checkout or on the development machine; it is the right test of whether the unverified-convention findings generalize beyond the name-based benchmark.
- **Labeled ground truth** for Axum, Rocket and Poem authorization results. Today only route extraction is checked against upstream examples.
- **Browser verification.** The full signed-in upload flow with the PDF report and framework selection, the PDF download in Safari and Firefox, and the new framework controls at narrow widths and in dark mode.

## Browser compatibility

Folder selection uses the browser’s `webkitdirectory` capability, supported by Chromium-based browsers. Dragging a folder itself is not equally consistent across browsers, so the page also provides an explicit **Add folder** control. Unsupported document formats remain downloadable and openable from the in-site viewer; PDFs, images and text display inside the portal.
