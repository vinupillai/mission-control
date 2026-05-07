import { useMemo } from 'react';
import { ArrowRight, ListChecks } from 'lucide-react';
import { useDrillNav } from '@/lib/use-drill-nav';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { formatCost, formatTokens, formatPercent, formatPercentRaw } from '@/lib/format';
import { Takeaway } from '../charter/Takeaway';
import type { ContextHealth } from '@/lib/api';

type ProjectAgg = {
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

type CacheAction = {
  label:    string;   // "Cache the system prefix"
  diagnosis: string;  // "X% of input went uncached"
  recipe:   string;   // "Add cache_control: ephemeral to your CLAUDE.md block"
  liftPct:  number;   // projected lift if applied (0..1, in reuse-share units)
};

/**
 * Derive 3-4 practical recommendations for lifting a project's cache
 * grade to A+. Pure math against the existing aggregates — no backend
 * change. Returns at most 4 actions, ordered by projected impact.
 */
function computeCacheActions(p: ProjectAgg): CacheAction[] {
  const out: CacheAction[] = [];
  const TARGET = 0.99; // A+ threshold

  // 1. Fresh-input dominant — the highest-value lever. Adding
  //    cache_control to a stable system block converts ~80% of fresh
  //    input into cache_read on subsequent calls.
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

  // 2. Cache-create overhead — when too much input goes to writing
  //    cache without enough reads to amortize. Either cut breakpoint
  //    count or extend session length.
  if (p.createShare > 0.08 && p.read < p.create * 5) {
    // Project the lift if the same total billable were 4× more read-
    // heavy (3:1 read:create instead of current ratio).
    const consolidatedRead = p.read + p.create * 0.6;
    const projectedReuse = p.billable > 0 ? consolidatedRead / p.billable : 0;
    out.push({
      label:    'Consolidate cache breakpoints',
      diagnosis: `${formatPercent(p.createShare)} of billable input is cache_create — too much "writing", not enough "reading". Reads-per-create: ${(p.read / Math.max(1, p.create)).toFixed(1)}× (target ≥ 5×).`,
      recipe:   'Reduce to 1–2 stable cache breakpoints (system block + tool defs). Anything that changes per-turn (timestamps, current step) should sit OUTSIDE the cached prefix.',
      liftPct:  Math.max(0, Math.min(TARGET, projectedReuse) - p.reuse),
    });
  }

  // 3. Per-session variance — sessions hit cache wildly differently,
  //    suggesting the cache prefix isn't stable across sessions. The
  //    fix is structural (stop letting state leak into the prefix).
  if (p.sessionReuses.length >= 3) {
    const stable  = p.sessionReuses.filter((r) => r >= 0.95).length;
    const broken  = p.sessionReuses.filter((r) => r < 0.70).length;
    const total   = p.sessionReuses.length;
    if (broken >= 1 && stable >= 1 && broken / total >= 0.20) {
      out.push({
        label:    'Stabilise the prefix across sessions',
        diagnosis: `${broken} of ${total} sessions hit cache below 70% while ${stable} hit ≥ 95% — the prefix mutates between runs.`,
        recipe:   'Find what changes between sessions (date strings, project state, file paths in the system block). Move that content into the conversation body so it doesn\'t invalidate the cache.',
        liftPct:  // Closing the gap to the median brings most sessions in line.
                  Math.max(0, 0.05),
      });
    }
  }

  // 4. Short-session drip — sessions too short to recoup cache_create.
  //    Best advice is "skip cache_control on one-shots".
  if (p.avgSessionBillable < 50_000 && p.createShare > 0.05) {
    out.push({
      label:    'Skip caching on one-shots',
      diagnosis: `Average session uses ${formatTokens(p.avgSessionBillable)} billable input — too small to recoup the cache_create premium.`,
      recipe:   'For projects under ~50k billable per session, drop cache_control entirely. Caching is a long-session optimisation; on short tasks the create premium outweighs the savings.',
      liftPct:  Math.max(0, p.createShare * 0.5),
    });
  }

  // Always rank by projected lift (largest first); cap at 4 to keep
  // the panel compact.
  return out.sort((a, b) => b.liftPct - a.liftPct).slice(0, 4);
}

function aggregateProjects(sessions: ContextHealth['sessions']): ProjectAgg[] {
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

function letterGrade(reuse: number): { letter: string; tone: string; tier: number } {
  if (reuse >= 0.99) return { letter: 'A+', tone: 'text-chart-2',           tier: 6 };
  if (reuse >= 0.95) return { letter: 'A',  tone: 'text-chart-2/85',        tier: 5 };
  if (reuse >= 0.85) return { letter: 'B',  tone: 'text-chart-1',           tier: 4 };
  if (reuse >= 0.70) return { letter: 'C',  tone: 'text-chart-3',           tier: 3 };
  if (reuse >= 0.50) return { letter: 'D',  tone: 'text-chart-5',           tier: 2 };
  return                       { letter: 'F', tone: 'text-destructive',      tier: 1 };
}

export function ProjectGradesCard({ data }: { data: ContextHealth }) {
  const drillNav = useDrillNav();
  const projects = useMemo(() => aggregateProjects(data.sessions), [data.sessions]);
  const top = projects.slice(0, 6);
  const avgReuse = projects.length > 0
    ? projects.reduce((s, p) => s + p.reuse * p.billable, 0) /
      projects.reduce((s, p) => s + p.billable, 0)
    : 0;
  // Worst-graded eligible project — useful for the Takeaway. Filter under-A
  // and prefer the one with most billable so we don't surface a grade-F drip.
  const worstSignificant = useMemo(() => {
    const sig = projects.filter((p) => p.billable >= 10_000 && p.reuse < 0.85 && p.project !== '(no project)');
    return sig.sort((a, b) => b.billable - a.billable)[0] ?? null;
  }, [projects]);

  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="text-sm">Project cache grades</CardTitle>
            <CardDescription className="text-xs">
              Each project's cache-reuse share · graded A+ → F · click any tile to drill
            </CardDescription>
          </div>
          <span className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
            <span className={cn('num text-3xl font-semibold tracking-tight', letterGrade(avgReuse).tone)}>
              {letterGrade(avgReuse).letter}
            </span>
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
              avg
            </span>
          </span>
        </div>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col">
        {top.length === 0 ? (
          <p className="text-xs text-muted-foreground">No project activity in this range.</p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {top.map((p) => (
                <ProjectTile
                  key={p.project}
                  project={p}
                  onOpen={() => {
                    if (p.project === '(no project)') return;
                    drillNav(
                      `/project/${encodeURIComponent(p.project)}`,
                      `Project · ${p.project}`,
                    );
                  }}
                />
              ))}
            </div>
            {worstSignificant ? (
              <ActionPlan project={worstSignificant} />
            ) : avgReuse >= 0.95 ? (
              <Takeaway>
                Every project is grade A or higher — prefix discipline is consistent across the portfolio.
              </Takeaway>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function ProjectTile({ project: p, onOpen }: { project: ProjectAgg; onOpen: () => void }) {
  const g = letterGrade(p.reuse);
  const target = 0.95;
  const pointsToA = Math.max(0, target - p.reuse);
  const drillable = p.project !== '(no project)';
  return (
    <button
      type="button"
      data-anchor-id={drillable ? `project-grade-${p.project}` : undefined}
      onClick={drillable ? onOpen : undefined}
      disabled={!drillable}
      className={cn(
        // Fixed 4-row grid so all tiles in the row align — header,
        // project name, meta, lift slot. Lift row is always present
        // (visibility-hidden when grade ≥ A) so heights stay equal.
        'group grid grid-rows-[auto_auto_auto_auto] gap-1.5 rounded-md border bg-muted/20 p-3 text-left transition-colors',
        drillable && 'hover:bg-muted/40 focus:bg-muted/40 focus:outline-none focus:ring-1 focus:ring-foreground/20',
        !drillable && 'cursor-default opacity-90',
        g.tier >= 5 && 'border-chart-2/40',
        g.tier <= 2 && 'border-chart-5/40',
      )}
      title={drillable ? `Open ${p.project}` : p.project}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className={cn('num text-3xl font-bold leading-none tracking-tight', g.tone)}>
          {g.letter}
        </span>
        <span className="flex items-center gap-1">
          <span className="num text-[11px] font-semibold">{formatPercent(p.reuse)}</span>
          {drillable && (
            <ArrowRight className="h-3 w-3 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
          )}
        </span>
      </div>
      <div className="truncate font-mono text-[11px] text-foreground">
        {p.project}
      </div>
      {/* Meta line — each segment in its own whitespace-nowrap span so
          a wrap (when card width is tight) only happens at the ` · `
          separator, never mid-number. Earlier the row would split
          `5.32 B` between value and unit, which read as a layout bug. */}
      <div className="num flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-[10px] text-muted-foreground">
        <span className="whitespace-nowrap">{formatTokens(p.billable)}</span>
        <span className="whitespace-nowrap">· {formatCost(p.cost)}</span>
        <span className="whitespace-nowrap">· {p.sessions} sess</span>
      </div>
      {/* Lift slot — always renders so all tiles share the same height.
          Transparent + zero-width when grade ≥ A so the row aligns
          without showing an empty/awkward placeholder. */}
      <div className={cn(
        'text-[10px]',
        pointsToA > 0.005 && g.tier < 5 ? 'text-muted-foreground/80' : 'text-transparent',
      )}>
        {pointsToA > 0.005 && g.tier < 5
          ? <>lift {formatPercentRaw(pointsToA * 100)} → A</>
          : 'placeholder'}
      </div>
    </button>
  );
}

// ─── Action plan — concrete recipes for lifting the worst project ─────────

function ActionPlan({ project }: { project: ProjectAgg }) {
  const actions = useMemo(() => computeCacheActions(project), [project]);
  const grade = letterGrade(project.reuse);
  if (actions.length === 0) {
    // Worst project but no recipe applies — fall back to the older
    // takeaway so the user still gets a pointer.
    return (
      <Takeaway>
        <span className="font-mono">{project.project}</span> is dragging the average:{' '}
        grade {grade.letter} · {formatPercent(project.reuse)} reuse on{' '}
        {formatTokens(project.billable)} billable. Click the tile to inspect prefix structure.
      </Takeaway>
    );
  }
  return (
    <div className="mt-3 rounded-md border border-chart-1/30 bg-chart-1/[0.04] p-3">
      <div className="flex items-baseline gap-2">
        <ListChecks className="h-3.5 w-3.5 self-center text-chart-1" />
        <div className="flex-1">
          <div className="text-[12px] font-semibold">
            How to lift <span className="font-mono">{project.project}</span> to A+
          </div>
          <div className="num text-[10.5px] text-muted-foreground">
            current grade {grade.letter} · {formatPercent(project.reuse)} reuse · {formatTokens(project.billable)} billable · {project.sessions} session{project.sessions === 1 ? '' : 's'}
          </div>
        </div>
      </div>
      <ol className="mt-2.5 space-y-2.5">
        {actions.map((a, i) => (
          <li key={i} className="grid grid-cols-[20px_1fr_auto] items-start gap-2">
            <span className="num flex h-5 w-5 items-center justify-center rounded-full bg-chart-1/20 text-[10px] font-semibold text-chart-1">
              {i + 1}
            </span>
            <div className="space-y-0.5">
              <div className="text-[11.5px] font-semibold leading-snug">{a.label}</div>
              <div className="text-[10.5px] leading-snug text-muted-foreground">{a.diagnosis}</div>
              <div className="text-[10.5px] leading-snug text-foreground/85">→ {a.recipe}</div>
            </div>
            {a.liftPct > 0.005 ? (
              <span className="num shrink-0 self-start whitespace-nowrap rounded-full bg-chart-2/15 px-2 py-0.5 text-[10px] font-semibold text-chart-2">
                +{formatPercentRaw(a.liftPct * 100)}
              </span>
            ) : null}
          </li>
        ))}
      </ol>
    </div>
  );
}
