"""Safety tests for the isolated Google-linking test-account helper."""
import os
import sys
import unittest
from pathlib import Path

os.environ.setdefault("JWT_SECRET", "test-only-jwt-secret")
os.environ.setdefault("DATABASE_URL", "sqlite+pysqlite:///:memory:")

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

BACKEND_ROOT = Path(__file__).resolve().parents[1]
SCRIPTS_ROOT = BACKEND_ROOT / "scripts"
if str(SCRIPTS_ROOT) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_ROOT))

from create_local_link_test_user import (  # noqa: E402
    TEST_USERNAME,
    UnsafeDatabaseTarget,
    create_test_user,
    validate_local_test_database,
)
from app.models import Base, ExternalIdentity, User  # noqa: E402
from app.security import verify_password  # noqa: E402


class CreateLocalLinkTestUserTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite+pysqlite:///:memory:")
        Base.metadata.create_all(self.engine)

    def tearDown(self):
        self.engine.dispose()

    def test_accepts_only_the_explicit_local_postgresql_target(self):
        accepted = validate_local_test_database(
            "postgresql+psycopg://local_user:local_password@127.0.0.1:5432/archer"
        )
        self.assertEqual(accepted.host, "127.0.0.1")
        for target in (
            "postgresql+psycopg://user:password@localhost:5432/archer",
            "postgresql+psycopg://user:password@127.0.0.1:5432/other_database",
            "postgresql+psycopg://user:password@teamarcher.example.rds.amazonaws.com:5432/archer",
            "sqlite+pysqlite:////tmp/archer.sqlite",
        ):
            with self.subTest(target=target), self.assertRaises(UnsafeDatabaseTarget):
                validate_local_test_database(target)

    def test_creates_password_backed_user_without_external_identity(self):
        with Session(self.engine) as db:
            account = create_test_user(db, "local-test-password")
            self.assertEqual(account.username, TEST_USERNAME)
            self.assertEqual(account.role, "USER")
            self.assertFalse(account.must_change_password)
            self.assertTrue(verify_password("local-test-password", account.password_hash))
            self.assertEqual(db.query(ExternalIdentity).filter_by(user_id=account.id).count(), 0)

    def test_duplicate_username_is_rejected_without_resetting_the_existing_account(self):
        with Session(self.engine) as db:
            first = create_test_user(db, "first-local-password")
            original_hash = first.password_hash
            with self.assertRaisesRegex(RuntimeError, "Refusing to modify existing account"):
                create_test_user(db, "second-local-password")
            db.rollback()
            preserved = db.query(User).filter_by(username=TEST_USERNAME).one()
            self.assertEqual(preserved.password_hash, original_hash)
            self.assertTrue(verify_password("first-local-password", preserved.password_hash))


if __name__ == "__main__":
    unittest.main()
