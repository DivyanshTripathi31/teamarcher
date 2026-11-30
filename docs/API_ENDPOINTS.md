# Archer Project Portal — API Endpoints

> **Base URL (local dev):** `http://localhost:8000`
> **Prefix:** All endpoints are under `/api/` unless otherwise noted.

---

## Table of Contents

- [Health](#health)
- [Authentication](#authentication)
- [User / Profile](#user--profile)
- [Site Content](#site-content)
- [Team](#team)
- [Presentations (Public)](#presentations-public)
- [Admin — Dashboard](#admin--dashboard)
- [Admin — Presentations](#admin--presentations)
- [Admin — Site Content](#admin--site-content)
- [Local File Proxy](#local-file-proxy)

---

## Health

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/health` | None | Liveness probe (excluded from OpenAPI schema) |
| `GET` | `/api/health` | None | Liveness probe (included in OpenAPI schema) |

**Response**
```json
{ "status": "ok" }
```

---

## Authentication

### POST `/api/auth/login`

Authenticate a user and receive a JWT bearer token.

- **Auth:** None
- **Body (JSON):**

| Field | Type | Notes |
|-------|------|-------|
| `username` | `string` | Case-insensitive |
| `password` | `string` | Plain text (compared against Argon2 hash) |

- **Response:**
```json
{
  "access_token": "<JWT>",
  "token_type": "bearer",
  "user": { ...user object... }
}
```

---

### GET `/api/auth/me`

Return the currently authenticated user's profile.

- **Auth:** Bearer token (any role)
- **Response:** User object (see [User Object](#user-object))

---

## User / Profile

### PATCH `/api/users/me`

Update display name, email, skills, and Archer focus areas.

- **Auth:** Bearer token (any role)
- **Body (JSON):**

| Field | Type | Constraints |
|-------|------|-------------|
| `display_name` | `string` | 1–100 chars |
| `email` | `string (email)` | Optional |
| `skills` | `string[]` | Flat list (used if `skill_groups` is empty) |
| `skill_groups` | `dict[str, str[]]` | Category → skills (max 8 categories, 8 skills each, 40 chars each) |
| `archer_focus` | `string[]` | Max 8 items, 60 chars each |
| `show_email_public` | `bool` | Whether email is shown on public team page |

- **Response:** Updated user object

---

### POST `/api/users/me/password`

Change the current user's password.

- **Auth:** Bearer token (any role)
- **Body (JSON):**

| Field | Type | Constraints |
|-------|------|-------------|
| `current_password` | `string` | Must match stored hash |
| `new_password` | `string` | 10–128 chars |
| `confirm_password` | `string` | Must match `new_password` |

- **Response:**
```json
{ "message": "Password updated" }
```

---

### POST `/api/users/me/avatar`

Upload or replace the user's profile avatar image.

- **Auth:** Bearer token (any role)
- **Body:** `multipart/form-data`

| Field | Type | Constraints |
|-------|------|-------------|
| `file` | `file` | PNG / JPG / WEBP, max 5 MB |

- **Response:** Updated user object

---

## Site Content

### GET `/api/site-content`

Fetch the publicly visible site content (project name, tagline, description, etc.).

- **Auth:** None
- **Response:**
```json
{
  "projectName": "...",
  "tagline": "...",
  "description": "...",
  "problem": "...",
  "objectives": "...",
  "intendedUsers": "...",
  "coreFeatures": "...",
  "roles": { "Display Name": "Role Title", ... }
}
```

---

## Team

### GET `/api/team`

List all public team member profiles (ADMIN-role users), sorted by name.

- **Auth:** None
- **Response:** Array of public member objects (see [Public Member Object](#public-member-object))

---

### GET `/api/team/{slug}`

Fetch a single team member's public profile by their name-derived slug.

- **Auth:** None
- **Path param:** `slug` — URL-safe name (e.g. `john-doe`)
- **Response:** Public member object
- **Errors:** `404` if slug not found

---

## Presentations (Public)

### GET `/api/presentations`

List all **published** presentations, newest first.

- **Auth:** None
- **Response:** Array of presentation objects (no download URL)

---

### GET `/api/presentations/{slug}`

Fetch a single **published** presentation with asset download URLs.

- **Auth:** None
- **Path param:** `slug` — permanent URL slug (e.g. `my-report-v1`)
- **Response:** Presentation object with `assets[]` and `file_url`
- **Errors:** `404` if not found or unpublished

---

## Admin — Dashboard

### GET `/api/admin/dashboard`

Fetch dashboard summary (published count + 10 most recent uploads).

- **Auth:** Bearer token — `ADMIN` or `INSTRUCTOR` role
- **Response:**
```json
{
  "published_count": 5,
  "recent": [ ...presentation objects... ]
}
```

---

## Admin — Presentations

### POST `/api/presentations/upload`

Upload one or more files as a new presentation version. Status `201` on success.

- **Auth:** Bearer token — `ADMIN` or `INSTRUCTOR`, password already changed
- **Body:** `multipart/form-data`

| Field | Type | Constraints |
|-------|------|-------------|
| `title` | `string` | 1–200 chars |
| `version` | `string` | 1–40 chars |
| `presentation_date` | `date` | `YYYY-MM-DD` |
| `authors` | `string` | Non-blank |
| `change_summary` | `string` | Non-blank |
| `relative_paths` | `string (JSON array)` | One path per file; defaults to filenames |
| `files` | `file[]` | 1–100 files; each ≤ `MAX_UPLOAD_MB`; allowed types below |

**Allowed file types:** `.pdf`, `.ppt`, `.pptx`, `.png`, `.jpg`, `.jpeg`, `.doc`, `.docx`, `.txt`, `.md`

- **Response:** Presentation object (no assets URL)
- **Errors:**
  - `409` — Title + version already exists (immutable)
  - `413` — File exceeds size limit
  - `415` — Unsupported file type
  - `502` — Storage upload failed

---

### POST `/api/presentations/{presentation_id}/publish`

Publish a previously uploaded presentation.

- **Auth:** Bearer token — `ADMIN` or `INSTRUCTOR`, password already changed
- **Path param:** `presentation_id` — integer ID
- **Response:** Updated presentation object
- **Errors:** `404` if not found

---

### DELETE `/api/presentations/{presentation_id}`

Permanently delete a presentation and its storage objects. Returns `204 No Content`.

- **Auth:** Bearer token — `ADMIN` role only
- **Path param:** `presentation_id` — integer ID
- **Errors:**
  - `404` if not found
  - `502` if storage deletion fails

---

## Admin — Site Content

### PATCH `/api/admin/site-content`

Update the public-facing site content.

- **Auth:** Bearer token — `ADMIN` role only
- **Body (JSON):**

| Field | Type | Constraints |
|-------|------|-------------|
| `project_name` | `string` | 1–100 chars |
| `tagline` | `string` | 1–300 chars |
| `description` | `string` | Non-blank |
| `problem` | `string` | Non-blank |
| `objectives` | `string` | Non-blank |
| `intended_users` | `string` | Non-blank |
| `core_features` | `string` | Non-blank |
| `roles` | `dict[str, str]` | Display name → role title |

- **Response:** Updated site content object

---

## Local File Proxy

### GET `/api/files/{object_key}`

Serve a file from local disk (used when S3 is not configured — development mode only).

- **Auth:** None
- **Path param:** `object_key` — storage key path (e.g. `presentations/my-report/v1/file.pdf`)
- **Response:** Raw file content with appropriate content type
- **Errors:** `404` if file not found on disk

---

## Reference Objects

### User Object

```json
{
  "id": 1,
  "username": "alice",
  "display_name": "Alice Smith",
  "email": "alice@example.com",
  "role": "ADMIN",
  "must_change_password": false,
  "avatar_url": "https://...",
  "skills": ["Python", "FastAPI"],
  "skill_groups": { "Backend": ["Python", "FastAPI"] },
  "archer_focus": ["API Design"],
  "show_email_public": false
}
```

### Public Member Object

```json
{
  "name": "Alice Smith",
  "slug": "alice-smith",
  "role": "Backend Lead",
  "skills": ["Python", "FastAPI"],
  "skill_groups": { "Backend": ["Python", "FastAPI"] },
  "archer_focus": ["API Design"],
  "avatar_url": "https://...",
  "email": null
}
```

### Presentation Object

```json
{
  "id": 1,
  "title": "My Report",
  "slug": "my-report-v1",
  "version": "v1",
  "presentation_date": "2026-09-15",
  "authors": "Alice, Bob",
  "change_summary": "Initial release",
  "file_name": "report.pdf",
  "published": true,
  "created_at": "2026-09-15T00:00:00Z",
  "created_by": "Alice Smith",
  "file_url": "https://...",
  "assets": [
    {
      "id": 1,
      "relative_path": "report.pdf",
      "file_name": "report.pdf",
      "content_type": "application/pdf",
      "size_bytes": 204800,
      "file_url": "https://...",
      "download_url": "https://..."
    }
  ]
}
```

---

## Role Summary

| Role | Capabilities |
|------|-------------|
| `ADMIN` | Full access — upload, publish, delete, edit site content, edit team roles |
| `INSTRUCTOR` | Upload and publish presentations; view dashboard |
| *(unauthenticated)* | Read public presentations, team page, site content, health check |

---

## Error Format

All errors follow FastAPI's default format:

```json
{ "detail": "Human-readable error message" }
```

| Status Code | Meaning |
|-------------|---------|
| `400` | Bad request (e.g. wrong current password) |
| `401` | Missing or invalid JWT |
| `403` | Insufficient role, or password not yet changed |
| `404` | Resource not found |
| `409` | Conflict (duplicate title/version or slug) |
| `413` | File too large |
| `415` | Unsupported media type |
| `422` | Validation error |
| `502` | Upstream storage failure |
