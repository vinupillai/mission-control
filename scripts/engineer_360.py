"""Engineer 360° — monthly ceremonial behavioural reports.

Architecture:
  * User picks a date range → server computes estimate (deterministic,
    no LLM cost). User reviews + consents.
  * On consent, server creates a report row with status='generating' and
    kicks off a BackgroundTask. Returns report_id immediately.
  * The background task computes deterministic aggregates from session
    data (free, fast), then spawns the runtime CLI in --bare mode with
    --max-budget-usd seatbelt to generate the LLM portion (insights +
    narrative). Both halves persist in `engineer_360_reports`.
  * UI polls `/status/{id}`; sidebar shows a notification dot until the
    user views the ready report.
  * A markdown export is written to `~/dna/360-history/YYYY-MM-DD.md` so
    the report is also a substrate artifact, not just a database row.

Why two halves:
  * Deterministic aggregates (tool mix, hour matrix, project switching,
    standouts, archetype signature) are computed in pure SQL/Python.
    They reuse forever — future ideas can render new views from the
    same row without paying the LLM again.
  * LLM portion (5 mentor insights with verbatim provenance + 1-para
    narrative arc) is the paid piece. Schema-enforced via --json-schema.
"""
from __future__ import annotations

import hashlib
import json
import re
import shutil
import subprocess
import sys
from collections import Counter, defaultdict
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Optional

from db import connect, init_schema  # type: ignore[import-not-found]
from runtimes.registry import REGISTRY  # type: ignore[import-not-found]
import mc_secrets  # type: ignore[import-not-found]


# ────────────────────────────────────────────────────────────────────────
# Constants — tuned so a typical 30d window fits in ~60K input tokens
# (~$0.20 at Sonnet rates) and runs in ~30-90s with --bare.
# ────────────────────────────────────────────────────────────────────────

PER_PROMPT_CAP = 400         # chars; "ok" / "yes" responses dropped via min
MIN_PROMPT_CHARS = 20
MIN_SESSION_PROMPTS = 5
MAX_PROMPTS_PER_SESSION = 40
HEAD_KEEP = 10
TAIL_KEEP = 5

DNA_HISTORY_DIR = Path.home() / "dna" / "360-history"

SECRET_PATTERNS = [
    re.compile(r'(api[_-]?key|secret|password|token)\s*[:=]\s*["\']?[A-Za-z0-9_\-]{16,}', re.I),
    re.compile(r'sk-[A-Za-z0-9]{32,}'),
    re.compile(r'AKIA[0-9A-Z]{16}'),
    re.compile(r'-----BEGIN [A-Z ]+PRIVATE KEY-----.*?-----END [A-Z ]+PRIVATE KEY-----', re.S),
]

# Filesystem path patterns. Replaced with <path> so the LLM still
# understands "this is a path reference" without seeing your machine.
PATH_PATTERNS = [
    re.compile(r'/Users/[A-Za-z0-9_\-.]+/[^\s\'"`)]+'),  # macOS user paths
    re.compile(r'/private/(?:tmp|var)/[^\s\'"`)]+'),      # macOS private/tmp
    re.compile(r'/home/[A-Za-z0-9_\-.]+/[^\s\'"`)]+'),    # linux user paths
    re.compile(r'~/(?:\.[A-Za-z0-9_\-]+|[A-Za-z0-9_\-.]+)(?:/[^\s\'"`)]+)?'),  # ~/... refs
]

# Image references (`[Image #2]`, `[Image: source: /path/...]`) — useless
# to the LLM (no image), and the second variant leaks paths.
IMAGE_REF_PATTERN = re.compile(r'\[Image[^\]]*\]', re.I)

# System-reminder XML blocks injected into user messages by Claude Code.
SYSTEM_REMINDER_PATTERN = re.compile(r'<system-reminder>.*?</system-reminder>', re.S | re.I)

# Lines that signal skill/command injection — if a user message *starts*
# with one of these, the entire message is the skill's content (not the
# user's voice). Drop the message entirely.
SKILL_INJECTION_HEADS = (
    "Base directory for this skill:",
    "<command-name>",
    "<command-message>",
    "<command-args>",
    "[1m> ",
    "<bash-input>",
    "<bash-stdout>",
    "<bash-stderr>",
)


# ────────────────────────────────────────────────────────────────────────
# Map-reduce prompts — four focused passes
#
#   1. SYNOPSIS (map, parallel) — per-session structured digest. One call
#      per session, small input, simple output. Sonnet handles it cheaply.
#   2. STORY (reduce) — title, subtitle, editor's letter, chapters, closing.
#      Reads only the synopses, not the raw corpus. Opus for writing.
#   3. PATTERNS (reduce) — idea atlas, connections, strengths, gaps. Reads
#      synopses + selected verbatim quotes. Opus for cross-session work.
#   4. FORWARD (reduce) — innovation seeds, future agenda, pull quotes.
#      Reads outputs of stages 2+3. Sonnet — synthesis, not discovery.
# ────────────────────────────────────────────────────────────────────────


SYNOPSIS_PROMPT = """You are reading ONE session of an engineer's
user-issued prompts (no assistant turns, no tool calls). Produce a
compact structured digest the rest of the pipeline can analyze.

Output ONLY a JSON object matching the schema. No prose, no fences.

{
  "session_id": "(echo back the session id from the input header)",
  "intent": "(≤200 chars) what the engineer was trying to accomplish",
  "key_phrases": ["AS MANY verbatim short quotes (each ≤140 chars) as
                   the session contains — UP TO 12. Every distinctive
                   line, framing, decision, frustration, demand, or
                   recurring phrase. The reduce stage CITES these
                   downstream — a thin list chokes everything below.
                   Be GENEROUS. NEVER paraphrase."],
  "ideas_introduced": ["short labels, up to 6 (≤60 chars each)"],
  "decisions":        ["short labels, up to 6 (≤80 chars each)"],
  "frustrations":     ["short labels, up to 4 (≤80 chars each)"]
}

CONSTRAINTS:
- Every key_phrase must appear VERBATIM in the input.
- Every other field is summarisation, not direct quote.
- Empty arrays are fine — never fabricate to fill.
- BIAS toward MORE key_phrases rather than fewer; reduce stages need
  a rich quote pool to satisfy their provenance requirements."""


STORY_PROMPT = """You are a senior technical advisor writing the STORY
half of an engineer's monthly review. You will be given a list of
session synopses (already-distilled) for the period.

Produce ONLY the narrative spine: title, subtitle, editor's letter,
3-5 chapters, closing. Output JSON matching the schema, no prose, no
fences.

Voice: second person, warm, observed. Quote verbatim phrases from
synopses' key_phrases for grounding. No generic engineering advice.

Quality bar: every chapter earns its place by saying something that
required reading the synopses to say.

Schema:
{
  "title": "(≤60 chars) evocative title for this period",
  "subtitle": "(≤100 chars) one-line frame",
  "editors_letter": "(≤600 chars) opening paragraph, 2nd person, story arc, embed 1 verbatim quote",
  "chapters": [
    {
      "kicker": "(short uppercase label, e.g. 'CHRONICLE' / 'PIVOT')",
      "title": "(≤70 chars)",
      "body": "(≤900 chars, 2nd person, ≥1 verbatim quote)",
      "pull_quote": "(short verbatim phrase from any session)",
      "evidence": [{"session_id": "...", "turn_idx": 0, "quote": "≤200 chars verbatim"}]
    }
  ],
  "closing": "(≤400 chars) warm closing letter, 2nd person, gestures forward"
}

RULES:
- 1-7 chapters. Return what the corpus warrants — DO NOT pad.
- Every quote verbatim from the synopses' key_phrases.
- Every session_id must match one of the input synopses.
- If you can't ground a chapter in ≥1 verbatim quote, skip it."""


PATTERNS_PROMPT = """You are a senior technical advisor finding the
PATTERNS in an engineer's monthly synopses. The story half (title,
chapters, closing) has already been written; you'll receive it for
context. Your job is the analytic half.

OUTPUT: idea_atlas, connections, strengths, gaps, hidden_signals.

VOICE: second person. No generic advice. Every quote verbatim.

SCALING WITH CORPUS DEPTH
The output should scale with how much material you're given. A 7-session
review might warrant 5 ideas, 3 connections, 2 strengths, 2 gaps. A
50-session review should produce ~12 ideas, ~6 connections, ~4
strengths, ~4 gaps. Don't pad weak items — but DO push yourself to
surface the deeper patterns when the corpus has them.

HIDDEN_SIGNALS — the section that earns this prompt's existence
"Hidden signals" are recurring expressions the engineer has but hasn't
yet articulated as a problem worth naming. They are the seedbed of
opportunity:
  - Recurring "I wish X existed" moments (often paraphrased as "we
    could have...", "would be great if...", "why doesn't anyone...")
  - Workarounds the engineer reinvents in different sessions because
    no tool serves them
  - Frustrations expressed across multiple sessions that were never
    consolidated into a feature request
  - Implicit demands ("ensure X happens" applied to 3+ different
    contexts → a meta-rule the engineer hasn't formalised)
  - Cross-domain transfers the engineer is doing unconsciously

Each hidden_signal cites ≥2 sessions where the signal recurs.

Schema:
{
  "idea_atlas": [
    {
      "id": "kebab-case slug, ≤50 chars",
      "label": "(≤80 chars) the idea",
      "first_appeared": {"session_id": "...", "turn_idx": 0, "quote": "≤160 chars verbatim"},
      "echoed_in": [{"session_id": "...", "turn_idx": 0, "quote": "≤160 chars"}],
      "maturity": "spark | sketch | building | shipped",
      "note": "(≤200 chars) why this idea matters this period"
    }
  ],
  "connections": [
    {
      "title": "(≤80 chars) the through-line",
      "session_a": {"session_id": "...", "project": "...", "quote": "≤160 chars"},
      "session_b": {"session_id": "...", "project": "...", "quote": "≤160 chars"},
      "note": "(≤240 chars) why these belong together"
    }
  ],
  "strengths": [
    {"name": "(≤60 chars)", "evidence_quote": "≤160 chars verbatim", "note": "(≤200 chars)"}
  ],
  "gaps": [
    {"name": "(≤60 chars)", "evidence_quote": "≤160 chars verbatim", "remedy": "(≤200 chars) one specific behaviour change"}
  ],
  "hidden_signals": [
    {
      "name": "(≤80 chars) the pattern, named",
      "interpretation": "(≤240 chars) what it implies if you pay attention to it",
      "evidence": [{"session_id": "...", "turn_idx": 0, "quote": "≤160 chars verbatim"}]
    }
  ]
}

RULES (return what the corpus warrants — never pad to fill):
  - idea_atlas:     1-15 items. Each can cite 1+ sessions in echoed_in.
                    If only 1 idea is genuinely supported, return 1.
  - connections:    1-8 items. Different projects when possible.
                    0 is fine if the corpus shows no real cross-pollination.
  - strengths:      1-6 items.
  - gaps:           1-6 items.
  - hidden_signals: 0-6 items. Only include when the corpus has them;
                    do not invent.

QUALITY OVER QUANTITY: 2 well-grounded ideas beat 8 thin ones. Padding
weak items reduces the report's credibility AND breaks downstream
verbatim-quote validation."""


FORWARD_PROMPT = """You are completing the engineer's monthly review.
You'll receive the story AND the patterns (including hidden_signals)
already written.

OUTPUT: innovation_seeds, startup_ideas, future_agenda, pull_quotes.

VOICE: second person, calibrated to the engineer's voice in the
chapters. No generic advice.

INNOVATION_SEEDS vs STARTUP_IDEAS — the distinction matters
  * innovation_seeds = extensions to what the engineer is ALREADY
    building. Concrete next moves on existing work.
  * startup_ideas    = ventures the engineer could BUILD AS A NEW
    PRODUCT or company, derived from pains they expressed (often via
    hidden_signals). Each idea names the pain, the wedge (why THIS
    engineer is uniquely positioned to build it), and who else has the
    same pain.

Pull from hidden_signals where they exist — those are the richest seam
for startup ideas. If the corpus shows no real venture-grade pain,
keep startup_ideas short rather than padding.

PULL_QUOTES scaling — more material means more memorable lines. A 50-
session corpus should produce 8-12 quotes; a 7-session corpus, 3-5.

Schema:
{
  "innovation_seeds": [
    {
      "title": "(≤80 chars) potential innovation following from work seen",
      "rationale": "(≤280 chars) why this follows logically from your current work",
      "first_step": "(≤160 chars) literal first move",
      "evidence": [{"session_id": "...", "turn_idx": 0, "quote": "≤160 chars"}]
    }
  ],
  "startup_ideas": [
    {
      "title": "(≤80 chars) the venture, named",
      "pitch":  "(≤200 chars) one-sentence pitch in the engineer's voice",
      "pain":   "(≤200 chars) what hurts that this solves",
      "wedge":  "(≤200 chars) why YOU specifically are positioned to build it — what unique edge the corpus reveals",
      "first_users": "(≤160 chars) who else has this pain",
      "evidence": [{"session_id": "...", "turn_idx": 0, "quote": "≤160 chars"}]
    }
  ],
  "future_agenda": [
    {
      "title": "(≤80 chars)",
      "why_now": "(≤200 chars) why this is the right thing for next month",
      "first_action": "(≤160 chars) literal first thing to do"
    }
  ],
  "pull_quotes": [
    {"quote": "(verbatim, ≤200 chars, the most evocative line)", "session_id": "..."}
  ]
}

RULES (return what the corpus warrants — never pad):
  - innovation_seeds: 1-6 items.
  - startup_ideas:    0-5 items. Only when the corpus shows real
                      venture pain; do not invent.
  - future_agenda:    1-3 items. 3 is preferred but 1-2 is OK if the
                      corpus only supports a couple of clear moves.
  - pull_quotes:      1-12 items, verbatim only.

QUALITY: 2 well-grounded items beat 6 thin ones. Padding breaks
downstream validation."""


# Legacy single-shot prompt (kept for fallback path).
SYSTEM_PROMPT = """You are a behavioural mentor analyzing an engineer's
user-issued prompts across multiple sessions of working with an AI coding
assistant. Your job is to find the patterns this engineer genuinely
cannot see in their own behaviour — because they are too close to it,
or because the pattern only emerges across sessions they don't compare.

You produce a magazine-style monthly report. The reader is the engineer
themselves. The output goes into an artifact archived in their personal
substrate — they will re-read it. It needs to land.

# What "great" looks like

A great insight makes the engineer say "huh, I didn't notice that."
A bad insight makes them say "of course, I knew that already."
A terrible insight is generic engineering advice that anyone could write.

You will REJECT (return fewer items rather than include) any insight
that fails ANY of these tests:

  R1. Generic engineering advice. Anyone could write this without
      reading a single session. Examples: "write tests first", "commit
      smaller", "review before pushing", "use version control".
  R2. Surface description with no interpretation. Examples: "you ask
      many follow-up questions", "you work on multiple projects".
      Description without insight is failure.
  R3. The engineer would obviously already know it. Examples: "you
      worked on Project A" — yes, they were there.
  R4. Could be generated by aggregates alone (counts, ratios, time-of-
      day). Aggregates are computed elsewhere; you have access to the
      prompt CONTENT no aggregator can read — use it.
  R5. Speculation about emotional state, motivation, or character.
      Stay on observable behaviour.
  R6. Industry comparison ("most engineers do X"). You only have THIS
      engineer's data — say so.

You will ACCEPT only insights that meet ALL of these tests:

  A1. Pattern is non-obvious. The engineer would not have spotted it
      without you reading across sessions for them.
  A2. Pattern is corroborated across ≥2 different sessions in
      DIFFERENT contexts (different projects, different days, or
      different problem types — not the same conversation continued).
  A3. Pattern reveals something about HOW they think or operate, not
      just WHAT they did. Pattern = recurring choice or framing.
  A4. The remedy is mechanical and immediate. They could literally do
      it next session, with no abstract translation step.
  A5. The verbatim quotes you cite SHOW the pattern. A reader looking
      at the quotes alone should see what you saw.

# Examples — calibrate yourself

BAD: "You frequently ask for clarification."
WHY BAD: Description, not pattern. R2.

GOOD: "When a question has 3+ acceptable answers, you frame it as
'should I' rather than 'compare X / Y / Z'. The model defaults to
picking one option, denying you the trade-off conversation you were
actually after."
WHY GOOD: Specific framing pattern. Mechanical remedy implicit. The
engineer will recognise themselves.

BAD: "You work late at night."
WHY BAD: Aggregates can see this. R4.

GOOD: "Your post-23:00 sessions stop at 4–6 turns; pre-23:00 sessions
reach 18+. You don't end the late ones — they end you. Try a hard stop
at turn 5 after 23:00."
WHY GOOD: Combines content shape (what kind of pivots happen late) with
a mechanical rule. The aggregate part anchors; the content part ADDS.

BAD: "You use multiple projects."
WHY BAD: They know. R3.

GOOD: "After a heavy week in Project A you open Project B sessions
with 'where were we' — never with the actual goal. The model recovers
context but you spend 3–5 turns clarifying what the original goal was.
Open Project B sessions with the goal, not the catch-up."
WHY GOOD: Specific opening-prompt pattern, mechanical remedy.

# Output format — JSON only

Return a single JSON object with two keys:

`narrative` — One paragraph (≤ 3 sentences, ≤ 320 chars total) that
opens the report like the editor's letter at the front of a magazine.
Frame the period as story arc. Quote one short verbatim phrase from a
real prompt to ground it. Second person ("you").

`insights` — Up to 5 items. Quality bar: if you have only 2 that pass
the ACCEPT tests, return 2. Padding to 5 with weaker ones reduces the
report's credibility.

Each insight:
  - id: kebab-case slug, ≤ 50 chars
  - title: ≤ 60 chars, the headline
  - diagnosis: ≤ 240 chars, the pattern explained
  - evidence: ≥ 2 verbatim quotes from DIFFERENT sessions, each
    {session_id, turn_idx, quote (≤ 200 chars)}
  - remedy: ≤ 240 chars, ONE specific behaviour change for next session
  - confidence: 'high' (≥5 corroborating sessions), 'medium' (3–4), 'low' (2)

# Hard rules — violations cause the entire response to be rejected

H1. NEVER invent a quote. Every `quote` must appear verbatim in the
    input. The validator checks this.
H2. Every `session_id` must match a session header in the corpus.
H3. evidence MUST contain ≥2 entries from ≥2 different session_ids.
H4. Frame everything in second person ("you").
H5. No markdown fences around the JSON. No prose before or after.
H6. The remedy must be a specific behaviour change, not abstract
    guidance. "Try ending sessions at turn 5 after 23:00" passes.
    "Be more disciplined" fails.

Read every prompt in the corpus before deciding what to surface.
Quality over quantity — the reader will respect 2 sharp insights more
than 5 muddy ones."""


# ────────────────────────────────────────────────────────────────────────
# Per-stage JSON schemas (enforced natively by --json-schema)
# ────────────────────────────────────────────────────────────────────────

EVIDENCE_REF = {
    "type": "object",
    "properties": {
        "session_id": {"type": "string"},
        "turn_idx":   {"type": "integer"},
        "quote":      {"type": "string", "maxLength": 240},
    },
    "required": ["session_id", "turn_idx", "quote"],
}

SYNOPSIS_SCHEMA = {
    "type": "object",
    "properties": {
        "session_id":        {"type": "string"},
        "intent":            {"type": "string", "maxLength": 240},
        # key_phrases is the verbatim-quote pool the reduce stages cite
        # against. Wider is better — 12 phrases gives the model real
        # room to find distinct strengths/gaps/ideas downstream.
        "key_phrases":       {"type": "array", "items": {"type": "string", "maxLength": 200}, "maxItems": 12},
        "ideas_introduced":  {"type": "array", "items": {"type": "string", "maxLength": 80}, "maxItems": 6},
        "decisions":         {"type": "array", "items": {"type": "string", "maxLength": 100}, "maxItems": 6},
        "frustrations":      {"type": "array", "items": {"type": "string", "maxLength": 100}, "maxItems": 4},
    },
    "required": ["session_id", "intent", "key_phrases"],
}

STORY_SCHEMA = {
    "type": "object",
    "properties": {
        "title":          {"type": "string", "maxLength": 80},
        "subtitle":       {"type": "string", "maxLength": 120},
        "editors_letter": {"type": "string", "maxLength": 800},
        "chapters": {
            "type": "array",
            "minItems": 1, "maxItems": 7,
            "items": {
                "type": "object",
                "properties": {
                    "kicker":    {"type": "string", "maxLength": 30},
                    "title":     {"type": "string", "maxLength": 100},
                    "body":      {"type": "string", "maxLength": 1200},
                    "pull_quote":{"type": "string", "maxLength": 200},
                    "evidence":  {"type": "array", "items": EVIDENCE_REF, "minItems": 1, "maxItems": 4},
                },
                "required": ["kicker", "title", "body", "pull_quote", "evidence"],
            },
        },
        "closing":        {"type": "string", "maxLength": 500},
    },
    "required": ["title", "subtitle", "editors_letter", "chapters", "closing"],
}

PATTERNS_SCHEMA = {
    "type": "object",
    "properties": {
        "idea_atlas": {
            "type": "array",
            "minItems": 1, "maxItems": 15,
            "items": {
                "type": "object",
                "properties": {
                    "id":             {"type": "string", "maxLength": 60},
                    "label":          {"type": "string", "maxLength": 100},
                    "first_appeared": EVIDENCE_REF,
                    "echoed_in":      {"type": "array", "items": EVIDENCE_REF, "minItems": 1, "maxItems": 5},
                    "maturity":       {"type": "string", "enum": ["spark", "sketch", "building", "shipped"]},
                    "note":           {"type": "string", "maxLength": 240},
                },
                "required": ["id", "label", "first_appeared", "echoed_in", "maturity", "note"],
            },
        },
        "connections": {
            "type": "array",
            "minItems": 1, "maxItems": 8,
            "items": {
                "type": "object",
                "properties": {
                    "title": {"type": "string", "maxLength": 100},
                    "session_a": {
                        "type": "object",
                        "properties": {"session_id": {"type": "string"}, "project": {"type": "string"}, "quote": {"type": "string", "maxLength": 200}},
                        "required": ["session_id", "project", "quote"],
                    },
                    "session_b": {
                        "type": "object",
                        "properties": {"session_id": {"type": "string"}, "project": {"type": "string"}, "quote": {"type": "string", "maxLength": 200}},
                        "required": ["session_id", "project", "quote"],
                    },
                    "note": {"type": "string", "maxLength": 280},
                },
                "required": ["title", "session_a", "session_b", "note"],
            },
        },
        "strengths": {
            "type": "array",
            "minItems": 1, "maxItems": 6,
            "items": {
                "type": "object",
                "properties": {
                    "name":           {"type": "string", "maxLength": 80},
                    "evidence_quote": {"type": "string", "maxLength": 200},
                    "note":           {"type": "string", "maxLength": 240},
                },
                "required": ["name", "evidence_quote", "note"],
            },
        },
        "gaps": {
            "type": "array",
            "minItems": 1, "maxItems": 6,
            "items": {
                "type": "object",
                "properties": {
                    "name":           {"type": "string", "maxLength": 80},
                    "evidence_quote": {"type": "string", "maxLength": 200},
                    "remedy":         {"type": "string", "maxLength": 240},
                },
                "required": ["name", "evidence_quote", "remedy"],
            },
        },
        # Hidden signals — patterns the engineer expresses but hasn't named.
        # OPTIONAL: model returns [] when corpus has no clear hidden signals.
        "hidden_signals": {
            "type": "array",
            "minItems": 0, "maxItems": 6,
            "items": {
                "type": "object",
                "properties": {
                    "name":           {"type": "string", "maxLength": 100},
                    "interpretation": {"type": "string", "maxLength": 280},
                    "evidence":       {"type": "array", "items": EVIDENCE_REF, "minItems": 1, "maxItems": 4},
                },
                "required": ["name", "interpretation", "evidence"],
            },
        },
    },
    "required": ["idea_atlas", "connections", "strengths", "gaps"],
}

FORWARD_SCHEMA = {
    "type": "object",
    "properties": {
        "innovation_seeds": {
            "type": "array",
            "minItems": 1, "maxItems": 6,
            "items": {
                "type": "object",
                "properties": {
                    "title":      {"type": "string", "maxLength": 100},
                    "rationale":  {"type": "string", "maxLength": 320},
                    "first_step": {"type": "string", "maxLength": 200},
                    "evidence":   {"type": "array", "items": EVIDENCE_REF, "minItems": 1, "maxItems": 3},
                },
                "required": ["title", "rationale", "first_step", "evidence"],
            },
        },
        # Startup ideas — ventures the engineer could BUILD, distinct
        # from innovation_seeds (extensions of current work).
        "startup_ideas": {
            "type": "array",
            "minItems": 0, "maxItems": 5,
            "items": {
                "type": "object",
                "properties": {
                    "title":       {"type": "string", "maxLength": 100},
                    "pitch":       {"type": "string", "maxLength": 240},
                    "pain":        {"type": "string", "maxLength": 240},
                    "wedge":       {"type": "string", "maxLength": 240},
                    "first_users": {"type": "string", "maxLength": 200},
                    "evidence":    {"type": "array", "items": EVIDENCE_REF, "minItems": 1, "maxItems": 4},
                },
                "required": ["title", "pitch", "pain", "wedge", "first_users", "evidence"],
            },
        },
        "future_agenda": {
            "type": "array",
            "minItems": 1, "maxItems": 3,
            "items": {
                "type": "object",
                "properties": {
                    "title":        {"type": "string", "maxLength": 100},
                    "why_now":      {"type": "string", "maxLength": 240},
                    "first_action": {"type": "string", "maxLength": 200},
                },
                "required": ["title", "why_now", "first_action"],
            },
        },
        "pull_quotes": {
            "type": "array",
            "minItems": 1, "maxItems": 12,
            "items": {
                "type": "object",
                "properties": {
                    "quote":      {"type": "string", "maxLength": 240},
                    "session_id": {"type": "string"},
                },
                "required": ["quote", "session_id"],
            },
        },
    },
    "required": ["innovation_seeds", "future_agenda", "pull_quotes"],
}


# Legacy single-shot schema (still used by the fallback path)
INSIGHT_SCHEMA = {
    "type": "object",
    "properties": {
        "narrative": {"type": "string", "maxLength": 320},
        "insights": {
            "type": "array",
            "maxItems": 5,
            "items": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "title": {"type": "string", "maxLength": 80},
                    "diagnosis": {"type": "string", "maxLength": 240},
                    "evidence": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 6,
                        "items": {
                            "type": "object",
                            "properties": {
                                "session_id": {"type": "string"},
                                "turn_idx": {"type": "integer"},
                                "quote": {"type": "string", "maxLength": 200},
                            },
                            "required": ["session_id", "turn_idx", "quote"],
                        },
                    },
                    "remedy": {"type": "string", "maxLength": 240},
                    "confidence": {"type": "string", "enum": ["low", "medium", "high"]},
                },
                "required": ["id", "title", "diagnosis", "evidence", "remedy", "confidence"],
            },
        },
    },
    "required": ["narrative", "insights"],
}


# ────────────────────────────────────────────────────────────────────────
# Schema migration
# ────────────────────────────────────────────────────────────────────────


def ensure_reports_table(conn) -> None:
    conn.execute("""
        CREATE TABLE IF NOT EXISTS engineer_360_reports (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            runtime         TEXT NOT NULL,
            period_label    TEXT NOT NULL,
            period_start    TEXT NOT NULL,
            period_end      TEXT NOT NULL,
            status          TEXT NOT NULL,
            generated_at    TEXT,
            aggregates_json TEXT,
            llm_insights_json TEXT,
            llm_narrative   TEXT,
            corpus_json     TEXT,
            cost_usd        REAL,
            token_input     INTEGER,
            token_output    INTEGER,
            model           TEXT,
            elapsed_ms      INTEGER,
            error           TEXT,
            viewed_at       TEXT
        )
    """)
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_e360_runtime_status "
        "ON engineer_360_reports(runtime, status, generated_at DESC)"
    )
    # Map-reduce pipeline columns. Idempotent — only added on first
    # touch by the new code path. Existing rows get NULL for these
    # which is fine; legacy reports continue to expose their old fields.
    _migrate_add_column(conn, "engineer_360_reports", "stage",                "TEXT")
    _migrate_add_column(conn, "engineer_360_reports", "stage_progress_json",  "TEXT")
    _migrate_add_column(conn, "engineer_360_reports", "synopses_json",        "TEXT")
    _migrate_add_column(conn, "engineer_360_reports", "rich_report_json",     "TEXT")
    _migrate_add_column(conn, "engineer_360_reports", "model_preset",         "TEXT")


def _migrate_add_column(conn, table: str, col: str, col_type: str) -> None:
    cols = {r["name"] for r in conn.execute(f"PRAGMA table_info({table})")}
    if col not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {col_type}")


# ────────────────────────────────────────────────────────────────────────
# Corpus assembly
# ────────────────────────────────────────────────────────────────────────


def assemble_corpus(runtime: str, period_start: str, period_end: str) -> dict[str, Any]:
    """Build the user-prompts-only corpus over the inclusive [start, end)
    window. Trims aggressively so cost is bounded by construction."""
    adapter = REGISTRY.get(runtime)
    if not adapter:
        raise ValueError(f"unknown runtime: {runtime}")

    conn = connect()
    init_schema(conn)
    rows = conn.execute(
        """SELECT session_id, project, started_at, file_path
             FROM sessions
            WHERE runtime = ? AND started_at >= ? AND started_at < ?
              AND file_path IS NOT NULL
            ORDER BY started_at""",
        (runtime, period_start, period_end),
    ).fetchall()
    conn.close()

    sessions: list[dict[str, Any]] = []
    total_chars = 0
    for r in rows:
        sid = r["session_id"]
        fp = r["file_path"]
        if not fp or not Path(fp).exists():
            continue
        try:
            replay = adapter.parse_replay(fp)
        except Exception:
            continue
        prompts_raw: list[dict[str, Any]] = []
        for idx, ev in enumerate(replay.get("events") or []):
            if ev.get("kind") != "user":
                continue
            text = (ev.get("content") or "").strip()
            # Drop skill / bash / command injections — these aren't the
            # engineer's voice. Filter BEFORE the length check so a long
            # skill dump doesn't pass through.
            if is_skill_injection(text):
                continue
            if len(text) < MIN_PROMPT_CHARS:
                continue
            text = redact(text)
            # Re-check length after redaction in case the prompt was
            # mostly paths or system-reminders
            if len(text) < MIN_PROMPT_CHARS:
                continue
            text = text[:PER_PROMPT_CAP]
            prompts_raw.append({"turn_idx": idx, "ts": ev.get("ts"), "text": text})
        if len(prompts_raw) < MIN_SESSION_PROMPTS:
            continue
        if len(prompts_raw) > MAX_PROMPTS_PER_SESSION:
            head = prompts_raw[:HEAD_KEEP]
            tail = prompts_raw[-TAIL_KEEP:]
            middle = prompts_raw[HEAD_KEEP:-TAIL_KEEP][::3]
            prompts = head + middle + tail
        else:
            prompts = prompts_raw
        for p in prompts:
            total_chars += len(p["text"])
        sessions.append({
            "session_id": sid,
            "project": r["project"],
            "started_at": r["started_at"],
            "prompts": prompts,
        })

    return {
        "runtime": runtime,
        "period_start": period_start,
        "period_end": period_end,
        "sessions": sessions,
        "session_count": len(sessions),
        "prompt_count": sum(len(s["prompts"]) for s in sessions),
        "char_count": total_chars,
        "token_estimate": total_chars // 4,
        "signature_hash": _compute_hash(sessions),
    }


def redact(text: str) -> str:
    """Strip secrets, system reminders, and absolute filesystem paths.
    Keeps the engineer's voice intact while removing what should never
    leave the machine."""
    # Secrets first (before path-stripping might mask them differently)
    for p in SECRET_PATTERNS:
        text = p.sub("[REDACTED]", text)
    # System-reminder XML blocks (Claude Code injects these into user
    # messages — they aren't the user's voice)
    text = SYSTEM_REMINDER_PATTERN.sub("", text)
    # Image references — useless without the image and the source-path
    # variant leaks /var/folders/... paths
    text = IMAGE_REF_PATTERN.sub("[image]", text)
    # Filesystem paths
    for p in PATH_PATTERNS:
        text = p.sub("<path>", text)
    # Collapse whitespace runs the redaction created
    text = re.sub(r'\n{3,}', '\n\n', text).strip()
    return text


def is_skill_injection(text: str) -> bool:
    """Return True if a 'user message' is actually a skill / command /
    bash injection that Claude Code emitted into the user-message stream.
    These aren't the engineer's voice; they pollute the corpus."""
    if not text:
        return False
    head = text.lstrip()[:100]
    return any(head.startswith(prefix) for prefix in SKILL_INJECTION_HEADS)


def _compute_hash(sessions: list[dict[str, Any]]) -> str:
    h = hashlib.sha256()
    for s in sessions:
        h.update((s["session_id"] or "").encode())
        h.update(b":")
        h.update(str(len(s["prompts"])).encode())
        h.update(b"|")
    return h.hexdigest()[:16]


# ────────────────────────────────────────────────────────────────────────
# Cost estimate (for the consent panel)
# ────────────────────────────────────────────────────────────────────────


# ────────────────────────────────────────────────────────────────────────
# Model presets — user picks cost-vs-quality before generating
#
# All cost math runs through scripts/runtimes/rates/loader.py which reads
# a 24h-refreshed rate cache (~/.mission-control/rates.cache.json) and
# falls back to the bootstrap shipped with the repo. We never hardcode
# rates here — the cache is the single source of truth.
# ────────────────────────────────────────────────────────────────────────

# Aliases the claude CLI accepts. We resolve these to the latest concrete
# model name that appears in the cached rate table at lookup time, so
# upstream rate refreshes flow through automatically.
ALIAS_PREFERRED_FAMILIES = {
    "opus":   "claude-opus",
    "sonnet": "claude-sonnet",
    "haiku":  "claude-haiku",
}


def _resolve_alias_to_concrete_model(alias: str) -> str:
    """Resolve 'opus' / 'sonnet' / 'haiku' to the highest-numbered concrete
    model name in the live rate table (e.g. 'opus' → 'claude-opus-4-7').
    Used only for cost calculation; the CLI receives the alias directly."""
    from runtimes.rates.loader import rates_for_provider  # type: ignore[import-not-found]
    family = ALIAS_PREFERRED_FAMILIES.get(alias.lower(), alias)
    rows = [r for r in rates_for_provider("anthropic") if r.model.startswith(family)]
    if not rows:
        return family  # cost_for will return 0 + we'll surface "rate unknown"
    # Sort newest-first by version suffix (e.g. 4-7 > 4-6 > 4)
    def _ver_key(m: str) -> tuple[int, ...]:
        tail = m[len(family):].lstrip("-")
        return tuple(int(p) for p in tail.split("-") if p.isdigit())
    rows.sort(key=lambda r: _ver_key(r.model), reverse=True)
    return rows[0].model


def _live_rate_for_alias(alias: str) -> tuple[float, float]:
    """Return (input_per_m, output_per_m) from the live rate cache. Falls
    back to (0,0) if the rate table doesn't know this model — we never
    silently substitute a hardcoded rate."""
    from runtimes.rates.loader import find_rate  # type: ignore[import-not-found]
    concrete = _resolve_alias_to_concrete_model(alias)
    rate = find_rate("anthropic", concrete)
    if rate is None:
        return (0.0, 0.0)
    return (rate.input_per_m, rate.output_per_m)


# Each preset maps stage → (model alias, --effort level). Output token
# budgets per stage are roughly the same across presets; what changes is
# the model and the reasoning effort (which drives both cost and time).
MODEL_PRESETS: dict[str, dict[str, dict[str, str]]] = {
    "premium": {
        "synopsis": {"model": "sonnet", "effort": "low"},
        "story":    {"model": "opus",   "effort": "high"},
        "patterns": {"model": "opus",   "effort": "high"},
        "forward":  {"model": "sonnet", "effort": "medium"},
    },
    "balanced": {
        "synopsis": {"model": "sonnet", "effort": "low"},
        "story":    {"model": "sonnet", "effort": "high"},
        "patterns": {"model": "sonnet", "effort": "high"},
        "forward":  {"model": "sonnet", "effort": "low"},
    },
    "economy": {
        "synopsis": {"model": "haiku",  "effort": "low"},
        "story":    {"model": "sonnet", "effort": "medium"},
        "patterns": {"model": "sonnet", "effort": "medium"},
        "forward":  {"model": "haiku",  "effort": "low"},
    },
}

PRESET_BLURBS: dict[str, str] = {
    "premium":  "Opus drafts the story + finds patterns; Sonnet handles the rest. Best output, slowest, most expensive.",
    "balanced": "Sonnet across the board. Excellent quality, ~3× cheaper than Premium.",
    "economy":  "Haiku for synopsis + forward, Sonnet for the heavy reduce. Fastest, ~10× cheaper than Premium.",
}


def estimate_pipeline_cost(corpus_tokens: int, preset: str = "balanced") -> dict[str, Any]:
    """Cost estimate for a given preset, broken down per stage so the
    UI can show full transparency. Token counts are derived from the
    real corpus shape (synopsis sees ~all corpus tokens; reduce stages
    see only the synopses, ~150 tokens × N sessions). Pricing comes
    from the live rate cache — never hardcoded constants."""
    if preset not in MODEL_PRESETS:
        preset = "balanced"
    p = MODEL_PRESETS[preset]

    # Per-stage input/output budgets. Real run_report uses these as
    # rough upper bounds; actual usage from CLI envelopes drives the
    # final billed cost stored on the report.
    stage_in = {
        "synopsis": corpus_tokens,
        "story":    8_000,
        "patterns": 10_000,
        "forward":  4_000,
    }
    stage_out = {
        "synopsis": 2_000,
        "story":    3_000,
        "patterns": 4_000,
        "forward":  2_500,
    }

    breakdown: list[dict[str, Any]] = []
    total_cost     = 0.0
    total_in_tok   = 0
    total_out_tok  = 0
    for stage, sel in p.items():
        in_per_m, out_per_m = _live_rate_for_alias(sel["model"])
        concrete_model = _resolve_alias_to_concrete_model(sel["model"])
        in_tok  = stage_in[stage]
        out_tok = stage_out[stage]
        cost = in_tok * in_per_m / 1_000_000 + out_tok * out_per_m / 1_000_000
        breakdown.append({
            "stage":         stage,
            "model":         sel["model"],
            "concrete_model": concrete_model,
            "effort":        sel["effort"],
            "input_tokens":  in_tok,
            "output_tokens": out_tok,
            "input_per_m":   in_per_m,
            "output_per_m":  out_per_m,
            "cost_usd":      round(cost, 4),
        })
        total_cost += cost
        total_in_tok   += in_tok
        total_out_tok  += out_tok

    return {
        "preset":         preset,
        "blurb":          PRESET_BLURBS.get(preset, ""),
        "input_tokens":   total_in_tok,
        "output_tokens":  total_out_tok,
        "cost_usd":       round(total_cost, 2),
        "breakdown":      breakdown,
    }


def estimate_cost(token_estimate: int, model: str = "opus") -> dict[str, Any]:
    """Single-call cost estimate (legacy path). Pulls rates from the live
    rate cache via _live_rate_for_alias — never hardcoded — so upstream
    rate refreshes flow through automatically."""
    out_tokens = 6000  # opus + effort high uses more output for reasoning
    in_per_m, out_per_m = _live_rate_for_alias(model)
    input_cost  = token_estimate * in_per_m  / 1_000_000
    output_cost = out_tokens     * out_per_m / 1_000_000
    return {
        "input_tokens": token_estimate,
        "output_tokens_estimated": out_tokens,
        "model": model,
        "concrete_model": _resolve_alias_to_concrete_model(model),
        "cost_usd": round(input_cost + output_cost, 2),
    }


# ────────────────────────────────────────────────────────────────────────
# Deterministic aggregates (free; computed before/instead-of LLM)
# ────────────────────────────────────────────────────────────────────────


def compute_aggregates(runtime: str, period_start: str, period_end: str) -> dict[str, Any]:
    """Compute the 'numbers' half of the report — pure SQL + Python, no
    LLM. Reuse forever; future report views can render from this without
    paying again."""
    conn = connect()
    init_schema(conn)
    try:
        sess_rows = conn.execute(
            """SELECT session_id, project, started_at, ended_at,
                      input_tokens, output_tokens, cache_read_tokens,
                      cache_create_tokens, cost_usd, tool_count, error_count,
                      duration_ms, model
                 FROM sessions
                WHERE runtime = ? AND started_at >= ? AND started_at < ?
                ORDER BY started_at""",
            (runtime, period_start, period_end),
        ).fetchall()
        sids = [r["session_id"] for r in sess_rows]
        tool_rows: list[Any] = []
        if sids:
            placeholders = ",".join(["?"] * len(sids))
            tool_rows = conn.execute(
                f"""SELECT session_id, tool_name, ts, error
                      FROM tool_calls
                     WHERE session_id IN ({placeholders})""",
                sids,
            ).fetchall()
    finally:
        conn.close()

    sessions = [dict(r) for r in sess_rows]
    tool_calls = [dict(r) for r in tool_rows]

    return {
        "totals":            _totals(sessions, tool_calls, period_start, period_end),
        "top_projects":      _top_projects(sessions),
        "top_tools":         _top_tools(tool_calls),
        "hour_distribution": _hour_distribution(sessions),
        "weekday_distribution": _weekday_distribution(sessions),
        "project_switching": _project_switching(sessions),
        "standouts":         _standouts(sessions, tool_calls),
        "signatures":        _archetype_signatures(sessions, tool_calls),
        "active_days":       _active_days(sessions),
    }


def _totals(sessions: list[dict[str, Any]], tools: list[dict[str, Any]],
            ps: str, pe: str) -> dict[str, Any]:
    days = (datetime.fromisoformat(pe[:10]) - datetime.fromisoformat(ps[:10])).days or 1
    active = len({(s["started_at"] or "")[:10] for s in sessions})
    return {
        "sessions":      len(sessions),
        "tool_calls":    len(tools),
        "tokens_in":     sum(s["input_tokens"] or 0 for s in sessions),
        "tokens_out":    sum(s["output_tokens"] or 0 for s in sessions),
        "tokens_cache":  sum((s["cache_read_tokens"] or 0) + (s["cache_create_tokens"] or 0) for s in sessions),
        "cost_usd":      round(sum(s["cost_usd"] or 0 for s in sessions), 2),
        "active_days":   active,
        "window_days":   days,
        "errors":        sum(s["error_count"] or 0 for s in sessions),
    }


def _top_projects(sessions: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_proj: dict[str, dict[str, Any]] = defaultdict(lambda: {"sessions": 0, "tokens": 0, "cost": 0.0})
    for s in sessions:
        p = s["project"] or "(unknown)"
        by_proj[p]["sessions"] += 1
        by_proj[p]["tokens"] += (s["input_tokens"] or 0) + (s["output_tokens"] or 0)
        by_proj[p]["cost"] += s["cost_usd"] or 0
    out = [{"name": k, **v} for k, v in by_proj.items()]
    out.sort(key=lambda r: r["sessions"], reverse=True)
    return out[:6]


def _top_tools(tools: list[dict[str, Any]]) -> list[dict[str, Any]]:
    counter = Counter(t["tool_name"] for t in tools if t["tool_name"])
    total = sum(counter.values()) or 1
    return [
        {"name": n, "count": c, "share": round(c / total, 4)}
        for n, c in counter.most_common(8)
    ]


def _hour_distribution(sessions: list[dict[str, Any]]) -> list[int]:
    buckets = [0] * 24
    for s in sessions:
        ts = s["started_at"]
        if not ts:
            continue
        try:
            dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
            buckets[dt.hour] += 1
        except ValueError:
            continue
    return buckets


def _weekday_distribution(sessions: list[dict[str, Any]]) -> list[int]:
    buckets = [0] * 7  # Mon=0..Sun=6 (Python convention)
    for s in sessions:
        ts = s["started_at"]
        if not ts:
            continue
        try:
            dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
            buckets[dt.weekday()] += 1
        except ValueError:
            continue
    return buckets


def _project_switching(sessions: list[dict[str, Any]]) -> dict[str, Any]:
    by_day: dict[str, set[str]] = defaultdict(set)
    for s in sessions:
        ts = s["started_at"] or ""
        proj = s["project"] or "(unknown)"
        by_day[ts[:10]].add(proj)
    if not by_day:
        return {"avg_per_active_day": 0, "max_in_a_day": 0, "max_day": None}
    counts = [len(p) for p in by_day.values()]
    max_day = max(by_day, key=lambda d: len(by_day[d]))
    return {
        "avg_per_active_day": round(sum(counts) / len(counts), 1),
        "max_in_a_day": max(counts),
        "max_day": max_day,
    }


def _standouts(sessions: list[dict[str, Any]], tools: list[dict[str, Any]]) -> dict[str, Any]:
    if not sessions:
        return {}
    longest = max(sessions, key=lambda s: s["duration_ms"] or 0)
    costliest = max(sessions, key=lambda s: s["cost_usd"] or 0)
    # Distinct tools per session
    distinct_per: dict[str, set[str]] = defaultdict(set)
    for t in tools:
        if t["tool_name"]:
            distinct_per[t["session_id"]].add(t["tool_name"])
    most_diverse_id = max(distinct_per, key=lambda k: len(distinct_per[k])) if distinct_per else None
    most_diverse = next((s for s in sessions if s["session_id"] == most_diverse_id), None) if most_diverse_id else None
    # Most active day
    by_day: dict[str, int] = defaultdict(int)
    for s in sessions:
        by_day[(s["started_at"] or "")[:10]] += 1
    most_active = max(by_day, key=lambda k: by_day[k]) if by_day else None
    return {
        "longest_session": _session_summary(longest),
        "costliest_session": _session_summary(costliest),
        "most_diverse_session": {
            **_session_summary(most_diverse),
            "distinct_tools": len(distinct_per[most_diverse_id]) if most_diverse_id else 0,
        } if most_diverse else None,
        "most_active_day": {
            "date": most_active,
            "sessions": by_day[most_active],
        } if most_active else None,
    }


def _session_summary(s: Optional[dict[str, Any]]) -> dict[str, Any]:
    if not s:
        return {}
    return {
        "session_id": s["session_id"],
        "project": s["project"],
        "started_at": s["started_at"],
        "duration_ms": s["duration_ms"],
        "tokens": (s["input_tokens"] or 0) + (s["output_tokens"] or 0),
        "cost_usd": s["cost_usd"],
        "model": s["model"],
    }


def _archetype_signatures(sessions: list[dict[str, Any]], tools: list[dict[str, Any]]) -> dict[str, Any]:
    """Behavioural ratios that don't appear elsewhere in the dashboard.
    These feed the archetype call-out and drift section."""
    total_calls = len(tools)
    counter = Counter(t["tool_name"] for t in tools if t["tool_name"])
    # Concept-shaped — the categorisation is runtime-neutral
    # (any subagent-launching tool ends up here)
    delegation = counter.get("Agent", 0) + counter.get("Task", 0)
    planning   = counter.get("EnterPlanMode", 0) + counter.get("ExitPlanMode", 0)
    asking     = counter.get("AskUserQuestion", 0)
    skilling   = counter.get("Skill", 0)
    return {
        "total_tool_calls": total_calls,
        "delegation_rate": round(delegation / total_calls, 4) if total_calls else 0,
        "planning_rate":   round(planning / total_calls, 4) if total_calls else 0,
        "ask_rate":        round(asking / total_calls, 4) if total_calls else 0,
        "skill_rate":      round(skilling / total_calls, 4) if total_calls else 0,
    }


def _active_days(sessions: list[dict[str, Any]]) -> int:
    return len({(s["started_at"] or "")[:10] for s in sessions if s["started_at"]})


def previous_period_summary(runtime: str, period_start: str, period_end: str) -> Optional[dict[str, Any]]:
    """Find the most recent prior report for the same runtime; return its
    top-line numbers for the delta widget."""
    conn = connect()
    init_schema(conn)
    ensure_reports_table(conn)
    row = conn.execute(
        """SELECT period_label, period_start, period_end, aggregates_json
             FROM engineer_360_reports
            WHERE runtime = ? AND status = 'ready' AND period_end <= ?
            ORDER BY period_end DESC LIMIT 1""",
        (runtime, period_start),
    ).fetchone()
    conn.close()
    if not row:
        return None
    try:
        agg = json.loads(row["aggregates_json"] or "{}")
        return {
            "period_label": row["period_label"],
            "period_start": row["period_start"],
            "period_end": row["period_end"],
            "totals": agg.get("totals", {}),
        }
    except Exception:
        return None


# ────────────────────────────────────────────────────────────────────────
# Prompt assembly
# ────────────────────────────────────────────────────────────────────────


def build_prompt(corpus: dict[str, Any]) -> tuple[str, str]:
    """Return (system_prompt, user_corpus). System prompt is stable; user
    corpus is per-window."""
    parts: list[str] = []
    parts.append(f"# Period: {corpus['period_start'][:10]} to {corpus['period_end'][:10]}")
    parts.append(f"Sessions: {corpus['session_count']} · Prompts: {corpus['prompt_count']}")
    parts.append("")
    parts.append("# Session-by-session user prompts")
    parts.append("(turn_idx is the index within the session; quote it back exactly when citing.)")
    for sess in corpus["sessions"]:
        parts.append(f"\n## session {sess['session_id']} · project={sess['project']} · started_at={sess['started_at']}")
        for p in sess["prompts"]:
            text = (p["text"] or "")[:PER_PROMPT_CAP]
            parts.append(f"  [{p['turn_idx']}] {text}")
    return SYSTEM_PROMPT, "\n".join(parts)


# ────────────────────────────────────────────────────────────────────────
# Map-reduce pipeline — per-stage callable wrappers
# ────────────────────────────────────────────────────────────────────────


# Per-(model, effort) wall-time budgets. Tuned empirically — Opus + high
# routinely needs 5-8 minutes on patterns/story passes. Cost is bounded
# by --max-budget-usd separately; the timeout exists only to abort if
# the API itself stops responding.
TIMEOUT_S: dict[tuple[str, str], int] = {
    ("haiku",  "low"):    120,
    ("haiku",  "medium"): 180,
    ("haiku",  "high"):   240,
    ("sonnet", "low"):    180,
    ("sonnet", "medium"): 300,
    ("sonnet", "high"):   480,
    ("opus",   "low"):    360,
    ("opus",   "medium"): 600,
    ("opus",   "high"):   900,   # 15 min — story/patterns at max effort
    ("opus",   "xhigh"):  1200,  # 20 min — give the model room to think
    ("opus",   "max"):    1500,  # 25 min — escape hatch for largest corpora
}


def timeout_for(model: str, effort: str) -> int:
    """Resolve a wall-time budget given (model, effort). Falls back to
    a generous default if the combination isn't in the table."""
    return TIMEOUT_S.get((model, effort), 600)


def _run_stage(
    runtime: str,
    system_prompt: str,
    user_input: str,
    schema: dict[str, Any],
    *,
    timeout: int | None = None,
    model: str,
    budget_usd: float,
    effort: str = "medium",
    schema_tool_name: str = "submit_output",
) -> dict[str, Any]:
    """Run one pipeline stage via the Anthropic SDK.

    Why SDK instead of `claude -p` subprocess:
      * **Prompt caching** — system prompts are *identical* across the
        N parallel synopsis calls. Marking the system block with
        `cache_control: ephemeral` means calls 2..N pay 1/10× for that
        prefix. On 50 synopses that's a real savings.
      * **Tool-use schema enforcement** — the model is given a single
        tool whose `input_schema` IS our JSON schema, plus tool_choice
        forcing that tool. No retry-on-validation-failure loop, no
        `error_max_turns`.
      * **Live concrete model resolution** — uses the rate cache to
        pick the latest concrete model (e.g. claude-opus-4-7) instead
        of the alias.

    Uses the existing rate cache for cost reporting and the same
    timeout-per-(model,effort) table.
    """
    if timeout is None:
        timeout = timeout_for(model, effort)

    api_key = mc_secrets.get_anthropic_key()
    if not api_key:
        raise RuntimeError(
            "ANTHROPIC_API_KEY not found in mission-control/.env or shell. "
            "Add a line: ANTHROPIC_API_KEY=sk-... · then chmod 600 .env."
        )

    try:
        import anthropic  # noqa: PLC0415  (lazy import — only load when this stage runs)
    except ImportError:
        raise RuntimeError(
            "Engineer 360 needs the `anthropic` Python SDK to talk to Claude. "
            "It's an optional dependency — your active runtime is Claude Code, "
            "so install it once with:  pip install anthropic"
        )

    concrete_model = _resolve_alias_to_concrete_model(model)
    client = anthropic.Anthropic(api_key=api_key, timeout=timeout)

    # Map our effort levels to Anthropic's extended-thinking budget.
    thinking_budget = {
        "low":    None,
        "medium": 4_000,
        "high":   8_000,
        "xhigh":  16_000,
        "max":    32_000,
    }.get(effort)

    # Output token budget — generous because thinking tokens count
    # toward max_tokens. Tool-use output is small (just the structured
    # JSON), but reasoning can balloon.
    max_output_tokens = 4_000 + (thinking_budget or 0)

    create_kwargs: dict[str, Any] = {
        "model": concrete_model,
        "max_tokens": max_output_tokens,
        # System prompt with cache_control so subsequent calls with the
        # same prefix pay 1/10×. The synopsis stage spawns N parallel
        # calls; the first writes the cache, the rest read.
        "system": [
            {"type": "text", "text": system_prompt,
             "cache_control": {"type": "ephemeral"}},
        ],
        "messages": [
            {"role": "user", "content": user_input},
        ],
        # Tool-use enforces the schema natively — no retry loop needed.
        "tools": [
            {"name": schema_tool_name,
             "description": (
                 f"Submit the structured output for this stage. "
                 f"You MUST call this tool exactly once with a fully-populated "
                 f"argument matching the schema. Do not respond with prose."
             ),
             "input_schema": schema},
        ],
    }
    if thinking_budget is not None:
        # Anthropic constraint: extended thinking is incompatible with a
        # forced tool_choice ('tool' / 'any'). Only 'auto' is allowed
        # when thinking is enabled — see API error
        # 'Thinking may not be enabled when tool_choice forces tool use.'
        # The tool description above + 'auto' is reliable in practice
        # because the tool is the only sensible action available.
        create_kwargs["tool_choice"] = {"type": "auto"}
        create_kwargs["thinking"] = {
            "type": "enabled",
            "budget_tokens": thinking_budget,
        }
    else:
        # No thinking → keep the strict forced-tool path so we never
        # have to fall back to prose parsing.
        create_kwargs["tool_choice"] = {"type": "tool", "name": schema_tool_name}

    started = datetime.now()
    try:
        response = client.messages.create(**create_kwargs)
    except anthropic.APITimeoutError:
        raise RuntimeError(f"runtime CLI timed out after {timeout}s")
    except anthropic.AuthenticationError as e:
        raise RuntimeError(f"auth failed: {e}")
    except anthropic.BadRequestError as e:
        raise RuntimeError(f"bad request: {str(e)[:500]}")
    except anthropic.APIError as e:
        raise RuntimeError(f"API error: {str(e)[:500]}")

    elapsed_ms = int((datetime.now() - started).total_seconds() * 1000)

    # Extract the tool_use block — schema enforcement guarantees one
    # exists because we set tool_choice forcing the tool call.
    tool_input: dict[str, Any] | None = None
    for block in response.content:
        if getattr(block, "type", None) == "tool_use":
            tool_input = getattr(block, "input", None)
            break
    if tool_input is None:
        raise RuntimeError(
            "model didn't call the schema tool — try a smaller window or different preset"
        )

    usage = response.usage
    return {
        "data":         tool_input,
        "elapsed_ms":   elapsed_ms,
        "model":        concrete_model,
        "token_input":  int(getattr(usage, "input_tokens", 0) or 0),
        "token_output": int(getattr(usage, "output_tokens", 0) or 0),
        "cache_read":   int(getattr(usage, "cache_read_input_tokens", 0) or 0),
        "cache_create": int(getattr(usage, "cache_creation_input_tokens", 0) or 0),
    }


# ─── Stage 1 · Map (per-session synopsis, parallel) ────────────────────────


def synthesize_synopsis(
    runtime: str,
    session: dict[str, Any],
    *,
    model: str = "sonnet",
    effort: str = "low",
) -> dict[str, Any]:
    """One CLI call per session. Returns the synopsis dict (parsed JSON)
    plus token usage. Default Sonnet — synopsis is simple extraction."""
    parts = [f"# Session {session['session_id']}",
             f"project={session['project']} · started_at={session['started_at']}",
             "",
             "# User prompts (verbatim)"]
    for p in session["prompts"]:
        parts.append(f"  [{p['turn_idx']}] {(p['text'] or '')[:PER_PROMPT_CAP]}")
    user_input = "\n".join(parts)
    out = _run_stage(
        runtime,
        SYNOPSIS_PROMPT,
        user_input,
        SYNOPSIS_SCHEMA,
        # timeout auto-resolved from (model, effort) via TIMEOUT_S.
        model=model,
        budget_usd=0.10,
        effort=effort,
    )
    syn = out["data"]
    # Force the session_id field — the model may echo a wrong value.
    syn["session_id"] = session["session_id"]
    return {
        "synopsis":     syn,
        "token_input":  out["token_input"],
        "token_output": out["token_output"],
        "elapsed_ms":   out["elapsed_ms"],
    }


def synopsize_corpus(
    runtime: str,
    corpus: dict[str, Any],
    *,
    max_workers: int = 5,
    progress_cb=None,
    model: str = "sonnet",
    effort: str = "low",
) -> dict[str, Any]:
    """Synopsize every session in the corpus in parallel. Returns a list
    of synopses + cumulative token usage. progress_cb is called as
    (done, total) after each session completes."""
    import concurrent.futures as cf

    sessions = corpus["sessions"]
    total = len(sessions)
    synopses: list[dict[str, Any]] = []
    failures: list[dict[str, Any]] = []
    token_input  = 0
    token_output = 0
    elapsed_ms_total = 0
    done = 0

    if total == 0:
        if progress_cb: progress_cb(0, 0)
        return {
            "synopses": [], "failures": [],
            "token_input": 0, "token_output": 0, "elapsed_ms": 0,
        }

    if progress_cb: progress_cb(0, total)
    with cf.ThreadPoolExecutor(max_workers=max_workers) as ex:
        futures = {
            ex.submit(synthesize_synopsis, runtime, s, model=model, effort=effort): s
            for s in sessions
        }
        for fut in cf.as_completed(futures):
            sess = futures[fut]
            try:
                r = fut.result()
                synopses.append(r["synopsis"])
                token_input  += r["token_input"]
                token_output += r["token_output"]
                elapsed_ms_total += r["elapsed_ms"]
            except Exception as e:  # noqa: BLE001
                failures.append({"session_id": sess["session_id"], "error": str(e)[:300]})
            done += 1
            if progress_cb: progress_cb(done, total)

    # Stable order so downstream stages see consistent input
    synopses.sort(key=lambda s: s.get("session_id", ""))

    return {
        "synopses":     synopses,
        "failures":     failures,
        "token_input":  token_input,
        "token_output": token_output,
        "elapsed_ms":   elapsed_ms_total,
    }


# ─── Stage 2 · Reduce — story (title / chapters / closing) ─────────────────


def synthesize_story(
    runtime: str,
    synopses: list[dict[str, Any]],
    *,
    model: str = "opus",
    effort: str = "high",
) -> dict[str, Any]:
    """Given the synopses, write the narrative spine. Default Opus +
    high effort because writing quality matters; user can override via
    preset."""
    user_input = "# Session synopses\n\n" + json.dumps({"synopses": synopses}, separators=(",", ":"))
    return _run_stage(
        runtime,
        STORY_PROMPT,
        user_input,
        STORY_SCHEMA,
        model=model,
        budget_usd=1.0,
        effort=effort,
    )


# ─── Stage 3 · Reduce — patterns (atlas / connections / strengths / gaps) ──


def synthesize_patterns(
    runtime: str,
    synopses: list[dict[str, Any]],
    story: dict[str, Any],
    *,
    model: str = "opus",
    effort: str = "high",
) -> dict[str, Any]:
    """Find the patterns. Default Opus + high effort; preset can override."""
    user_input = (
        "# Session synopses\n\n"
        + json.dumps({"synopses": synopses}, separators=(",", ":"))
        + "\n\n# Story (already written, for context)\n\n"
        + json.dumps(story, separators=(",", ":"))
    )
    return _run_stage(
        runtime,
        PATTERNS_PROMPT,
        user_input,
        PATTERNS_SCHEMA,
        model=model,
        budget_usd=1.0,
        effort=effort,
    )


# ─── Stage 4 · Reduce — forward (innovation seeds / agenda / pull quotes) ──


def synthesize_forward(
    runtime: str,
    story: dict[str, Any],
    patterns: dict[str, Any],
    *,
    model: str = "sonnet",
    effort: str = "medium",
) -> dict[str, Any]:
    """The forward-look. Default Sonnet — synthesis from already-distilled
    inputs, not discovery. Preset can override (e.g. economy uses haiku)."""
    user_input = (
        "# Story\n\n"   + json.dumps(story, separators=(",", ":"))   +
        "\n\n# Patterns\n\n" + json.dumps(patterns, separators=(",", ":"))
    )
    return _run_stage(
        runtime,
        FORWARD_PROMPT,
        user_input,
        FORWARD_SCHEMA,
        model=model,
        budget_usd=0.50,
        effort=effort,
    )


def merge_rich_report(
    story: dict[str, Any],
    patterns: dict[str, Any],
    forward: dict[str, Any],
) -> dict[str, Any]:
    """Compose the three reduce outputs into the full rich-report shape
    that the diary/scroll renderers consume."""
    return {
        "title":            story.get("title", ""),
        "subtitle":         story.get("subtitle", ""),
        "editors_letter":   story.get("editors_letter", ""),
        "chapters":         story.get("chapters", []),
        "closing":          story.get("closing", ""),
        "idea_atlas":       patterns.get("idea_atlas", []),
        "connections":      patterns.get("connections", []),
        "strengths":        patterns.get("strengths", []),
        "gaps":             patterns.get("gaps", []),
        "hidden_signals":   patterns.get("hidden_signals", []),
        "innovation_seeds": forward.get("innovation_seeds", []),
        "startup_ideas":    forward.get("startup_ideas", []),
        "future_agenda":    forward.get("future_agenda", []),
        "pull_quotes":      forward.get("pull_quotes", []),
    }


# ────────────────────────────────────────────────────────────────────────
# Synthesis (subprocess spawn) — legacy single-shot path
# ────────────────────────────────────────────────────────────────────────


def synthesize(
    runtime: str,
    system_prompt: str,
    user_corpus: str,
    timeout: int | None = None,
    model: str = "opus",
    budget_usd: float = 2.0,
    effort: str = "high",
) -> dict[str, Any]:
    if timeout is None:
        timeout = timeout_for(model, effort)
    """Spawn the runtime CLI in --bare mode with strict cost+quality flags.

    Defaults to Opus + --effort high for premium analysis quality.
    Caller can pass model='sonnet' to halve cost at the price of
    sometimes-missed insights.

    Env safety:
      * Reads ANTHROPIC_API_KEY via mc_secrets (lazy load from .env)
      * Spawns with a MINIMAL env dict (no inheritance leak)
      * 0600 file-mode warning fires inside the secrets module"""
    if not mc_secrets.has_anthropic_key():
        raise RuntimeError(
            "ANTHROPIC_API_KEY not found in mission-control/.env or shell. "
            "Add a line: ANTHROPIC_API_KEY=sk-... · then chmod 600 .env · "
            "no server restart needed (we re-read .env per call)."
        )

    cli_argv = _cli_argv_for(runtime, system_prompt, model, budget_usd, effort)
    cli_path = shutil.which(cli_argv[0])
    if not cli_path:
        raise RuntimeError(f"runtime CLI not on PATH: {cli_argv[0]}")
    cli_argv[0] = cli_path

    sub_env = mc_secrets.subprocess_env_for_anthropic()

    started = datetime.now()
    try:
        proc = subprocess.run(
            cli_argv,
            input=user_corpus,
            capture_output=True,
            text=True,
            timeout=timeout,
            env=sub_env,
        )
    except subprocess.TimeoutExpired:
        raise RuntimeError(
            f"runtime CLI timed out after {timeout}s. The --max-budget-usd "
            f"seatbelt capped cost at ${budget_usd}."
        )
    elapsed_ms = int((datetime.now() - started).total_seconds() * 1000)

    # The --bare CLI returns valid JSON even on auth/budget errors; we
    # MUST inspect is_error before treating proc.stdout as the result
    # text. Otherwise a "Not logged in" error gets misparsed and looks
    # like a generic JSON failure.
    try:
        envelope = json.loads(proc.stdout)
    except json.JSONDecodeError:
        envelope = {}

    if envelope.get("is_error"):
        subtype = envelope.get("subtype") or envelope.get("type") or "error"
        result_text = envelope.get("result") or "(no detail)"
        raise RuntimeError(f"runtime CLI returned {subtype}: {result_text}")

    if proc.returncode != 0:
        raise RuntimeError(f"runtime CLI exited {proc.returncode}: {(proc.stderr or '')[:500]}")

    raw_text = envelope.get("result") or proc.stdout
    parsed = _extract_json(raw_text)
    narrative, insights = _validate_payload(parsed)

    usage = envelope.get("usage", {}) or {}
    return {
        "narrative": narrative,
        "insights": insights,
        "elapsed_ms": elapsed_ms,
        "model": envelope.get("model") or model,
        "token_input": int(usage.get("input_tokens") or 0),
        "token_output": int(usage.get("output_tokens") or 0),
    }


def _cli_argv_for(runtime: str, system_prompt: str, model: str, budget_usd: float, effort: str = "high") -> list[str]:
    """Build CLI argv. --bare is mandatory for cost predictability:
    skips CLAUDE.md, plugins, hooks, MCP, skills — without --bare those
    add $0.10+ baseline per call. --bare requires ANTHROPIC_API_KEY (or
    apiKeyHelper); pre-flight in synthesize() ensures that's set.

    --effort raises the model's reasoning budget. For Engineer 360
    we want premium output, so default 'high'."""
    if runtime == "claude_code":
        return [
            "claude", "-p", "--bare",
            "--model", model,
            "--effort", effort,
            "--tools", "",
            "--max-budget-usd", str(budget_usd),
            "--no-session-persistence",
            "--system-prompt", system_prompt,
            "--json-schema", json.dumps(INSIGHT_SCHEMA),
            "--output-format", "json",
            "--max-turns", "6",
        ]
    if runtime == "codex":
        return ["codex", "exec", "--json"]
    raise ValueError(f"no CLI configured for runtime: {runtime}")


def _extract_json(text: str) -> dict[str, Any]:
    if not text:
        raise ValueError("empty CLI output")
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    m = re.search(r'```(?:json)?\s*(\{.*?\})\s*```', text, re.S)
    if m:
        try:
            return json.loads(m.group(1))
        except json.JSONDecodeError:
            pass
    m = re.search(r'\{.*\}', text, re.S)
    if m:
        return json.loads(m.group(0))
    raise ValueError("no JSON object found in CLI output")


def _validate_payload(parsed: dict[str, Any]) -> tuple[str, list[dict[str, Any]]]:
    narrative = str(parsed.get("narrative") or "").strip()[:320]
    raw = parsed.get("insights") or []
    valid: list[dict[str, Any]] = []
    for ins in raw[:5]:
        if not isinstance(ins, dict):
            continue
        title = str(ins.get("title") or "").strip()
        diagnosis = str(ins.get("diagnosis") or "").strip()
        remedy = str(ins.get("remedy") or "").strip()
        if not (title and diagnosis and remedy):
            continue
        evidence = ins.get("evidence") or []
        if not isinstance(evidence, list):
            continue
        ev_clean: list[dict[str, Any]] = []
        seen_sessions: set[str] = set()
        for e in evidence[:6]:
            if not isinstance(e, dict):
                continue
            sid = str(e.get("session_id") or "").strip()
            quote = str(e.get("quote") or "").strip()
            if not sid or not quote:
                continue
            ev_clean.append({
                "session_id": sid,
                "turn_idx": int(e.get("turn_idx") or 0),
                "quote": quote[:200],
            })
            seen_sessions.add(sid)
        if len(ev_clean) < 2 or len(seen_sessions) < 2:
            continue
        confidence = ins.get("confidence") if ins.get("confidence") in ("low", "medium", "high") else "low"
        valid.append({
            "id": str(ins.get("id") or _slug(title)),
            "title": title[:80],
            "diagnosis": diagnosis[:240],
            "evidence": ev_clean,
            "remedy": remedy[:240],
            "confidence": confidence,
        })
    return narrative, valid


def _slug(s: str) -> str:
    return re.sub(r'[^a-z0-9]+', '-', s.lower()).strip('-')[:50]


# ────────────────────────────────────────────────────────────────────────
# Markdown export — substrate artifact at ~/dna/360-history/YYYY-MM.md
# ────────────────────────────────────────────────────────────────────────


def export_markdown(report: dict[str, Any]) -> Optional[str]:
    """Write the report to ~/dna/360-history/YYYY-MM-DD.md and return the
    path. Best-effort; failures are non-fatal."""
    try:
        DNA_HISTORY_DIR.mkdir(parents=True, exist_ok=True)
        ps = report["period_start"][:10]
        fname = DNA_HISTORY_DIR / f"{ps}_to_{report['period_end'][:10]}.md"
        agg = report.get("aggregates", {}) or {}
        ins = report.get("llm_insights", []) or []
        narrative = report.get("llm_narrative", "")
        lines = [
            f"# Engineer 360° — {report['period_label']}",
            "",
            f"_Generated {report['generated_at']} · runtime {report['runtime']} · cost ${report.get('cost_usd', 0)}_",
            "",
            "## Narrative",
            "",
            narrative or "_(no narrative)_",
            "",
            "## Numbers",
            "",
        ]
        t = agg.get("totals", {})
        lines.append(f"- Sessions: {t.get('sessions', 0)}")
        lines.append(f"- User prompts (sampled): {report.get('prompt_count', 0)}")
        lines.append(f"- Active days: {t.get('active_days', 0)} of {t.get('window_days', 0)}")
        lines.append(f"- Tokens in/out: {t.get('tokens_in', 0):,} / {t.get('tokens_out', 0):,}")
        lines.append(f"- Cost (sessions): ${t.get('cost_usd', 0)}")
        lines.append("")
        lines.append("## Hidden patterns")
        lines.append("")
        for i, p in enumerate(ins, start=1):
            lines.append(f"### {i}. {p['title']} ({p['confidence']})")
            lines.append("")
            lines.append(p["diagnosis"])
            lines.append("")
            lines.append(f"**Try this:** {p['remedy']}")
            lines.append("")
            lines.append("**Evidence:**")
            for e in p["evidence"]:
                lines.append(f"- _session {e['session_id'][:8]} · turn {e['turn_idx']}_  →  \"{e['quote']}\"")
            lines.append("")
        fname.write_text("\n".join(lines))
        return str(fname)
    except Exception:
        return None


# ────────────────────────────────────────────────────────────────────────
# Report orchestration (called by BackgroundTasks worker)
# ────────────────────────────────────────────────────────────────────────


# ────────────────────────────────────────────────────────────────────────
# Optional-SDK detection
#
# Engineer 360 needs a provider SDK matching the active runtime:
#   * claude_code → anthropic SDK (today)
#   * codex       → openai SDK (when added)
#
# The SDKs are NOT in scripts/requirements.txt by default — Codex-only
# users shouldn't have to install Anthropic. The UI calls into
# check_dependencies() to surface an inline install prompt when the
# active runtime lacks its provider SDK.
# ────────────────────────────────────────────────────────────────────────


def check_dependencies(runtime: str) -> dict[str, Any]:
    """Report which optional SDKs are required by the active runtime
    and which are present. UI surfaces a 'Setup needed' card based on
    this result before the user hits Generate."""
    SDK_FOR_RUNTIME: dict[str, dict[str, str]] = {
        "claude_code": {
            "module":      "anthropic",
            "package":     "anthropic",
            "min_version": "0.40",
            "purpose":     "Talks to Claude with prompt caching + tool-use schema enforcement.",
        },
        # Codex support placeholder — when implemented, add:
        # "codex": {"module": "openai", "package": "openai",
        #           "min_version": "1.0", "purpose": "..."},
    }
    needed = SDK_FOR_RUNTIME.get(runtime)
    if needed is None:
        return {
            "runtime":               runtime,
            "engineer360_supported": False,
            "reason":                f"Engineer 360 doesn't yet support the '{runtime}' runtime.",
            "missing":               [],
            "installed":             [],
        }
    installed: list[dict[str, Any]] = []
    missing:   list[dict[str, Any]] = []
    try:
        import importlib  # noqa: PLC0415
        mod = importlib.import_module(needed["module"])
        version = getattr(mod, "__version__", None) or "unknown"
        installed.append({**needed, "version": version})
    except ImportError:
        missing.append({
            **needed,
            "install_cmd": f'pip install \'{needed["package"]}>={needed["min_version"]}\'',
        })
    return {
        "runtime":               runtime,
        "engineer360_supported": True,
        "missing":               missing,
        "installed":             installed,
    }


def install_sdk(runtime: str) -> dict[str, Any]:
    """Run `pip install` for every SDK that `check_dependencies(runtime)`
    reports as missing, using the same Python interpreter that's hosting
    the server. Returns a structured result the UI can render: per-package
    status, combined log, and a fresh dependency check so the card can
    flip from 'Install needed' → 'Ready' without a manual re-check.

    Why this exists: Mission Control is a one-laptop experience and the
    user must be able to do everything from the dashboard — including
    installing the optional provider SDK that Engineer 360 needs. The
    'pip install' command we showed in the SetupRequiredCard is correct
    but moves the user out of the app; this endpoint runs it for them.

    Notes:
      * `--break-system-packages` handles macOS' PEP 668 lock-out.
      * We also pass `--user` as a fallback when the primary install
        fails on permission-protected interpreters (rare — most users
        run Mission Control under their own homebrew Python).
      * We invalidate importlib caches after install so the very next
        report-generate call picks up the freshly-installed module
        without restarting the server.
      * Only packages declared in `SDK_FOR_RUNTIME` (via
        check_dependencies) are installable here — we never accept an
        arbitrary package name from the request body.
    """
    deps = check_dependencies(runtime)
    if not deps.get("engineer360_supported"):
        return {
            "ok":           False,
            "error":        deps.get("reason", f"Runtime '{runtime}' not supported."),
            "log":          "",
            "results":      [],
            "dependencies": deps,
        }
    missing = deps.get("missing", [])
    if not missing:
        return {
            "ok":           True,
            "log":          "All required SDKs are already installed.",
            "results":      [],
            "dependencies": deps,
            "message":      "Nothing to install — you're set.",
        }

    results: list[dict[str, Any]] = []
    log_lines: list[str] = []
    overall_ok = True

    for entry in missing:
        spec = f"{entry['package']}>={entry['min_version']}"
        log_lines.append(f"$ {sys.executable} -m pip install --break-system-packages {spec}")
        # Primary attempt: --break-system-packages handles PEP 668 (Homebrew
        # / Debian / Ubuntu locked system Python).
        proc = subprocess.run(
            [sys.executable, "-m", "pip", "install", "--break-system-packages", spec],
            capture_output=True, text=True, timeout=240,
        )
        log_lines.append(proc.stdout.strip())
        if proc.stderr.strip():
            log_lines.append(proc.stderr.strip())
        ok = proc.returncode == 0

        # Fallback 1: --user (avoids needing root + sidesteps some EXTERNALLY-MANAGED setups).
        if not ok:
            log_lines.append(f"$ {sys.executable} -m pip install --user --break-system-packages {spec}")
            proc2 = subprocess.run(
                [sys.executable, "-m", "pip", "install", "--user", "--break-system-packages", spec],
                capture_output=True, text=True, timeout=240,
            )
            log_lines.append(proc2.stdout.strip())
            if proc2.stderr.strip():
                log_lines.append(proc2.stderr.strip())
            ok = proc2.returncode == 0

        results.append({
            "package":     entry["package"],
            "spec":        spec,
            "ok":          ok,
            "returncode":  proc.returncode,
        })
        overall_ok = overall_ok and ok

    # Force the import system to discover the just-installed package without
    # a server restart. Drop any stale negative-cache entry too.
    try:
        import importlib  # noqa: PLC0415
        importlib.invalidate_caches()
        for entry in missing:
            sys.modules.pop(entry["module"], None)
    except Exception as exc:  # pragma: no cover — defensive
        log_lines.append(f"# importlib.invalidate_caches failed: {exc}")

    return {
        "ok":           overall_ok,
        "log":          "\n".join(line for line in log_lines if line),
        "results":      results,
        "dependencies": check_dependencies(runtime),
        "message":      "Installed — you can hit Generate now." if overall_ok
                        else "pip install failed. See log for details.",
    }


def _mark_failed(report_id: int, error: str) -> None:
    """Helper used by run_report's pre-flight gates (runtime check,
    SDK check) to mark a row failed without going through the full
    try/except path."""
    conn = connect()
    ensure_reports_table(conn)
    conn.execute(
        """UPDATE engineer_360_reports SET
              status = 'failed',
              stage = 'failed',
              error = ?,
              generated_at = ?
            WHERE id = ?""",
        (str(error)[:1000], datetime.now().isoformat(), report_id),
    )
    conn.close()


class CancelledByUser(Exception):
    """Raised inside run_report stage transitions when the user has hit
    Stop on the report. The orchestrator catches this and exits cleanly
    without writing a 'failed' marker (the cancel endpoint already wrote
    the failure row before we got here)."""


def _update_stage(report_id: int, stage: str, progress: dict[str, Any] | None = None) -> None:
    """Persist the current stage + progress JSON so the UI can poll and
    show 'synopsizing 23/47 sessions'-style feedback. Also serves as the
    cancel checkpoint — if the row's status was flipped to 'failed' by
    the user pressing Stop, bail out by raising CancelledByUser instead
    of writing the new stage."""
    conn = connect()
    ensure_reports_table(conn)
    cur = conn.execute(
        "SELECT status FROM engineer_360_reports WHERE id = ?", (report_id,)
    ).fetchone()
    if cur is not None and cur["status"] != "generating":
        conn.close()
        raise CancelledByUser(f"report {report_id} cancelled (status={cur['status']})")
    conn.execute(
        "UPDATE engineer_360_reports SET stage = ?, stage_progress_json = ? WHERE id = ?",
        (stage, json.dumps(progress) if progress else None, report_id),
    )
    conn.close()


def run_report(report_id: int) -> None:
    """Worker: orchestrates the 4-stage map-reduce pipeline. Persists
    progress + partial results between stages so the UI can show
    fine-grained progress and a failure mid-stage doesn't lose the
    cheaper work that already finished."""
    conn = connect()
    init_schema(conn)
    ensure_reports_table(conn)
    row = conn.execute(
        "SELECT * FROM engineer_360_reports WHERE id = ?", (report_id,)
    ).fetchone()
    if not row:
        conn.close()
        return
    runtime = row["runtime"]
    period_start = row["period_start"]
    period_end = row["period_end"]
    preset_name = (row["model_preset"] if "model_preset" in row.keys() else None) or "balanced"
    conn.close()
    if preset_name not in MODEL_PRESETS:
        preset_name = "balanced"
    preset = MODEL_PRESETS[preset_name]

    # Runtime gate — Engineer 360 today only synthesises against Claude
    # via the Anthropic SDK. Codex / other runtimes would need their
    # own provider SDK + cache strategy. Fail fast with a clear message.
    deps = check_dependencies(runtime)
    if not deps.get("engineer360_supported"):
        _mark_failed(report_id, deps.get("reason", "runtime not supported"))
        return
    if deps.get("missing"):
        m = deps["missing"][0]
        _mark_failed(
            report_id,
            f"{m['package']} SDK not installed. "
            f"Install once with:  {m['install_cmd']}"
        )
        return

    cumulative_input  = 0
    cumulative_output = 0
    cumulative_cost   = 0.0
    started_at = datetime.now()

    def add_cost(input_tok: int, output_tok: int, model: str) -> None:
        nonlocal cumulative_input, cumulative_output, cumulative_cost
        cumulative_input  += input_tok
        cumulative_output += output_tok
        # Use the live rate loader. The CLI envelope's `model` field is
        # the concrete model id (e.g. claude-opus-4-7); fall back to
        # alias resolution if it's just an alias.
        from runtimes.rates.loader import compute_cost  # type: ignore[import-not-found]
        cost = compute_cost("anthropic", model, input_tok, output_tok)
        if cost == 0.0:
            # Try resolving alias → concrete model name from cache
            concrete = _resolve_alias_to_concrete_model(model)
            cost = compute_cost("anthropic", concrete, input_tok, output_tok)
        cumulative_cost += cost

    try:
        # ─── 0 · Aggregates (free, deterministic) ──────────────────────────
        _update_stage(report_id, "aggregating", {"label": "computing deterministic aggregates"})
        aggregates = compute_aggregates(runtime, period_start, period_end)

        # ─── 0.5 · Corpus assembly (free, deterministic) ───────────────────
        _update_stage(report_id, "assembling", {"label": "filtering user prompts"})
        corpus = assemble_corpus(runtime, period_start, period_end)
        if corpus["session_count"] == 0:
            raise RuntimeError("no sessions in this period")

        # ─── 1 · Map · per-session synopsis (parallel) ─────────────────────
        _update_stage(report_id, "synopsizing",
                      {"label": "synopsizing sessions", "done": 0, "total": corpus["session_count"]})

        def progress_cb(done: int, total: int) -> None:
            _update_stage(report_id, "synopsizing",
                          {"label": "synopsizing sessions", "done": done, "total": total})

        # Map stage uses preset's synopsis model. We thread it through
        # synthesize_synopsis below by passing model+effort args.
        syn_sel = preset["synopsis"]
        # Wrap synopsize_corpus to inject model/effort
        def _do_synopsize():
            return synopsize_corpus(
                runtime, corpus,
                max_workers=5,
                progress_cb=progress_cb,
                model=syn_sel["model"], effort=syn_sel["effort"],
            )
        synop_out = _do_synopsize()
        synopses = synop_out["synopses"]
        add_cost(synop_out["token_input"], synop_out["token_output"], syn_sel["model"])
        if not synopses:
            raise RuntimeError(
                "every per-session synopsis failed — check the .env key "
                "and the corpus quality"
            )

        # Persist synopses for re-runs and debugging
        conn = connect(); ensure_reports_table(conn)
        conn.execute(
            "UPDATE engineer_360_reports SET synopses_json = ? WHERE id = ?",
            (json.dumps(synopses), report_id),
        )
        conn.close()

        # ─── 2 · Reduce · story ────────────────────────────────────────────
        _update_stage(report_id, "story",
                      {"label": "writing the story arc"})
        story_sel = preset["story"]
        story_out = synthesize_story(
            runtime, synopses,
            model=story_sel["model"], effort=story_sel["effort"],
        )
        story = story_out["data"]
        add_cost(story_out["token_input"], story_out["token_output"],
                 story_out.get("model") or story_sel["model"])

        # ─── 3 · Reduce · patterns ─────────────────────────────────────────
        _update_stage(report_id, "patterns",
                      {"label": "finding the patterns"})
        patterns_sel = preset["patterns"]
        patterns_out = synthesize_patterns(
            runtime, synopses, story,
            model=patterns_sel["model"], effort=patterns_sel["effort"],
        )
        patterns = patterns_out["data"]
        add_cost(patterns_out["token_input"], patterns_out["token_output"],
                 patterns_out.get("model") or patterns_sel["model"])

        # ─── 4 · Reduce · forward ──────────────────────────────────────────
        _update_stage(report_id, "forward",
                      {"label": "looking forward"})
        forward_sel = preset["forward"]
        forward_out = synthesize_forward(
            runtime, story, patterns,
            model=forward_sel["model"], effort=forward_sel["effort"],
        )
        forward = forward_out["data"]
        add_cost(forward_out["token_input"], forward_out["token_output"],
                 forward_out.get("model") or forward_sel["model"])

        # ─── 5 · Merge + persist ───────────────────────────────────────────
        rich_report = merge_rich_report(story, patterns, forward)
        elapsed_ms = int((datetime.now() - started_at).total_seconds() * 1000)

        conn = connect(); ensure_reports_table(conn)
        conn.execute(
            """UPDATE engineer_360_reports SET
                  status = 'ready',
                  stage = 'ready',
                  stage_progress_json = NULL,
                  generated_at = ?,
                  aggregates_json = ?,
                  rich_report_json = ?,
                  corpus_json = ?,
                  cost_usd = ?,
                  token_input = ?,
                  token_output = ?,
                  model = ?,
                  elapsed_ms = ?
                WHERE id = ?""",
            (
                datetime.now().isoformat(),
                json.dumps(aggregates),
                json.dumps(rich_report),
                json.dumps({
                    "session_count":  corpus["session_count"],
                    "prompt_count":   corpus["prompt_count"],
                    "signature_hash": corpus["signature_hash"],
                    "synopsis_failures": synop_out.get("failures", []),
                }),
                round(cumulative_cost, 4),
                cumulative_input,
                cumulative_output,
                f"{preset_name} (map-reduce)",
                elapsed_ms,
                report_id,
            ),
        )
        conn.close()

        # ─── 6 · Markdown export ───────────────────────────────────────────
        export_markdown({
            "period_label": row["period_label"],
            "period_start": period_start,
            "period_end":   period_end,
            "runtime":      runtime,
            "generated_at": datetime.now().isoformat(),
            "cost_usd":     round(cumulative_cost, 4),
            "aggregates":   aggregates,
            "llm_insights": rich_report.get("idea_atlas", []),  # legacy field kept for export
            "llm_narrative": rich_report.get("editors_letter", ""),
            "prompt_count": corpus["prompt_count"],
        })
    except CancelledByUser:
        # The cancel endpoint already wrote 'failed' + 'cancelled by user'
        # before we got here. Don't overwrite it with whatever stage we
        # were on when the checkpoint fired.
        return
    except Exception as e:  # noqa: BLE001
        conn = connect()
        ensure_reports_table(conn)
        conn.execute(
            """UPDATE engineer_360_reports SET
                  status = 'failed',
                  stage = 'failed',
                  error = ?,
                  generated_at = ?
                WHERE id = ?""",
            (str(e)[:1000], datetime.now().isoformat(), report_id),
        )
        conn.close()
