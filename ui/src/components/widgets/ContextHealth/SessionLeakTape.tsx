import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Target } from 'lucide-react';
import { useDrillNav } from '@/lib/use-drill-nav';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ChartLegend, type LegendItem } from '@/components/charts/ChartLegend';
import { cn } from '@/lib/utils';
import {
  formatCost, formatTokens, formatPercent, formatPercentRaw, formatCountUnit,
} from '@/lib/format';
import { Takeaway } from '../charter/Takeaway';
import { letterGrade } from './cache-actions';
import type { ContextHealth } from '@/lib/api';

type Session = ContextHealth['sessions'][number];

type SortKey = 'leak_usd' | 'cache_create_share' | 'fresh_share' | 'total_tokens';
const SORT_LABELS: Record<SortKey, string> = {
  leak_usd: 'leak $',
  cache_create_share: 'cache thrash',
  fresh_share: 'fresh share',
  total_tokens: 'session size',
};

const LEGEND: LegendItem[] = [
  { kind: 'mid',    label: 'cache reuse' },
  { kind: 'high',   label: 'cache create' },
  { kind: 'errors', label: 'fresh input' },
  { kind: 'low',    label: 'output' },
];

const TOOLTIP_KEYS = ['cache_read', 'cache_create', 'fresh_input', 'output'] as const;

/**
 * Replaces the old bubble plot. One row per session, full-width composition
 * bar showing where the session's tokens came from (cache reuse vs cache
 * thrash vs fresh input vs output). Sorted by `leak_usd` by default — worst
 * offenders on top regardless of whether anyone crosses the danger
 * thresholds. Click a row to drill.
 */
// How many sessions to render inside an expanded project group. Beyond
// this, a "View all in /project/{slug}" link sends the user to the
// project page where ALL sessions are listed in the SessionsCard.
// Stops the tape from blowing up on power users with 100+ sessions.
const SESSIONS_PER_GROUP = 12;

// How many project groups auto-expand. Just the first one (the worst
// by total leak, since groups are sorted desc by leak) — the rest
// collapse to one-line summaries the user can click to expand.
// Earlier we expanded 3, but the page got busy fast on portfolios
// with many active projects. One open at a time keeps the focus on
// where the leak is largest.
const AUTO_EXPAND_GROUPS = 1;

type ProjectGroup = {
  project: string;
  rows:    EnrichedRow[];
  total_leak: number;
  total_billable: number;
  total_cost: number;
  reuse: number;
};

export function SessionLeakTape({ data }: { data: ContextHealth }) {
  const drillNav = useDrillNav();
  const sessions = data.sessions;
  const target = data.summary.target_create;
  const [sortKey, setSortKey] = useState<SortKey>('leak_usd');
  const [asc, setAsc] = useState(false);

  // Group by project so the tape stays navigable at 100+ sessions.
  // Each group is collapsible; top groups by leak auto-expand.
  const groups = useMemo<ProjectGroup[]>(() => {
    const map = new Map<string, ProjectGroup>();
    for (const s of sessions) {
      const project = s.project ?? '(no project)';
      const r = enrich(s);
      const g = map.get(project) ?? {
        project, rows: [], total_leak: 0, total_billable: 0, total_cost: 0, reuse: 0,
      };
      g.rows.push(r);
      g.total_leak     += s.leak_usd;
      g.total_billable += s.billable_tokens;
      g.total_cost     += s.cost_usd;
      map.set(project, g);
    }
    const out = [...map.values()];
    // Sort rows inside each group by the active sort key
    for (const g of out) {
      g.rows.sort((a, b) => {
        const av = a[sortKey]; const bv = b[sortKey];
        return asc ? av - bv : bv - av;
      });
      let totalRead = 0;
      for (const r of g.rows) totalRead += r.cache_read_tokens;
      g.reuse = g.total_billable > 0 ? totalRead / g.total_billable : 0;
    }
    // Sort groups by total_leak desc — most-actionable first.
    out.sort((a, b) => b.total_leak - a.total_leak);
    return out;
  }, [sessions, sortKey, asc]);

  // Default-expanded groups (top-N by leak). These auto-expand without
  // any user interaction; the rest stay collapsed.
  const autoExpanded = useMemo(() => {
    const set = new Set<string>();
    for (const g of groups.slice(0, AUTO_EXPAND_GROUPS)) set.add(g.project);
    return set;
  }, [groups]);
  // Manually-toggled groups — flips the default. If a group is
  // auto-expanded and the user toggles it, it ends up collapsed.
  // If a group is auto-collapsed and the user toggles, it ends up
  // expanded. Tracking the toggle (not the absolute state) keeps the
  // auto-expand rule live as `groups` changes (e.g. when sessions
  // refresh).
  const [toggled, setToggled] = useState<Set<string>>(() => new Set());
  const isExpanded = (project: string) => {
    const isAuto = autoExpanded.has(project);
    return toggled.has(project) ? !isAuto : isAuto;
  };
  const toggleGroup = (project: string) => {
    setToggled((prev) => {
      const next = new Set(prev);
      if (next.has(project)) next.delete(project);
      else next.add(project);
      return next;
    });
  };

  const tokensMax = useMemo(
    () => Math.max(1, ...sessions.map((s) => s.total_tokens)),
    [sessions],
  );

  const onSort = (k: SortKey) => {
    if (k === sortKey) setAsc((v) => !v);
    else { setSortKey(k); setAsc(false); }
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div>
            <CardTitle className="text-sm">Session leak tape</CardTitle>
            <CardDescription className="text-xs">
              one row per session · stacked bar shows token sources · click to drill
            </CardDescription>
          </div>
          <span className="num text-xl sm:text-2xl font-semibold tracking-tight">
            {formatCountUnit(sessions.length, 'session')}
          </span>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {sessions.length === 0 ? (
          <p className="text-xs text-muted-foreground">No sessions in this range.</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <ChartLegend items={LEGEND} />
              <div className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-muted-foreground">
                <span>sort:</span>
                {(Object.keys(SORT_LABELS) as SortKey[]).map((k) => (
                  <SortPill
                    key={k}
                    label={SORT_LABELS[k]}
                    active={k === sortKey}
                    asc={asc}
                    onClick={() => onSort(k)}
                  />
                ))}
              </div>
            </div>

            {/* Grouped by project — each project is a collapsible group
                with a header showing summary stats. Top groups by leak
                auto-expand; the rest collapse to one-line summaries.
                Scales to 100s of sessions across many projects without
                blowing up the card's vertical footprint. */}
            <ul className="space-y-2">
              {groups.map((g) => (
                <ProjectGroupBlock
                  key={g.project}
                  group={g}
                  expanded={isExpanded(g.project)}
                  onToggle={() => toggleGroup(g.project)}
                  tokensMax={tokensMax}
                  target={target}
                  onSessionClick={(r) => drillNav(
                    `/session/${r.session_id}`,
                    `Session · ${r.project ?? r.session_id.slice(0, 6)}`,
                  )}
                  onProjectClick={() => drillNav(
                    `/project/${encodeURIComponent(g.project)}`,
                    `Project · ${g.project}`,
                  )}
                />
              ))}
            </ul>

            <DangerZoneTakeaway sessions={sessions} target={target} />
          </>
        )}
      </CardContent>
    </Card>
  );
}

function SortPill({ label, active, asc, onClick }: { label: string; active: boolean; asc: boolean; onClick: () => void }) {
  const Icon = asc ? ArrowUp : ArrowDown;
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors',
        active
          ? 'bg-accent text-foreground'
          : 'text-muted-foreground hover:bg-accent/40 hover:text-foreground',
      )}
    >
      <span className="normal-case tracking-normal">{label}</span>
      {active && <Icon className="h-3 w-3" aria-hidden />}
    </button>
  );
}

type EnrichedRow = Session & {
  output_tokens: number;
  cache_read_share: number;
  cache_create_share: number;
  fresh_input_share: number;
  output_share: number;
};

/** One project group row in the SessionLeakTape. Header is always
 *  visible (grade · project · session count · total leak); body
 *  expands to show the top sessions in this project, capped at
 *  SESSIONS_PER_GROUP with a "View all in /project/{slug}" link to
 *  the project page when more sessions exist. */
function ProjectGroupBlock({
  group, expanded, onToggle, tokensMax, target, onSessionClick, onProjectClick,
}: {
  group: ProjectGroup;
  expanded: boolean;
  onToggle: () => void;
  tokensMax: number;
  target: number;
  onSessionClick: (r: EnrichedRow) => void;
  onProjectClick: () => void;
}) {
  const grade = letterGrade(group.reuse);
  const visible = expanded ? group.rows.slice(0, SESSIONS_PER_GROUP) : [];
  const hidden  = Math.max(0, group.rows.length - SESSIONS_PER_GROUP);
  const isPlaceholder = group.project === '(no project)';
  return (
    <li className="overflow-hidden rounded-md border bg-card">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className={cn(
          'flex w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-accent/30',
          grade.tier <= 3 && 'border-l-[3px] border-chart-5/60',
        )}
      >
        <span className={cn('num text-xl font-bold leading-none tracking-tight w-8 shrink-0', grade.tone)}>
          {grade.letter}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <span className={cn('truncate text-[12.5px] font-medium', isPlaceholder && 'italic text-muted-foreground')}>
              {isPlaceholder ? group.project : <span className="font-mono">{group.project}</span>}
            </span>
            <span className="num text-[10.5px] text-muted-foreground">
              {formatPercent(group.reuse)} reuse
            </span>
          </div>
          <div className="num mt-0.5 flex flex-wrap items-baseline gap-x-1.5 text-[10px] text-muted-foreground">
            <span className="whitespace-nowrap">{formatCountUnit(group.rows.length, 'session')}</span>
            <span className="whitespace-nowrap">· {formatTokens(group.total_billable)} billable</span>
            <span className="whitespace-nowrap">· {formatCost(group.total_cost)}</span>
            {group.total_leak > 0 ? (
              <span className="whitespace-nowrap text-chart-5">· {formatCost(group.total_leak)} leak</span>
            ) : null}
          </div>
        </div>
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
          {expanded ? 'collapse' : 'expand'}
        </span>
      </button>
      {expanded ? (
        <div className="border-t bg-muted/10 p-2">
          <ul className="space-y-1">
            {visible.map((r) => (
              <SessionRow
                key={r.session_id}
                row={r}
                tokensMax={tokensMax}
                target={target}
                onClick={() => onSessionClick(r)}
              />
            ))}
          </ul>
          {hidden > 0 && !isPlaceholder ? (
            <button
              type="button"
              onClick={onProjectClick}
              className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-muted-foreground transition hover:text-foreground"
            >
              View all {group.rows.length} sessions in {group.project} →
            </button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function enrich(s: Session): EnrichedRow {
  const total = Math.max(s.total_tokens, 1);
  const output_tokens = Math.max(0, s.total_tokens - s.input_tokens - s.cache_read_tokens - s.cache_create_tokens);
  return {
    ...s,
    output_tokens,
    cache_read_share:   s.cache_read_tokens   / total,
    cache_create_share: s.cache_create_tokens / total,
    fresh_input_share:  s.input_tokens        / total,
    output_share:       output_tokens         / total,
  };
}

function SessionRow({
  row, tokensMax, target, onClick,
}: {
  row: EnrichedRow;
  tokensMax: number;
  target: number;
  onClick: () => void;
}) {
  // Two leak signals get a row tone: fresh-share over target (uncached input
  // dominates the prompt) and cache-create > 5% (cache thrash — keeps re-
  // creating the cache instead of reusing it). The icon column shows which.
  const overFresh = row.fresh_share > target;
  const thrashing = row.cache_create_share > 0.05 && row.total_tokens > 100_000;
  const flagged = overFresh || thrashing;

  // Width tape — visual cue for relative session size on top of the absolute
  // tokens label. Short rows = small sessions, full = the largest in scope.
  // Log-scaled so an order-of-magnitude difference is one tick of width, not
  // a row that's 1px wide while the largest takes 100%.
  const widthPct = Math.max(
    6,
    100 * (Math.log10(Math.max(row.total_tokens, 1)) / Math.log10(Math.max(tokensMax, 10))),
  );

  return (
    <li>
      <button
        type="button"
        data-anchor-id={`rank-session-${row.session_id}`}
        onClick={onClick}
        className={cn(
          'group grid w-full items-center gap-3 rounded-md border bg-muted/10 px-3 py-2 text-left transition-colors hover:bg-muted/25',
          flagged && 'border-destructive/40',
        )}
        style={{ gridTemplateColumns: '180px 1fr 200px' }}
      >
        {/* Identity column */}
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            {flagged && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="shrink-0 text-destructive"><Target className="h-3 w-3" /></span>
                </TooltipTrigger>
                <TooltipContent side="top" className="max-w-xs space-y-0.5 text-[11px]">
                  {overFresh && <div><span className="font-medium">Fresh share over target</span> ({formatPercent(row.fresh_share)} vs {formatPercentRaw(target * 100)}) — large stable prompt fraction is being re-billed each turn instead of cache-read.</div>}
                  {thrashing && <div><span className="font-medium">Cache thrash</span> ({formatPercent(row.cache_create_share)}) — the prompt prefix changed mid-session, busting the cache. Stabilise system + tools to recover.</div>}
                </TooltipContent>
              </Tooltip>
            )}
            <span className="truncate text-xs font-medium">
              {row.project ?? row.session_id.slice(0, 8)}
            </span>
          </div>
          <div className="num text-[10px] text-muted-foreground">
            {row.session_id.slice(0, 8)} · {row.model ?? '—'}
          </div>
        </div>

        {/* Composition bar — full row width, stacked into 4 token sources. */}
        <div className="space-y-1">
          <CompositionBar row={row} />
          <div className="num flex items-center gap-2 text-[10px] text-muted-foreground/80">
            <span style={{ width: `${widthPct}%` }} className="h-px bg-muted-foreground/30" />
            <span className="shrink-0">{formatTokens(row.total_tokens)}</span>
          </div>
        </div>

        {/* Cost / leak column */}
        <div className="num text-right text-[11px]">
          <div>{formatCost(row.cost_usd)}</div>
          <div className={cn('text-[10px]', row.leak_usd > 0 ? 'text-destructive' : 'text-muted-foreground')}>
            leak {formatCost(row.leak_usd)}
          </div>
        </div>
      </button>
    </li>
  );
}

function CompositionBar({ row }: { row: EnrichedRow }) {
  // Order matters — cache_read leads (the leverage we want to see fat), then
  // cache_create (concern), fresh_input (leak), output (neutral). A renderer
  // skips zero slices so a pristine session reads as one solid green band.
  const segments = [
    { key: 'cache_read'  as const, share: row.cache_read_share,   tone: 'bg-chart-2'      },
    { key: 'cache_create' as const, share: row.cache_create_share, tone: 'bg-chart-1'      },
    { key: 'fresh_input' as const, share: row.fresh_input_share,  tone: 'bg-destructive'  },
    { key: 'output'      as const, share: row.output_share,       tone: 'bg-chart-2/55'   },
  ];
  const visible = segments.filter((s) => s.share > 0.001);

  return (
    <div className="flex h-3 w-full overflow-hidden rounded-sm bg-muted/30">
      {visible.map((s) => (
        <Tooltip key={s.key}>
          <TooltipTrigger asChild>
            <span
              className={cn('h-full', s.tone)}
              style={{ width: `${s.share * 100}%` }}
              aria-label={`${TOOLTIP_LABEL[s.key]} ${formatPercent(s.share)}`}
            />
          </TooltipTrigger>
          <TooltipContent side="top" className="text-[11px]">
            <div className="font-medium">{TOOLTIP_LABEL[s.key]}</div>
            <div className="num text-muted-foreground">
              {formatPercent(s.share)} · {formatTokens(tokensFor(row, s.key))}
            </div>
          </TooltipContent>
        </Tooltip>
      ))}
    </div>
  );
}

const TOOLTIP_LABEL: Record<typeof TOOLTIP_KEYS[number], string> = {
  cache_read:   'Cache reuse',
  cache_create: 'Cache create',
  fresh_input:  'Fresh input',
  output:       'Output',
};

function tokensFor(row: EnrichedRow, key: typeof TOOLTIP_KEYS[number]): number {
  switch (key) {
    case 'cache_read':   return row.cache_read_tokens;
    case 'cache_create': return row.cache_create_tokens;
    case 'fresh_input':  return row.input_tokens;
    case 'output':       return row.output_tokens;
  }
}

function DangerZoneTakeaway({
  sessions, target,
}: {
  sessions: ContextHealth['sessions'];
  target: number;
}) {
  // Definition unchanged from the bubble-plot version — top 40% of the log-
  // token range with fresh share above target. Surfacing the count + worst
  // example is the actionable piece beyond the bar shapes themselves.
  const inDanger = useMemo(() => {
    if (sessions.length === 0) return [] as ContextHealth['sessions'];
    const tokens = sessions.map((s) => Math.max(s.total_tokens, 1));
    const xLogMin = Math.log10(Math.min(...tokens));
    const xLogMax = Math.log10(Math.max(...tokens)) || (xLogMin + 1);
    const cutoff = xLogMin + (xLogMax - xLogMin) * 0.6;
    return sessions
      .filter((s) => s.fresh_share > target && Math.log10(Math.max(s.total_tokens, 1)) >= cutoff)
      .sort((a, b) => b.leak_usd - a.leak_usd);
  }, [sessions, target]);

  if (inDanger.length === 0) {
    return (
      <Takeaway>
        No sessions in the danger zone — large sessions are staying within the {formatPercentRaw(target * 100)} fresh-share target.
      </Takeaway>
    );
  }
  const worst = inDanger[0];
  const totalLeak = inDanger.reduce((s, x) => s + x.leak_usd, 0);
  return (
    <Takeaway>
      {inDanger.length} session{inDanger.length === 1 ? '' : 's'} in the danger zone (large + fresh-heavy) leaked{' '}
      <span className="num">{formatCost(totalLeak)}</span>. Worst:{' '}
      <span className="font-mono">{worst.project ?? worst.session_id.slice(0, 8)}</span> at{' '}
      <span className="num">{formatPercent(worst.fresh_share)}</span> fresh — click the row to drill.
    </Takeaway>
  );
}
