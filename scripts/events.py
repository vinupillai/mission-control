"""In-memory pub/sub broker for the SSE event stream.

Each browser opening `/api/events/stream` registers as a subscriber.
After every sync pass, the server computes a small set of payloads
(live-sessions, today-summary, etc.) and `broker.publish(runtime, ...)`
broadcasts them to every subscriber pinned to that runtime. The SSE
endpoint serialises events as `data: <json>\\n\\n` chunks; the client
patches its React Query cache directly and never polls those surfaces.

Why in-memory + one process is enough here: the dashboard is local-only
(see CLAUDE.md), single-user, single uvicorn worker. Fan-out is
typically 1–4 browser tabs. No need for Redis/pub-sub infra.

Backpressure: if a subscriber's queue is full (slow consumer), we drop
the oldest event and push the newest. Live-stream semantics — old
state isn't worth holding onto. The full payload always arrives in
the next event anyway because `publish` is idempotent at the
React-Query-cache level (`setQueryData` is a write, not a delta).
"""
from __future__ import annotations

import asyncio
import logging
from typing import Any, AsyncIterator

logger = logging.getLogger(__name__)

# Maximum events buffered per subscriber before we start dropping.
# Each event is small (~10–50 KB JSON); 32 events = ~1 MB worst case.
_QUEUE_MAX = 32


class EventBroker:
    """Async pub/sub for SSE. Thread-safe to publish into; subscribers
    iterate from within the event loop."""

    def __init__(self) -> None:
        # Subscribers indexed by runtime id. Each runtime can have many
        # concurrent subscribers (multiple tabs / devices on the LAN).
        self._subscribers: dict[str, list[asyncio.Queue[dict[str, Any]]]] = {}
        # Loop reference captured at first subscribe() so cross-thread
        # publishes (called from `_sync_once` inside `asyncio.to_thread`)
        # can dispatch back into the right loop via `call_soon_threadsafe`.
        self._loop: asyncio.AbstractEventLoop | None = None

    async def subscribe(self, runtime: str) -> AsyncIterator[dict[str, Any]]:
        """Async iterator yielding events as they arrive. Caller (the SSE
        endpoint) `async for`s over this; cleanup happens automatically
        when the generator is closed (browser disconnects)."""
        if self._loop is None:
            self._loop = asyncio.get_event_loop()
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=_QUEUE_MAX)
        self._subscribers.setdefault(runtime, []).append(q)
        try:
            while True:
                event = await q.get()
                yield event
        finally:
            try:
                self._subscribers[runtime].remove(q)
                if not self._subscribers[runtime]:
                    del self._subscribers[runtime]
            except (KeyError, ValueError):
                pass

    def publish(self, runtime: str, event: dict[str, Any]) -> None:
        """Broadcast an event to every subscriber pinned to `runtime`.
        Safe to call from the event loop OR from a worker thread (via
        `asyncio.to_thread`). Drops oldest on full queue."""
        subs = self._subscribers.get(runtime)
        if not subs:
            return

        def _enqueue() -> None:
            for q in list(subs):
                try:
                    q.put_nowait(event)
                except asyncio.QueueFull:
                    try:
                        q.get_nowait()
                    except asyncio.QueueEmpty:
                        pass
                    try:
                        q.put_nowait(event)
                    except asyncio.QueueFull:
                        # Subscriber is hopelessly behind — skip this
                        # event for it. The next publish will retry.
                        pass

        # Cross-thread publishers must trampoline back into the loop;
        # in-loop publishers just enqueue directly.
        if self._loop is not None and not self._loop.is_closed():
            try:
                running = asyncio.get_running_loop()
                in_loop = running is self._loop
            except RuntimeError:
                in_loop = False
            if in_loop:
                _enqueue()
            else:
                self._loop.call_soon_threadsafe(_enqueue)
        else:
            _enqueue()

    def subscriber_count(self, runtime: str) -> int:
        return len(self._subscribers.get(runtime, []))


# Single process-wide instance.
BROKER = EventBroker()
