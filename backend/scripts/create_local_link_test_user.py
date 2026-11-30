"""Create the one disposable local account used to test Google linking.

This development utility is intentionally outside FastAPI startup and does
not call bootstrap_database() or seed().  It can only target the explicitly
named local PostgreSQL test database and refuses to modify an existing user.
"""
from __future__ import annotations

import getpass
import os
import sys
from pathlib import Path

from sqlalchemy import create_engine, func, select
from sqlalchemy.engine import URL, make_url
from sqlalchemy.orm import Session


# Permit the documented direct invocation from the backend directory without
# turning this development helper into part of the application package.
BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.models import User  # noqa: E402
from app.config import get_settings  # noqa: E402
from app.security import hash_password  # noqa: E402


TEST_USERNAME = "archer_link_test"
TEST_DISPLAY_NAME = "Archer Link Test"
TEST_ROLE = "USER"


class UnsafeDatabaseTarget(ValueError):
    """Raised before connecting when a target is not the disposable local DB."""


def validate_local_test_database(database_url: str) -> URL:
    """Allow only PostgreSQL at 127.0.0.1:5432/archer.

    The exact host requirement deliberately rejects ``localhost`` too: it
    avoids accidental use of a tunnel, a rewritten hosts entry, or an RDS URL.
    """
    try:
        url = make_url(database_url)
    except Exception as exc:
        raise UnsafeDatabaseTarget("Refusing an invalid database target") from exc
    driver = (url.drivername or "").lower()
    if (
        not driver.startswith("postgresql")
        or url.host != "127.0.0.1"
        or url.port != 5432
        or url.database != "archer"
    ):
        raise UnsafeDatabaseTarget(
            "Refusing to write: DATABASE_URL must target PostgreSQL at 127.0.0.1:5432/archer"
        )
    return url


def create_test_user(db: Session, password: str) -> User:
    """Create exactly one disposable password-backed USER, or change nothing."""
    existing = db.scalar(select(User).where(func.upper(User.username) == TEST_USERNAME.upper()))
    if existing is not None:
        raise RuntimeError(f"Refusing to modify existing account: {TEST_USERNAME}")
    account = User(
        username=TEST_USERNAME,
        display_name=TEST_DISPLAY_NAME,
        email=None,
        role=TEST_ROLE,
        password_hash=hash_password(password),
        # This account is deliberately ready for Profile Studio and linking;
        # do not introduce the seeded-account temporary-password workflow.
        must_change_password=False,
    )
    db.add(account)
    db.commit()
    db.refresh(account)
    return account


def prompt_password() -> str:
    password = getpass.getpass("Password for disposable local test account: ")
    confirmation = getpass.getpass("Confirm password: ")
    if password != confirmation:
        raise RuntimeError("Passwords did not match; no account was created")
    if len(password) < 10:
        raise RuntimeError("Password must be at least 10 characters; no account was created")
    return password


def main() -> int:
    # Settings loads the existing local backend .env when DATABASE_URL is not
    # already exported, so the invocation itself never puts credentials into
    # shell history or command-line arguments.
    database_url = os.environ.get("DATABASE_URL") or get_settings().database_url
    try:
        validate_local_test_database(database_url)
    except UnsafeDatabaseTarget as exc:
        print(str(exc), file=sys.stderr)
        return 2

    # Ask for the secret only after rejecting non-local targets.  No password,
    # password hash, connection URL, or existing-account details are printed.
    try:
        password = prompt_password()
    except RuntimeError as exc:
        print(str(exc), file=sys.stderr)
        return 2

    engine = create_engine(database_url, pool_pre_ping=True)
    try:
        with Session(engine) as db:
            # Independently verify the server selected the intended database
            # before a write, rather than trusting the URL string alone.
            current_database = db.execute(select(func.current_database())).scalar_one()
            if current_database != "archer":
                print("Refusing to write: connected database is not the local test database.", file=sys.stderr)
                return 2
            try:
                create_test_user(db, password)
            except RuntimeError as exc:
                db.rollback()
                print(str(exc), file=sys.stderr)
                return 2
    finally:
        engine.dispose()

    print(f"Created disposable local USER account: {TEST_USERNAME}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
