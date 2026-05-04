---
purpose: Telegram bridge — outbound notifier + inbound message bridge + dash-router callbacks
canonical_for: Telegram integration
loads_with: 41-dispatcher.md (the HITL marker that emits notifications)
---

# Telegram bridge

Optional. Set `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` env vars to enable.

Three components:

## `notifier.py` — outbound

30-s lifespan loop in `server.py`. On each tick:

1. SELECT recent rows from `notification_log` where `sent_at IS NULL`.
2. Send each via the Telegram bot API.
3. Stamp `sent_at` on success.

Triggers for notifications:
- A stream-mode dispatcher child emits `INBOX:` (non-blocking notification).
- A `DECISION:` marker fires while the user is offline (so they get nudged on phone).
- A critical cockpit alert fires (configurable per-severity).

Dedupe: `notification_log` has a UNIQUE constraint on `(kind, ref_id)` so the same alert can't ping twice.

## `telegram_handler.py` — inbound

Standalone polling daemon (separate from `server.py`'s lifespan loops because Telegram's getUpdates is long-polling). Reads incoming messages:

- **Plain text reply to a notification** → matches against the most recent open `ops_decisions.id`; writes the reply to that row's `answered_at` + `answer` columns. The dispatcher's stdin pipe carries the reply back to the running child.

- **Slash commands** — `/status`, `/last`, `/digest` — return inline summaries.

## `dash_router.py` — callback buttons

Telegram supports inline buttons with `callback_data`. Mission Control encodes routes as `dash:<action>:<id>` (e.g. `dash:stop:42`, `dash:rerun:18`). When the user taps:

1. Telegram POSTs the callback to the handler.
2. The handler dispatches to the corresponding API endpoint.
3. The bot responds with the action result.

## Plain text only

**Drop `parse_mode` entirely.** DB-sourced content (errors, prompts, code snippets) contains unescaped backticks, asterisks, underscores. Any of these in HTML or Markdown mode silently fails parsing on Telegram's side and creates infinite retry loops.

This is a real bug seen in the wild — pinned in the build spec.

## Failure mode

If the bot token is missing or wrong, both the notifier and handler log and continue. Mission Control's read API is unaffected. The only thing that breaks is mobile reach.
