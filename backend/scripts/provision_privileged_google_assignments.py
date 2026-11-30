"""Create reviewed pending Google activations for existing Archer accounts.

The input file is intentionally local/operator controlled.  It contains no
Google subjects or credentials, and this command never creates Archer users or
changes their roles.  First sign-in later supplies a Google-verified subject.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError


BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.database import SessionLocal  # noqa: E402
from app.google_identity import GOOGLE_PROVIDER, normalize_google_email  # noqa: E402
from app.models import ExternalIdentity, PrivilegedGoogleAssignment, PrivilegedGoogleIdentity, User  # noqa: E402


PRIVILEGED_ROLES = {"ADMIN", "INSTRUCTOR"}


def load_assignments(path: Path) -> list[dict[str, str]]:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise RuntimeError("The assignment file could not be read") from exc
    if not isinstance(payload, list) or not payload:
        raise RuntimeError("The assignment file must contain a non-empty JSON array")
    assignments: list[dict[str, str]] = []
    for item in payload:
        if not isinstance(item, dict) or set(item) != {"display_name", "email", "role"}:
            raise RuntimeError("Each assignment must contain only display_name, email, and role")
        if not all(isinstance(item[key], str) and item[key].strip() for key in item):
            raise RuntimeError("Every assignment value must be a non-empty string")
        assignments.append({key: item[key].strip() for key in item})
    return assignments


def provision_pending_assignments(db, assignments: list[dict[str, str]], *, dry_run: bool = False) -> int:
    """Provision reviewed assignments atomically, returning newly created rows."""
    seen_names: set[str] = set()
    seen_emails: set[str] = set()
    created = 0
    for item in assignments:
        display_name = item["display_name"]
        role = item["role"].upper()
        approved_email = normalize_google_email(item["email"])
        if role not in PRIVILEGED_ROLES or not approved_email:
            raise RuntimeError("An assignment has an invalid role or approved email")
        name_key = display_name.casefold()
        if name_key in seen_names or approved_email in seen_emails:
            raise RuntimeError("The assignment file contains a duplicate target or email")
        seen_names.add(name_key)
        seen_emails.add(approved_email)

        users = list(db.scalars(select(User).where(func.upper(User.display_name) == display_name.upper()).with_for_update()))
        if len(users) != 1:
            raise RuntimeError("Each assignment must match exactly one existing Archer profile")
        user = users[0]
        if user.role != role:
            raise RuntimeError("The existing Archer profile does not hold the approved role")
        if db.scalar(select(ExternalIdentity).where(ExternalIdentity.user_id == user.id, ExternalIdentity.provider == GOOGLE_PROVIDER).with_for_update()):
            raise RuntimeError("An Archer profile already has a Google identity and requires reviewed reassignment")
        if db.scalar(select(PrivilegedGoogleIdentity).where(PrivilegedGoogleIdentity.user_id == user.id).with_for_update()):
            raise RuntimeError("An Archer profile already has a legacy privileged Google mapping")

        by_user = db.scalar(select(PrivilegedGoogleAssignment).where(PrivilegedGoogleAssignment.user_id == user.id).with_for_update())
        by_email = db.scalar(
            select(PrivilegedGoogleAssignment)
            .where(PrivilegedGoogleAssignment.provider == GOOGLE_PROVIDER, PrivilegedGoogleAssignment.approved_email == approved_email)
            .with_for_update()
        )
        if by_user or by_email:
            existing = by_user or by_email
            if (
                existing.user_id == user.id
                and existing.approved_email == approved_email
                and existing.intended_role == role
            ):
                continue
            raise RuntimeError("A conflicting privileged Google assignment already exists")
        db.add(
            PrivilegedGoogleAssignment(
                user_id=user.id,
                provider=GOOGLE_PROVIDER,
                approved_email=approved_email,
                intended_role=role,
                status="pending",
            )
        )
        created += 1
    if dry_run:
        db.rollback()
        return created
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise RuntimeError("A concurrent or conflicting privileged Google assignment was detected") from exc
    return created


def main() -> int:
    parser = argparse.ArgumentParser(description="Provision reviewed pending privileged Google assignments")
    parser.add_argument("--assignments-file", required=True, type=Path)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    try:
        assignments = load_assignments(args.assignments_file)
        with SessionLocal() as db:
            created = provision_pending_assignments(db, assignments, dry_run=args.dry_run)
    except RuntimeError as exc:
        print(f"Provisioning stopped: {exc}", file=sys.stderr)
        return 2
    action = "would be created" if args.dry_run else "created"
    print(f"{created} pending privileged Google assignment(s) {action}. No credentials or identities were displayed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
