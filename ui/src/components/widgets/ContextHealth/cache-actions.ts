import { formatCost, formatPercent, formatTokens } from '@/lib/format';
import type { ContextHealth } from '@/lib/api';

/** Per-session detail retained on the aggregate so recipes can inject
 *  concrete evidence (specific session ids, cost waste figures, shortest
 *  sessions, etc.) instead of generic prose. */
export type SessionDetail = {
  session_id: string;
  started_at: string | null;
  billable:   number;
  read:       number;
  create:     number;
  cost:       number;
  reuse:      number;
};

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
  // Full per-session details retained so recipes can pull specific
  // evidence (worst session, shortest sessions, cold-start ones) into
  // the rendered advice — avoids the "templated prose" problem where
  // every project at the same threshold saw identical text.
  sessionDetails: SessionDetail[];
  // Convenience: array of per-session reuse ratios (== sessionDetails.map(s => s.reuse))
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
  /** Project-specific evidence — concrete session ids, cost waste
   *  figures, "your 3 shortest sessions: X / Y / Z" callouts that come
   *  from THIS project's actual data, not generic templates. Each entry
   *  becomes a "from your data" bullet rendered above the actions list,
   *  so the user can see the recipe is grounded in their session
   *  history rather than a generic playbook. Empty when no specific
   *  evidence applies. */
  evidence: string[];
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
      sessionDetails: [] as SessionDetail[],
      sessionReuses:  [] as number[],
      avgSessionBillable: 0,
    };
    cur.read     += s.cache_read_tokens;
    cur.create   += s.cache_create_tokens;
    cur.fresh    += s.input_tokens;
    cur.billable += s.billable_tokens;
    cur.cost     += s.cost_usd;
    cur.sessions += 1;
    if (s.billable_tokens > 0) {
      const reuse = s.cache_read_tokens / s.billable_tokens;
      cur.sessionReuses.push(reuse);
      cur.sessionDetails.push({
        session_id: s.session_id,
        started_at: s.started_at,
        billable:   s.billable_tokens,
        read:       s.cache_read_tokens,
        create:     s.cache_create_tokens,
        cost:       s.cost_usd,
        reuse,
      });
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
    // Per-project evidence: count sessions that started cold (reuse < 30%),
    // and quantify the cost penalty.
    const cold = p.sessionDetails.filter((s) => s.reuse < 0.30);
    const coldCost = cold.reduce((sum, s) => sum + s.cost, 0);
    const evidence: string[] = [];
    if (cold.length > 0 && p.sessionDetails.length > 0) {
      evidence.push(
        `${cold.length} of ${p.sessionDetails.length} sessions in this project hit cache below 30% — those alone cost ${formatCost(coldCost)} (${formatPercent(p.cost > 0 ? coldCost / p.cost : 0)} of project spend).`,
      );
      const recent = [...cold]
        .sort((a, b) => (b.started_at ?? '').localeCompare(a.started_at ?? ''))
        .slice(0, 3)
        .map((s) => s.session_id.slice(0, 8));
      if (recent.length > 0) {
        evidence.push(`Recent cold-start sessions: ${recent.join(', ')} — `
          + `each spent the entire prompt rebuilding instead of reusing the prefix.`);
      }
    }
    out.push({
      label:    'Keep the cache alive across sessions',
      diagnosis: `${formatPercent(p.freshShare)} of every prompt is being re-billed as fresh input — the cache from prior sessions isn't being reused.`,
      why: 'Claude\'s prompt cache lives ~5 minutes, then gets invalidated. It also breaks the moment CLAUDE.md changes, MCP servers swap, or the cwd changes. Most fresh-input sessions are simply starting cold.',
      evidence,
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
    // Per-project evidence: how much of this project's spend went to
    // un-amortised cache writes; flag the top write-heavy session(s).
    const writeWaste = p.create * (5 - Math.min(5, p.read / Math.max(1, p.create))) / 5;
    const writeWasteUsd = (writeWaste / Math.max(1, p.billable)) * p.cost;
    const evidence: string[] = [];
    if (p.cost > 0) {
      evidence.push(
        `Roughly ${formatCost(writeWasteUsd)} of this project's ${formatCost(p.cost)} spend went to writing cache that was rebuilt before earning back its cost.`,
      );
    }
    // Pick the session with the worst create:read ratio — the canonical
    // "wrote a lot, read very little" example.
    const writeHeavy = [...p.sessionDetails]
      .filter((s) => s.create > 1000)
      .sort((a, b) => (b.create / Math.max(1, b.read)) - (a.create / Math.max(1, a.read)))[0];
    if (writeHeavy) {
      const wRatio = (writeHeavy.read / Math.max(1, writeHeavy.create)).toFixed(1);
      evidence.push(
        `Worst offender: session ${writeHeavy.session_id.slice(0, 8)} wrote ${formatTokens(writeHeavy.create)} cache but only read ${formatTokens(writeHeavy.read)} (${wRatio}×) before ending — likely a short or interrupted run.`,
      );
    }
    out.push({
      label:    'Stop /clear-ing reflexively; run longer sessions',
      diagnosis: `${formatPercent(p.createShare)} of every prompt is paying to write the cache, but each cached chunk is only being reused ${ratio}× before being rebuilt. Caching breaks even around 5×; below that you're paying the write tax without the savings.`,
      why: 'Every `/clear` and `/compact` throws away the cache. Switching cwd mid-session does the same. Short sessions never run long enough to amortize the write cost.',
      evidence,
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
  if (p.sessionDetails.length >= 3) {
    const stableList = p.sessionDetails.filter((s) => s.reuse >= 0.95);
    const brokenList = p.sessionDetails.filter((s) => s.reuse < 0.70);
    const total      = p.sessionDetails.length;
    if (brokenList.length >= 1 && stableList.length >= 1 && brokenList.length / total >= 0.20) {
      // Per-project evidence: name the actual sessions on each side of
      // the break, so the user can `git log CLAUDE.md` between those
      // dates to find the mutation.
      const evidence: string[] = [];
      const worstBroken = [...brokenList].sort((a, b) => a.reuse - b.reuse)[0];
      const bestStable  = [...stableList].sort((a, b) => b.reuse - a.reuse)[0];
      if (worstBroken && bestStable) {
        const brokenDate = (worstBroken.started_at ?? '').slice(0, 10) || 'unknown date';
        const stableDate = (bestStable.started_at ?? '').slice(0, 10) || 'unknown date';
        evidence.push(
          `Best cached: ${bestStable.session_id.slice(0, 8)} on ${stableDate} (${formatPercent(bestStable.reuse)}). Worst: ${worstBroken.session_id.slice(0, 8)} on ${brokenDate} (${formatPercent(worstBroken.reuse)}).`,
        );
        if (brokenDate !== 'unknown date' && stableDate !== 'unknown date' && brokenDate !== stableDate) {
          evidence.push(
            `Run \`git log --since=${stableDate} --until=${brokenDate} -- CLAUDE.md\` to see what changed between them.`,
          );
        }
      }
      // Cost penalty of the broken sessions
      const brokenCost = brokenList.reduce((s, x) => s + x.cost, 0);
      if (brokenCost > 0 && p.cost > 0) {
        evidence.push(
          `The ${brokenList.length} broken-cache sessions account for ${formatCost(brokenCost)} (${formatPercent(brokenCost / p.cost)} of project spend) — most of that is recoverable if the prefix stays stable.`,
        );
      }
      out.push({
        label:    'Find what\'s changing between sessions',
        diagnosis: `${brokenList.length} of ${total} sessions on this project hit cache below 70%, while ${stableList.length} hit ≥ 95%. The cached prefix is consistent on some runs and broken on others.`,
        why: 'Something in CLAUDE.md or your hooks is mutating between sessions — even a whitespace change invalidates the cache. The pattern (some sessions fully cached, some not at all) means the trigger is intermittent.',
        evidence,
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
    // Per-project evidence: list the shortest sessions explicitly so the
    // user sees which ones would have been better as `claude -p`.
    const shortest = [...p.sessionDetails]
      .sort((a, b) => a.billable - b.billable)
      .slice(0, 3);
    const evidence: string[] = [];
    if (shortest.length > 0) {
      evidence.push(
        `Your 3 shortest sessions in this project: ${shortest.map((s) => formatTokens(s.billable)).join(' / ')} billable. Each of these would have run cheaper as a single \`claude -p\` invocation, no cache writes at all.`,
      );
    }
    const tinyCount = p.sessionDetails.filter((s) => s.billable < 10_000).length;
    if (tinyCount > 0) {
      evidence.push(
        `${tinyCount} of ${p.sessionDetails.length} sessions used under 10k billable input — that's well below the cache break-even (typically ~25k+ to amortize the writes).`,
      );
    }
    out.push({
      label:    'Use one-shot mode for one-shot questions',
      diagnosis: `Average session here uses ${formatTokens(p.avgSessionBillable)} billable input — too small for caching to pay back. Caching has a fixed write cost that needs ~5+ reads to amortize.`,
      why: 'Caching is a long-session optimisation. When you spin up a session, ask one thing, and exit, the write cost outweighs whatever savings the next-turn read would have delivered.',
      evidence,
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
