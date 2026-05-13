---
purpose: every panel on /live, the right-now lens
canonical_for: Live hub
loads_with: visualizations.md (chart primitives)
---

# Live hub (`/live`)

*The Live hub in its Now view — AttentionPanel up top (empty here, meaning nothing needs action right now), followed by the per-session pulse strip with project / cwd / model / token-fill / tools-today / live cockpit chart per concurrent session.*

![Live hub Now view: AttentionPanel, per-session pulse strip with one card per concurrent session showing project, cwd, model, token-fill bar, tool count, live cockpit chart, alerts](../_screenshots/live/01.png)

The right-now mode. A single focused page (`Now`) — urgency, decisions, and live sessions land on one coherent mission-control view via the AttentionPanel + per-session strip. `TabbedHubShape` auto-flattens hubs that have only one tab, so the page renders without a tab bar.

## Anatomy

`LiveNowTab` (`ui/src/components/widgets/LiveNowTab.tsx`) renders, top to bottom:

- **AttentionPanel** — combines the urgency meter, cache-regression alert, and error-rate signals. Empty when nothing matters.
- **Live session strip** — one card per concurrent in-flight session. Each card:
  - Project + cwd + git branch + model
  - Tokens so far / context-window cap (with fill bar)
  - Tool count today + error rate
  - Live cockpit chart (`<LiveCockpitChart>`) — rolling efficiency curve overlaid on the personal envelope
  - Alerts list (cockpit-recommend output) — "approaching context limit", "tool error spike", "ROI flatline"
- **Cockpit alert flyin (`<GlobalAlertFlyin>`)** — toast-style alert that floats over the screen when a critical signal fires. Wax-coloured. Pinned to the top-right; dismissable.

## Now Pulse `<LiveCockpitChart>`


The central viz. Two paradigms layered:

1. **Personal envelope** — your 30-day efficiency P10/P50/P90 band (computed by `/api/personal-envelope`). Auto-extends `max_position` to the longest past session; the band extrapolates past it with a faded dashed tail and a "past data ends" marker, so you can see how far the projection is reaching.
2. **Live rolling line** — current session's rolling-`window` efficiency curve (computed by `/api/live-session/{id}/rolling`). Dotted while the rolling window is partial (calls < window); solid once it locks. The current call-position is marked with a head-dot.

How to read: the **line crossing below P10** = you're in the bottom decile of your own 30-day baseline. Time to compact / clear / hand off. The **line above P90** = top decile — keep going.

## Update cadence

Most cards on the Live hub are SSE-driven via `<EventStreamGateway/>` —
the server pushes a fresh payload after every JSONL sync pass and React
Query patches the right cache slot, so only the affected tile re-renders.
See [architecture/event-stream.md](../architecture/event-stream.md) for the pipeline.

| Hook | SSE event | Fallback poll |
|---|---|---|
| `useLiveSessions()` | `live-sessions` | 60 s |
| `useSession(id)` | `session` (per live id) | 60 s |
| `useSessionSeries(id)` | `session-series` (per live id) | 60 s |
| `useSessionErrors(id)` | `session-errors` (per live id) | 60 s |
| `useNowPulse({sessionId, model})` | (per-session/per-model not pushed) | 5 s |
| `useLiveSessionRolling(id)` | (not pushed) | 8 s |
| `usePersonalEnvelope(range, model)` | (slow-moving) | 60 s |

## Capability gating

`Now` requires `sessions`. The panel renders an empty state on runtimes that don't expose live-session ingest.

## Empty states


- **No active session** — Now tab shows "Nothing live right now. The strip will populate when you start a `claude` session in another terminal."
- **AttentionPanel quiet** — collapses to "All quiet." instead of taking vertical space.
