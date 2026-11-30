"""Subprocess lifecycle helpers for bounded Archer analysis execution."""
import asyncio
from dataclasses import dataclass
import os
from pathlib import Path
import signal
import subprocess
import tempfile


class AnalyzerTimedOut(RuntimeError):
    pass


class AnalyzerOutputTooLarge(RuntimeError):
    pass


@dataclass(frozen=True)
class AnalyzerResult:
    returncode: int
    stdout: str
    stderr: str


def _terminate_process_tree(process: subprocess.Popen) -> None:
    if process.poll() is not None:
        return
    try:
        os.killpg(process.pid, signal.SIGTERM)
    except (ProcessLookupError, PermissionError):
        process.terminate()


def _kill_process_tree(process: subprocess.Popen) -> None:
    if process.poll() is not None:
        return
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        process.kill()


async def _wait_after_termination(wait_task: "asyncio.Task[int]", process: subprocess.Popen) -> None:
    _terminate_process_tree(process)
    try:
        await asyncio.wait_for(asyncio.shield(wait_task), timeout=2)
    except asyncio.TimeoutError:
        _kill_process_tree(process)
        await asyncio.shield(wait_task)


async def run_archer_engine(
    binary: str,
    root: Path,
    timeout_seconds: int,
    max_report_bytes: int,
    *,
    frameworks: list[str] | None = None,
) -> AnalyzerResult:
    """Run the existing binary without a shell and clean up descendants on exit."""
    command = [binary, "--json", str(root)]
    if frameworks:
        command.extend(["--frameworks", ",".join(frameworks)])
    with tempfile.TemporaryFile(mode="w+b") as stdout_file, tempfile.TemporaryFile(mode="w+b") as stderr_file:
        process = subprocess.Popen(
            command,
            stdout=stdout_file,
            stderr=stderr_file,
            start_new_session=True,
        )
        wait_task = asyncio.create_task(asyncio.to_thread(process.wait))
        try:
            returncode = await asyncio.wait_for(asyncio.shield(wait_task), timeout=timeout_seconds)
        except asyncio.TimeoutError as exc:
            await _wait_after_termination(wait_task, process)
            raise AnalyzerTimedOut from exc
        except asyncio.CancelledError:
            await _wait_after_termination(wait_task, process)
            raise

        stdout_file.seek(0)
        stdout_bytes = stdout_file.read(max_report_bytes + 1)
        stderr_file.seek(0)
        stderr_bytes = stderr_file.read(4097)
        if len(stdout_bytes) > max_report_bytes:
            raise AnalyzerOutputTooLarge
        try:
            return AnalyzerResult(
                returncode=returncode,
                stdout=stdout_bytes.decode("utf-8"),
                stderr=stderr_bytes.decode("utf-8", errors="replace"),
            )
        except UnicodeDecodeError as exc:
            raise AnalyzerOutputTooLarge from exc
