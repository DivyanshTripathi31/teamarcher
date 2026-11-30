"""Focused Phase 1 tests for passwordless external identity foundations."""
import os
import tempfile
import unittest
from pathlib import Path
from typing import Optional

# Keep tests self-contained: importing the FastAPI module validates settings.
os.environ.setdefault("JWT_SECRET", "test-only-jwt-secret")
os.environ.setdefault("DATABASE_URL", "sqlite+pysqlite:///:memory:")

from alembic import command
from alembic.config import Config
from fastapi import HTTPException
from sqlalchemy import Boolean, Column, DateTime, Integer, MetaData, String, Table, create_engine, inspect, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.main import Login, login
from app.models import Base, ExternalIdentity, User
from app.security import hash_password, verify_password


BACKEND_DIR = Path(__file__).resolve().parents[1]


def make_user(username: str, role: str, password_hash: Optional[str]) -> User:
    return User(
        username=username,
        display_name=username.title(),
        email=f"{username.lower()}@example.test",
        role=role,
        password_hash=password_hash,
        must_change_password=False,
    )


def migration_config(database_url: str) -> Config:
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    os.environ["DATABASE_URL"] = database_url
    return config


def create_pre_phase_one_schema(database_url: str, config: Config) -> None:
    """Create the relevant 20260817_01 schema shape on a disposable SQLite DB.

    The historical initial migration uses PostgreSQL's ``now()`` expression,
    which SQLite cannot parse.  Stamping its equivalent pre-Phase-1 users
    schema lets this test exercise the new revision's true upgrade/downgrade
    path without rewriting an already-applied production migration.
    """
    metadata = MetaData()
    Table(
        "users",
        metadata,
        Column("id", Integer, primary_key=True),
        Column("username", String(32), nullable=False),
        Column("display_name", String(100), nullable=False),
        Column("email", String(254), nullable=True),
        Column("role", String(20), nullable=False),
        Column("password_hash", String(255), nullable=False),
        Column("must_change_password", Boolean, nullable=False),
        Column("created_at", DateTime(timezone=True), server_default=text("CURRENT_TIMESTAMP"), nullable=False),
    )
    engine = create_engine(database_url)
    metadata.create_all(engine)
    engine.dispose()
    command.stamp(config, "20260817_01")


class GoogleIdentityFoundationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine("sqlite+pysqlite:///:memory:")
        Base.metadata.create_all(self.engine)

    def tearDown(self) -> None:
        self.engine.dispose()

    def test_existing_roles_and_future_user_rows_remain_representable(self) -> None:
        with Session(self.engine) as db:
            admin = make_user("ADMIN_ONE", "ADMIN", hash_password("admin-password"))
            instructor = make_user("INSTRUCTOR_ONE", "INSTRUCTOR", hash_password("instructor-password"))
            future_user = make_user("GOOGLE_USER", "USER", None)
            db.add_all([admin, instructor, future_user])
            db.commit()

            self.assertEqual(db.get(User, admin.id).role, "ADMIN")
            self.assertEqual(db.get(User, instructor.id).role, "INSTRUCTOR")
            self.assertEqual(db.get(User, future_user.id).role, "USER")
            self.assertIsNone(db.get(User, future_user.id).password_hash)
            self.assertTrue(verify_password("admin-password", admin.password_hash))

    def test_passwordless_account_cannot_use_existing_password_login(self) -> None:
        with Session(self.engine) as db:
            passwordless_user = make_user("GOOGLE_USER", "USER", None)
            db.add(passwordless_user)
            db.commit()

            self.assertFalse(verify_password("any-password", passwordless_user.password_hash))
            with self.assertRaises(HTTPException) as raised:
                login(Login(username="google_user", password="any-password"), db)
            self.assertEqual(raised.exception.status_code, 401)
            self.assertEqual(raised.exception.detail, "Invalid username or password")

    def test_one_user_cannot_link_multiple_google_identities(self) -> None:
        with Session(self.engine) as db:
            user = make_user("LINKED_USER", "USER", None)
            db.add(user)
            db.flush()
            db.add(
                ExternalIdentity(
                    user_id=user.id,
                    provider="google",
                    issuer="https://accounts.google.com",
                    subject="google-subject-one",
                    email_at_link_time="one@example.test",
                )
            )
            db.commit()
            db.add(
                ExternalIdentity(
                    user_id=user.id,
                    provider="google",
                    issuer="https://accounts.google.com",
                    subject="google-subject-two",
                )
            )
            with self.assertRaises(IntegrityError):
                db.commit()
            db.rollback()

    def test_external_identity_cannot_link_to_two_users(self) -> None:
        with Session(self.engine) as db:
            first = make_user("FIRST_USER", "USER", None)
            second = make_user("SECOND_USER", "USER", None)
            db.add_all([first, second])
            db.flush()
            db.add(
                ExternalIdentity(
                    user_id=first.id,
                    provider="google",
                    issuer="https://accounts.google.com",
                    subject="stable-subject",
                )
            )
            db.commit()
            db.add(
                ExternalIdentity(
                    user_id=second.id,
                    provider="google",
                    issuer="https://accounts.google.com",
                    subject="stable-subject",
                )
            )
            with self.assertRaises(IntegrityError):
                db.commit()

    def test_migration_upgrade_and_downgrade_on_disposable_database(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            database_path = Path(directory) / "migration.sqlite3"
            database_url = f"sqlite:///{database_path}"
            previous_database_url = os.environ.get("DATABASE_URL")
            try:
                config = migration_config(database_url)
                create_pre_phase_one_schema(database_url, config)
                command.upgrade(config, "head")
                inspector = inspect(create_engine(database_url))
                self.assertIn("external_identities", inspector.get_table_names())
                identity_foreign_keys = inspector.get_foreign_keys("external_identities")
                self.assertEqual(identity_foreign_keys[0]["referred_table"], "users")
                self.assertEqual(identity_foreign_keys[0]["options"].get("ondelete"), "CASCADE")
                self.assertIn(
                    "ix_external_identities_user_id",
                    {index["name"] for index in inspector.get_indexes("external_identities")},
                )
                self.assertIn("privileged_google_identities", inspector.get_table_names())
                self.assertIn(
                    "uq_external_identities_google_user",
                    {index["name"] for index in inspector.get_indexes("external_identities")},
                )
                password_hash = next(
                    column for column in inspector.get_columns("users") if column["name"] == "password_hash"
                )
                self.assertTrue(password_hash["nullable"])

                command.downgrade(config, "20260817_01")
                inspector = inspect(create_engine(database_url))
                self.assertNotIn("external_identities", inspector.get_table_names())
                password_hash = next(
                    column for column in inspector.get_columns("users") if column["name"] == "password_hash"
                )
                self.assertFalse(password_hash["nullable"])
            finally:
                if previous_database_url is None:
                    os.environ.pop("DATABASE_URL", None)
                else:
                    os.environ["DATABASE_URL"] = previous_database_url

    def test_migration_downgrade_refuses_passwordless_users(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            database_path = Path(directory) / "migration.sqlite3"
            database_url = f"sqlite:///{database_path}"
            previous_database_url = os.environ.get("DATABASE_URL")
            try:
                config = migration_config(database_url)
                create_pre_phase_one_schema(database_url, config)
                command.upgrade(config, "head")
                engine = create_engine(database_url)
                with engine.begin() as connection:
                    connection.execute(
                        text(
                            "INSERT INTO users "
                            "(username, display_name, role, password_hash, must_change_password) "
                            "VALUES ('PASSWORDLESS', 'Passwordless', 'USER', NULL, 0)"
                        )
                    )
                with self.assertRaises(RuntimeError):
                    command.downgrade(config, "20260817_01")
            finally:
                if previous_database_url is None:
                    os.environ.pop("DATABASE_URL", None)
                else:
                    os.environ["DATABASE_URL"] = previous_database_url


if __name__ == "__main__":
    unittest.main()
