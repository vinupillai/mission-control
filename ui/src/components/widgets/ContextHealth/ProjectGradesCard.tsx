import { useMemo } from 'react';
import { ArrowRight } from 'lucide-react';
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
};

function aggregateProjects(sessions: ContextHealth['sessions']): ProjectAgg[] {
  const map = new Map<string, ProjectAgg>();
  for (const s of sessions) {
    const key = s.project ?? '(no project)';
    const cur = map.get(key) ?? {
      project: key, read: 0, create: 0, fresh: 0, billable: 0, cost: 0,
      sessions: 0, reuse: 0, freshShare: 0,
    };
    cur.read     += s.cache_read_tokens;
    cur.create   += s.cache_create_tokens;
    cur.fresh    += s.input_tokens;
    cur.billable += s.billable_tokens;
    cur.cost     += s.cost_usd;
    cur.sessions += 1;
    map.set(key, cur);
  }
  const out = [...map.values()];
  for (const p of out) {
    p.reuse      = p.billable > 0 ? p.read  / p.billable : 0;
    p.freshShare = p.billable > 0 ? p.fresh / p.billable : 0;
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
              <Takeaway>
                <span className="font-mono">{worstSignificant.project}</span> is dragging the average:{' '}
                grade {letterGrade(worstSignificant.reuse).letter} ·{' '}
                {formatPercent(worstSignificant.reuse)} reuse on {formatTokens(worstSignificant.billable)}{' '}
                billable. Click the tile to inspect prefix structure.
              </Takeaway>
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
        'group flex flex-col gap-1.5 rounded-md border bg-muted/20 p-3 text-left transition-colors',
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
      <div className="num text-[10px] text-muted-foreground">
        {formatTokens(p.billable)} · {formatCost(p.cost)} · {p.sessions} sess
      </div>
      {pointsToA > 0.005 && g.tier < 5 && (
        <div className="text-[10px] text-muted-foreground/80">
          lift {formatPercentRaw(pointsToA * 100)} → A
        </div>
      )}
    </button>
  );
}
