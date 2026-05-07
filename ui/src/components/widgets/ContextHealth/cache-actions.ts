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
  label:    string;   // "Cache the system prefix"
  diagnosis: string;  // "X% of input went uncached"
  recipe:   string;   // "Add cache_control: ephemeral to your CLAUDE.md block"
  liftPct:  number;   // projected lift if applied (0..1, in reuse-share units)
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

  // 1. Fresh-input dominant — cache_control on a stable system block
  //    converts ~80% of fresh input into cache_read on subsequent calls.
  if (p.freshShare > 0.10) {
    const captureRatio = 0.80;
    const projectedRead = p.read + p.fresh * captureRatio;
    const projectedReuse = p.billable > 0 ? projectedRead / p.billable : 0;
    out.push({
      label:    'Cache your stable system block',
      diagnosis: `${formatPercent(p.freshShare)} of input is fresh — re-billed every call as un-cached input.`,
      recipe:   'Add `cache_control: { type: \'ephemeral\' }` to your CLAUDE.md / system-prompt block. Pin date / dynamic state OUT of the cached prefix so it stays stable across sessions.',
      liftPct:  Math.max(0, Math.min(TARGET, projectedReuse) - p.reuse),
    });
  }

  // 2. Cache-create overhead — too much input goes to writing cache
  //    without enough reads to amortize.
  if (p.createShare > 0.08 && p.read < p.create * 5) {
    const consolidatedRead = p.read + p.create * 0.6;
    const projectedReuse = p.billable > 0 ? consolidatedRead / p.billable : 0;
    out.push({
      label:    'Consolidate cache breakpoints',
      diagnosis: `${formatPercent(p.createShare)} of billable input is cache_create — too much "writing", not enough "reading". Reads-per-create: ${(p.read / Math.max(1, p.create)).toFixed(1)}× (target ≥ 5×).`,
      recipe:   'Reduce to 1–2 stable cache breakpoints (system block + tool defs). Anything that changes per-turn (timestamps, current step) should sit OUTSIDE the cached prefix.',
      liftPct:  Math.max(0, Math.min(TARGET, projectedReuse) - p.reuse),
    });
  }

  // 3. Per-session variance — cache prefix mutates between runs.
  if (p.sessionReuses.length >= 3) {
    const stable  = p.sessionReuses.filter((r) => r >= 0.95).length;
    const broken  = p.sessionReuses.filter((r) => r < 0.70).length;
    const total   = p.sessionReuses.length;
    if (broken >= 1 && stable >= 1 && broken / total >= 0.20) {
      out.push({
        label:    'Stabilise the prefix across sessions',
        diagnosis: `${broken} of ${total} sessions hit cache below 70% while ${stable} hit ≥ 95% — the prefix mutates between runs.`,
        recipe:   'Find what changes between sessions (date strings, project state, file paths in the system block). Move that content into the conversation body so it doesn\'t invalidate the cache.',
        liftPct:  Math.max(0, 0.05),
      });
    }
  }

  // 4. Short-session drip — sessions too short to recoup cache_create.
  if (p.avgSessionBillable < 50_000 && p.createShare > 0.05) {
    out.push({
      label:    'Skip caching on one-shots',
      diagnosis: `Average session uses ${formatTokens(p.avgSessionBillable)} billable input — too small to recoup the cache_create premium.`,
      recipe:   'For projects under ~50k billable per session, drop cache_control entirely. Caching is a long-session optimisation; on short tasks the create premium outweighs the savings.',
      liftPct:  Math.max(0, p.createShare * 0.5),
    });
  }

  return out.sort((a, b) => b.liftPct - a.liftPct).slice(0, 4);
}
