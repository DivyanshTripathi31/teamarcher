from functools import lru_cache
from pathlib import Path
from typing import Literal, Optional
from pydantic_settings import BaseSettings, SettingsConfigDict


def default_archer_binary() -> str:
    project_root = Path(__file__).resolve().parents[2]
    release_binary = project_root / "archer-starter" / "target" / "release" / "archer"
    debug_binary = project_root / "archer-starter" / "target" / "debug" / "archer"
    return str(release_binary if release_binary.exists() else debug_binary)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=Path(__file__).resolve().parents[1] / ".env", extra="ignore")
    database_url: str = "postgresql+psycopg://archer:archer_local_only@localhost:5432/archer"
    database_auto_create: bool = True
    jwt_secret: str
    jwt_expire_minutes: int = 480
    # Defaults to production so diagnostics cannot be enabled accidentally on a
    # deployed service. Local-only diagnostics require an explicit development
    # or test environment as well as their own feature flag.
    app_environment: Literal["development", "test", "production"] = "production"
    # Google authentication is opt-in for each environment. This web client
    # ID is an audience value, not an OAuth client secret.
    google_auth_enabled: bool = False
    google_web_client_id: str = ""
    google_public_registration_enabled: bool = False
    # Local-only categorical authentication diagnostic. Never enable this on
    # deployed environments; it is additionally ignored outside development/test.
    google_auth_local_diagnostic_logging: bool = False
    google_auth_attempt_limit: int = 20
    google_auth_attempt_window_seconds: int = 300
    # Public analysis is independently gated until EC2/RDS controls are
    # verified. Privileged analysis remains available under its existing roles.
    public_user_analysis_enabled: bool = False
    analysis_public_max_files: int = 50
    analysis_public_max_file_bytes: int = 1 * 1024 * 1024
    analysis_public_max_total_bytes: int = 5 * 1024 * 1024
    analysis_public_timeout_seconds: int = 30
    analysis_public_user_quota: int = 3
    analysis_public_ip_quota: int = 10
    analysis_privileged_max_files: int = 500
    analysis_privileged_max_total_bytes: int = 25 * 1024 * 1024
    analysis_privileged_timeout_seconds: int = 120
    analysis_privileged_user_quota: int = 10
    analysis_quota_window_seconds: int = 15 * 60
    analysis_max_report_bytes: int = 5 * 1024 * 1024
    analysis_global_slot_enabled: bool = True
    analysis_trusted_proxy_ips: str = ""
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"
    # A production EC2 host authenticates to S3 through its IAM role/default
    # AWS credential provider chain. Do not place access keys in production
    # configuration. Static credentials are retained only for local MinIO.
    s3_bucket: str = ""
    aws_region: str = "us-east-1"
    aws_access_key_id: str = ""
    aws_secret_access_key: str = ""
    s3_endpoint_url: Optional[str] = None
    s3_public_endpoint_url: Optional[str] = None
    local_storage_dir: str = "/private/tmp/archer-object-storage"
    local_storage_public_base_url: str = "http://127.0.0.1:8000"
    seed_initial_users: bool = False
    initial_user_passwords_json: str = "{}"
    max_upload_mb: int = 50
    archer_binary: str = default_archer_binary()
    archer_max_files: int = 5000
    archer_max_total_mb: int = 45


@lru_cache
def get_settings() -> Settings:
    return Settings()
