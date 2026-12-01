import asyncio
import json
import sys
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from fastapi import HTTPException

from app import main
from app.analysis_execution import AnalyzerResult
from tests.test_archer_report_paths import upload


class FakeForm(dict):
    """The parts of a Starlette form the endpoint reads."""

    def __init__(self, files, **fields):
        super().__init__(fields)
        self._files = files

    def getlist(self, name):
        return self._files if name == "files" else []


class FakeRequest:
    def __init__(self, form):
        self._form = form

    async def form(self, **_limits):
        return self._form


class FrameworkSelectionTests(TestCase):
    user = SimpleNamespace(id=1, role="ADMIN", must_change_password=False)

    def run_analysis(self, frameworks=None):
        """Captures the validated framework selection at the hardened runner boundary."""
        calls = []

        async def engine(_binary, _root, _timeout, _max_report, *, frameworks=None):
            calls.append(frameworks)
            return AnalyzerResult(returncode=0, stdout=json.dumps({"routes": [], "files_scanned": 1}), stderr="")

        settings = SimpleNamespace(
            archer_binary=sys.executable, max_upload_mb=50,
            analysis_privileged_max_total_bytes=45 * 1024 * 1024,
            analysis_privileged_max_files=5000, analysis_privileged_timeout_seconds=30,
            analysis_privileged_user_quota=10, analysis_max_report_bytes=5 * 1024 * 1024,
            analysis_global_slot_enabled=False,
        )
        with patch.object(main, "get_settings", return_value=settings), patch.object(main, "run_archer_engine", side_effect=engine), patch.object(main, "consume_analysis_limits"):
            asyncio.run(
                main.analyze_repository(
                    json.dumps(["Cargo.toml", "src/main.rs"]),
                    [upload("Cargo.toml", b"[package]\n"), upload("main.rs", b"fn main() {}\n")],
                    self.user,
                    db=object(),
                    frameworks=frameworks,
                )
            )
        return calls[0]

    def test_no_selection_leaves_the_engine_to_detect_frameworks_itself(self):
        for frameworks in (None, []):
            command = self.run_analysis(frameworks)
            self.assertIn(command, (None, []))

    def test_a_selection_is_passed_to_the_engine_after_the_path(self):
        frameworks = self.run_analysis(["axum", "poem"])
        self.assertEqual(frameworks, ["axum", "poem"])

    def test_the_form_value_is_normalised_and_validated(self):
        parse = main.parse_frameworks
        self.assertEqual(parse(None), [])
        self.assertEqual(parse(""), [])
        self.assertEqual(parse("auto"), [])
        self.assertEqual(parse(" AUTO "), [])
        self.assertEqual(parse("axum"), ["axum"])
        self.assertEqual(parse("Axum, Poem ,actix_web,actix,rocket,axum"), ["axum", "poem", "actix-web", "rocket"])
        self.assertEqual(parse(" , "), [])

    def test_unknown_frameworks_are_rejected_with_the_supported_list(self):
        with self.assertRaises(HTTPException) as caught:
            main.parse_frameworks("axum,warp")
        self.assertEqual(caught.exception.status_code, 422)
        self.assertIn("warp", caught.exception.detail)
        self.assertIn("actix-web, axum, rocket, poem", caught.exception.detail)
        # Nothing about the value reaches the engine command line unvalidated.
        for hostile in ("axum; rm -rf /", "--json", "../x"):
            with self.assertRaises(HTTPException):
                main.parse_frameworks(hostile)


class EndpointFrameworkFieldTests(TestCase):
    user = SimpleNamespace(id=1, role="ADMIN", must_change_password=False)

    def post(self, **fields):
        calls = self.calls = []

        async def engine(_binary, _root, _timeout, _max_report, *, frameworks=None):
            calls.append(frameworks)
            return AnalyzerResult(returncode=0, stdout=json.dumps({"routes": [], "files_scanned": 1}), stderr="")

        form = FakeForm([upload("main.rs", b"fn main() {}\n")], relative_paths=json.dumps(["src/main.rs"]), **fields)
        settings = SimpleNamespace(
            archer_binary=sys.executable, max_upload_mb=50,
            analysis_privileged_max_total_bytes=45 * 1024 * 1024,
            analysis_privileged_max_files=5000, analysis_privileged_timeout_seconds=30,
            analysis_privileged_user_quota=10, analysis_max_report_bytes=5 * 1024 * 1024,
            analysis_global_slot_enabled=False,
        )
        with patch.object(main, "get_settings", return_value=settings), patch.object(main, "run_archer_engine", side_effect=engine), patch.object(main, "consume_analysis_limits"):
            result = asyncio.run(main.analyze_repository_upload(FakeRequest(form), self.user, db=object()))
        return calls, result

    def test_the_frameworks_form_field_reaches_the_engine(self):
        calls, _ = self.post(frameworks="Axum, poem")
        self.assertEqual(calls[0], ["axum", "poem"])

    def test_an_absent_or_auto_field_adds_no_flag(self):
        for fields in ({}, {"frameworks": ""}, {"frameworks": "auto"}):
            calls, _ = self.post(**fields)
            self.assertEqual(calls[0], [], fields)

    def test_an_unknown_framework_is_refused_before_the_engine_runs(self):
        with self.assertRaises(HTTPException) as caught:
            self.post(frameworks="warp")
        self.assertEqual(caught.exception.status_code, 422)
        self.assertEqual(self.calls, [], "the engine must not run for a rejected request")
