from datetime import date, datetime
from typing import Optional
from sqlalchemy import Boolean, Date, DateTime, ForeignKey, Index, Integer, String, Text, UniqueConstraint, func, text
from sqlalchemy.orm import Mapped, mapped_column, relationship
from .database import Base

class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String(32), unique=True, index=True)
    display_name: Mapped[str] = mapped_column(String(100))
    email: Mapped[Optional[str]] = mapped_column(String(254), nullable=True)
    role: Mapped[str] = mapped_column(String(20))
    # Google-created accounts have no local password. Existing accounts retain
    # their password hash so the compatibility login path remains available.
    password_hash: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    must_change_password: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    avatar: Mapped[Optional["ProfileAvatar"]] = relationship(back_populates="user", uselist=False, cascade="all, delete-orphan")
    public_profile: Mapped[Optional["PublicProfile"]] = relationship(back_populates="user", uselist=False, cascade="all, delete-orphan")
    external_identities: Mapped[list["ExternalIdentity"]] = relationship(
        back_populates="user", cascade="all, delete-orphan", passive_deletes=True
    )
    privileged_google_identity: Mapped[Optional["PrivilegedGoogleIdentity"]] = relationship(
        back_populates="user", uselist=False, cascade="all, delete-orphan", passive_deletes=True
    )
    privileged_google_assignment: Mapped[Optional["PrivilegedGoogleAssignment"]] = relationship(
        back_populates="user", uselist=False, cascade="all, delete-orphan", passive_deletes=True
    )


class ExternalIdentity(Base):
    """A verified external identity linked explicitly to one Archer user.

    The provider's stable subject, rather than an email address, establishes
    ownership.  ``email_at_link_time`` is retained only for display/audit use.
    """

    __tablename__ = "external_identities"
    __table_args__ = (
        UniqueConstraint(
            "provider",
            "issuer",
            "subject",
            name="uq_external_identity_provider_issuer_subject",
        ),
        # Archer currently supports Google as its sole external provider.  A
        # partial uniqueness constraint lets a future provider have its own
        # mapping while enforcing one Google identity per Archer account.
        Index(
            "uq_external_identities_google_user",
            "user_id",
            unique=True,
            postgresql_where=text("provider = 'google'"),
            sqlite_where=text("provider = 'google'"),
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    provider: Mapped[str] = mapped_column(String(32))
    issuer: Mapped[str] = mapped_column(String(255))
    subject: Mapped[str] = mapped_column(String(255))
    email_at_link_time: Mapped[Optional[str]] = mapped_column(String(254), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    last_verified_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    user: Mapped[User] = relationship(back_populates="external_identities")


class PrivilegedGoogleIdentity(Base):
    """An administrator-controlled pending or active privileged Google mapping.

    This is deliberately separate from ordinary external identities: it allows
    a verified stable Google subject to be provisioned for an existing Archer
    account without trusting email matching or browser supplied role data.
    """

    __tablename__ = "privileged_google_identities"
    __table_args__ = (
        UniqueConstraint(
            "provider",
            "issuer",
            "subject",
            name="uq_privileged_google_provider_issuer_subject",
        ),
        UniqueConstraint("user_id", name="uq_privileged_google_user"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    provider: Mapped[str] = mapped_column(String(32), nullable=False, default="google")
    issuer: Mapped[str] = mapped_column(String(255), nullable=False)
    subject: Mapped[str] = mapped_column(String(255), nullable=False)
    intended_role: Mapped[str] = mapped_column(String(20), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    user: Mapped[User] = relationship(back_populates="privileged_google_identity")


class PrivilegedGoogleAssignment(Base):
    """A preapproved email-to-account activation record for a privileged user.

    This record is created only by the operator provisioning command.  It is
    not an identity: after first verified sign-in, ``ExternalIdentity`` remains
    the authoritative stable-subject mapping used by every later login.
    """

    __tablename__ = "privileged_google_assignments"
    __table_args__ = (
        UniqueConstraint("user_id", name="uq_privileged_google_assignment_user"),
        UniqueConstraint("provider", "approved_email", name="uq_privileged_google_assignment_email"),
        UniqueConstraint(
            "provider", "issuer", "subject", name="uq_privileged_google_assignment_subject"
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    provider: Mapped[str] = mapped_column(String(32), nullable=False, default="google")
    approved_email: Mapped[str] = mapped_column(String(254), nullable=False)
    intended_role: Mapped[str] = mapped_column(String(20), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending")
    issuer: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    subject: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    activated_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    user: Mapped[User] = relationship(back_populates="privileged_google_assignment")


class ExternalIdentityChallenge(Base):
    """Legacy account-linking state retained non-destructively for old data.

    The current Google Identity Services login flow does not create or read
    these records. They remain in the schema until a separately reviewed data
    retirement migration can be made safely.
    """

    __tablename__ = "external_identity_challenges"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    operation: Mapped[str] = mapped_column(String(32))
    target_identity_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("external_identities.id", ondelete="SET NULL"), nullable=True
    )
    state_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    nonce_hash: Mapped[str] = mapped_column(String(64))
    # PKCE verifiers are short-lived protected server-side challenge material.
    # They are never returned to the browser, API client, or logs.
    pkce_verifier: Mapped[str] = mapped_column(String(128))
    browser_binding_hash: Mapped[str] = mapped_column(String(64))
    session_fingerprint_hash: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    consumed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)


class AnalysisRateLimit(Base):
    """Short-lived PostgreSQL-backed counters for analyzer abuse controls."""

    __tablename__ = "analysis_rate_limits"

    key: Mapped[str] = mapped_column(String(160), primary_key=True)
    count: Mapped[int] = mapped_column(Integer)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)

class ProfileAvatar(Base):
    __tablename__ = "profile_avatars"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), unique=True)
    file_storage_key: Mapped[str] = mapped_column(String(500), unique=True)
    content_type: Mapped[str] = mapped_column(String(100))
    user: Mapped[User] = relationship(back_populates="avatar")

class PublicProfile(Base):
    __tablename__ = "public_profiles"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), unique=True)
    skills_json: Mapped[str] = mapped_column(Text, default="[]")
    show_email_public: Mapped[bool] = mapped_column(Boolean, default=False)
    user: Mapped[User] = relationship(back_populates="public_profile")

class Presentation(Base):
    __tablename__ = "presentations"
    __table_args__ = (UniqueConstraint("title", "version", name="uq_presentation_title_version"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String(200))
    slug: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    version: Mapped[str] = mapped_column(String(40))
    presentation_date: Mapped[date] = mapped_column(Date)
    authors: Mapped[str] = mapped_column(Text)
    change_summary: Mapped[str] = mapped_column(Text)
    file_name: Mapped[str] = mapped_column(String(255))
    file_storage_key: Mapped[str] = mapped_column(String(500), unique=True)
    content_type: Mapped[str] = mapped_column(String(100))
    published: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    created_by_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    created_by: Mapped[User] = relationship()
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    assets: Mapped[list["PresentationAsset"]] = relationship(back_populates="presentation", cascade="all, delete-orphan")

class PresentationAsset(Base):
    __tablename__ = "presentation_assets"
    id: Mapped[int] = mapped_column(primary_key=True)
    presentation_id: Mapped[int] = mapped_column(ForeignKey("presentations.id"), index=True)
    relative_path: Mapped[str] = mapped_column(String(500))
    file_name: Mapped[str] = mapped_column(String(255))
    file_storage_key: Mapped[str] = mapped_column(String(500), unique=True)
    content_type: Mapped[str] = mapped_column(String(100))
    size_bytes: Mapped[int] = mapped_column(Integer)
    presentation: Mapped[Presentation] = relationship(back_populates="assets")

class SiteContent(Base):
    __tablename__ = "site_content"
    id: Mapped[int] = mapped_column(primary_key=True)
    project_name: Mapped[str] = mapped_column(String(100), default="ARCHER")
    tagline: Mapped[str] = mapped_column(String(300))
    description: Mapped[str] = mapped_column(Text)
    problem: Mapped[str] = mapped_column(Text)
    objectives: Mapped[str] = mapped_column(Text)
    intended_users: Mapped[str] = mapped_column(Text)
    core_features: Mapped[str] = mapped_column(Text)
    roles_json: Mapped[str] = mapped_column(Text)
