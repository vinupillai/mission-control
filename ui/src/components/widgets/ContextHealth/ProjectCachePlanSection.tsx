import { useCallback, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ListChecks, Lightbulb } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  useCacheInsightsEstimate, useCacheInsightsLatest, useEngineer360Dependencies,
} from '@/hooks/useApi';
import { api } from '@/lib/api';
import { formatPercent, formatPercentRaw } from '@/lib/format';
import { cn } from '@/lib/utils';
import {
  computeCacheActions,
  letterGrade,
  type ProjectAgg,
  type CacheAction,
} from './cache-actions';
import {
  SynthesisPanel,
  type PipelineStage,
  type SynthesisReportLite,
} from '@/components/widgets/synthesis/SynthesisPanel';
import type {
  CacheInsightsPayload,
  CacheInsightsRecipe,
  ApiError,
} from '@/lib/api';

/**
 * Cache action plan rendered as a Card section on the project page.
 *
 * Replaces the prior `<ProjectCacheActionSheet>` slider — the user
 * pushed back that the plan belonged on the project's own page (where
 * deep work happens) rather than in a slider opened from the
 * grades-card tile. Tile clicks now navigate to /project/{slug} where
 * this section is the canonical home of the action plan.
 *
 * Layout:
 *   * Header — grade letter (big) + project name + meta line + Generate.
 *   * LLM panel — primary content when a synthesis is ready / running.
 *   * Rule-based recipes — always rendered. Becomes a 'second opinion'
 *     details panel when the LLM payload is ready.
 *   * Recipe-derivation reference (collapsible).
 */
export function ProjectCachePlanSection({ project }: { project: ProjectAgg }) {
  const qc = useQueryClient();
  const grade = useMemo(() => letterGrade(project.reuse), [project]);
  const ruleActions = useMemo(() => computeCacheActions(project), [project]);

  const insightsQuery = useCacheInsightsLatest(project.project);
  const llmReport = insightsQuery.data?.report ?? null;
  const llmFresh  = !!insightsQuery.data?.fresh;
  const llmReady  = llmReport?.status === 'ready' && !!llmReport.payload;
  // SDK gate — SynthesisPanel owns the rendering (SetupRequiredCard
  // with Install Now). Same dependency check Engineer 360 uses, since
  // the SDK is runtime-level. The hook + invalidation key are shared
  // so installing from cache insights also unblocks Engineer 360.
  const { data: deps, refetch: recheckDeps, isFetching: depsRechecking } = useEngineer360Dependencies();

  const estimateQuery = useCacheInsightsEstimate(
    project.project,
    { sessions: project.sessions },
  );
  const estimate = estimateQuery.data ?? null;

  const [genError, setGenError] = useState<string | null>(null);
  const onGenerate = useCallback(async (preset: 'premium' | 'balanced' | 'economy' = 'balanced') => {
    setGenError(null);
    try {
      await api.cacheInsightsGenerate({
        project:   project.project,
        preset,
        aggregates: {
          reuse:                project.reuse,
          fresh_share:          project.freshShare,
          create_share:         project.createShare,
          billable:             project.billable,
          cost:                 project.cost,
          sessions:             project.sessions,
          avg_session_billable: project.avgSessionBillable,
        },
      });
      await qc.invalidateQueries({ queryKey: ['cache-insights-latest', project.project] });
    } catch (e) {
      const detail = (e as Partial<ApiError> | undefined)?.detail;
      const code = detail && typeof detail === 'object' && 'code' in detail
        ? (detail as { code?: string }).code
        : undefined;
      if (code === 'sdk_missing' || code === 'runtime_unsupported') {
        setGenError('Provider SDK not installed. Open the Engineer 360° hub to install it — same SDK powers personalised cache insights.');
      } else {
        setGenError((e as Error).message || 'Generation failed');
      }
    }
  }, [project, qc]);

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2 text-sm">
              <ListChecks className="h-4 w-4 text-chart-1" />
              Cache action plan
            </CardTitle>
            <CardDescription className="text-xs">
              Personalised recipes for lifting this project's cache discipline · grounded in this
              project's session data
            </CardDescription>
          </div>
          {/* Inline grade pill on the section header — same letter the
              header at the top of the page already shows; useful as a
              callback when the user has scrolled away from the header. */}
          <span className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
            <span className={cn('num text-2xl sm:text-3xl font-bold leading-none tracking-tight', grade.tone)}>
              {grade.letter}
            </span>
            <span className="num text-[11px] font-semibold tabular-nums text-foreground">
              {formatPercent(project.reuse)}
            </span>
          </span>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {/* Reusable SynthesisPanel — owns the SDK gate, the state
            machine (idle / loading / generating / failed / ready), the
            Generate buttons + cost estimate, and the pipeline-strip
            UX. Cache Insights passes a single-stage pipeline. The
            renderReady callback below produces the cache-specific
            recipe layout from the typed payload. */}
        <SynthesisPanel
          title="Personalised cache insights"
          idleBlurb={
            <>
              Mission Control will read this project's recent sessions, prompts, and CLAUDE.md and
              synthesise recipes grounded in what you're actually doing here — not the generic
              rule levers below.
            </>
          }
          generateLabel="Generate"
          generatingBlurb={
            <>
              Reading this project's recent sessions + prompts + CLAUDE.md and synthesising recipes
              grounded in what you're actually doing here. Typical run: 30–90 seconds. Sidebar
              dot on /context will turn off when it's done.
            </>
          }
          report={llmReport ? toLite(llmReport) : null}
          fresh={llmFresh}
          loading={insightsQuery.isLoading}
          estimate={estimate ? { presets: estimate.presets, sampled: estimate.sampled, session_count: estimate.session_count } : null}
          deps={deps ?? null}
          depsRechecking={depsRechecking}
          onRecheckDeps={() => recheckDeps()}
          pipelineStages={CACHE_INSIGHTS_PIPELINE}
          onGenerate={onGenerate}
          genError={genError}
          renderReady={(report) => {
            const p = report.payload as CacheInsightsPayload;
            return (
              <>
                <p className="mt-1 text-[12px] italic leading-snug text-foreground/85">
                  {p.executive_summary}
                </p>
                {p.recipes.length > 0 ? (
                  <ol className="mt-3 space-y-3">
                    {p.recipes.map((r, i) => (
                      <LLMRecipeCard key={i} recipe={r} index={i} />
                    ))}
                  </ol>
                ) : null}
                {p.ranking_rationale ? (
                  <p className="mt-3 border-t border-chart-2/30 pt-2 text-[10.5px] leading-snug text-muted-foreground">
                    <span className="font-semibold">Ranking:</span> {p.ranking_rationale}
                  </p>
                ) : null}
              </>
            );
          }}
        />

        {/* Rule-based recipes — collapse into a 'second opinion'
            details panel when the LLM payload is ready; otherwise
            this IS the plan. */}
        {llmReady ? (
          <details className="rounded-md border bg-muted/20 px-3 py-2">
            <summary className="cursor-pointer text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Rule-based recipes ({ruleActions.length})
            </summary>
            <div className="mt-3">
              {ruleActions.length === 0 ? (
                <NoActions reuse={project.reuse} />
              ) : (
                <ActionList actions={ruleActions} />
              )}
            </div>
          </details>
        ) : ruleActions.length === 0 ? (
          <NoActions reuse={project.reuse} />
        ) : (
          <ActionList actions={ruleActions} />
        )}

        <RecipeReference />
      </CardContent>
    </Card>
  );
}

// Cache Insights is a single-stage pipeline — one synthesis call.
// Engineer 360 (when refactored to consume SynthesisPanel) will pass
// its 7-stage pipeline (aggregating / assembling / synopsizing / story
// / patterns / forward / ready). The pipeline-strip UX is identical;
// each consumer defines their own stages.
const CACHE_INSIGHTS_PIPELINE: PipelineStage[] = [
  { id: 'synthesizing', label: 'Synthesising recipes' },
];

function toLite(r: import('@/lib/api').CacheInsightsReport): SynthesisReportLite {
  return {
    status:         r.status,
    payload:        r.payload,
    preset:         r.preset,
    generated_at:   r.generated_at,
    cost_usd:       r.cost_usd,
    corpus_summary: r.corpus_summary,
    error:          r.error,
    stage:          'synthesizing',
  };
}


function LLMRecipeCard({ recipe: r, index }: { recipe: CacheInsightsRecipe; index: number }) {
  return (
    <li className="rounded-md border border-chart-2/30 bg-card p-3.5">
      <div className="flex items-baseline gap-2">
        <span className="num flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-chart-2/20 text-[11px] font-semibold text-chart-2">
          {index + 1}
        </span>
        <span className="flex-1 text-[13px] font-semibold leading-snug">{r.label}</span>
        {r.lift_pct > 0.5 ? (
          <span className="num shrink-0 whitespace-nowrap rounded-full bg-chart-2/15 px-2 py-0.5 text-[10px] font-semibold text-chart-2">
            +{formatPercentRaw(r.lift_pct)} → A+
          </span>
        ) : null}
      </div>
      <p className="mt-2 pl-8 text-[11.5px] leading-snug text-muted-foreground">
        {r.diagnosis}
      </p>
      <div className="mt-2 pl-8">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">why</span>
        <p className="mt-0.5 text-[11.5px] leading-snug text-foreground/85">{r.why}</p>
      </div>
      {r.evidence.length > 0 ? (
        <div className="mt-2.5 pl-8">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-chart-2">from your data</span>
          <ul className="mt-1 space-y-1 text-[11px] leading-snug">
            {r.evidence.map((line, j) => (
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
      <div className="mt-2.5 pl-8">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-chart-1">try this</span>
        <ul className="mt-1 space-y-1.5 text-[11.5px] leading-snug">
          {r.actions.map((step, j) => (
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
  );
}

function ActionList({ actions }: { actions: CacheAction[] }) {
  return (
    <ol className="space-y-4">
      {actions.map((a, i) => (
        <li key={i} className="rounded-md border border-chart-1/30 bg-chart-1/[0.04] p-3.5">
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
          <p className="mt-2 pl-8 text-[11.5px] leading-snug text-muted-foreground">
            {a.diagnosis}
          </p>
          <div className="mt-2 pl-8">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">why</span>
            <p className="mt-0.5 text-[11.5px] leading-snug text-foreground/85">{a.why}</p>
          </div>
          {a.evidence.length > 0 ? (
            <div className="mt-2.5 pl-8">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-chart-2">from your data</span>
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
          <div className="mt-2.5 pl-8">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-chart-1">try this</span>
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
        project's aggregates. Inspect the prefix structure session-by-session in the table below.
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
