---
purpose: how live cards update without polling — SSE push from server to React Query cache
canonical_for: event stream / live updates / real-time UI
loads_with: ingest-pipeline.md (the sync loop that fires the publish) · features/live-cockpit.md
---

# Event stream

Live cards on every hub update via Server-Sent Events. After each
JSONL sync pass, the server computes a small set of payloads (one per
mounted surface) and publishes them to every connected browser. The
browser writes them straight into React Query's cache, and only the
components subscribed to the affected `queryKey` re-render.

No polling for the surfaces SSE covers, no full-page refetch, no
WebSocket complexity. Browsers handle SSE natively (`EventSource`),
auto-reconnect on disconnect, and the on-disk JSONL files remain the
source of truth.

## Pipeline

```
   sync loop (10 s default)             EventBroker            EventSource
   _sync_once → _publish_post_sync      (in-memory pub/sub)    (browser)
   ─────────────────────────────▶  publish(rt, ev)  ─────▶  onmessage(ev)
                                        │
                                        │  asyncio.Queue(maxsize=32)
                                        │  per subscriber, drop-oldest
                                        ▼
                                   /api/events/stream
                                   StreamingResponse
                                   text/event-stream

                                                              setQueryData(
                                                                [keyparts, runtime],
                                                                ev.data,
                                                              )

                                                              ↓ React Query

                                                     only the components subscribed
                                                     to this exact queryKey re-render
```

## Components

**Broker (`scripts/events.py`).**
`EventBroker` — thread-safe `publish()`, `async subscribe()`. Subscribers
are indexed by runtime id; each gets its own `asyncio.Queue` (maxsize=32
with drop-oldest backpressure). Cross-thread publishes (the sync loop
runs in `asyncio.to_thread`) trampoline back into the event loop via
`call_soon_threadsafe`. Single process-wide instance: `BROKER`.

**Endpoint (`scripts/server.py:event_stream`).**
`GET /api/events/stream?runtime=<id>` returns a `StreamingResponse` with
`text/event-stream`. On connect, the server emits a single `connected`
event so the client can flip from "connecting" to "live". Then the
generator awaits each broker event with a 15 s keep-alive timeout — on
timeout it emits an SSE comment line (`:keep-alive`) so any intermediate
proxy doesn't drop the stream. Cleanup happens automatically when the
generator closes.

**Publisher (`scripts/server.py:_publish_post_sync_payloads`).**
Called once per runtime per sync pass, only when `BROKER.subscriber_count(runtime_id) > 0`
— no point computing payloads nobody's listening for. Each surface's
publish call is wrapped in `_try` which swallows per-handler exceptions
(one broken handler doesn't cancel the rest).

**Browser gateway (`ui/src/hooks/useEventStream.ts`).**
`<EventStreamGateway />` is mounted once near the app root in `main.tsx`.
Renders nothing — its sole job is to keep an `EventSource` open against
`/api/events/stream?runtime=<active>` and patch the React Query cache as
events arrive. Reconnects automatically when the active runtime flips
via the workspace switcher.

## What gets published

After every sync pass, the publisher emits up to ~22 distinct event
types per runtime. Group by shape:

**Live-card surfaces (one event each):**
`live-sessions`, `today-cost-timeline`, `now-pulse`, `attention`.

**Range-parameterised aggregates** (one event per range):
`summary` (today/7d/30d/all), `cache-insights` (today/7d/30d/all),
`context-health` (today/7d/30d/all), `usage-tokens` (today/7d/30d/all),
`context-degradation` (7d/30d/all).

**Single-config aggregates:** `context-decay`, `usage-heatmap`,
`model-fit` (default 7d/percentile), `patterns-intelligence` (default 30d),
`harness-charter`.

**Sessions list** (the two most-mounted shapes): `sessions` × today/30d × limit 20.

**Per-live-session** (only fires for ids in the live list, typically 1–3):
`session`, `session-series`, `session-errors`, `session-composition`, `session-replay`.

## Cache-key matching

The cache-side filter is the *exact* `queryKey` shape produced by
`useRuntimeQuery`. Every hook in `useApi.ts` composes its key as
`[...userKey, runtime]`, and the SSE handler in `useEventStream.ts`
matches that exactly. For example:

| Server event           | UI hook              | Composed queryKey                                        |
|------------------------|----------------------|----------------------------------------------------------|
| `live-sessions`        | `useLiveSessions`    | `['live-sessions', runtime]`                             |
| `summary` (range=7d)   | `useSummary('7d')`   | `['summary', '7d', runtime]`                             |
| `session` (id=X)       | `useSession(X)`      | `['session', X, runtime]`                                |
| `session-replay` (id=X)| `useSessionReplay(X)`| `['session-replay', X, 3000, runtime]` (default maxEvents)|

For surfaces whose key shape includes filters not in the published
payload (e.g. `useSessionsQuery` is keyed by a `SessionsQuery` object
with paging + sort + project filter), the handler `invalidateQueries`
on the lane prefix instead of `setQueryData`-ing a specific shape.
React Query then refetches with whatever filters the user has set.

**Adding a new surface:**
1. Server-side: add a `_try("event-name", lambda: handler(...))` line to `_publish_post_sync_payloads` in `server.py`. Pass every Query()-defaulted arg explicitly — FastAPI doesn't resolve `Query()` defaults outside an HTTP request.
2. Client-side: add a `case 'event-name':` to the switch in `useEventStream.ts`. Call `setQueryData` with the same key shape your hook composes.

## Safety-net poll

Every hook still keeps a 60 s `refetchInterval` as a disconnect fallback.
If the SSE stream drops (server restart, network blip, intermediate
proxy timeout) the hook silently re-fetches once a minute — the user
sees data freshness within ≤60 s instead of forever-stale. When the
`EventSource` reconnects, the per-card cadence flips back to "instant
on next sync pass" without any code change.

The 60 s interval was chosen so the cache-miss reload is well past the
prompt-cache TTL; tighter would burn cycles on a stable connection,
slacker would surface staleness only after the user already noticed.

## Failure modes

**Server is stale.** If `_publish_post_sync_payloads` is in code but
not in the running process (you edited `server.py` after starting the
server), no events fire. Restart the server: Ctrl+C and `mc serve`
again if you're running it foreground, or use the service-manager
restart command if you configured auto-start (see
[`auto-start.md`](../operations/auto-start.md)).

**Hook key doesn't match the publish.** `setQueryData` succeeds (it
writes to whatever key you give it) but no component is subscribed to
that exact shape, so nothing re-renders. Diagnosis: in DevTools, paste
`new EventSource('/api/events/stream?runtime=' + JSON.parse(localStorage.getItem('mc:prefs:v1') || '{}')['runtime.active']?.id || 'claude_code').onmessage = e => console.log('SSE:', JSON.parse(e.data).type)` — if events log but cards don't update, you have a key-shape mismatch.

**Slow consumer.** A subscriber's queue fills up. The broker drops the
oldest event and pushes the newest — live-stream semantics, old state
isn't worth keeping. The next publish supersedes anything dropped
because `setQueryData` is a write, not a delta.

**Workspace switcher.** Active runtime flip closes the old `EventSource`
and opens a new one against `?runtime=<new>`. The old runtime's React
Query cache is cleared by `RuntimeSwitcher`'s `removeQueries()` call;
the new runtime starts fresh.

## What SSE doesn't cover

- **Slow-moving stats** (`personal-envelope`, `cockpit-baseline`,
  `by-project`, `by-tool`, `hour-of-day`, `hour-matrix`, `harness-detectors`,
  `harness-practice`) — their natural cadence (60 s – 5 min) is already
  faster than real change rate. SSE wouldn't add value.
- **Lazy drills** (`tool-detail`, `decision-detail`, `charter-cell`) —
  fetched on demand when a sheet opens.
- **Non-default range / calibration / paging selections** — only the
  default shape is published per surface; alternate shapes fall back
  to the safety-net poll. Examples: `model-fit(30d)` (only 7d is pushed),
  `session-replay(maxEvents=10000)` (only 3000 is pushed), filtered
  sessions list (any filter combination triggers the invalidation
  branch instead of a setQueryData).
