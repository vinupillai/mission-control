import { useMemo } from 'react';
import { ArrowUpRight, ListChecks, Lightbulb } from 'lucide-react';
import {
  Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle,
} from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { useDrillNav } from '@/lib/use-drill-nav';
import { formatCost, formatTokens, formatPercent, formatPercentRaw } from '@/lib/format';
import { cn } from '@/lib/utils';
import {
  computeCacheActions,
  letterGrade,
  type ProjectAgg,
  type CacheAction,
} from './cache-actions';

/**
 * Per-project cache-grade action sheet. Slides in from the right when
 * a project tile is clicked. Shows the full personalised action plan
 * for THAT project — every project gets its own recommendations.
 *
 * "Open project →" CTA at the bottom lands on /project/{slug} for the
 * full project drill, where the user can see sessions and tools.
 */
export function ProjectCacheActionSheet({
  project, onOpenChange,
}: {
  project: ProjectAgg | null;
  onOpenChange: (open: boolean) => void;
}) {
  const open = project !== null;
  const drillNav = useDrillNav();
  const grade = useMemo(() => project ? letterGrade(project.reuse) : null, [project]);
  const actions = useMemo(() => project ? computeCacheActions(project) : [], [project]);
  const drillable = !!project && project.project !== '(no project)';

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="flex w-full max-w-xl flex-col gap-0 overflow-hidden"
        style={{ maxWidth: 576 }}
      >
        <SheetHeader className="shrink-0 space-y-2 pb-4">
          <SheetTitle className="flex items-center gap-2 text-base">
            <ListChecks className="h-4 w-4 text-chart-1" />
            Cache action plan
          </SheetTitle>
          {project && grade ? (
            <SheetDescription className="space-y-1">
              <div className="flex items-baseline gap-2">
                <span className={cn('num text-3xl font-bold leading-none tracking-tight', grade.tone)}>
                  {grade.letter}
                </span>
                <span className="num text-[13px] font-semibold tabular-nums text-foreground">
                  {formatPercent(project.reuse)} reuse
                </span>
                <span className="font-mono text-[13px] text-foreground">
                  {project.project}
                </span>
              </div>
              <div className="num text-[11px] text-muted-foreground">
                {formatTokens(project.billable)} billable · {formatCost(project.cost)} ·{' '}
                {project.sessions} session{project.sessions === 1 ? '' : 's'} ·{' '}
                {formatTokens(project.read)} cached read · {formatTokens(project.fresh)} fresh
              </div>
            </SheetDescription>
          ) : null}
        </SheetHeader>

        {project ? (
          <div className="flex flex-1 flex-col gap-4 overflow-y-auto pr-1">
            {actions.length === 0 ? (
              <NoActions reuse={project.reuse} />
            ) : (
              <ActionList actions={actions} />
            )}

            <RecipeReference />

            {drillable ? (
              <div className="mt-auto pt-3">
                <Button
                  size="sm"
                  className="w-full justify-between gap-2 text-xs"
                  onClick={() => {
                    onOpenChange(false);
                    drillNav(
                      `/project/${encodeURIComponent(project.project)}`,
                      `Project · ${project.project}`,
                    );
                  }}
                >
                  Open {project.project}
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function ActionList({ actions }: { actions: CacheAction[] }) {
  return (
    <ol className="space-y-3">
      {actions.map((a, i) => (
        <li key={i} className="rounded-md border border-chart-1/30 bg-chart-1/[0.04] p-3">
          <div className="flex items-baseline gap-2">
            <span className="num flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-chart-1/20 text-[11px] font-semibold text-chart-1">
              {i + 1}
            </span>
            <div className="flex-1 space-y-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[13px] font-semibold leading-snug">{a.label}</span>
                {a.liftPct > 0.005 ? (
                  <span className="num shrink-0 whitespace-nowrap rounded-full bg-chart-2/15 px-2 py-0.5 text-[10px] font-semibold text-chart-2">
                    +{formatPercentRaw(a.liftPct * 100)} → A+
                  </span>
                ) : null}
              </div>
              <div className="text-[11.5px] leading-snug text-muted-foreground">{a.diagnosis}</div>
              <div className="text-[11.5px] leading-snug text-foreground/85">→ {a.recipe}</div>
            </div>
          </div>
        </li>
      ))}
    </ol>
  );
}

function NoActions({ reuse }: { reuse: number }) {
  if (reuse >= 0.99) {
    return (
      <div className="rounded-md border border-chart-2/40 bg-chart-2/[0.06] p-4">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-chart-2">
          <Lightbulb className="h-4 w-4" />
          A+ already — keep it that way
        </div>
        <p className="mt-2 text-[11.5px] leading-snug text-muted-foreground">
          This project's cache discipline is consistent — every session is hitting the cache nearly
          all the way through. The leverage is preserved by keeping the system block stable across
          sessions and not letting per-turn state leak into the cached prefix.
        </p>
      </div>
    );
  }
  return (
    <div className="rounded-md border border-muted-foreground/30 bg-muted/30 p-4">
      <div className="text-[12px] font-semibold">No specific recipe matches</div>
      <p className="mt-1.5 text-[11px] leading-snug text-muted-foreground">
        The grade is below A+ but none of the standard cache-discipline levers fire on this
        project's aggregates. Open the project to inspect prefix structure session-by-session.
      </p>
    </div>
  );
}

function RecipeReference() {
  return (
    <details className="rounded-md border bg-muted/20 px-3 py-2">
      <summary className="cursor-pointer text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        How recipes are derived
      </summary>
      <div className="mt-2 space-y-1.5 text-[10.5px] leading-snug text-muted-foreground">
        <p>Each project's aggregates feed four levers, ordered by projected impact:</p>
        <ul className="list-disc space-y-0.5 pl-4">
          <li><span className="font-semibold text-foreground/85">fresh-input share &gt; 10%</span> → cache the system block</li>
          <li><span className="font-semibold text-foreground/85">cache_create share &gt; 8% AND reads &lt; 5× creates</span> → consolidate breakpoints</li>
          <li><span className="font-semibold text-foreground/85">per-session reuse bimodal</span> → stabilise the prefix across sessions</li>
          <li><span className="font-semibold text-foreground/85">avg session &lt; 50k billable</span> → skip caching on one-shots</li>
        </ul>
        <p>The +N% pill on each step is the projected lift toward A+ if the recipe is applied.</p>
      </div>
    </details>
  );
}
