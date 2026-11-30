"""Explicitly provision one verified Google subject for an existing privileged user.

This command is intentionally outside FastAPI. It never derives privilege from
email, a browser request, or a username supplied by a client; an operator must
run it while connected to the intended Archer database after independently
verifying the Google account's stable ``sub`` value.
"""
from __future__ import annotations

import getpass
import sys
from pathlib import Path

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError


BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.database import SessionLocal  # noqa: E402
from app.google_identity import GOOGLE_CANONICAL_ISSUER, GOOGLE_PROVIDER  # noqa: E402
from app.models import ExternalIdentity, PrivilegedGoogleIdentity, User  # noqa: E402


PRIVILEGED_ROLES = {"ADMIN", "INSTRUCTOR"}


def provision(db, *, username: str, subject: str, intended_role: str) -> None:
    """Create an idempotent pending mapping, refusing every ambiguous state."""
    user = db.scalar(select(User).where(func.upper(User.username) == username.upper()).with_for_update())
    if not user:
        raise RuntimeError("No Archer account has that username")
    if intended_role not in PRIVILEGED_ROLES or user.role != intended_role:
        raise RuntimeError("The selected account does not hold the requested privileged role")

    subject_mapping = db.scalar(
        select(PrivilegedGoogleIdentity)
        .where(
            PrivilegedGoogleIdentity.provider == GOOGLE_PROVIDER,
            PrivilegedGoogleIdentity.issuer == GOOGLE_CANONICAL_ISSUER,
            PrivilegedGoogleIdentity.subject == subject,
        )
        .with_for_update()
    )
    user_mapping = db.scalar(
        select(PrivilegedGoogleIdentity).where(PrivilegedGoogleIdentity.user_id == user.id).with_for_update()
    )
    existing_identity = db.scalar(
        select(ExternalIdentity)
        .where(
            ExternalIdentity.provider == GOOGLE_PROVIDER,
            ExternalIdentity.issuer == GOOGLE_CANONICAL_ISSUER,
            ExternalIdentity.subject == subject,
        )
        .with_for_update()
    )
    user_identity = db.scalar(
        select(ExternalIdentity)
        .where(ExternalIdentity.user_id == user.id, ExternalIdentity.provider == GOOGLE_PROVIDER)
        .with_for_update()
    )

    if existing_identity and existing_identity.user_id != user.id:
        raise RuntimeError("That Google identity is already associated with another Archer account")
    if user_identity and user_identity.subject != subject:
        raise RuntimeError("That Archer account already has a different Google identity")
    if subject_mapping and subject_mapping.user_id != user.id:
        raise RuntimeError("That Google identity is already provisioned for another Archer account")
    if user_mapping and user_mapping.subject != subject:
        raise RuntimeError("That Archer account already has a different privileged Google mapping")

    if subject_mapping and user_mapping:
        if subject_mapping.intended_role != intended_role:
            raise RuntimeError("The existing privileged mapping has a conflicting role")
        return

    db.add(
        PrivilegedGoogleIdentity(
            user_id=user.id,
            provider=GOOGLE_PROVIDER,
            issuer=GOOGLE_CANONICAL_ISSUER,
            subject=subject,
            intended_role=intended_role,
        )
    )
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise RuntimeError("A concurrent or conflicting privileged mapping was detected") from exc


def read_required(prompt: str) -> str:
    value = input(prompt).strip()
    if not value:
        raise RuntimeError("A required value was not provided")
    return value


def main() -> int:
    try:
        username = read_required("Existing Archer username: ")
        subject = getpass.getpass("Verified Google subject (input hidden): ").strip()
        role = read_required("Intended role (ADMIN or INSTRUCTOR): ").upper()
        if len(subject) > 255:
            raise RuntimeError("Google subject is invalid")
        with SessionLocal() as db:
            provision(db, username=username, subject=subject, intended_role=role)
    except RuntimeError as exc:
        print(f"Provisioning stopped: {exc}", file=sys.stderr)
        return 2
    print("Privileged Google identity mapping is ready. No credentials were displayed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
