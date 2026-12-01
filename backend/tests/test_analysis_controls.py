"""Focused Phase 3 tests for analyzer authorization and safety controls."""
import asyncio
from contextlib import contextmanager
from io import BytesIO
import json
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fastapi import HTTPException, UploadFile

from app import main
from app.analysis_execution import AnalyzerResult, AnalyzerTimedOut
from app.analysis_protection import (
    AnalysisCapacityUnavailable,
    AnalysisProtectionUnavailable,
    AnalysisQuota,
    AnalysisQuotaExceeded,
    consume_quotas,
    global_analysis_slot,
    trusted_client_ip,
)


def upload(name, contents=b"fn main() {}"):
    return UploadFile(filename=name, file=BytesIO(contents))


def settings(**overrides):
    values = {
        "archer_binary": sys.executable,
        "max_upload_mb": 50,
        "public_user_analysis_enabled": True,
        "analysis_public_max_files": 50,
        "analysis_public_max_file_bytes": 1024 * 1024,
        "analysis_public_max_total_bytes": 5 * 1024 * 1024,
        "analysis_public_timeout_seconds": 30,
        "analysis_public_user_quota": 3,
        "analysis_public_ip_quota": 10,
        "analysis_privileged_max_files": 500,
        "analysis_privileged_max_total_bytes": 25 * 1024 * 1024,
        "analysis_privileged_timeout_seconds": 120,
        "analysis_privileged_user_quota": 10,
        "analysis_quota_window_seconds": 900,
        "analysis_max_report_bytes": 5 * 1024 * 1024,
        "analysis_global_slot_enabled": False,
        "analysis_trusted_proxy_ips": "",
    }
    values.update(overrides)
    return SimpleNamespace(**values)


def user(user_id, role, must_change_password=False):
    return SimpleNamespace(id=user_id, role=role, must_change_password=must_change_password)


async def successful_engine(_binary, _root, _timeout, _max_report, **_kwargs):
    return AnalyzerResult(returncode=0, stdout=json.dumps({"routes": [], "findings": [], "parse_errors": []}), stderr="")


@contextmanager
def unavailable_slot(*_args, **_kwargs):
    raise AnalysisCapacityUnavailable
    yield


class AnalyzerAuthorizationTests(unittest.TestCase):
    def test_unauthenticated_call_is_rejected_before_analyzer_authorization(self):
        class Database:
            def get(self, *_args):
                raise AssertionError("database lookup must not run without credentials")
        with self.assertRaises(HTTPException) as raised:
            main.current_user(None, Database())
        self.assertEqual(raised.exception.status_code, 401)

    def test_user_authorization_is_feature_gated_without_changing_admin_rules(self):
        public_user = user(1, "USER")
        with patch.object(main, "get_settings", return_value=settings(public_user_analysis_enabled=False)):
            with self.assertRaises(HTTPException) as denied:
                main.analyzer_user(public_user)
        self.assertEqual(denied.exception.status_code, 403)

        with patch.object(main, "get_settings", return_value=settings()):
            self.assertIs(main.analyzer_user(public_user), public_user)
        administrator = user(2, "ADMIN")
        instructor = user(3, "INSTRUCTOR")
        self.assertIs(main.analyzer_user(administrator), administrator)
        self.assertIs(main.analyzer_user(instructor), instructor)
        with self.assertRaises(HTTPException) as privileged:
            main.admin(public_user)
        self.assertEqual(privileged.exception.status_code, 403)

    def test_legacy_must_change_password_remains_enforced(self):
        with self.assertRaises(HTTPException) as raised:
            main.password_changed(user(1, "ADMIN", must_change_password=True))
        self.assertEqual(raised.exception.status_code, 403)


class AnalyzerLimitTests(unittest.TestCase):
    def analyze(self, actor, files, relative_paths=None, app_settings=None, engine=successful_engine):
        app_settings = app_settings or settings()
        relative_paths = relative_paths or [item.filename for item in files]
        with patch.object(main, "get_settings", return_value=app_settings), patch.object(
            main, "consume_analysis_limits"
        ) as consume, patch.object(main, "run_archer_engine", side_effect=engine):
            result = asyncio.run(
                main.analyze_repository(
                    relative_paths=json.dumps(relative_paths),
                    files=files,
                    user=actor,
                    db=object(),
                )
            )
        return result, consume

    def test_user_and_privileged_limits_are_distinct(self):
        public = main.analysis_limits_for(user(1, "USER"), settings())
        admin = main.analysis_limits_for(user(2, "ADMIN"), settings())
        instructor = main.analysis_limits_for(user(3, "INSTRUCTOR"), settings())
        self.assertEqual((public.max_files, public.max_file_bytes, public.max_total_bytes, public.timeout_seconds), (50, 1024 * 1024, 5 * 1024 * 1024, 30))
        self.assertEqual((admin.max_files, admin.max_total_bytes, admin.timeout_seconds), (500, 25 * 1024 * 1024, 120))
        self.assertEqual(admin, instructor)

    def test_user_file_count_per_file_and_aggregate_limits(self):
        actor = user(1, "USER")
        with self.assertRaises(HTTPException) as count_error:
            self.analyze(actor, [upload(f"{index}.rs") for index in range(51)])
        self.assertEqual(count_error.exception.status_code, 422)

        with self.assertRaises(HTTPException) as file_error:
            self.analyze(actor, [upload("large.rs", b"x" * (1024 * 1024 + 1))])
        self.assertEqual(file_error.exception.status_code, 413)

        with self.assertRaises(HTTPException) as total_error:
            self.analyze(actor, [upload(f"{index}.rs", b"x" * (1024 * 1024)) for index in range(6)])
        self.assertEqual(total_error.exception.status_code, 413)

    def test_timeout_and_capacity_errors_are_non_sensitive(self):
        actor = user(1, "USER")
        async def timed_out(*_args, **_kwargs):
            raise AnalyzerTimedOut
        with self.assertRaises(HTTPException) as timeout_error:
            self.analyze(actor, [upload("main.rs")], engine=timed_out)
        self.assertEqual(timeout_error.exception.status_code, 504)

        with patch.object(main, "get_settings", return_value=settings(analysis_global_slot_enabled=True)), patch.object(
            main, "consume_analysis_limits"
        ), patch.object(main, "global_analysis_slot", unavailable_slot):
            with self.assertRaises(HTTPException) as capacity_error:
                asyncio.run(main.analyze_repository(relative_paths="[]", files=[upload("main.rs")], user=actor, db=object()))
        self.assertEqual(capacity_error.exception.status_code, 503)

    def test_path_traversal_is_rejected_and_results_are_not_persisted(self):
        actor = user(1, "USER")
        with self.assertRaises(HTTPException) as raised:
            self.analyze(actor, [upload("main.rs")], ["../outside.rs"])
        self.assertEqual(raised.exception.status_code, 422)
        result, consume = self.analyze(actor, [upload("main.rs")])
        self.assertEqual(result["repository_files"], 1)
        self.assertNotIn("history", result)
        consume.assert_called_once()


class AnalyzerQuotaKeyTests(unittest.TestCase):
    def test_user_and_trusted_proxy_ip_quotas_are_bound_to_server_identity(self):
        actor = user(42, "USER")
        request = SimpleNamespace(
            client=SimpleNamespace(host="127.0.0.1"),
            headers={"x-real-ip": "203.0.113.8", "x-forwarded-for": "attacker-controlled"},
        )
        captured = []
        with patch("app.main.consume_quotas", side_effect=lambda _db, quotas, _window: captured.extend(quotas)):
            main.consume_analysis_limits(object(), actor, request, main.analysis_limits_for(actor, settings()), settings(analysis_trusted_proxy_ips="127.0.0.1"))
        self.assertEqual(len(captured), 2)
        self.assertTrue(any(item.key == "analysis:user:42" for item in captured))
        self.assertTrue(any(item.key.startswith("analysis:ip:") for item in captured))
        self.assertEqual(trusted_client_ip(request, ""), "127.0.0.1")
        self.assertEqual(trusted_client_ip(request, "127.0.0.1"), "203.0.113.8")


class ScalarResult:
    def __init__(self, value):
        self.value = value

    def scalar_one(self):
        return self.value


class FakePostgresConnection:
    dialect = SimpleNamespace(name="postgresql")

    def __init__(self, lock_results=(True,)):
        self.lock_results = iter(lock_results)
        self.statements = []

    def execute(self, statement, _parameters=None):
        text = str(statement)
        self.statements.append(text)
        if "pg_try_advisory_lock" in text:
            return ScalarResult(next(self.lock_results))
        return ScalarResult(True)


class FakePostgresSession:
    def __init__(self, lock_results=(True,), quota_counts=()):
        self.connection_value = FakePostgresConnection(lock_results)
        self.quota_counts = iter(quota_counts)
        self.commits = 0
        self.rollbacks = 0

    def connection(self):
        return self.connection_value

    def execute(self, statement, _parameters=None):
        if "RETURNING count" in str(statement):
            return ScalarResult(next(self.quota_counts))
        return ScalarResult(None)

    def commit(self):
        self.commits += 1

    def rollback(self):
        self.rollbacks += 1


class SharedProtectionTests(unittest.TestCase):
    def test_advisory_slot_releases_after_success_and_exception(self):
        db = FakePostgresSession()
        with global_analysis_slot(db, True):
            pass
        self.assertTrue(any("pg_try_advisory_lock" in item for item in db.connection_value.statements))
        self.assertTrue(any("pg_advisory_unlock" in item for item in db.connection_value.statements))

        db = FakePostgresSession()
        with self.assertRaises(RuntimeError):
            with global_analysis_slot(db, True):
                raise RuntimeError("engine failure")
        self.assertTrue(any("pg_advisory_unlock" in item for item in db.connection_value.statements))

    def test_global_slot_and_atomic_quota_failures_do_not_allow_execution(self):
        with self.assertRaises(AnalysisCapacityUnavailable):
            with global_analysis_slot(FakePostgresSession(lock_results=(False,)), True):
                pass

        db = FakePostgresSession(quota_counts=(1, 4))
        with self.assertRaises(AnalysisQuotaExceeded):
            consume_quotas(
                db,
                [AnalysisQuota("analysis:ip:test", 10), AnalysisQuota("analysis:user:1", 3)],
                900,
            )
        self.assertEqual(db.rollbacks, 1)
        self.assertEqual(db.commits, 0)

    def test_shared_controls_fail_closed_without_postgresql(self):
        class NonPostgresSession:
            def connection(self):
                return SimpleNamespace(dialect=SimpleNamespace(name="sqlite"))
        with self.assertRaises(AnalysisProtectionUnavailable):
            consume_quotas(NonPostgresSession(), [AnalysisQuota("analysis:user:1", 3)], 900)


if __name__ == "__main__":
    unittest.main()
