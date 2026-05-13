---
purpose: closing-loop actions — apply, audit, uninstall, the substrate-write contract
canonical_for: applies, audit log, action confirm sheet
loads_with: runtime-adapter.md (action_paths) · security.md (write allowlist)
---

# Closing-loop actions


Mission Control isn't a passive observer — when a pattern detector fires (a tool-call timeout, a missed-cache opportunity, a permission gap, a memory-anchor candidate), it surfaces a one-click **action** that mutates the active runtime's substrate.

## Action kinds

| Kind | Writes to (Claude Code) | Writes to (Codex — *planned*) |
|---|---|---|
| `create-skill` | `~/.claude/skills/{slug}/SKILL.md` | `~/.codex/prompts/{slug}.md` |
| `add-hook` | `~/.claude/settings.json` (merged, backed up to `.bak.<ts>`) | `~/.codex/config.toml` |
| `create-agent` | `~/.claude/agents/{slug}.md` | `null` — Codex models this differently (goals) |
| `create-command` | `~/.claude/commands/{slug}.md` | `null` |
| `enrich-memory` | `~/.claude/projects/-Users-…/memory/{id}.md` | `null` |
| `append-claude-md` | `<repo>/CLAUDE.md` (project) or `~/.claude/CLAUDE.md` (global) | `<repo>/AGENTS.md` or `~/.codex/AGENTS.md` |

The Codex column shows the target action paths once Codex support ships; today only the Claude Code column is wired.

When `action_paths.<kind>` is `null` for the active runtime, the UI hides the install affordance for that kind. → [runtime-adapter.md](../architecture/runtime-adapter.md).

## The flow

```
detector fires
   │
   ▼
detector emits an action proposal (in-memory)
   │
   ▼
user clicks "Apply" → <ActionConfirmSheet> opens
   │
   ▼
sheet POSTs the action with dry_run:true → server returns a unified diff
   │
   ▼
user reviews diff → clicks "Apply" → sheet POSTs with dry_run:false
   │
   ▼
server writes the file atomically + INSERTs an actions_log row
   │
   ▼
sheet closes; toast confirms; the action surface refreshes
```

## `<ActionConfirmSheet>`

The confirmation primitive. Shape:

- **Title bar** — "Apply skill: <name>"
- **Identity card** — name, description.
- **Behaviour card** — kind-specific summary of what will run / when / against what.
- **Blast-radius card** — file count, new-vs-overwrite, paths.
- **Rollback card** — kind-specific revert instructions.
- **Source card** — caller-supplied "Charter primitive · agent-loop" or "Pattern detector · skill_emergence" provenance + rationale.
- **Effort card** — caller-supplied install minutes.
- **Diff section** — collapsible unified diff.

- **Footer** — Cancel + Apply.

The "preamble pattern" (CLAUDE.md rule 29) — every action carries identity + behaviour + blast + rollback + source + effort. Without source / rationale the user sees what will happen but not why; that fails the trust test for a one-click install.

## Audit log (`actions_log`)

*The /actions page — append-only audit log of every closing-loop write. Each row shows kind, target path, status (preview / applied / failed / reverted), timestamps, expandable diff, and an Uninstall button.*

![/actions audit log: rows showing action kind, target path, status (preview/applied/failed/reverted), timestamps, expandable diff, Uninstall button](../_screenshots/actions/audit/01.png)

Append-only. Status transitions:

```
preview → applied → reverted     (the happy path)
preview → failed                 (write failed mid-apply)
```

Never deletes rows. Reversal is a state transition: applying writes the file + inserts a row at `applied`. Uninstalling deletes the file + flips the row to `reverted` + sets `uninstalled_at`. The diff and payload stay forever for replay / forensics.

Surfaced at `/actions` (and via `useActionsLog` for inline audit-pulse cards).

## Uninstall

`POST /api/actions/uninstall` with `{action_id: int}`. Server:

1. Looks up the row.
2. For file-creation kinds (skill, agent, command, memory, claude_md project): deletes the file.
3. For `add-hook` (which merged into settings.json): restores the backed-up `settings.json.bak.<ts>` → original.
4. Flips the row to `reverted` and sets `uninstalled_at`.

If the file was edited after the apply (someone else wrote to it), the uninstall still proceeds but logs a warning — the user owns disk integrity.

## Substrate-write safety

Every write goes through `_validate_action_path()` in `server.py`. The path must:

1. Be inside one of the active runtime's `manifest.substrate.allowed_write_roots`. Or inside the user's repo cwd (for `<repo>/CLAUDE.md`).
2. Not contain `..`.
3. Not be a symlink that escapes the allowed root.

A direct `POST /api/actions/create-skill` with `target_path = '/etc/passwd'` returns 400.

## Per-kind specifics

### `create-skill`

Writes a Markdown skill file with frontmatter. Skills are fully reversible (delete the file). Body builders live in `server.py:_build_skill_md()`.

### `add-hook`

The most invasive — modifies `settings.json` in place. Always:

1. Backup the current file to `.bak.<ts>`.
2. Read the JSON.
3. Merge the hook into the appropriate hook list.
4. Write atomically (`tmp` + `rename`).

Never overwrites user values; merges keys. The backup file is what `uninstall` restores from.

### `create-agent` / `create-command`

Creates a single Markdown file under `agents/` or `commands/`. Frontmatter declares purpose, when-to-use, etc.

### `enrich-memory`

Two writes:

1. Create the new memory file (`~/.claude/projects/-…/memory/{id}.md`).
2. Update the project's `memory/MEMORY.md` index — adds a link to the new entry.

The index update is also reversible (revert removes the entry).

### `append-claude-md`

Appends a section to either the project-level `CLAUDE.md` (in the repo cwd) or the global `~/.claude/CLAUDE.md`. Wraps with a fenced delimiter so uninstall can locate and remove the exact section.

## Writing a new action kind

1. Add a `create_<kind>` body in the manifest's `RuntimeActionPaths`.
2. Author the per-runtime template in each adapter's `_primitives_for_runtime()` if applicable.
3. Add the endpoint `POST /api/actions/create-<kind>` in `server.py` with body validation.
4. Extend `_validate_action_path` if the new kind writes to a new substrate root.
5. Build the body via `_build_<kind>_md()`.
6. Apply: write file + log; uninstall: delete file + flip log.
7. Surface in the confirm-sheet's kind switch (`ActionConfirmSheet.tsx`).
