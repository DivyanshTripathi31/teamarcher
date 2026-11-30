from dataclasses import dataclass
from datetime import date, datetime, timezone
from hashlib import sha256
import json
import logging
import os
from pathlib import Path
import re
import tempfile
from typing import Optional
from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, UploadFile, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, EmailStr, Field
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy import func
from sqlalchemy.orm import Session
from .config import get_settings
from .database import Base, engine, get_db
from .auth_protection import SlidingWindowRateLimiter, privacy_preserving_client_key
from .analysis_execution import AnalyzerOutputTooLarge, AnalyzerTimedOut, run_archer_engine
from .analysis_protection import (
    AnalysisCapacityUnavailable,
    AnalysisProtectionUnavailable,
    AnalysisQuota,
    AnalysisQuotaExceeded,
    consume_quotas,
    global_analysis_slot,
    privacy_preserving_ip_key,
    trusted_client_ip,
)
from .google_identity import GoogleIdentityVerificationError, google_is_authoritative_for_email, verify_google_id_token
from .models import ExternalIdentity, Presentation, PresentationAsset, PrivilegedGoogleAssignment, PrivilegedGoogleIdentity, ProfileAvatar, PublicProfile, SiteContent, User
from .security import bearer, create_token, hash_password, token_subject, verify_password
from .bootstrap import bootstrap_database
from .storage import delete_many, download_url, local_file, safe_key, upload

app = FastAPI(title="Archer Project Portal API", version="0.1.0")
settings = get_settings()
logger = logging.getLogger(__name__)
# Uvicorn configures this logger with an INFO-level terminal handler. Keep the
# local-only Google diagnostic here so `python -m uvicorn ...` can show it
# without changing global logging configuration.
google_auth_diagnostic_logger = logging.getLogger("uvicorn.error")
app.add_middleware(CORSMiddleware, allow_origins=[x.strip() for x in settings.cors_origins.split(",")], allow_origin_regex=r"https?://(localhost|127\.0\.0\.1):\d+$", allow_credentials=True, allow_methods=["*"], allow_headers=["*"])
google_auth_limiter = SlidingWindowRateLimiter(
    settings.google_auth_attempt_limit, settings.google_auth_attempt_window_seconds
)


ALLOWED = {".pdf", ".ppt", ".pptx", ".png", ".jpg", ".jpeg", ".doc", ".docx", ".txt", ".md"}
CONTENT_TYPES = {
    ".pdf": "application/pdf",
    ".ppt": "application/vnd.ms-powerpoint",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
}
ARCHER_ALLOWED = {".rs", ".toml", ".lock", ".md", ".txt", ".json", ".yaml", ".yml"}
ARCHER_IGNORED_DIRS = {".git", "vendor", "target", "node_modules", ".venv", "venv", "dist", "build", "__pycache__"}
AVATAR_CONTENT_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}
class Login(BaseModel): username: str; password: str
class GoogleLogin(BaseModel):
    model_config = ConfigDict(extra="forbid")
    credential: str = Field(min_length=1, max_length=16_384)
class ProfileUpdate(BaseModel):
    display_name: str = Field(min_length=1, max_length=100)
    email: Optional[EmailStr] = None
    skills: list[str] = []
    skill_groups: dict[str, list[str]] = {}
    archer_focus: list[str] = []
    show_email_public: bool = False
class PasswordUpdate(BaseModel): current_password: str; new_password: str = Field(min_length=10, max_length=128); confirm_password: str
class SiteContentUpdate(BaseModel):
    project_name: str = Field(min_length=1, max_length=100)
    tagline: str = Field(min_length=1, max_length=300)
    description: str = Field(min_length=1)
    problem: str = Field(min_length=1)
    objectives: str = Field(min_length=1)
    intended_users: str = Field(min_length=1)
    core_features: str = Field(min_length=1)
    roles: dict[str, str]

@app.on_event("startup")
def startup():
    # The foundation service must stay observable before PostgreSQL is
    # provisioned. Database-backed routes remain unavailable until then, while
    # /health continues to report that the process and reverse proxy are alive.
    try:
        if settings.database_auto_create:
            Base.metadata.create_all(bind=engine)
        bootstrap_database()
    except SQLAlchemyError:
        logger.warning("Database is unavailable; starting in health-only mode until PostgreSQL is configured.")

def current_user(credentials=Depends(bearer), db: Session = Depends(get_db)) -> User:
    user = db.get(User, token_subject(credentials))
    if not user: raise HTTPException(status.HTTP_401_UNAUTHORIZED, "User no longer exists")
    return user
def admin(user: User = Depends(current_user)) -> User:
    if user.role not in {"ADMIN", "INSTRUCTOR"}: raise HTTPException(status.HTTP_403_FORBIDDEN, "Insufficient permissions")
    return user
def analyzer_user(user: User = Depends(current_user)) -> User:
    if user.role not in {"USER", "ADMIN", "INSTRUCTOR"}:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Insufficient permissions")
    if user.role == "USER" and not get_settings().public_user_analysis_enabled:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Public analysis is not available yet")
    return user
def content_admin(user: User = Depends(current_user)) -> User:
    if user.role != "ADMIN": raise HTTPException(status.HTTP_403_FORBIDDEN, "Only student admins can edit public site content")
    return user
def password_changed(user: User):
    if user.must_change_password:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Change your temporary password before uploading or publishing")

def safe_repository_path(root: Path, relative_path: str) -> Path:
    normalized = relative_path.replace("\\", "/").lstrip("/")
    candidate = (root / normalized).resolve()
    if candidate == root or root not in candidate.parents or ".." in Path(normalized).parts:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Invalid repository path")
    return candidate
def cleanup_new_objects(keys: list[str]) -> None:
    """Best-effort cleanup for objects that never became database records."""
    if not keys:
        return
    try:
        delete_many(keys)
    except Exception:
        # Do not conceal the original validation/database failure. The object
        # keys are collision-safe and can be removed manually if storage is
        # temporarily unavailable.
        logger.exception("Could not clean up uncommitted storage objects")
def profile_skills_data(profile: Optional[PublicProfile]):
    import json
    if not profile: return {}, []
    data = json.loads(profile.skills_json)
    if isinstance(data, list): return {"Core skills": data}, []
    if not isinstance(data, dict): return {}, []
    groups_data = data.get("skill_groups", data)
    focus_data = data.get("archer_focus", [])
    groups = {str(category): [str(skill) for skill in skills] for category, skills in groups_data.items() if isinstance(skills, list)} if isinstance(groups_data, dict) else {}
    focus = [str(item) for item in focus_data] if isinstance(focus_data, list) else []
    return groups, focus
def skill_groups_out(profile: Optional[PublicProfile]):
    return profile_skills_data(profile)[0]
def user_out(u: User):
    profile = u.public_profile
    skill_groups, archer_focus = profile_skills_data(profile)
    return {"id":u.id,"username":u.username,"display_name":u.display_name,"email":u.email,"role":u.role,"must_change_password":u.must_change_password,"avatar_url":download_url(u.avatar.file_storage_key) if u.avatar else None,"skills":[skill for skills in skill_groups.values() for skill in skills],"skill_groups":skill_groups,"archer_focus":archer_focus,"show_email_public":profile.show_email_public if profile else False}

def google_username(provider: str, issuer: str, subject: str, retry: int = 0) -> str:
    """Generate a non-PII, 32-character-compatible username for USER accounts."""
    digest = sha256(f"{provider}\x00{issuer}\x00{subject}".encode("utf-8")).hexdigest()
    if retry == 0:
        return f"google_{digest[:24]}"
    return f"google_{digest[:16]}_{sha256(f'{digest}:{retry}'.encode()).hexdigest()[:8]}"

def google_auth_rate_key(request: object) -> str:
    client = getattr(request, "client", None)
    return privacy_preserving_client_key(getattr(client, "host", None))

def google_auth_diagnostic_enabled(google_settings: object) -> bool:
    """Keep temporary Google login diagnostics strictly local to development/test."""
    return (
        getattr(google_settings, "app_environment", "production") in {"development", "test"}
        and bool(getattr(google_settings, "google_auth_local_diagnostic_logging", False))
    )

def log_google_auth_outcome(google_settings: object, outcome: str) -> None:
    """Log one non-sensitive, development-only Google authentication outcome."""
    if google_auth_diagnostic_enabled(google_settings):
        google_auth_diagnostic_logger.info("google_auth_outcome=%s", outcome)


def google_session_response(user: User):
    return {"access_token":create_token(user.id),"token_type":"bearer","user":user_out(user)}

def privileged_google_user(identity, db: Session) -> Optional[User]:
    """Resolve a pre-provisioned privileged identity without email matching.

    The mapping is created only by the administrator command.  Its target
    account keeps its stored ARCHER role; a mapping whose intended role no
    longer agrees with that account is treated as a configuration conflict.
    """
    mapping = (
        db.query(PrivilegedGoogleIdentity)
        .filter_by(provider=identity.provider, issuer=identity.issuer, subject=identity.subject)
        .with_for_update()
        .first()
    )
    if not mapping:
        return None
    user = db.get(User, mapping.user_id)
    if not user or user.role != mapping.intended_role or user.role not in {"ADMIN", "INSTRUCTOR"}:
        raise HTTPException(status.HTTP_409_CONFLICT, "Privileged identity configuration conflict")
    existing = (
        db.query(ExternalIdentity)
        .filter_by(user_id=user.id, provider="google")
        .with_for_update()
        .first()
    )
    if existing and (
        existing.issuer != identity.issuer or existing.subject != identity.subject
    ):
        raise HTTPException(status.HTTP_409_CONFLICT, "Privileged identity configuration conflict")
    if not existing:
        db.add(
            ExternalIdentity(
                user_id=user.id,
                provider=identity.provider,
                issuer=identity.issuer,
                subject=identity.subject,
                email_at_link_time=identity.email_at_link_time,
            )
        )
        try:
            db.commit()
        except IntegrityError as exc:
            db.rollback()
            raise HTTPException(status.HTTP_409_CONFLICT, "Privileged identity configuration conflict") from exc
    else:
        existing.last_verified_at = datetime.now(timezone.utc)
        db.commit()
    return user


def pending_privileged_google_assignment(identity, db: Session, *, lock: bool = False) -> Optional[PrivilegedGoogleAssignment]:
    """Find the one operator-created pending assignment for a verified email."""
    if not identity.email_at_link_time:
        return None
    query = db.query(PrivilegedGoogleAssignment).filter_by(
        provider=identity.provider,
        approved_email=identity.email_at_link_time,
        status="pending",
    )
    return (query.with_for_update() if lock else query).first()


def activate_pending_privileged_google_assignment(identity, db: Session) -> Optional[User]:
    """Atomically bind one approved Google identity to its existing user.

    The caller has already verified Google's signature, issuer, audience and
    expiry.  Email is used exactly once to locate an operator-created pending
    assignment; the stable subject stored in ExternalIdentity owns future logins.
    """
    assignment = pending_privileged_google_assignment(identity, db, lock=True)
    if not assignment:
        return None
    if not google_is_authoritative_for_email(identity):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Privileged account activation requires administrator review")
    user = db.query(User).filter_by(id=assignment.user_id).with_for_update().first()
    if not user or user.role != assignment.intended_role or user.role not in {"ADMIN", "INSTRUCTOR"}:
        raise HTTPException(status.HTTP_409_CONFLICT, "Privileged identity configuration conflict")
    existing = db.query(ExternalIdentity).filter_by(user_id=user.id, provider="google").with_for_update().first()
    if existing:
        raise HTTPException(status.HTTP_409_CONFLICT, "Privileged account activation requires administrator review")
    assignment.issuer = identity.issuer
    assignment.subject = identity.subject
    assignment.status = "activated"
    assignment.activated_at = datetime.now(timezone.utc)
    db.add(
        ExternalIdentity(
            user_id=user.id,
            provider=identity.provider,
            issuer=identity.issuer,
            subject=identity.subject,
            email_at_link_time=identity.email_at_link_time,
        )
    )
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "Privileged account activation requires administrator review") from exc
    return user


def complete_google_login(identity, db: Session, allow_registration: bool, google_settings: object):
    """Resolve one verified Google subject to one Archer account.

    Existing identities always win.  An explicitly provisioned privileged
    mapping can bind that subject to its pre-existing Archer account; every
    other verified subject receives a newly-created USER account when public
    registration is enabled.
    """
    external_identity = (
        db.query(ExternalIdentity)
        .filter_by(provider=identity.provider, issuer=identity.issuer, subject=identity.subject)
        .first()
    )
    pending_assignment = pending_privileged_google_assignment(identity, db)
    if external_identity and external_identity.user:
        if pending_assignment and external_identity.user_id != pending_assignment.user_id:
            if not google_is_authoritative_for_email(identity):
                raise HTTPException(status.HTTP_403_FORBIDDEN, "Privileged account activation requires administrator review")
            raise HTTPException(status.HTTP_409_CONFLICT, "Privileged account activation requires administrator review")
        external_identity.last_verified_at = datetime.now(timezone.utc)
        db.commit()
        log_google_auth_outcome(google_settings, "verified_linked")
        return google_session_response(external_identity.user)

    privileged_user = privileged_google_user(identity, db)
    if privileged_user:
        log_google_auth_outcome(google_settings, "verified_linked")
        return google_session_response(privileged_user)

    activated_user = activate_pending_privileged_google_assignment(identity, db)
    if activated_user:
        log_google_auth_outcome(google_settings, "verified_linked")
        return google_session_response(activated_user)

    if not allow_registration:
        log_google_auth_outcome(google_settings, "verified_unlinked_registration_disabled")
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid authentication credential")

    # User and identity commit together. A conflict rolls the transaction back,
    # preventing an orphan USER from being persisted.
    for retry in range(4):
        user = User(
            username=google_username(identity.provider, identity.issuer, identity.subject, retry),
            display_name="Archer user",
            email=None,
            role="USER",
            password_hash=None,
            must_change_password=False,
        )
        db.add(user)
        try:
            db.flush()
            db.add(
                ExternalIdentity(
                    user_id=user.id,
                    provider=identity.provider,
                    issuer=identity.issuer,
                    subject=identity.subject,
                    email_at_link_time=identity.email_at_link_time,
                )
            )
            db.commit()
            log_google_auth_outcome(google_settings, "verified_linked")
            return google_session_response(user)
        except IntegrityError:
            db.rollback()
            # Concurrent same-subject attempts converge to the one mapping.
            external_identity = (
                db.query(ExternalIdentity)
                .filter_by(provider=identity.provider, issuer=identity.issuer, subject=identity.subject)
                .first()
            )
            if external_identity and external_identity.user:
                external_identity.last_verified_at = datetime.now(timezone.utc)
                db.commit()
                log_google_auth_outcome(google_settings, "verified_linked")
                return google_session_response(external_identity.user)
    raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Authentication temporarily unavailable")
def member_slug(name: str) -> str: return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
def public_member_out(u: User, team_roles: dict):
    profile = u.public_profile
    skill_groups, archer_focus = profile_skills_data(profile)
    return {"name":u.display_name,"slug":member_slug(u.display_name),"role":team_roles.get(u.display_name, "Team member"),"skills":[skill for skills in skill_groups.values() for skill in skills],"skill_groups":skill_groups,"archer_focus":archer_focus,"avatar_url":download_url(u.avatar.file_storage_key) if u.avatar else None,"email":u.email if profile and profile.show_email_public else None}
@app.get("/api/files/{object_key:path}")
def local_uploaded_file(object_key: str):
    path = local_file(object_key)
    if not path:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "File not found")
    return FileResponse(path)
def presentation_out(p: Presentation, include_url=False):
    data = {"id":p.id,"title":p.title,"slug":p.slug,"version":p.version,"presentation_date":p.presentation_date,"authors":p.authors,"change_summary":p.change_summary,"file_name":p.file_name,"published":p.published,"created_at":p.created_at,"created_by":p.created_by.display_name}
    if include_url:
        assets = p.assets or [PresentationAsset(relative_path=p.file_name, file_name=p.file_name, file_storage_key=p.file_storage_key, content_type=p.content_type, size_bytes=0)]
        data["assets"] = [{"id":a.id,"relative_path":a.relative_path,"file_name":a.file_name,"content_type":a.content_type,"size_bytes":a.size_bytes,"file_url":download_url(a.file_storage_key),"download_url":download_url(a.file_storage_key,a.file_name)} for a in assets]
        data["file_url"] = data["assets"][0]["file_url"]
    return data
def site_content_out(content: SiteContent):
    import json
    return {"projectName":content.project_name,"tagline":content.tagline,"description":content.description,"problem":content.problem,"objectives":content.objectives,"intendedUsers":content.intended_users,"coreFeatures":content.core_features,"roles":json.loads(content.roles_json)}

@app.get("/health", include_in_schema=False)
@app.get("/api/health")
def health(): return {"status":"ok"}
@app.post("/api/auth/login")
def login(body: Login, db: Session = Depends(get_db)):
    user = db.query(User).filter(func.upper(User.username) == body.username.strip().upper()).first()
    if not user or not verify_password(body.password, user.password_hash): raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid username or password")
    return {"access_token":create_token(user.id),"token_type":"bearer","user":user_out(user)}


@app.post("/api/auth/google")
def google_login(body: GoogleLogin, db: Session = Depends(get_db), request: Request = None):
    """Authenticate a verified Google identity or create an ordinary USER.

    Only an administrator-provisioned stable Google subject can resolve to an
    existing privileged account. The public request cannot choose a role,
    attach another Google account, or match an Archer account by email.
    """
    google_settings = get_settings()
    if not google_settings.google_auth_enabled:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Authentication method unavailable")
    if not google_settings.google_web_client_id.strip():
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Authentication method unavailable")
    if not google_auth_limiter.allow(google_auth_rate_key(request)):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Authentication temporarily unavailable")
    try:
        identity = verify_google_id_token(body.credential, google_settings.google_web_client_id)
    except GoogleIdentityVerificationError:
        log_google_auth_outcome(google_settings, "verification_failed")
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid authentication credential")
    return complete_google_login(
        identity,
        db,
        allow_registration=google_settings.google_public_registration_enabled,
        google_settings=google_settings,
    )

@app.get("/api/auth/me")
def me(user: User = Depends(current_user)): return user_out(user)
@app.patch("/api/users/me")
def update_profile(body: ProfileUpdate, user: User = Depends(current_user), db: Session = Depends(get_db)):
    import json
    user.display_name, user.email = body.display_name, str(body.email) if body.email else None
    clean_groups = {category.strip()[:40]: list(dict.fromkeys(skill.strip()[:40] for skill in skills if skill.strip()))[:8] for category, skills in body.skill_groups.items() if category.strip()}
    clean_groups = {category: skills for category, skills in clean_groups.items() if skills}
    if not clean_groups:
        clean_skills = list(dict.fromkeys(skill.strip()[:40] for skill in body.skills if skill.strip()))[:15]
        clean_groups = {"Core skills": clean_skills} if clean_skills else {}
    clean_focus = list(dict.fromkeys(item.strip()[:60] for item in body.archer_focus if item.strip()))[:8]
    profile_data = json.dumps({"skill_groups": clean_groups, "archer_focus": clean_focus})
    if not user.public_profile: db.add(PublicProfile(user_id=user.id, skills_json=profile_data, show_email_public=body.show_email_public))
    else: user.public_profile.skills_json, user.public_profile.show_email_public = profile_data, body.show_email_public
    db.commit(); db.refresh(user); return user_out(user)
@app.post("/api/users/me/password")
def change_password(body: PasswordUpdate, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if body.new_password != body.confirm_password: raise HTTPException(422, "Passwords do not match")
    if not verify_password(body.current_password, user.password_hash): raise HTTPException(400, "Current password is incorrect")
    user.password_hash, user.must_change_password = hash_password(body.new_password), False; db.commit(); return {"message":"Password updated"}
@app.post("/api/users/me/avatar")
async def update_avatar(file: UploadFile = File(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    filename = Path(file.filename or "").name
    suffix = Path(filename).suffix.lower()
    if suffix not in AVATAR_CONTENT_TYPES: raise HTTPException(415, "Profile image must be PNG, JPG, or WEBP")
    contents = await file.read()
    if not contents or len(contents) > 5 * 1024 * 1024: raise HTTPException(413, "Profile image must be between 1 byte and 5 MB")
    key = safe_key("profiles", str(user.id), filename)
    content_type = AVATAR_CONTENT_TYPES[suffix]
    try: upload(key, contents, content_type)
    except Exception: raise HTTPException(502, "Profile image storage failed")
    old_key = user.avatar.file_storage_key if user.avatar else None
    try:
        if user.avatar:
            user.avatar.file_storage_key, user.avatar.content_type = key, content_type
        else: db.add(ProfileAvatar(user_id=user.id, file_storage_key=key, content_type=content_type))
        db.commit(); db.refresh(user)
    except SQLAlchemyError:
        db.rollback()
        cleanup_new_objects([key])
        raise HTTPException(500, "Profile image could not be saved")
    if old_key and old_key != key:
        cleanup_new_objects([old_key])
    return user_out(user)
@app.get("/api/site-content")
def site_content(db: Session = Depends(get_db)):
    return site_content_out(db.get(SiteContent, 1))
@app.patch("/api/admin/site-content")
def update_site_content(body: SiteContentUpdate, user: User = Depends(content_admin), db: Session = Depends(get_db)):
    import json
    content = db.get(SiteContent, 1)
    for key in ("project_name", "tagline", "description", "problem", "objectives", "intended_users", "core_features"):
        setattr(content, key, getattr(body, key).strip())
    content.roles_json = json.dumps({name: role.strip() for name, role in body.roles.items()})
    db.commit(); db.refresh(content); return site_content_out(content)
@app.get("/api/team")
def team(db: Session = Depends(get_db)):
    import json
    roles = json.loads(db.get(SiteContent, 1).roles_json)
    users = db.query(User).filter_by(role="ADMIN").all()
    return sorted([public_member_out(user, roles) for user in users], key=lambda member: member["name"])
@app.get("/api/team/{slug}")
def team_member(slug: str, db: Session = Depends(get_db)):
    import json
    roles = json.loads(db.get(SiteContent, 1).roles_json)
    user = next((candidate for candidate in db.query(User).filter_by(role="ADMIN").all() if member_slug(candidate.display_name) == slug), None)
    if not user: raise HTTPException(404, "Team member not found")
    return public_member_out(user, roles)

# Frameworks the Archer engine can extract routes for; keep in sync with `archer --help`.
ARCHER_FRAMEWORKS = ("actix-web", "axum", "rocket", "poem")
ARCHER_FRAMEWORK_ALIASES = {"actix": "actix-web"}


def parse_frameworks(value) -> list[str]:
    """The frameworks a caller restricted the analysis to; an empty list means every supported one."""
    text = str(value or "").strip()
    if not text or text.lower() == "auto":
        return []
    chosen: list[str] = []
    for raw in text.split(","):
        name = raw.strip().lower().replace("_", "-")
        if not name:
            continue
        name = ARCHER_FRAMEWORK_ALIASES.get(name, name)
        if name not in ARCHER_FRAMEWORKS:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"Unknown framework '{raw.strip()[:40]}'; supported: {', '.join(ARCHER_FRAMEWORKS)}")
        if name not in chosen:
            chosen.append(name)
    return chosen


@app.post("/api/archer/analyze")
async def analyze_repository_upload(
    request: Request,
    user: User = Depends(analyzer_user),
    db: Session = Depends(get_db),
):
    password_changed(user)
    # Parse manually so the role-specific analyzer cap, rather than Starlette's
    # default multipart cap, governs the upload.
    app_settings = get_settings()
    limit = analysis_limits_for(user, app_settings).max_files
    try:
        form = await request.form(max_files=limit + 10, max_fields=limit + 10)
    except Exception:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"Upload could not be read; Archer accepts at most {limit} files")
    files = [item for item in form.getlist("files") if hasattr(item, "read")]
    frameworks = parse_frameworks(form.get("frameworks"))
    return await analyze_repository(
        str(form.get("relative_paths") or "[]"), files, user, db, request, frameworks
    )


@dataclass(frozen=True)
class AnalysisLimits:
    max_files: int
    max_file_bytes: int
    max_total_bytes: int
    timeout_seconds: int
    user_quota: int
    ip_quota: Optional[int]


def analysis_limits_for(user: User, app_settings) -> AnalysisLimits:
    if user.role == "USER":
        return AnalysisLimits(
            max_files=app_settings.analysis_public_max_files,
            max_file_bytes=app_settings.analysis_public_max_file_bytes,
            max_total_bytes=app_settings.analysis_public_max_total_bytes,
            timeout_seconds=app_settings.analysis_public_timeout_seconds,
            user_quota=app_settings.analysis_public_user_quota,
            ip_quota=app_settings.analysis_public_ip_quota,
        )
    return AnalysisLimits(
        max_files=app_settings.analysis_privileged_max_files,
        # Preserve the established upload-file maximum while the new aggregate
        # cap prevents a privileged request exceeding 25 MiB total source.
        max_file_bytes=min(app_settings.max_upload_mb * 1024 * 1024, app_settings.analysis_privileged_max_total_bytes),
        max_total_bytes=app_settings.analysis_privileged_max_total_bytes,
        timeout_seconds=app_settings.analysis_privileged_timeout_seconds,
        user_quota=app_settings.analysis_privileged_user_quota,
        ip_quota=None,
    )


def consume_analysis_limits(db: Session, user: User, request: object, limits: AnalysisLimits, app_settings) -> None:
    quotas = [AnalysisQuota(key=f"analysis:user:{user.id}", limit=limits.user_quota)]
    if limits.ip_quota is not None:
        address = trusted_client_ip(request, app_settings.analysis_trusted_proxy_ips)
        quotas.append(AnalysisQuota(key=f"analysis:ip:{privacy_preserving_ip_key(address)}", limit=limits.ip_quota))
    consume_quotas(db, quotas, app_settings.analysis_quota_window_seconds)


async def analyze_repository(
    relative_paths: str,
    files: list[UploadFile],
    user: User,
    db: Session,
    request: Request | None = None,
    frameworks: list[str] | None = None,
):
    password_changed(user)
    app_settings = get_settings()
    limits = analysis_limits_for(user, app_settings)
    if not files:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Upload at least one repository file")
    try:
        paths = json.loads(relative_paths)
    except json.JSONDecodeError:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Invalid repository path data")
    if not isinstance(paths, list) or len(paths) != len(files):
        paths = [Path(file.filename or "").name for file in files]
    selected = [(file, path) for file, path in zip(files, paths) if not any(part in ARCHER_IGNORED_DIRS for part in Path(str(path).replace("\\", "/")).parts)]
    if len(selected) > limits.max_files:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"Repository contains more than {limits.max_files} analyzable files; exclude generated files")
    if not selected:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "No analyzable repository files were selected")

    if not Path(app_settings.archer_binary).is_file() or not os.access(app_settings.archer_binary, os.X_OK):
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Archer analyzer is not built on the server")

    try:
        consume_analysis_limits(db, user, request, limits, app_settings)
    except AnalysisQuotaExceeded:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "Analysis limit reached. Please try again later.",
            headers={"Retry-After": str(app_settings.analysis_quota_window_seconds)},
        )
    except AnalysisProtectionUnavailable:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Analyzer protection is temporarily unavailable")

    with tempfile.TemporaryDirectory(prefix="archer-analysis-") as directory:
        root = Path(directory).resolve()
        written = 0
        for file, relative_path in selected:
            filename = Path(file.filename or "").name
            target = safe_repository_path(root, str(relative_path))
            if not filename or target.name != filename or target.suffix.lower() not in ARCHER_ALLOWED:
                raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, f"Unsupported repository file: {filename}")
            # Read at most one byte beyond the enforced bound. UploadFile may
            # be backed by disk, so source content is never fully loaded first.
            contents = await file.read(limits.max_file_bytes + 1)
            if not contents or len(contents) > limits.max_file_bytes:
                raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, f"Invalid file size: {filename}")
            if written + len(contents) > limits.max_total_bytes:
                raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Repository source exceeds the analysis size limit")
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(contents)
            written += len(contents)
        try:
            with global_analysis_slot(db, app_settings.analysis_global_slot_enabled):
                completed = await run_archer_engine(
                    app_settings.archer_binary,
                    root,
                    limits.timeout_seconds,
                    app_settings.analysis_max_report_bytes,
                    frameworks=frameworks,
                )
        except AnalysisCapacityUnavailable:
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "Analyzer capacity is currently unavailable. Please try again shortly.",
                headers={"Retry-After": "30"},
            )
        except AnalysisProtectionUnavailable:
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Analyzer protection is temporarily unavailable")
        except AnalyzerTimedOut:
            raise HTTPException(status.HTTP_504_GATEWAY_TIMEOUT, f"Archer analysis timed out after {limits.timeout_seconds} seconds")
        except AnalyzerOutputTooLarge:
            raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Archer returned an oversized report")
        if completed.returncode != 0:
            logger.error("Archer process failed with exit code %s", completed.returncode)
            raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Archer could not analyze this repository")
        try:
            report = json.loads(completed.stdout)
        except json.JSONDecodeError:
            logger.error("Archer returned invalid JSON")
            raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Archer returned an invalid report")
        for route in report.get("routes", []):
            try:
                route["file"] = str(Path(route["file"]).resolve().relative_to(root))
            except (KeyError, ValueError):
                route["file"] = Path(str(route.get("file", "unknown"))).name
            for evidence in route.get("authorization", []):
                try:
                    evidence["file"] = str(Path(evidence["file"]).resolve().relative_to(root))
                except (KeyError, ValueError):
                    evidence["file"] = Path(str(evidence.get("file", "unknown"))).name
        for group in report.get("peer_groups", []):
            for route in group.get("routes", []):
                route["file"] = normalize_report_path(route.get("file"), root)
                for evidence in route.get("authorization", []):
                    evidence["file"] = normalize_report_path(evidence.get("file"), root)
        for finding in report.get("finding_details", []):
            suspicious = finding.get("suspicious_route", {})
            suspicious["file"] = normalize_report_path(suspicious.get("file"), root)
            for evidence in finding.get("suspicious_route_evidence", []):
                evidence["file"] = normalize_report_path(evidence.get("file"), root)
            for route in finding.get("authorized_peer_routes", []):
                route["file"] = normalize_report_path(route.get("file"), root)
                for evidence in route.get("authorization", []):
                    evidence["file"] = normalize_report_path(evidence.get("file"), root)
        graph = report.get("graph")
        if isinstance(graph, dict):
            for node in graph.get("nodes", []):
                if isinstance(node, dict) and node.get("file") is not None:
                    node["file"] = normalize_report_path(node.get("file"), root)
                if isinstance(node, dict) and isinstance(node.get("label"), str):
                    node["label"] = strip_upload_root(node["label"], root)
                if isinstance(node, dict) and isinstance(node.get("id"), str):
                    node["id"] = strip_upload_root(node["id"], root)
            for edge in graph.get("edges", []):
                if isinstance(edge, dict):
                    for end in ("from", "to"):
                        if isinstance(edge.get(end), str):
                            edge[end] = strip_upload_root(edge[end], root)
        report["findings"] = [strip_upload_root(finding, root) for finding in report.get("findings", [])]
        report["parse_errors"] = [strip_upload_root(error, root) for error in report.get("parse_errors", [])]
        # Catch-all: any other report field (assessments, diagnostics, evidence) may embed the temp root.
        report = scrub_upload_root(report, root, Path(directory))
    report["repository_files"] = len(selected)
    report["repository_bytes"] = written
    return report

def normalize_report_path(value: object, root: Path) -> str:
    try:
        return str(Path(str(value)).resolve().relative_to(root))
    except (KeyError, ValueError, TypeError):
        return Path(str(value or "unknown")).name

def scrub_upload_root(value: object, root: Path, raw_root: Path) -> object:
    """Recursively remove the temporary upload directory from every string in the report."""
    prefixes = sorted({f"{root}{os.sep}", f"{raw_root}{os.sep}", str(root), str(raw_root)}, key=len, reverse=True)
    def walk(item: object) -> object:
        if isinstance(item, str):
            for prefix in prefixes:
                item = item.replace(prefix, "")
            return item
        if isinstance(item, list):
            return [walk(entry) for entry in item]
        if isinstance(item, dict):
            return {key: walk(entry) for key, entry in item.items()}
        return item
    return walk(value)


def strip_upload_root(text: str, root: Path) -> str:
    # Engine text embeds paths mid-sentence, so drop the root with its separator
    # rather than only stripping the start of the whole string.
    return text.replace(f"{root}{os.sep}", "").replace(str(root), "").lstrip("/\\")

@app.get("/api/presentations")
def presentations(db: Session = Depends(get_db)):
    return [presentation_out(p) for p in db.query(Presentation).filter_by(published=True).order_by(Presentation.presentation_date.desc()).all()]
@app.get("/api/presentations/{slug}")
def presentation(slug: str, db: Session = Depends(get_db)):
    p = db.query(Presentation).filter_by(slug=slug, published=True).first()
    if not p: raise HTTPException(404, "Presentation not found")
    return presentation_out(p, True)
@app.get("/api/admin/dashboard")
def dashboard(user: User = Depends(admin), db: Session = Depends(get_db)):
    records = db.query(Presentation).order_by(Presentation.created_at.desc()).limit(10).all()
    return {"published_count":db.query(Presentation).filter_by(published=True).count(),"recent":[presentation_out(p) for p in records]}
@app.post("/api/presentations/upload", status_code=201)
async def create_presentation(title: str = Form(..., min_length=1, max_length=200), version: str = Form(..., min_length=1, max_length=40), presentation_date: date = Form(...), authors: str = Form(..., min_length=1), change_summary: str = Form(..., min_length=1), relative_paths: str = Form("[]"), files: list[UploadFile] = File(...), user: User = Depends(admin), db: Session = Depends(get_db)):
    password_changed(user)
    import json
    try: paths = json.loads(relative_paths)
    except json.JSONDecodeError: raise HTTPException(422, "Invalid folder path data")
    if not files or len(files) > 100: raise HTTPException(422, "Upload between 1 and 100 files")
    if not isinstance(paths, list) or len(paths) != len(files): paths = [Path(f.filename or "").name for f in files]
    clean_title, clean_version = title.strip(), version.strip()
    if not clean_title or not clean_version or not authors.strip() or not change_summary.strip():
        raise HTTPException(422, "Presentation metadata cannot be blank")
    if db.query(Presentation).filter_by(title=clean_title, version=clean_version).first():
        raise HTTPException(409, "This title and version already exists; versions are immutable")
    uploaded = []
    try:
        for file, relative_path in zip(files, paths):
            filename = Path(file.filename or "").name
            relative_path = str(relative_path).replace("\\", "/").lstrip("/")
            if not filename or len(filename) > 255 or len(relative_path) > 500 or ".." in Path(relative_path).parts or Path(relative_path).name != filename: raise HTTPException(422, "Invalid folder path")
            suffix = Path(filename).suffix.lower()
            if suffix not in ALLOWED: raise HTTPException(415, f"Unsupported file type: {filename}")
            contents = await file.read()
            if not contents: raise HTTPException(422, f"File is empty: {filename}")
            if len(contents) > settings.max_upload_mb * 1024 * 1024: raise HTTPException(413, f"File exceeds {settings.max_upload_mb} MB limit: {filename}")
            key = safe_key(clean_title, clean_version, filename)
            content_type = CONTENT_TYPES[suffix]
            try: upload(key, contents, content_type)
            except Exception: raise HTTPException(502, "Object storage upload failed; no presentation was created")
            uploaded.append((filename, relative_path, key, content_type, len(contents)))
    except Exception:
        cleanup_new_objects([item[2] for item in uploaded])
        raise
    normalized = re.sub(r"[^a-z0-9]+", "-", f"{clean_title}-{clean_version}".lower()).strip("-")
    filename, _, key, content_type, _ = uploaded[0]
    p = Presentation(title=clean_title, version=clean_version, slug=normalized, presentation_date=presentation_date, authors=authors.strip(), change_summary=change_summary.strip(), file_name=filename, file_storage_key=key, content_type=content_type, created_by_id=user.id)
    db.add(p)
    try:
        db.flush()
        for filename, relative_path, key, content_type, size in uploaded:
            db.add(PresentationAsset(presentation_id=p.id, file_name=filename, relative_path=relative_path, file_storage_key=key, content_type=content_type, size_bytes=size))
        db.commit(); db.refresh(p)
    except IntegrityError:
        db.rollback(); cleanup_new_objects([item[2] for item in uploaded]); raise HTTPException(409, "A presentation with this permanent URL already exists")
    except SQLAlchemyError:
        db.rollback(); cleanup_new_objects([item[2] for item in uploaded]); raise HTTPException(500, "Presentation metadata could not be saved")
    return presentation_out(p)
@app.post("/api/presentations/{presentation_id}/publish")
def publish(presentation_id: int, user: User = Depends(admin), db: Session = Depends(get_db)):
    password_changed(user)
    p = db.get(Presentation, presentation_id)
    if not p: raise HTTPException(404, "Presentation not found")
    p.published = True; db.commit(); db.refresh(p); return presentation_out(p)
@app.delete("/api/presentations/{presentation_id}", status_code=204)
def delete_presentation(presentation_id: int, user: User = Depends(content_admin), db: Session = Depends(get_db)):
    p = db.get(Presentation, presentation_id)
    if not p: raise HTTPException(404, "Presentation not found")
    keys = [p.file_storage_key, *(asset.file_storage_key for asset in p.assets)]
    try: delete_many(keys)
    except Exception: raise HTTPException(502, "Archive storage deletion failed; the archive was not removed")
    db.delete(p); db.commit()
