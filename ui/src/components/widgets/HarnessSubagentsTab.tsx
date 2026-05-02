import { useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ScrollArea } from '@/components/ui/scroll-area';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { StatBox } from '@/components/widgets/StatBox';
import { useHarnessSubagents } from '@/hooks/useApi';
import {
  formatCount, formatCountUnit, formatDuration, formatRelativeTime, formatPercent, shortCwd,
} from '@/lib/format';
import { cn } from '@/lib/utils';
import { usePreference } from '@/lib/preferences';
import type { SubagentParent, SubagentChild, Range } from '@/lib/api';

const RANGES: { value: Range; label: string }[] = [
  { value: '7d',  label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: 'all', label: 'All' },
];

export function HarnessSubagentsTab() {
  const [{ value: range }, setRange] = usePreference('range.harness');
  const { data, isLoading } = useHarnessSubagents(range);

  const parents = data?.parents ?? [];
  const supported = data?.summary.supported;
  const totalChildren = data?.summary.children ?? 0;
  const totalErrors = data?.summary.errors ?? 0;
  const errRate = totalChildren > 0 ? totalErrors / totalChildren : 0;

  const allDurations = useMemo(
    () => parents.flatMap((p) => p.children.map((c) => c.duration_ms)).filter((d): d is number => d != null),
    [parents],
  );
  const avgMs = allDurations.length > 0
    ? allDurations.reduce((s, d) => s + d, 0) / allDurations.length
    : null;
  const maxMs = allDurations.length > 0 ? Math.max(...allDurations) : null;

  // When the JSONL parentUuid column hasn't landed AND we have no parents to
  // measure, surfacing zeroed StatBoxes as if they were observations would be
  // a lie. Show a single SchemaNotice instead.
  const schemaUnsupported = supported === 'lineage_uuid_unsupported' && parents.length === 0;

  return (
    <div className="space-y-6">
      <Header range={range} onRange={(v) => setRange({ value: v })} />

      {schemaUnsupported ? (
        <SchemaNoticeFull />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <StatBox kicker="Parent sessions" value={formatCount(parents.length)} tone="primary"
                     sub={`spawning subagents`} />
            <StatBox kicker="Subagent calls" value={formatCount(totalChildren)} />
            <StatBox kicker="Avg duration"   value={avgMs != null ? formatDuration(avgMs) : '—'}
                     sub={maxMs != null ? `max ${formatDuration(maxMs)}` : undefined} />
            <StatBox kicker="Error rate" value={formatPercent(errRate)}
                     tone={errRate > 0.05 ? 'destructive' : 'positive'}
                     sub={`${formatCount(totalErrors)} of ${formatCount(totalChildren)}`} />
          </div>

          {supported === 'lineage_uuid_unsupported' && totalChildren > 0 && (
            <SchemaNotice />
          )}

          {isLoading ? (
            <Skeleton className="h-[400px] w-full rounded-lg" />
          ) : parents.length === 0 ? (
            <EmptySubagents />
          ) : (
            <LineageCard parents={parents} maxMs={maxMs ?? 1} />
          )}
        </>
      )}
    </div>
  );
}

// Standalone "schema not yet supported" panel — shown when the entire surface
// has no measurements to display. Replaces the StatBox row that would
// otherwise misleadingly show four zeros as if they were data.
function SchemaNoticeFull() {
  return (
    <Card className="border-dashed">
      <CardHeader className="pb-2">
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="text-[9px]">schema</Badge>
          <CardTitle className="text-sm">Subagent lineage not yet captured</CardTitle>
        </div>
        <CardDescription className="text-xs">
          The JSONL <span className="font-mono">parentUuid</span> column hasn't landed in
          {' '}<span className="font-mono">tool_calls</span>, so we have no observations to summarise here.
          The other harness panels are unaffected.
        </CardDescription>
      </CardHeader>
      <CardContent className="text-xs text-muted-foreground">
        Once <span className="font-mono">parentUuid</span> ingestion ships, parent sessions and their spawned
        subagents will appear here as a lineage tree, with duration bars and per-call metrics.
      </CardContent>
    </Card>
  );
}

function Header({
  range, onRange,
}: {
  range: Range; onRange: (r: Range) => void;
}) {
  return (
    <div className="flex items-center justify-between">
      <div>
        <div className="flex items-center">
          <h2 className="text-base font-semibold">Subagent lineage</h2>
          <Badge variant="outline" className="ml-2 text-[10px]">Component 7</Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          Parent sessions on the left · spawned subagents fan to the right
        </p>
      </div>
      <Tabs value={range} onValueChange={(v) => onRange(v as Range)}>
        <TabsList className="h-8">
          {RANGES.map((r) => (
            <TabsTrigger key={r.value} value={r.value} className="h-6 px-3 text-xs">{r.label}</TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    </div>
  );
}

function SchemaNotice() {
  return (
    <Card className="border-dashed">
      <CardContent className="flex items-start gap-3 py-3 text-xs">
        <Badge variant="outline" className="text-[9px]">schema</Badge>
        <p className="text-muted-foreground">
          Lineage <span className="font-mono">parentUuid</span> isn't ingested yet — subagent calls are shown
          as Task-tool fan-out from each parent session. Child session linkage will appear here once the
          JSONL <span className="font-mono">parentUuid</span> column lands in <span className="font-mono">tool_calls</span>.
        </p>
      </CardContent>
    </Card>
  );
}

// ─── Lineage tree ───────────────────────────────────────────────────────────

function LineageCard({ parents, maxMs }: { parents: SubagentParent[]; maxMs: number }) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div>
            <CardTitle className="text-sm">Lineage tree</CardTitle>
            <CardDescription className="text-xs">
              Bar length = duration · click any child to open that parent's session
            </CardDescription>
          </div>
          <ChartLegend
            items={[
              { kind: 'mid',    label: 'ok' },
              { kind: 'errors', label: 'error' },
              { kind: 'target', label: 'duration' },
            ]}
          />
        </div>
      </CardHeader>
      <CardContent className="p-0">
        <ScrollArea className="max-h-[640px]">
          <div className="divide-y">
            {parents.map((p) => <ParentRow key={p.parent_session_id} parent={p} maxMs={maxMs} />)}
          </div>
        </ScrollArea>
      </CardContent>
    </Card>
  );
}

function ParentRow({ parent, maxMs }: { parent: SubagentParent; maxMs: number }) {
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState(true);

  return (
    <div className="px-4 py-3">
      <button
        type="button"
        onClick={() => setExpanded((x) => !x)}
        className="flex w-full items-center gap-3 text-left transition-colors hover:text-foreground focus-visible:outline-none"
        aria-expanded={expanded}
      >
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-chart-1/15 text-[10px] font-semibold text-chart-1">
          {parent.children.length}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate font-mono text-xs">
              {shortCwd(parent.parent_cwd) || parent.parent_session_id.slice(0, 8)}
            </span>
            {parent.parent_model && (
              <Badge variant="outline" className="font-mono text-[9px]">
                {parent.parent_model.replace('claude-', '')}
              </Badge>
            )}
            {parent.parent_project && (
              <span className="num text-[10px] text-muted-foreground">{parent.parent_project}</span>
            )}
          </div>
          <span className="text-[10px] text-muted-foreground">
            {formatCountUnit(parent.children.length, 'subagent call')}
          </span>
        </div>
        <span
          role="link"
          tabIndex={0}
          onClick={(e) => {
            e.stopPropagation();
            navigate({ to: `/session/${parent.parent_session_id}` as never });
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault(); e.stopPropagation();
              navigate({ to: `/session/${parent.parent_session_id}` as never });
            }
          }}
          className="cursor-pointer text-[10px] font-medium text-chart-1 hover:underline"
        >
          open parent
        </span>
      </button>

      {expanded && (
        <div className="ml-3.5 mt-3 space-y-1.5 border-l border-border/60 pl-4">
          {parent.children.map((c) => (
            <ChildRow key={c.tool_use_id} child={c} maxMs={maxMs}
                      onOpen={() => navigate({ to: `/session/${parent.parent_session_id}` as never })} />
          ))}
        </div>
      )}
    </div>
  );
}

function ChildRow({
  child, maxMs, onOpen,
}: {
  child: SubagentChild; maxMs: number; onOpen: () => void;
}) {
  const widthPct = child.duration_ms != null ? Math.min(100, (child.duration_ms / maxMs) * 100) : 0;
  const isError = child.status === 'error';
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onOpen}
          className="group flex w-full items-center gap-3 rounded px-2 py-1 text-left transition-colors hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none"
        >
          {/* Tee elbow connector */}
          <span className="-ml-4 mr-1 h-px w-3 shrink-0 bg-border" aria-hidden />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <Badge variant="outline" className={cn('text-[9px]', isError && 'border-destructive/60 text-destructive')}>
                {child.agent_type}
              </Badge>
              <span className="truncate font-mono text-[11px]">
                {child.tool_use_id.slice(-12)}
              </span>
              <span className="ml-auto num text-[10px] text-muted-foreground">
                {formatRelativeTime(child.started_at)}
              </span>
            </div>
            <div className="mt-1 flex items-center gap-2">
              <div className="h-1 flex-1 overflow-hidden rounded-full bg-muted/40">
                <div
                  className={cn('h-full', isError ? 'bg-destructive/80' : 'bg-chart-2/70')}
                  style={{ width: `${widthPct}%` }}
                />
              </div>
              <span className="num w-16 text-right text-[10px] text-muted-foreground">
                {formatDuration(child.duration_ms)}
              </span>
            </div>
          </div>
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-sm space-y-0.5 text-[11px]">
        <div className="font-medium">Subagent · {child.agent_type}</div>
        <div className="num text-muted-foreground">
          duration {formatDuration(child.duration_ms)} · started {formatRelativeTime(child.started_at)}
        </div>
        {isError && child.error && (
          <div className="text-destructive">{child.error}</div>
        )}
        {!isError && (
          <div className="text-muted-foreground">click to open the parent session</div>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

function EmptySubagents() {
  return (
    <Card>
      <CardContent className="flex flex-col items-center justify-center gap-2 py-16 text-center">
        <p className="text-sm font-medium">No subagent activity in this range</p>
        <p className="max-w-md text-xs text-muted-foreground">
          Subagent dispatch shows up here whenever a parent session calls the
          <span className="font-mono"> Task </span>
          tool. The lineage tree fans out by spawn order.
        </p>
      </CardContent>
    </Card>
  );
}
