"""Local tests for operator-provisioned, first-login privileged activation."""
import os
import sys
import unittest
from pathlib import Path

os.environ.setdefault("JWT_SECRET", "test-only-jwt-secret")
os.environ.setdefault("DATABASE_URL", "sqlite+pysqlite:///:memory:")

from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT / "scripts") not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT / "scripts"))

from app.google_identity import GOOGLE_CANONICAL_ISSUER, VerifiedGoogleIdentity  # noqa: E402
from app.main import complete_google_login, content_admin, admin  # noqa: E402
from app.models import Base, ExternalIdentity, PrivilegedGoogleAssignment, PrivilegedGoogleIdentity, User  # noqa: E402
from app.security import hash_password  # noqa: E402
from provision_privileged_google_assignments import provision_pending_assignments  # noqa: E402


def user(name: str, role: str) -> User:
    return User(
        username=name.casefold().replace(" ", "_")[:32],
        display_name=name,
        email=None,
        role=role,
        password_hash=hash_password("safe-test-password"),
        must_change_password=False,
    )


def identity(subject: str, email: str | None, hosted_domain: str | None = None) -> VerifiedGoogleIdentity:
    return VerifiedGoogleIdentity("google", GOOGLE_CANONICAL_ISSUER, subject, email, hosted_domain)


class PendingPrivilegedGoogleAssignmentTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite+pysqlite:///:memory:")
        Base.metadata.create_all(self.engine)

    def tearDown(self):
        self.engine.dispose()

    def _provision(self, db: Session, name: str, email: str, role: str) -> None:
        provision_pending_assignments(
            db,
            [{"display_name": name, "email": email, "role": role}],
        )

    def test_preapproved_admin_email_activates_its_existing_account(self):
        with Session(self.engine) as db:
            target = user("VIDIT GUPTA", "ADMIN")
            db.add(target); db.commit()
            self._provision(db, target.display_name, "vidit@gmail.com", "ADMIN")

            response = complete_google_login(identity("vidit-subject", "vidit@gmail.com"), db, True, object())

            self.assertEqual(response["user"]["id"], target.id)
            self.assertEqual(response["user"]["role"], "ADMIN")
            assignment = db.query(PrivilegedGoogleAssignment).one()
            self.assertEqual(assignment.status, "activated")
            self.assertEqual(assignment.subject, "vidit-subject")
            self.assertEqual(db.query(ExternalIdentity).one().user_id, target.id)

    def test_preapproved_instructor_requires_matching_google_workspace_domain(self):
        with Session(self.engine) as db:
            target = user("SUKHPAL SINGH", "INSTRUCTOR")
            db.add(target); db.commit()
            self._provision(db, target.display_name, "sukhpal@thapar.edu", "INSTRUCTOR")

            response = complete_google_login(
                identity("sukhpal-subject", "sukhpal@thapar.edu", "thapar.edu"), db, True, object()
            )

            self.assertEqual(response["user"]["id"], target.id)
            self.assertEqual(response["user"]["role"], "INSTRUCTOR")

    def test_non_authoritative_institutional_email_cannot_activate_instructor(self):
        with Session(self.engine) as db:
            target = user("SUKHPAL SINGH", "INSTRUCTOR")
            db.add(target); db.commit()
            self._provision(db, target.display_name, "sukhpal@thapar.edu", "INSTRUCTOR")

            with self.assertRaises(HTTPException) as raised:
                complete_google_login(identity("wrong-subject", "sukhpal@thapar.edu"), db, True, object())

            self.assertEqual(raised.exception.status_code, 403)
            self.assertEqual(db.query(ExternalIdentity).count(), 0)
            self.assertEqual(db.query(PrivilegedGoogleAssignment).one().status, "pending")

    def test_unapproved_google_identity_is_an_ordinary_user(self):
        with Session(self.engine) as db:
            response = complete_google_login(identity("ordinary-subject", "ordinary@example.test"), db, True, object())
            self.assertEqual(response["user"]["role"], "USER")
            ordinary = db.get(User, response["user"]["id"])
            with self.assertRaises(HTTPException):
                admin(ordinary)
            with self.assertRaises(HTTPException):
                content_admin(ordinary)

    def test_returning_privileged_subject_uses_its_existing_mapping(self):
        with Session(self.engine) as db:
            target = user("LAVISH GAMBHIR", "ADMIN")
            db.add(target); db.commit()
            self._provision(db, target.display_name, "lavish@gmail.com", "ADMIN")
            first = complete_google_login(identity("lavish-subject", "lavish@gmail.com"), db, True, object())
            second = complete_google_login(identity("lavish-subject", "lavish@gmail.com"), db, True, object())
            self.assertEqual(first["user"]["id"], second["user"]["id"])
            self.assertEqual(db.query(ExternalIdentity).count(), 1)

    def test_missing_verified_email_cannot_activate_a_pending_privileged_profile(self):
        with Session(self.engine) as db:
            target = user("MEHARDEEP SINGH", "ADMIN")
            db.add(target); db.commit()
            self._provision(db, target.display_name, "mehardeep@gmail.com", "ADMIN")

            response = complete_google_login(identity("unverified-email-subject", None), db, True, object())

            self.assertEqual(response["user"]["role"], "USER")
            self.assertEqual(db.query(ExternalIdentity).filter_by(user_id=target.id).count(), 0)
            self.assertEqual(db.query(PrivilegedGoogleAssignment).one().status, "pending")

    def test_different_subject_cannot_claim_an_activated_privileged_assignment(self):
        with Session(self.engine) as db:
            target = user("VIDIT GUPTA", "ADMIN")
            db.add(target); db.commit()
            self._provision(db, target.display_name, "vidit@gmail.com", "ADMIN")
            complete_google_login(identity("approved-subject", "vidit@gmail.com"), db, True, object())

            response = complete_google_login(identity("different-subject", "vidit@gmail.com"), db, True, object())

            self.assertEqual(response["user"]["role"], "USER")
            target_identity = db.query(ExternalIdentity).filter_by(user_id=target.id).one()
            self.assertEqual(target_identity.subject, "approved-subject")

    def test_legacy_divyansh_mapping_remains_unchanged(self):
        with Session(self.engine) as db:
            divyansh = user("DIVYANSH TRIPATHI", "ADMIN")
            db.add(divyansh); db.flush()
            db.add(PrivilegedGoogleIdentity(
                user_id=divyansh.id, provider="google", issuer=GOOGLE_CANONICAL_ISSUER,
                subject="divyansh-existing-subject", intended_role="ADMIN",
            ))
            db.add(ExternalIdentity(
                user_id=divyansh.id, provider="google", issuer=GOOGLE_CANONICAL_ISSUER,
                subject="divyansh-existing-subject",
            ))
            db.commit()
            response = complete_google_login(identity("divyansh-existing-subject", "divyansh@example.test"), db, True, object())
            self.assertEqual(response["user"]["id"], divyansh.id)
            self.assertEqual(db.query(PrivilegedGoogleIdentity).one().subject, "divyansh-existing-subject")
            self.assertEqual(db.query(PrivilegedGoogleAssignment).count(), 0)

    def test_existing_user_identity_conflict_requires_review(self):
        with Session(self.engine) as db:
            target = user("MEHARDEEP SINGH", "ADMIN")
            ordinary = user("TEMPORARY USER", "USER")
            db.add_all([target, ordinary]); db.flush()
            db.add(ExternalIdentity(
                user_id=ordinary.id, provider="google", issuer=GOOGLE_CANONICAL_ISSUER,
                subject="existing-user-subject", email_at_link_time="mehardeep@gmail.com",
            ))
            db.commit()
            self._provision(db, target.display_name, "mehardeep@gmail.com", "ADMIN")

            with self.assertRaises(HTTPException) as raised:
                complete_google_login(identity("existing-user-subject", "mehardeep@gmail.com"), db, True, object())

            self.assertEqual(raised.exception.status_code, 409)
            self.assertEqual(db.query(ExternalIdentity).one().user_id, ordinary.id)

    def test_provisioning_is_idempotent_and_rejects_duplicate_or_conflicting_assignments(self):
        with Session(self.engine) as db:
            first, second = user("VIDIT GUPTA", "ADMIN"), user("LAVISH GAMBHIR", "ADMIN")
            db.add_all([first, second]); db.commit()
            assignments = [{"display_name": first.display_name, "email": "shared@gmail.com", "role": "ADMIN"}]
            self.assertEqual(provision_pending_assignments(db, assignments), 1)
            self.assertEqual(provision_pending_assignments(db, assignments), 0)
            with self.assertRaisesRegex(RuntimeError, "conflicting"):
                provision_pending_assignments(db, [{"display_name": second.display_name, "email": "shared@gmail.com", "role": "ADMIN"}])
            db.rollback()
            self.assertEqual(db.query(PrivilegedGoogleAssignment).count(), 1)

    def test_dry_run_does_not_persist_an_assignment(self):
        with Session(self.engine) as db:
            target = user("VIDIT GUPTA", "ADMIN")
            db.add(target); db.commit()
            created = provision_pending_assignments(
                db,
                [{"display_name": target.display_name, "email": "vidit@gmail.com", "role": "ADMIN"}],
                dry_run=True,
            )
            self.assertEqual(created, 1)
            self.assertEqual(db.query(PrivilegedGoogleAssignment).count(), 0)

    def test_repeat_activation_converges_on_one_external_identity(self):
        with Session(self.engine) as db:
            target = user("VIDIT GUPTA", "ADMIN")
            db.add(target); db.commit()
            self._provision(db, target.display_name, "vidit@gmail.com", "ADMIN")
            complete_google_login(identity("vidit-subject", "vidit@gmail.com"), db, True, object())
            response = complete_google_login(identity("vidit-subject", "vidit@gmail.com"), db, True, object())
            self.assertEqual(response["user"]["id"], target.id)
            self.assertEqual(db.query(ExternalIdentity).count(), 1)


if __name__ == "__main__":
    unittest.main()
