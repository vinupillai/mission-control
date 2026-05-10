import { useMemo, useState } from 'react';
import { ArrowRight, ListTree, Sparkles } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useDrillNav } from '@/lib/use-drill-nav';
import { formatCost, formatTokens, formatPercent, formatPercentRaw } from '@/lib/format';
import { Takeaway } from '../charter/Takeaway';
import {
  aggregateProjects,
  letterGrade,
  type ProjectAgg,
} from './cache-actions';
import { AllProjectsSheet } from './AllProjectsSheet';
import type { ContextHealth } from '@/lib/api';

/** Above this count, the at-a-glance tile grid stops scaling — switch
 *  to the AllProjectsSheet list view instead. Tuned so the 3×3 grid
 *  stays comfortable for the common "few projects" case but the long
 *  tail (10+ projects) gets a list paradigm that scales to any N. */
const TILE_GRID_LIMIT = 12;

/**
 * Project cache grades card. Each tile shows a project's cache-reuse
 * grade (A+ → F). Clicking any tile opens the personalised
 * `<ProjectCacheActionSheet>` with that project's full action plan.
 *
 * The bottom of the card surfaces a "start here" pointer to the
 * worst-performing significant project, which also opens the sheet.
 */
export function ProjectGradesCard({ data }: { data: ContextHealth }) {
  const projects = useMemo(() => aggregateProjects(data.sessions), [data.sessions]);
  const avgReuse = projects.length > 0
    ? projects.reduce((s, p) => s + p.reuse * p.billable, 0) /
      projects.reduce((s, p) => s + p.billable, 0)
    : 0;
  // Worst-graded eligible project across the WHOLE portfolio — used
  // for the "Start here" pointer and always inserted into the visible
  // tile set even when it ranks below the billable cutoff (otherwise
  // a small but problematic project disappears as soon as larger
  // healthy projects accumulate).
  const worstSignificant = useMemo(() => {
    const sig = projects.filter((p) => p.billable >= 10_000 && p.reuse < 0.85 && p.project !== '(no project)');
    return sig.sort((a, b) => b.billable - a.billable)[0] ?? null;
  }, [projects]);
  // Top 9 by billable (3×3 grid). If the worst-significant project sits
  // below rank 9, append it as a 10th tile so problematic projects
  // never get hidden by a long tail of healthy ones.
  const top = useMemo(() => {
    const head = projects.slice(0, 9);
    if (worstSignificant && !head.some((p) => p.project === worstSignificant.project)) {
      return [...head, worstSignificant];
    }
    return head;
  }, [projects, worstSignificant]);
  const drillNav = useDrillNav();
  const [allOpen, setAllOpen] = useState(false);
  const showAllAffordance = projects.length > TILE_GRID_LIMIT;
  // Tile / pointer / row clicks now navigate to /project/{slug} where
  // the cache action plan lives — replaced the prior slider sheet
  // because the project page is the canonical home for deep work.
  const openProject = (p: ProjectAgg) => {
    if (p.project === '(no project)') return;
    drillNav(
      `/project/${encodeURIComponent(p.project)}#cache-plan`,
      `Project · ${p.project}`,
    );
  };

  return (
    <Card className="lg:row-span-4 lg:[grid-template-rows:subgrid]">
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="text-sm">Project cache grades</CardTitle>
            <CardDescription className="text-xs">
              Each project's cache-reuse share · graded A+ → F · click any tile for a personalised action plan
            </CardDescription>
          </div>
          <span className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
            <span className={cn('num text-2xl sm:text-3xl font-semibold tracking-tight', letterGrade(avgReuse).tone)}>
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
                  onOpen={() => openProject(p)}
                />
              ))}
            </div>
            {/* When only a handful of projects show, prompt the user to
                broaden the range — easy to mistake "single tile" for
                "card is broken" when the user remembers a wider portfolio. */}
            {projects.length <= 2 ? (
              <p className="mt-3 text-[11px] text-muted-foreground">
                Only {projects.length} project{projects.length === 1 ? '' : 's'} active in this window.
                Widen the range above to see your full portfolio.
              </p>
            ) : null}
            {/* "Show all (N)" — only renders when the portfolio has
                more projects than the tile grid can comfortably hold.
                Opens a list-view sheet that scales to any N. */}
            {showAllAffordance ? (
              <Button
                variant="ghost"
                size="sm"
                className="mt-3 h-7 self-start text-[11px] text-muted-foreground hover:text-foreground"
                onClick={() => setAllOpen(true)}
              >
                <ListTree className="mr-1.5 h-3 w-3" />
                Show all {projects.length} projects
              </Button>
            ) : null}
            {worstSignificant ? (
              <StartHerePointer
                project={worstSignificant}
                onOpen={() => openProject(worstSignificant)}
              />
            ) : avgReuse >= 0.95 ? (
              <Takeaway>
                Every project is grade A or higher — prefix discipline is consistent across the portfolio.
              </Takeaway>
            ) : null}
          </>
        )}
      </CardContent>

      <AllProjectsSheet
        projects={allOpen ? projects : null}
        onOpenChange={(o) => { if (!o) setAllOpen(false); }}
        onSelectProject={(p) => {
          setAllOpen(false);
          openProject(p);
        }}
      />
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
        // (text-transparent when grade ≥ A) so heights stay equal.
        'group grid grid-rows-[auto_auto_auto_auto] gap-1.5 rounded-md border bg-muted/20 p-3 text-left transition-colors',
        drillable && 'hover:bg-muted/40 focus:bg-muted/40 focus:outline-none focus:ring-1 focus:ring-foreground/20',
        !drillable && 'cursor-default opacity-90',
        g.tier >= 5 && 'border-chart-2/40',
        g.tier <= 2 && 'border-chart-5/40',
      )}
      title={drillable ? `Open action plan for ${p.project}` : p.project}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className={cn('num text-2xl sm:text-3xl font-bold leading-none tracking-tight', g.tone)}>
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
      {/* Meta line — each segment in its own whitespace-nowrap span so a
          wrap (when card width is tight) only happens at the ` · `
          separator, never mid-number. */}
      <div className="num flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-[10px] text-muted-foreground">
        <span className="whitespace-nowrap">{formatTokens(p.billable)}</span>
        <span className="whitespace-nowrap">· {formatCost(p.cost)}</span>
        <span className="whitespace-nowrap">· {p.sessions} sess</span>
      </div>
      {/* Lift slot — always renders so all tiles share the same height.
          Transparent placeholder when grade ≥ A so the row aligns. */}
      <div className={cn(
        'text-[10px]',
        pointsToA > 0.005 && g.tier < 5 ? 'text-muted-foreground/80' : 'text-transparent',
      )}>
        {pointsToA > 0.005 && g.tier < 5
          ? <>lift {formatPercentRaw(pointsToA * 100)} → A · plan ↗</>
          : 'placeholder'}
      </div>
    </button>
  );
}

/** "Start here" pointer at the bottom of the card. Highlights the worst
 *  significant project so the user has an obvious entry point; clicking
 *  opens the same per-project sheet that any tile click opens. */
function StartHerePointer({
  project, onOpen,
}: {
  project: ProjectAgg;
  onOpen: () => void;
}) {
  const grade = letterGrade(project.reuse);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="mt-3 flex w-full items-center gap-2 rounded-md border border-chart-1/30 bg-chart-1/[0.04] p-2.5 text-left transition hover:border-chart-1/50 hover:bg-chart-1/[0.07] focus:outline-none focus:ring-1 focus:ring-chart-1/40"
    >
      <Sparkles className="h-3.5 w-3.5 shrink-0 text-chart-1" />
      <div className="flex-1 text-[11.5px]">
        <span className="font-semibold">Start here:</span>{' '}
        <span className="font-mono">{project.project}</span> is dragging the average — grade {grade.letter} ·{' '}
        {formatPercent(project.reuse)} reuse on {formatTokens(project.billable)} billable.
      </div>
      <ArrowRight className="h-3.5 w-3.5 shrink-0 text-chart-1" />
    </button>
  );
}
