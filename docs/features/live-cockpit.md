---
purpose: every panel on /live, the right-now lens
canonical_for: Live hub
loads_with: 30-visualizations.md (chart primitives) · 41-dispatcher.md (HITL machinery)
---

# Live hub (`/live`)

The right-now mode. Three tabs: **Now** (real-time turn telemetry), **Signals** (detector firings), **Decisions** (HITL pending questions).

## `Now` tab

Cardiac-monitor for in-flight sessions. Renders `LiveNowTab` (`ui/src/components/widgets/LiveNowTab.tsx`).

### Panels

- **Live session strip** — one card per concurrent in-flight session. Each card:
  - Project + cwd + git branch + model
  - Tokens so far / context-window cap (with fill bar)
  - Tool count today + error rate
  - Live cockpit chart (`<LiveCockpitChart>`) — rolling efficiency curve overlaid on the personal envelope
  - Alerts list (cockpit-recommend output) — "approaching context limit", "tool error spike", "ROI flatline"

- **Cockpit alert flyin (`<GlobalAlertFlyin>`)** — toast-style alert that floats over the screen when a critical signal fires. Wax-coloured. Pinned to the top-right; dismissable.

- **Now Pulse `<LiveCockpitChart>`** — the central viz. Two paradigms layered:
  1. **Personal envelope** — your 30-day efficiency P10/P50/P90 band (computed by `/api/personal-envelope`).
  2. **Live rolling line** — current session's rolling-`window` efficiency curve (computed by `/api/live-session/{id}/rolling`).
  The line is dotted while the rolling window is partial (calls < window); solid once it locks. The current call-position is marked with a head-dot.

How to read: the **line crossing below P10** = you're in the bottom decile of your own 30-day baseline. Time to compact / clear / hand off. The **line above P90** = top decile — keep going.

### Polling

5 s for `/api/sessions/live` and `/api/now-pulse`; 8 s for `/api/live-session/{id}/rolling`. Personal envelope at 60 s.

## `Signals` tab

`LiveSignalsTab`. Reads `/api/harness/detectors` (and other detector taxonomies) and groups firings by category.

Categories: tool quality, retry loops, rate limits, scope leak, hallucination, idle timeout. Each detector exposes accuracy, FP/FN rates, last-fired timestamp, and the offending session ids.

Triage actions: "acknowledge" (dismiss but keep in audit), "resolve" (action taken), "open detail" (navigate to the offending session's drill).

## `Decisions` tab

`LiveDecisionsTab`. Reads `/api/decisions/pending`.

When a dispatcher-spawned `claude -p` child running in **stream** mode emits a `DECISION:` marker in its assistant output, the dispatcher inserts a row into `ops_decisions`. This tab surfaces every unanswered decision:

- Question prompt
- Live "waiting" timer (how long the child has been stalled)
- Why-now: the most recent assistant context that led to the question
- Inline reply box

Click "Reply" → POST your answer → the dispatcher's stdin pipe carries it back to the running child → the session resumes. The decision row flips to `answered`.

The same machinery powers Telegram inbound — answering on phone is identical to replying here (the Telegram handler writes the same `ops_decisions` answer column).

## Capability gating

`Now` requires `sessions`. `Signals` and `Decisions` don't (they're synthetic + dispatcher-driven), so they show on every runtime. But `Decisions` is moot on a runtime without a task dispatcher (currently Codex doesn't have one) — the tab renders an empty state.

## Empty states

- **No active session** — Now tab shows "Nothing live right now. The strip will populate when you start a `claude` session in another terminal."
- **No decisions pending** — Decisions tab shows "Nothing waiting on you."
- **No signals firing** — Signals tab shows "All quiet."
