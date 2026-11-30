"""Tests for the deliberately local/operator-only privileged mapping command."""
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

from app.google_identity import GOOGLE_CANONICAL_ISSUER  # noqa: E402
from app.models import Base, ExternalIdentity, PrivilegedGoogleIdentity, User  # noqa: E402
from provision_privileged_google_identity import provision  # noqa: E402


def user(username: str, role: str) -> User:
    return User(
        username=username,
        display_name=username.title(),
        email=None,
        role=role,
        password_hash="existing-password-hash",
        must_change_password=False,
    )


class PrivilegedGoogleProvisioningTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite+pysqlite:///:memory:")
        Base.metadata.create_all(self.engine)

    def tearDown(self):
        self.engine.dispose()

    def test_maps_only_an_existing_account_with_the_same_privileged_role(self):
        with Session(self.engine) as db:
            administrator = user("ADMIN_ONE", "ADMIN")
            db.add(administrator)
            db.commit()

            provision(db, username="admin_one", subject="verified-admin-subject", intended_role="ADMIN")

            mapping = db.query(PrivilegedGoogleIdentity).one()
            self.assertEqual(mapping.user_id, administrator.id)
            self.assertEqual(mapping.intended_role, "ADMIN")
            self.assertEqual(mapping.issuer, GOOGLE_CANONICAL_ISSUER)
            self.assertEqual(db.query(ExternalIdentity).count(), 0)

    def test_same_mapping_is_idempotent_but_conflicts_are_rejected(self):
        with Session(self.engine) as db:
            first = user("ADMIN_ONE", "ADMIN")
            second = user("ADMIN_TWO", "ADMIN")
            db.add_all([first, second])
            db.commit()
            provision(db, username="ADMIN_ONE", subject="stable-subject", intended_role="ADMIN")
            provision(db, username="ADMIN_ONE", subject="stable-subject", intended_role="ADMIN")
            self.assertEqual(db.query(PrivilegedGoogleIdentity).count(), 1)

            with self.assertRaisesRegex(RuntimeError, "already provisioned"):
                provision(db, username="ADMIN_TWO", subject="stable-subject", intended_role="ADMIN")
            db.rollback()
            self.assertEqual(db.query(PrivilegedGoogleIdentity).count(), 1)

    def test_never_promotes_a_user_or_overwrites_a_different_google_identity(self):
        with Session(self.engine) as db:
            ordinary = user("ORDINARY", "USER")
            administrator = user("ADMIN_ONE", "ADMIN")
            db.add_all([ordinary, administrator])
            db.flush()
            db.add(
                ExternalIdentity(
                    user_id=administrator.id,
                    provider="google",
                    issuer=GOOGLE_CANONICAL_ISSUER,
                    subject="existing-subject",
                )
            )
            db.commit()

            with self.assertRaisesRegex(RuntimeError, "does not hold"):
                provision(db, username="ORDINARY", subject="ordinary-subject", intended_role="ADMIN")
            db.rollback()
            with self.assertRaisesRegex(RuntimeError, "already has a different"):
                provision(db, username="ADMIN_ONE", subject="different-subject", intended_role="ADMIN")
            db.rollback()
            self.assertEqual(db.query(PrivilegedGoogleIdentity).count(), 0)


if __name__ == "__main__":
    unittest.main()
