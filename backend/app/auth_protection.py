"""Small process-local abuse controls for unauthenticated authentication routes.

This is deliberately a conservative local fallback. A multi-process or
multi-instance deployment must enforce equivalent limits at the edge or with a
shared store; in-memory counters are not a distributed security boundary.
"""
from collections import defaultdict, deque
from hashlib import sha256
from threading import Lock
from time import monotonic
from typing import Deque, Dict


class SlidingWindowRateLimiter:
    def __init__(self, limit: int, window_seconds: int):
        self.limit = limit
        self.window_seconds = window_seconds
        self._events: Dict[str, Deque[float]] = defaultdict(deque)
        self._lock = Lock()

    def allow(self, key: str) -> bool:
        now = monotonic()
        with self._lock:
            events = self._events[key]
            cutoff = now - self.window_seconds
            while events and events[0] <= cutoff:
                events.popleft()
            if len(events) >= self.limit:
                return False
            events.append(now)
            return True


def privacy_preserving_client_key(host: object) -> str:
    """Avoid retaining a raw address in the process-local limiter state."""
    raw = host if isinstance(host, str) and host else "unknown"
    return sha256(raw.encode("utf-8")).hexdigest()
