"""PostgreSQL-backed capacity and quota controls for Archer execution.

These protections intentionally fail closed when PostgreSQL is unavailable or
when a non-PostgreSQL development database is used. They must not be replaced
with process-local locks or counters in a multi-worker deployment.
"""
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import ipaddress
import time
from typing import Iterable, Iterator, Sequence

from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session


# Stable signed 64-bit key for one application-wide PostgreSQL advisory lock.
ANALYSIS_ADVISORY_LOCK_KEY = 4703244658247858177


class AnalysisProtectionUnavailable(RuntimeError):
    pass


class AnalysisCapacityUnavailable(RuntimeError):
    pass


class AnalysisQuotaExceeded(RuntimeError):
    pass


@dataclass(frozen=True)
class AnalysisQuota:
    key: str
    limit: int


def trusted_client_ip(request: object, trusted_proxy_ips: str) -> str:
    """Use a proxy-provided address only from an explicitly trusted peer."""
    client = getattr(request, "client", None)
    peer = getattr(client, "host", None)
    trusted = {item.strip() for item in trusted_proxy_ips.split(",") if item.strip()}
    candidate = peer
    if peer in trusted:
        candidate = getattr(request, "headers", {}).get("x-real-ip", peer)
    try:
        return ipaddress.ip_address(candidate).compressed
    except ValueError:
        return "unknown"


def privacy_preserving_ip_key(address: str) -> str:
    return sha256(address.encode("utf-8")).hexdigest()


def _require_postgres(db: Session) -> None:
    try:
        if db.connection().dialect.name != "postgresql":
            raise AnalysisProtectionUnavailable("PostgreSQL-backed analyzer controls are required")
    except SQLAlchemyError as exc:
        raise AnalysisProtectionUnavailable("Analyzer protection store is unavailable") from exc


def consume_quotas(db: Session, quotas: Iterable[AnalysisQuota], window_seconds: int) -> None:
    """Atomically consume a fixed-window quota set, or consume none of it.

    A request consumes its quota only after basic request validation and before
    source content is read or an engine slot is acquired. Keys include the
    fixed time bucket; expired counters are removed opportunistically.
    """
    _require_postgres(db)
    now = datetime.now(timezone.utc)
    bucket = int(time.time() // window_seconds)
    expires_at = now + timedelta(seconds=window_seconds * 2)
    try:
        db.execute(text("DELETE FROM analysis_rate_limits WHERE expires_at <= :now"), {"now": now})
        for quota in sorted(quotas, key=lambda item: item.key):
            counter_key = f"{quota.key}:{bucket}"
            count = db.execute(
                text(
                    "INSERT INTO analysis_rate_limits (key, count, expires_at) "
                    "VALUES (:key, 1, :expires_at) "
                    "ON CONFLICT (key) DO UPDATE SET count = analysis_rate_limits.count + 1 "
                    "RETURNING count"
                ),
                {"key": counter_key, "expires_at": expires_at},
            ).scalar_one()
            if count > quota.limit:
                db.rollback()
                raise AnalysisQuotaExceeded("Analysis quota exceeded")
        db.commit()
    except AnalysisQuotaExceeded:
        raise
    except SQLAlchemyError as exc:
        db.rollback()
        raise AnalysisProtectionUnavailable("Analyzer protection store is unavailable") from exc


@contextmanager
def global_analysis_slot(db: Session, enabled: bool) -> Iterator[None]:
    """Hold one PostgreSQL session-level advisory lock for a single run."""
    if not enabled:
        yield
        return
    _require_postgres(db)
    connection = db.connection()
    acquired = False
    try:
        acquired = bool(
            connection.execute(
                text("SELECT pg_try_advisory_lock(:lock_key)"),
                {"lock_key": ANALYSIS_ADVISORY_LOCK_KEY},
            ).scalar_one()
        )
        if not acquired:
            raise AnalysisCapacityUnavailable("Analyzer capacity is currently unavailable")
        yield
    except AnalysisCapacityUnavailable:
        raise
    except SQLAlchemyError as exc:
        raise AnalysisProtectionUnavailable("Analyzer protection store is unavailable") from exc
    finally:
        if acquired:
            try:
                connection.execute(
                    text("SELECT pg_advisory_unlock(:lock_key)"),
                    {"lock_key": ANALYSIS_ADVISORY_LOCK_KEY},
                )
                db.commit()
            except SQLAlchemyError:
                db.rollback()
