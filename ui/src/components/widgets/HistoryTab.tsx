import { useMemo, useState } from 'react';
import { ArrowUpRight, Search, X } from 'lucide-react';
import { useDrillNav } from '@/lib/use-drill-nav';
import { useSessionsQuery, useSessionFacets } from '@/hooks/useApi';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  formatTokens, formatCost, formatCount, formatCountUnit, formatRelativeTime, formatDuration, formatPercent, shortCwd,
} from '@/lib/format';
import type { Range, SessionRow, SessionSort } from '@/lib/api';
import { StatBox } from './StatBox';
import { Takeaway } from '@/components/widgets/charter/Takeaway';
import { LoadingStatBox } from '@/components/widgets/charter/loading-states';

const PAGE = 25;
const RANGES: { value: Range; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: '7d',    label: 'Last 7 days' },
  { value: '30d',   label: 'Last 30 days' },
  { value: 'all',   label: 'All time' },
];
const SORTS: { value: SessionSort; label: string }[] = [
  { value: 'recent',  label: 'Most recent' },
  { value: 'tokens',  label: 'Most tokens' },
  { value: 'cost',    label: 'Highest cost' },
  { value: 'tools',   label: 'Most tool calls' },
  { value: 'errors',  label: 'Most errors' },
  { value: 'longest', label: 'Longest duration' },
];

export function HistoryTab() {
  const drillNav = useDrillNav();
  const [range, setRange] = useState<Range>('30d');
  const [sort, setSort] = useState<SessionSort>('recent');
  const [project, setProject] = useState<string>('');
  const [model, setModel] = useState<string>('');
  const [q, setQ] = useState('');
  const [offset, setOffset] = useState(0);

  const facets = useSessionFacets(range);
  const result = useSessionsQuery({
    range, sort,
    project: project || undefined,
    model: model || undefined,
    q: q || undefined,
    limit: PAGE, offset,
  });

  const items = result.data?.items ?? [];
  const total = result.data?.total ?? 0;
  const hasFilters = project || model || q;

  // Name a notable session for the bottom Takeaway. Pick the worst-on-screen
  // by error count first; fall back to highest cost on this page so the line
  // always points to a specific row the user can drill into.
  const notable = useMemo<{ s: SessionRow; reason: string } | null>(() => {
    if (items.length === 0) return null;
    const byErr = [...items].sort((a, b) => b.error_count - a.error_count)[0];
    if (byErr.error_count > 0) {
      return { s: byErr, reason: `${formatCount(byErr.error_count)} error${byErr.error_count === 1 ? '' : 's'}` };
    }
    const byCost = [...items].sort((a, b) => b.cost_usd - a.cost_usd)[0];
    return { s: byCost, reason: `${formatCost(byCost.cost_usd)} spent` };
  }, [items]);

  function reset() {
    setProject(''); setModel(''); setQ(''); setOffset(0);
  }
  function patchFilter<T>(setter: (v: T) => void) {
    return (v: T) => { setter(v); setOffset(0); };
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="flex flex-wrap items-center gap-3 p-3">
          <Filter
            value={range} onChange={patchFilter(setRange)}
            options={RANGES.map((r) => ({ value: r.value, label: r.label }))}
            placeholder="Range" width={140}
          />
          <Filter
            value={sort} onChange={patchFilter(setSort)}
            options={SORTS.map((s) => ({ value: s.value, label: s.label }))}
            placeholder="Sort" width={170}
          />
          <Filter
            value={project} onChange={patchFilter(setProject)}
            options={[
              { value: '', label: 'All projects' },
              ...(facets.data?.projects ?? []).map((p) => ({
                value: p.project, label: `${p.project} · ${p.n}`,
              })),
            ]}
            placeholder="All projects" width={200}
          />
          <Filter
            value={model} onChange={patchFilter(setModel)}
            options={[
              { value: '', label: 'All models' },
              ...(facets.data?.models ?? []).map((m) => ({
                value: m.model, label: `${m.model.replace('claude-', '')} · ${m.n}`,
              })),
            ]}
            placeholder="All models" width={170}
          />
          <div className="relative flex-1 min-w-[200px]">
            <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={q}
              onChange={(e) => { setQ(e.target.value); setOffset(0); }}
              placeholder="Search project or path…"
              className="pl-8"
            />
          </div>
          {hasFilters && (
            <Button variant="ghost" size="sm" onClick={reset} className="gap-1.5">
              <X className="h-3.5 w-3.5" /> Clear
            </Button>
          )}
        </CardContent>
      </Card>

      <SummaryStrip summary={result.data?.summary} loading={result.isLoading && offset === 0} />

      <div className="flex items-baseline justify-between text-xs text-muted-foreground">
        <span>
          {result.isLoading
            ? 'Loading…'
            : `Showing ${items.length} of ${formatCount(total)} session${total === 1 ? '' : 's'}`}
        </span>
        <span className="num">page {Math.floor(offset / PAGE) + 1}</span>
      </div>

      {result.isLoading && offset === 0 ? (
        <ListSkeleton />
      ) : items.length === 0 ? (
        <EmptyState reset={reset} hasFilters={!!hasFilters} />
      ) : (
        <Card className="overflow-hidden">
          <ul className="divide-y">
            {items.map((s) => (
              <SessionRowItem
                key={s.session_id}
                s={s}
                anchorId={`history-session-${s.session_id}`}
                onClick={() =>
                  drillNav(
                    `/session/${s.session_id}`,
                    `Session · ${s.project ?? shortCwd(s.cwd) ?? s.session_id.slice(0, 6)}`,
                  )
                }
              />
            ))}
          </ul>
        </Card>
      )}

      <div className="flex items-center justify-center gap-3 pt-2">
        <Button
          variant="outline" size="sm"
          disabled={offset === 0 || result.isLoading}
          onClick={() => setOffset((o) => Math.max(0, o - PAGE))}
        >
          ← Prev
        </Button>
        <Button
          variant="outline" size="sm"
          disabled={offset + items.length >= total || result.isLoading}
          onClick={() => setOffset((o) => o + PAGE)}
        >
          Next →
        </Button>
      </div>

      {notable && (
        <Takeaway>
          Notable on this page:{' '}
          <button
            type="button"
            data-anchor-id={`history-notable-session-${notable.s.session_id}`}
            onClick={() =>
              drillNav(
                `/session/${notable.s.session_id}`,
                `Session · ${notable.s.project ?? shortCwd(notable.s.cwd) ?? notable.s.session_id.slice(0, 6)}`,
              )
            }
            className="font-semibold not-italic text-foreground underline-offset-2 hover:underline"
          >
            {notable.s.project ?? shortCwd(notable.s.cwd) ?? notable.s.session_id.slice(0, 8)}
          </button>{' '}
          — {notable.reason} · {formatTokens(notable.s.total_tokens)} ·{' '}
          {formatRelativeTime(notable.s.started_at)}.
        </Takeaway>
      )}
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────

function SummaryStrip({
  summary,
  loading,
}: {
  summary: {
    sessions: number; tokens: number; cost_usd: number;
    tool_calls: number; errors: number;
    avg_duration_ms: number; projects: number;
  } | undefined;
  loading?: boolean;
}) {
  if (loading) {
    return (
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
        {['Sessions', 'Projects', 'Total tokens', 'Total cost', 'Tool calls', 'Error rate', 'Avg duration']
          .map((k) => <LoadingStatBox key={k} kicker={k} />)}
      </div>
    );
  }
  if (!summary || summary.sessions === 0) return null;
  const errorRate = summary.tool_calls > 0 ? summary.errors / summary.tool_calls : 0;
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
      <StatBox kicker="Sessions"     value={formatCountUnit(summary.sessions, 'session')} />
      <StatBox kicker="Projects"     value={formatCountUnit(summary.projects, 'project')} />
      <StatBox kicker="Total tokens" value={formatTokens(summary.tokens)} />
      <StatBox kicker="Total cost"   value={formatCost(summary.cost_usd)} />
      <StatBox kicker="Tool calls"   value={formatCountUnit(summary.tool_calls, 'call')} />
      <StatBox
        kicker="Error rate"
        value={formatPercent(errorRate)}
        tone={errorRate >= 0.05 ? 'destructive' : 'default'}
      />
      <StatBox kicker="Avg duration" value={formatDuration(summary.avg_duration_ms)} />
    </div>
  );
}

function Filter<T extends string>({
  value, onChange, options, placeholder, width,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  placeholder: string;
  width: number;
}) {
  return (
    <Select value={value || '__all'} onValueChange={(v) => onChange((v === '__all' ? '' : v) as T)}>
      <SelectTrigger className="h-9" style={{ width }}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value || '__all'} value={o.value || '__all'}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function SessionRowItem({ s, onClick, anchorId }: { s: SessionRow; onClick: () => void; anchorId?: string }) {
  return (
    <li>
      <button
        type="button"
        data-anchor-id={anchorId}
        onClick={onClick}
        className="flex w-full items-center gap-4 px-5 py-3 text-left transition-colors hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none"
      >
        <div className="flex-1 min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-sm font-medium">
              {s.project ?? shortCwd(s.cwd)}
            </span>
            {s.model && (
              <Badge variant="outline" className="shrink-0 font-mono text-[10px]">
                {s.model.replace('claude-', '')}
              </Badge>
            )}
            {s.error_count > 0 && (
              <Badge variant="outline" className="shrink-0 border-destructive/50 text-[10px] text-destructive">
                {formatCount(s.error_count)} err
              </Badge>
            )}
          </div>
          <div className="num text-xs text-muted-foreground truncate">
            {formatRelativeTime(s.started_at)}
            {s.duration_ms != null && ` · ${formatDuration(s.duration_ms)}`}
            {' · '}{formatCount(s.assistant_turns)} turns · {formatCount(s.tool_count)} tools
          </div>
        </div>
        <div className="shrink-0 text-right num text-sm tabular-nums">
          <div>{formatTokens(s.total_tokens)}</div>
          <div className="text-xs text-muted-foreground">{formatCost(s.cost_usd)}</div>
        </div>
        <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      </button>
    </li>
  );
}

function ListSkeleton() {
  return (
    <Card>
      <ul className="divide-y">
        {Array.from({ length: 6 }).map((_, i) => (
          <li key={i} className="p-3">
            <Skeleton className="h-10 w-full" />
          </li>
        ))}
      </ul>
    </Card>
  );
}

function EmptyState({ reset, hasFilters }: { reset: () => void; hasFilters: boolean }) {
  return (
    <Card>
      <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
        <p className="text-sm text-muted-foreground">No sessions match.</p>
        {hasFilters && (
          <Button variant="outline" size="sm" onClick={reset}>Clear filters</Button>
        )}
      </CardContent>
    </Card>
  );
}
