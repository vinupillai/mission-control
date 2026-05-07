import { formatPercent, formatTokens } from '@/lib/format';
import type { ContextHealth } from '@/lib/api';

/**
 * Pure-math helpers for project-cache grading + action recommendations.
 * Shared by `<ProjectGradesCard>` (in-line tile rendering) and
 * `<ProjectCacheActionSheet>` (slide-out personalised plan). All logic
 * derives from the existing `/api/context/health` payload — no backend
 * change.
 */

export type ProjectAgg = {
  project: string;
  read: number;
  create: number;
  fresh: number;
  billable: number;
  cost: number;
  sessions: number;
  reuse: number;       // cache_read / billable
  freshShare: number;  // input / billable
  createShare: number; // cache_create / billable
  // Per-session reuse stats — drives variance + short-session detection
  // without re-walking the sessions list at render time.
  sessionReuses: number[];
  avgSessionBillable: number;
};

export type CacheAction = {
  /** Short imperative label, ~5 words. Becomes the recipe heading. */
  label: string;
  /** Diagnosis in user-facing language — what the data shows, no
   *  cache_create / cache_control jargon. The user shouldn't have to
   *  know API internals to act on this. */
  diagnosis: string;
  /** Why it happens — the mechanism in one sentence. Explains the
   *  causal chain so the user understands WHY the actions below help. */
  why: string;
  /** Concrete CLI / CLAUDE.md / hook / skill-level actions the user
   *  can take. Each bullet is one specific change: a command flag, a
   *  file edit, a hook to install, a workflow to adopt. Avoids the
   *  "add cache_control" trap — the user can't manually control that
   *  in Claude Code; the runtime applies it automatically based on
   *  session shape. */
  actions: string[];
  /** Projected lift toward A+ (0..1, in reuse-share units) if applied. */
  liftPct: number;
};

export type GradeInfo = {
  letter: string;
  tone:   string;
  tier:   number;
};

// ─── Grades ────────────────────────────────────────────────────────────────

export function letterGrade(reuse: number): GradeInfo {
  if (reuse >= 0.99) return { letter: 'A+', tone: 'text-chart-2',           tier: 6 };
  if (reuse >= 0.95) return { letter: 'A',  tone: 'text-chart-2/85',        tier: 5 };
  if (reuse >= 0.85) return { letter: 'B',  tone: 'text-chart-1',           tier: 4 };
  if (reuse >= 0.70) return { letter: 'C',  tone: 'text-chart-3',           tier: 3 };
  if (reuse >= 0.50) return { letter: 'D',  tone: 'text-chart-5',           tier: 2 };
  return                       { letter: 'F', tone: 'text-destructive',      tier: 1 };
}

// ─── Aggregation ───────────────────────────────────────────────────────────

export function aggregateProjects(sessions: ContextHealth['sessions']): ProjectAgg[] {
  const map = new Map<string, ProjectAgg>();
  for (const s of sessions) {
    const key = s.project ?? '(no project)';
    const cur = map.get(key) ?? {
      project: key, read: 0, create: 0, fresh: 0, billable: 0, cost: 0,
      sessions: 0, reuse: 0, freshShare: 0, createShare: 0,
      sessionReuses: [] as number[], avgSessionBillable: 0,
    };
    cur.read     += s.cache_read_tokens;
    cur.create   += s.cache_create_tokens;
    cur.fresh    += s.input_tokens;
    cur.billable += s.billable_tokens;
    cur.cost     += s.cost_usd;
    cur.sessions += 1;
    if (s.billable_tokens > 0) {
      cur.sessionReuses.push(s.cache_read_tokens / s.billable_tokens);
    }
    map.set(key, cur);
  }
  const out = [...map.values()];
  for (const p of out) {
    p.reuse              = p.billable > 0 ? p.read   / p.billable : 0;
    p.freshShare         = p.billable > 0 ? p.fresh  / p.billable : 0;
    p.createShare        = p.billable > 0 ? p.create / p.billable : 0;
    p.avgSessionBillable = p.sessions > 0 ? p.billable / p.sessions : 0;
  }
  return out.sort((a, b) => b.billable - a.billable);
}

// ─── Recommendations ───────────────────────────────────────────────────────
//
// Four levers, derived purely from project aggregates + per-session
// distributions. Each fires only when its threshold is crossed; the
// final list is ordered by projected impact and capped at 4.

export function computeCacheActions(p: ProjectAgg): CacheAction[] {
  const out: CacheAction[] = [];
  const TARGET = 0.99; // A+ threshold

  // 1. Fresh-input dominant — Claude isn't catching the cache on the
  //    first turn. Most likely a fresh session with an invalidated prefix.
  if (p.freshShare > 0.10) {
    const captureRatio = 0.80;
    const projectedRead = p.read + p.fresh * captureRatio;
    const projectedReuse = p.billable > 0 ? projectedRead / p.billable : 0;
    out.push({
      label:    'Keep the cache alive across sessions',
      diagnosis: `${formatPercent(p.freshShare)} of every prompt is being re-billed as fresh input — the cache from prior sessions isn't being reused.`,
      why: 'Claude\'s prompt cache lives ~5 minutes, then gets invalidated. It also breaks the moment CLAUDE.md changes, MCP servers swap, or the cwd changes. Most fresh-input sessions are simply starting cold.',
      actions: [
        'Use `claude --continue` (or `--resume <session-id>`) to pick up the previous session in this project instead of starting cold. The cached prefix stays warm.',
        'Audit CLAUDE.md for content that changes day-to-day — date strings, current sprint, build numbers. Each edit invalidates the cache for the next session. Move volatile state into a session-start prompt or a slash command instead.',
        'Read big context files (specs, schemas, design docs) at the very start of a session so they get baked into the cached prefix before any tool work begins.',
      ],
      liftPct:  Math.max(0, Math.min(TARGET, projectedReuse) - p.reuse),
    });
  }

  // 2. Cache-write heavy — too much input goes to *writing* the cache
  //    without enough reads to break even. Sessions are ending too
  //    quickly or the cached content keeps mutating mid-session.
  if (p.createShare > 0.08 && p.read < p.create * 5) {
    const consolidatedRead = p.read + p.create * 0.6;
    const projectedReuse = p.billable > 0 ? consolidatedRead / p.billable : 0;
    const ratio = (p.read / Math.max(1, p.create)).toFixed(1);
    out.push({
      label:    'Stop /clear-ing reflexively; run longer sessions',
      diagnosis: `${formatPercent(p.createShare)} of every prompt is paying to write the cache, but each cached chunk is only being reused ${ratio}× before being rebuilt. Caching breaks even around 5×; below that you're paying the write tax without the savings.`,
      why: 'Every `/clear` and `/compact` throws away the cache. Switching cwd mid-session does the same. Short sessions never run long enough to amortize the write cost.',
      actions: [
        'Stop hitting `/clear` between unrelated questions in the same project — the next prompt has to rebuild the cache from scratch. Only `/clear` when you genuinely want to discard the prior conversation.',
        'Don\'t `/compact` mid-task. Compaction rebuilds the cache from a summary; only run it when you\'re close to the context limit (the AttentionPanel on /live tells you).',
        'Finish one project\'s work before switching `cwd` — switching projects forces a fresh prefix (different CLAUDE.md, different MCP servers).',
        'Consider the `claude_code_1m` 1m-context tier on long projects so you don\'t need to compact at all.',
      ],
      liftPct:  Math.max(0, Math.min(TARGET, projectedReuse) - p.reuse),
    });
  }

  // 3. Per-session variance — some sessions hit the cache fully, others
  //    don't. CLAUDE.md or system context is mutating between runs.
  if (p.sessionReuses.length >= 3) {
    const stable  = p.sessionReuses.filter((r) => r >= 0.95).length;
    const broken  = p.sessionReuses.filter((r) => r < 0.70).length;
    const total   = p.sessionReuses.length;
    if (broken >= 1 && stable >= 1 && broken / total >= 0.20) {
      out.push({
        label:    'Find what\'s changing between sessions',
        diagnosis: `${broken} of ${total} sessions on this project hit cache below 70%, while ${stable} hit ≥ 95%. The cached prefix is consistent on some runs and broken on others.`,
        why: 'Something in CLAUDE.md or your hooks is mutating between sessions — even a whitespace change invalidates the cache. The pattern (some sessions fully cached, some not at all) means the trigger is intermittent.',
        actions: [
          'Diff CLAUDE.md across the offending sessions. Look for `Today:`, `git status` outputs, current branch / sprint numbers, build IDs — anything that varies day-to-day.',
          'If you have a `pre-prompt` hook that injects state (current branch, time of day, in-flight task), move that injection into the conversation body — hooks that prepend to the system block break the cache; hooks that add a user message don\'t.',
          'Pin the volatile state in a slash command instead. `/state` that prints today\'s context to the conversation keeps CLAUDE.md immutable across sessions.',
        ],
        liftPct: Math.max(0, 0.05),
      });
    }
  }

  // 4. Short-session drip — sessions too short to recoup the cache
  //    write cost. The pattern is "ask one thing, exit" usage.
  if (p.avgSessionBillable < 50_000 && p.createShare > 0.05) {
    out.push({
      label:    'Use one-shot mode for one-shot questions',
      diagnosis: `Average session here uses ${formatTokens(p.avgSessionBillable)} billable input — too small for caching to pay back. Caching has a fixed write cost that needs ~5+ reads to amortize.`,
      why: 'Caching is a long-session optimisation. When you spin up a session, ask one thing, and exit, the write cost outweighs whatever savings the next-turn read would have delivered.',
      actions: [
        'For one-shot questions, use `claude -p "<question>"` (the `-p` print mode) — it bypasses session caching entirely. No write cost; the savings are zero either way for a single turn.',
        'Batch related one-shots into a single session. Instead of 10 separate `claude -p` invocations across the day, run one `claude` and ask all 10 in sequence — the cache builds once and reads many times.',
        'Build a slash command or skill for tasks you repeat. A skill loads into the cached system block once and is reused on every invocation across all sessions.',
      ],
      liftPct:  Math.max(0, p.createShare * 0.5),
    });
  }

  return out.sort((a, b) => b.liftPct - a.liftPct).slice(0, 4);
}
