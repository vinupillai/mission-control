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
    <ol className="space-y-4">
      {actions.map((a, i) => (
        <li key={i} className="rounded-md border border-chart-1/30 bg-chart-1/[0.04] p-3.5">
          {/* Header row — number, label, lift pill */}
          <div className="flex items-baseline gap-2">
            <span className="num flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-chart-1/20 text-[11px] font-semibold text-chart-1">
              {i + 1}
            </span>
            <span className="flex-1 text-[13px] font-semibold leading-snug">{a.label}</span>
            {a.liftPct > 0.005 ? (
              <span className="num shrink-0 whitespace-nowrap rounded-full bg-chart-2/15 px-2 py-0.5 text-[10px] font-semibold text-chart-2">
                +{formatPercentRaw(a.liftPct * 100)} → A+
              </span>
            ) : null}
          </div>

          {/* Diagnosis — what the data shows, in user terms */}
          <p className="mt-2 pl-8 text-[11.5px] leading-snug text-muted-foreground">
            {a.diagnosis}
          </p>

          {/* Why — one-sentence mechanism so the user understands the
              causal chain before reading the actions */}
          <div className="mt-2 pl-8">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              why
            </span>
            <p className="mt-0.5 text-[11.5px] leading-snug text-foreground/85">
              {a.why}
            </p>
          </div>

          {/* From your data — per-project evidence pulled from this
              project's actual sessions. Specific session ids, cost waste
              figures, "your 3 shortest sessions: X / Y / Z" — concrete
              grounding that would NOT show on a different project even
              if it triggered the same recipe. */}
          {a.evidence.length > 0 ? (
            <div className="mt-2.5 pl-8">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-chart-2">
                from your data
              </span>
              <ul className="mt-1 space-y-1 text-[11px] leading-snug">
                {a.evidence.map((line, j) => (
                  <li key={j} className="flex gap-2">
                    <span aria-hidden className="shrink-0 select-none text-chart-2">●</span>
                    <span className="flex-1 text-muted-foreground [&_code]:rounded [&_code]:bg-muted/60 [&_code]:px-1 [&_code]:font-mono [&_code]:text-[10.5px]">
                      {renderInlineCode(line)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {/* Concrete actions — what the user does at the CLI */}
          <div className="mt-2.5 pl-8">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-chart-1">
              try this
            </span>
            <ul className="mt-1 space-y-1.5 text-[11.5px] leading-snug">
              {a.actions.map((step, j) => (
                <li key={j} className="flex gap-2">
                  <span aria-hidden className="shrink-0 select-none text-chart-1">›</span>
                  <span className="flex-1 text-foreground/90 [&_code]:rounded [&_code]:bg-muted/60 [&_code]:px-1 [&_code]:font-mono [&_code]:text-[11px]">
                    {renderInlineCode(step)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Renders backtick-delimited substrings as inline <code>. Lets the
 *  recipe authors mark commands without escaping JSX. */
function renderInlineCode(text: string): React.ReactNode {
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((p, i) =>
    p.startsWith('`') && p.endsWith('`') ? (
      <code key={i}>{p.slice(1, -1)}</code>
    ) : (
      <span key={i}>{p}</span>
    ),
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
      <div className="mt-2 space-y-2 text-[10.5px] leading-snug text-muted-foreground">
        <p>Each project's session data feeds four diagnostic levers; only the ones that fire on this project's pattern are shown above.</p>
        <ul className="list-disc space-y-1 pl-4">
          <li><span className="font-semibold text-foreground/85">Fresh input dominates</span> — Claude isn't catching the cache on first turns. Triggers the "keep cache alive" recipe (use `--continue`, stabilise CLAUDE.md, read big files first).</li>
          <li><span className="font-semibold text-foreground/85">Writing &gt; reading</span> — sessions end before cache writes amortize. Triggers the "stop /clear-ing reflexively" recipe (run longer sessions, avoid mid-task /compact).</li>
          <li><span className="font-semibold text-foreground/85">Per-session variance</span> — some sessions hit cache fully, others not at all. Triggers the "find what's changing" recipe (diff CLAUDE.md across runs, check pre-prompt hooks).</li>
          <li><span className="font-semibold text-foreground/85">Sessions too short</span> — average billable per session below the break-even point. Triggers the "use one-shot mode" recipe (`claude -p` for one-offs, batch into long sessions, build skills).</li>
        </ul>
        <p>The +N% pill is the projected lift toward A+ if the recipe is applied. Recipes are ranked by projected impact.</p>
      </div>
    </details>
  );
}
