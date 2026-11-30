"""Focused Phase 2A tests for verified, explicitly linked Google login."""
import logging
import os
import unittest
from pathlib import Path
from uvicorn.config import LOGGING_CONFIG
from types import SimpleNamespace
from unittest.mock import patch

os.environ.setdefault("JWT_SECRET", "test-only-jwt-secret")
os.environ.setdefault("DATABASE_URL", "sqlite+pysqlite:///:memory:")

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.google_identity import (
    GOOGLE_CANONICAL_ISSUER,
    GoogleIdentityVerificationError,
    VerifiedGoogleIdentity,
    verify_google_id_token,
)
from app.main import GoogleLogin, Login, app, google_login, login
from app.models import Base, ExternalIdentity, PrivilegedGoogleIdentity, User
from app.security import hash_password


BACKEND_DIR = Path(__file__).resolve().parents[1]


def verified_claims(**overrides):
    claims = {
        "iss": "accounts.google.com",
        "sub": "google-stable-subject",
        "aud": "test-client-id",
        "email": "identity@example.test",
        "email_verified": True,
    }
    claims.update(overrides)
    return claims


def make_user(username, role, password_hash=None, must_change_password=False):
    return User(
        username=username,
        display_name=username.title(),
        email=f"{username.lower()}@example.test",
        role=role,
        password_hash=password_hash,
        must_change_password=must_change_password,
    )


class GoogleIdentityVerificationTests(unittest.TestCase):
    def test_runtime_requirements_include_google_auth_requests_transport(self):
        requirements = (BACKEND_DIR / "requirements.txt").read_text(encoding="utf-8")
        self.assertIn("google-auth[requests]==2.37.0", requirements)

    def test_missing_client_id_fails_closed(self):
        with self.assertRaises(GoogleIdentityVerificationError):
            verify_google_id_token("credential", "", token_verifier=lambda *_: verified_claims())

    def test_missing_or_invalid_credential_fails_closed(self):
        with self.assertRaises(GoogleIdentityVerificationError):
            verify_google_id_token("", "client", token_verifier=lambda *_: verified_claims())
        with self.assertRaises(GoogleIdentityVerificationError):
            verify_google_id_token("credential", "client", token_verifier=lambda *_: (_ for _ in ()).throw(ValueError()))

    def test_signature_expiry_and_audience_verification_failures_are_rejected(self):
        for failure in ("invalid signature", "expired", "wrong audience"):
            with self.subTest(failure=failure):
                with self.assertRaises(GoogleIdentityVerificationError):
                    verify_google_id_token(
                        "credential",
                        "client",
                        token_verifier=lambda *_: (_ for _ in ()).throw(ValueError(failure)),
                    )

    def test_wrong_issuer_and_invalid_subject_are_rejected(self):
        with self.assertRaises(GoogleIdentityVerificationError):
            verify_google_id_token("credential", "client", token_verifier=lambda *_: verified_claims(iss="https://evil.example"))
        for subject in (None, "", " subject", "x" * 256):
            with self.subTest(subject=subject):
                with self.assertRaises(GoogleIdentityVerificationError):
                    verify_google_id_token("credential", "client", token_verifier=lambda *_: verified_claims(sub=subject))

    def test_equivalent_google_issuers_share_one_canonical_value(self):
        first = verify_google_id_token("credential", "client", token_verifier=lambda *_: verified_claims(iss="accounts.google.com"))
        second = verify_google_id_token("credential", "client", token_verifier=lambda *_: verified_claims(iss=GOOGLE_CANONICAL_ISSUER))
        self.assertEqual(first.issuer, GOOGLE_CANONICAL_ISSUER)
        self.assertEqual(first.issuer, second.issuer)
        self.assertEqual(first.subject, second.subject)
        self.assertEqual(first.email_at_link_time, "identity@example.test")

class GoogleLinkedLoginTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite+pysqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.enabled_settings = SimpleNamespace(
            google_auth_enabled=True,
            google_web_client_id="test-client-id",
            google_public_registration_enabled=True,
        )

    def tearDown(self):
        self.engine.dispose()

    def _login(self, db, identity):
        with patch("app.main.get_settings", return_value=self.enabled_settings), patch(
            "app.main.verify_google_id_token", return_value=identity
        ):
            return google_login(GoogleLogin(credential="credential"), db)

    def test_feature_flag_disabled_rejects_without_verifying(self):
        with Session(self.engine) as db, patch(
            "app.main.get_settings", return_value=SimpleNamespace(google_auth_enabled=False, google_web_client_id="test-client-id")
        ), patch("app.main.verify_google_id_token") as verifier:
            with self.assertRaises(HTTPException) as raised:
                google_login(GoogleLogin(credential="credential"), db)
            self.assertEqual(raised.exception.status_code, 404)
            verifier.assert_not_called()

    def test_google_login_schema_rejects_a_client_claimed_role(self):
        with self.assertRaises(ValidationError):
            GoogleLogin(credential="credential", role="ADMIN")

    def test_legacy_account_linking_routes_are_not_exposed(self):
        paths = {route.path for route in app.routes}
        self.assertNotIn("/api/users/me/external-identities", paths)
        self.assertNotIn("/api/users/me/external-identities/link/begin", paths)
        self.assertNotIn("/api/auth/google/link/callback", paths)

    def test_enabled_feature_without_client_id_is_unavailable(self):
        with Session(self.engine) as db, patch(
            "app.main.get_settings", return_value=SimpleNamespace(google_auth_enabled=True, google_web_client_id="")
        ), patch("app.main.verify_google_id_token") as verifier:
            with self.assertRaises(HTTPException) as raised:
                google_login(GoogleLogin(credential="credential"), db)
            self.assertEqual(raised.exception.status_code, 503)
            verifier.assert_not_called()

    def test_invalid_verified_credential_returns_generic_failure(self):
        with Session(self.engine) as db, patch("app.main.get_settings", return_value=self.enabled_settings), patch(
            "app.main.verify_google_id_token", side_effect=GoogleIdentityVerificationError("invalid")
        ):
            with self.assertRaises(HTTPException) as raised:
                google_login(GoogleLogin(credential="credential"), db)
            self.assertEqual(raised.exception.status_code, 401)
            self.assertEqual(raised.exception.detail, "Invalid authentication credential")

    def test_unlinked_identity_creates_private_user_without_email_merge(self):
        # A matching email is deliberately insufficient to merge an account.
        identity = VerifiedGoogleIdentity("google", GOOGLE_CANONICAL_ISSUER, "unlinked-subject", "existing@example.test")
        with Session(self.engine) as db:
            user = make_user("EXISTING", "ADMIN", hash_password("password"))
            db.add(user)
            db.commit()
            user_count = db.query(User).count()
            identity_count = db.query(ExternalIdentity).count()
            response = self._login(db, identity)
            self.assertEqual(response["user"]["role"], "USER")
            self.assertNotEqual(response["user"]["id"], user.id)
            self.assertEqual(db.query(User).count(), user_count + 1)
            self.assertEqual(db.query(ExternalIdentity).count(), identity_count + 1)

    def test_returning_public_google_user_keeps_the_same_account_without_duplicates(self):
        identity = VerifiedGoogleIdentity("google", GOOGLE_CANONICAL_ISSUER, "returning-public-subject", None)
        with Session(self.engine) as db:
            first = self._login(db, identity)
            second = self._login(db, identity)

            self.assertEqual(first["user"]["id"], second["user"]["id"])
            self.assertEqual(second["user"]["role"], "USER")
            self.assertEqual(db.query(User).count(), 1)
            self.assertEqual(db.query(ExternalIdentity).count(), 1)

    def test_linked_accounts_preserve_roles_and_must_change_password(self):
        for role, must_change_password in (("ADMIN", True), ("INSTRUCTOR", False), ("USER", False)):
            with self.subTest(role=role):
                with Session(self.engine) as db:
                    users_before = db.query(User).count()
                    identities_before = db.query(ExternalIdentity).count()
                    user = make_user(f"{role}_USER", role, None, must_change_password)
                    db.add(user)
                    db.flush()
                    linked_identity = ExternalIdentity(
                        user_id=user.id,
                        provider="google",
                        issuer=GOOGLE_CANONICAL_ISSUER,
                        subject=f"{role.lower()}-subject",
                    )
                    db.add(linked_identity)
                    db.commit()
                    response = self._login(
                        db,
                        VerifiedGoogleIdentity("google", GOOGLE_CANONICAL_ISSUER, linked_identity.subject, None),
                    )
                    self.assertTrue(response["access_token"])
                    self.assertEqual(response["user"]["id"], user.id)
                    self.assertEqual(response["user"]["role"], role)
                    self.assertEqual(response["user"]["must_change_password"], must_change_password)
                    self.assertEqual(db.query(User).count(), users_before + 1)
                    self.assertEqual(db.query(ExternalIdentity).count(), identities_before + 1)
                    db.refresh(linked_identity)
                    self.assertIsNotNone(linked_identity.last_verified_at)

    def test_explicit_privileged_mapping_resolves_to_existing_admin_without_email_matching(self):
        identity = VerifiedGoogleIdentity(
            "google", GOOGLE_CANONICAL_ISSUER, "provisioned-admin-subject", "untrusted@example.test"
        )
        with Session(self.engine) as db:
            administrator = make_user("EXISTING_ADMIN", "ADMIN", hash_password("password"))
            db.add(administrator)
            db.flush()
            db.add(
                PrivilegedGoogleIdentity(
                    user_id=administrator.id,
                    provider="google",
                    issuer=GOOGLE_CANONICAL_ISSUER,
                    subject=identity.subject,
                    intended_role="ADMIN",
                )
            )
            db.commit()

            response = self._login(db, identity)

            self.assertEqual(response["user"]["id"], administrator.id)
            self.assertEqual(response["user"]["role"], "ADMIN")
            linked = db.query(ExternalIdentity).filter_by(user_id=administrator.id, provider="google").one()
            self.assertEqual(linked.subject, identity.subject)
            self.assertEqual(linked.email_at_link_time, "untrusted@example.test")

    def test_explicit_privileged_mapping_preserves_instructor_scope(self):
        identity = VerifiedGoogleIdentity("google", GOOGLE_CANONICAL_ISSUER, "provisioned-instructor-subject", None)
        with Session(self.engine) as db:
            instructor = make_user("EXISTING_INSTRUCTOR", "INSTRUCTOR", hash_password("password"))
            db.add(instructor)
            db.flush()
            db.add(
                PrivilegedGoogleIdentity(
                    user_id=instructor.id,
                    provider="google",
                    issuer=GOOGLE_CANONICAL_ISSUER,
                    subject=identity.subject,
                    intended_role="INSTRUCTOR",
                )
            )
            db.commit()

            response = self._login(db, identity)

            self.assertEqual(response["user"]["id"], instructor.id)
            self.assertEqual(response["user"]["role"], "INSTRUCTOR")

    def test_mismatched_privileged_mapping_fails_closed(self):
        identity = VerifiedGoogleIdentity("google", GOOGLE_CANONICAL_ISSUER, "bad-mapping-subject", None)
        with Session(self.engine) as db:
            administrator = make_user("MISCONFIGURED_ADMIN", "ADMIN", hash_password("password"))
            db.add(administrator)
            db.flush()
            db.add(
                PrivilegedGoogleIdentity(
                    user_id=administrator.id,
                    provider="google",
                    issuer=GOOGLE_CANONICAL_ISSUER,
                    subject=identity.subject,
                    intended_role="INSTRUCTOR",
                )
            )
            db.commit()

            with self.assertRaises(HTTPException) as raised:
                self._login(db, identity)

            self.assertEqual(raised.exception.status_code, 409)
            self.assertEqual(db.query(ExternalIdentity).count(), 0)

    def test_existing_password_login_remains_functional(self):
        with Session(self.engine) as db:
            user = make_user("PASSWORD_USER", "ADMIN", hash_password("correct-password"))
            db.add(user)
            db.commit()
            response = login(Login(username="password_user", password="correct-password"), db)
            self.assertEqual(response["user"]["id"], user.id)
            self.assertEqual(response["user"]["role"], "ADMIN")


class GoogleAuthenticationDiagnosticTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite+pysqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.settings = SimpleNamespace(
            app_environment="development",
            google_auth_enabled=True,
            google_web_client_id="test-client-id",
            google_public_registration_enabled=False,
            google_auth_local_diagnostic_logging=True,
        )
        # Other application tests may configure Uvicorn's shared logger.  Keep
        # this test focused on the application's selected logger rather than
        # an incidental prior test's logger level.
        self._diagnostic_logger = logging.getLogger("uvicorn.error")
        self._diagnostic_logger.disabled = False
        self._diagnostic_logger.setLevel(logging.INFO)

    def tearDown(self):
        self.engine.dispose()

    def _login(self, db, verifier):
        with patch("app.main.get_settings", return_value=self.settings), patch(
            "app.main.google_auth_limiter", type("AllowAllLimiter", (), {"allow": lambda *_: True})()
        ), patch("app.main.verify_google_id_token") as verify:
            if isinstance(verifier, Exception):
                verify.side_effect = verifier
            else:
                verify.return_value = verifier
            return google_login(GoogleLogin(credential="test-credential"), db)

    def test_local_diagnostic_uses_uvicorn_info_logger_with_only_non_sensitive_categories(self):
        self.assertEqual(LOGGING_CONFIG["loggers"]["uvicorn.error"]["level"], "INFO")
        unlinked = VerifiedGoogleIdentity(
            "google", GOOGLE_CANONICAL_ISSUER, "unlinked-subject", "unlinked@example.test"
        )
        linked = VerifiedGoogleIdentity(
            "google", GOOGLE_CANONICAL_ISSUER, "linked-subject", "linked@example.test"
        )
        outcomes = (
            (GoogleIdentityVerificationError("internal verification detail"), "verification_failed"),
            (unlinked, "verified_unlinked_registration_disabled"),
        )

        with Session(self.engine) as db:
            for verifier, expected in outcomes:
                with self.subTest(expected=expected), self.assertLogs("uvicorn.error", level="INFO") as logs:
                    with self.assertRaises(HTTPException):
                        self._login(db, verifier)
                self.assertEqual(logs.output, [f"INFO:uvicorn.error:google_auth_outcome={expected}"])

            user = make_user("LINKED", "ADMIN")
            db.add(user)
            db.flush()
            db.add(
                ExternalIdentity(
                    user_id=user.id,
                    provider=linked.provider,
                    issuer=linked.issuer,
                    subject=linked.subject,
                )
            )
            db.commit()
            with self.assertLogs("uvicorn.error", level="INFO") as logs:
                response = self._login(db, linked)

        self.assertEqual(response["user"]["role"], "ADMIN")
        self.assertEqual(logs.output, ["INFO:uvicorn.error:google_auth_outcome=verified_linked"])
        logged = "\n".join(logs.output)
        for forbidden in ("test-credential", "test-client-id", "unlinked-subject", "linked-subject", "@example.test"):
            self.assertNotIn(forbidden, logged)

    def test_diagnostic_is_suppressed_when_default_disabled_or_production(self):
        for environment, enabled in (("development", False), ("production", True)):
            with self.subTest(environment=environment, enabled=enabled):
                self.settings.app_environment = environment
                self.settings.google_auth_local_diagnostic_logging = enabled
                with Session(self.engine) as db, patch("app.main.get_settings", return_value=self.settings), patch(
                    "app.main.google_auth_limiter", type("AllowAllLimiter", (), {"allow": lambda *_: True})()
                ), patch("app.main.verify_google_id_token", side_effect=GoogleIdentityVerificationError("internal")), patch(
                    "app.main.google_auth_diagnostic_logger.info"
                ) as diagnostic_log:
                    with self.assertRaises(HTTPException):
                        google_login(GoogleLogin(credential="test-credential"), db)
                diagnostic_log.assert_not_called()


if __name__ == "__main__":
    unittest.main()
