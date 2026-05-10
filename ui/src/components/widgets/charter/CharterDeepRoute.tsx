import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { LoadingState } from '@/components/widgets/charter/loading-states';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ChevronLeft, Copy } from 'lucide-react';
import { StatBox } from '@/components/widgets/StatBox';
import { TimelineLineChart } from '@/components/charts/TimelineLineChart';
import { ChartLegend, INTENSITY_LEGEND } from '@/components/charts/ChartLegend';
import { useCharterDeepCell } from '@/hooks/useApi';
import { formatCount, formatPercentRaw } from '@/lib/format';
import type { CharterPrimitive } from '@/lib/api';

/**
 * URL-shareable canvas for one matrix cell. Five regions:
 *   1. Hero — TimelineLineChart with pain density + install markers + stat strip
 *   2. Doctrine map — investments grouped by axiom / component / improvement
 *   3. Post-install firing — per-deployed-item rolled-up totals as horizontal bars
 *   4. Related cells — same row · same column links
 *   5. Action history — recent applies + uninstalls in this cell
 */
export function CharterDeepRoute({
  component,
  lens,
}: {
  component: string;
  lens: string; // axis value, e.g. 'sensor' or 'hook'
}) {
  const { data, isLoading } = useCharterDeepCell(component, lens);
  const coveragePct = Math.round(
    ((data?.summary.deployed_count ?? 0) / Math.max(data?.summary.mapped ?? 1, 1)) * 100,
  );

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-6">
      <BreadcrumbBar component={component} lens={lens} />

      {isLoading ? (
        <LoadingState label="Loading charter cell…" height="h-72" />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="text-base capitalize">
              {component} × {lens}
            </CardTitle>
            <CardDescription className="text-xs">
              Component {component} · {lens} controls — pain timeline + investment portfolio + related cells
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <TimelineLineChart
              height={140}
              series={(data?.pain_trend ?? []).map((p) => ({ date: p.date, value: p.count }))}
              markers={(data?.deployed ?? [])
                .filter((d) => d.installed_at)
                .map((d) => ({ date: (d.installed_at as string).slice(0, 10), label: d.title }))}
            />
            <div className="flex items-baseline justify-between">
              <ChartLegend
                items={[...INTENSITY_LEGEND, { kind: 'forecast-today', label: 'install marker' }]}
                className="text-[9px]"
              />
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <StatBox
                kicker="Pain · 30d peak"
                value={formatCount(data?.summary.peak_per_day ?? 0)}
                sub="fires/day"
              />
              <StatBox
                kicker="Deployed"
                value={`${formatCount(data?.summary.deployed_count ?? 0)}/${formatCount(data?.summary.mapped ?? 0)}`}
                tone="positive"
              />
              <StatBox
                kicker="Coverage"
                value={formatPercentRaw(coveragePct)}
                tone="primary"
                sub="of mapped primitives"
              />
            </div>
          </CardContent>
        </Card>
      )}

      <div className="grid items-stretch gap-3 md:grid-cols-2">
        <DoctrineGroupedListCard investments={data?.investments ?? []} />
        <CoverageTimelineCard deployed={data?.deployed ?? []} />
      </div>

      <div className="grid items-stretch gap-3 md:grid-cols-2">
        <RelatedCellsCard
          related={data?.related ?? { row: [], column: [] }}
          component={component}
          lens={lens}
        />
        <ActionHistoryCard rows={data?.action_history ?? []} />
      </div>
    </div>
  );
}

function BreadcrumbBar({ component, lens }: { component: string; lens: string }) {
  return (
    <div className="flex items-center justify-between">
      <Link
        to="/harness"
        className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft className="h-3 w-3" /> Harness · Charter · {component} × {lens}
      </Link>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            size="sm"
            variant="outline"
            onClick={() => navigator.clipboard.writeText(window.location.href)}
          >
            <Copy className="mr-1 h-3 w-3" /> copy URL
          </Button>
        </TooltipTrigger>
        <TooltipContent>Share this canvas — the URL is stable and shareable</TooltipContent>
      </Tooltip>
    </div>
  );
}

type GroupBy = 'axiom' | 'component' | 'improvement';

function DoctrineGroupedListCard({ investments }: { investments: CharterPrimitive[] }) {
  const [groupBy, setGroupBy] = useState<GroupBy>('axiom');
  const groups = groupInvestments(investments, groupBy);
  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between">
          <div>
            <CardTitle className="text-sm">Doctrine map</CardTitle>
            <CardDescription className="text-xs">Investments grouped by charter address</CardDescription>
          </div>
          <Tabs value={groupBy} onValueChange={(v) => setGroupBy(v as GroupBy)}>
            <TabsList className="h-7">
              <TabsTrigger value="axiom" className="h-5 px-2 text-[11px]">Axiom</TabsTrigger>
              <TabsTrigger value="component" className="h-5 px-2 text-[11px]">Component</TabsTrigger>
              <TabsTrigger value="improvement" className="h-5 px-2 text-[11px]">Improvement</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
      </CardHeader>
      <CardContent className="flex-1">
        {Object.keys(groups).length === 0 ? (
          <p className="text-[11px] italic text-muted-foreground">No gaps in this cell.</p>
        ) : (
          <div className="space-y-3">
            {Object.entries(groups).map(([key, items]) => (
              <div key={key}>
                <p className="text-[10px] uppercase tracking-wider text-muted-foreground">{key}</p>
                <div className="mt-1 flex flex-wrap gap-1">
                  {items.map((p) => (
                    <Badge key={p.id} variant="secondary" className="text-[10px]">
                      {p.id}
                    </Badge>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function groupInvestments(
  investments: CharterPrimitive[],
  groupBy: GroupBy,
): Record<string, CharterPrimitive[]> {
  const groups: Record<string, CharterPrimitive[]> = {};
  for (const p of investments) {
    let key: string;
    if (groupBy === 'axiom') key = `Axiom ${p.charter.axiom ?? '—'}`;
    else if (groupBy === 'component') key = `Component ${p.charter.component ?? '—'}`;
    else key = `Improvement #${p.charter.improvement ?? '—'}`;
    (groups[key] ??= []).push(p);
  }
  return groups;
}

function CoverageTimelineCard({
  deployed,
}: {
  deployed: { id: string; title: string; pain_post: number }[];
}) {
  // The deployed rows from the API only carry a rolled-up `pain_post` total —
  // not a per-day series. Render the totals as a horizontal bar comparison
  // instead of fabricating a 14-bar flat distribution per item.
  const max = Math.max(0, ...deployed.map((d) => d.pain_post)) || 1;
  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Post-install firing · 14d</CardTitle>
        <CardDescription className="text-xs">
          Total fires per deployed item since install · per-day series not yet exposed by the API
        </CardDescription>
      </CardHeader>
      <CardContent className="flex-1">
        {deployed.length === 0 ? (
          <p className="text-[11px] italic text-muted-foreground">Nothing deployed in this cell.</p>
        ) : (
          <ul className="space-y-2">
            {deployed.map((d) => {
              const pct = max > 0 ? (d.pain_post / max) * 100 : 0;
              const tone =
                d.pain_post === 0 ? 'bg-chart-2'
                : d.pain_post >= max * 0.66 ? 'bg-chart-5'
                : d.pain_post >= max * 0.33 ? 'bg-chart-1'
                : 'bg-chart-2';
              return (
                <li key={d.id} className="grid grid-cols-[180px_1fr_60px] items-center gap-2">
                  <span className="truncate text-[11px]">{d.title}</span>
                  <div className="relative h-2 overflow-hidden rounded-full bg-muted/40">
                    <div
                      className={`h-full rounded-full transition-all ${tone}`}
                      style={{ width: `${pct}%` }}
                      aria-hidden
                    />
                  </div>
                  <span className="num text-right text-[11px] tabular-nums text-muted-foreground">
                    {d.pain_post === 0 ? '—' : formatCount(d.pain_post)}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function RelatedCellsCard({
  related,
  component,
  lens,
}: {
  related: { row: { axis_val: string; tier: string }[]; column: { component: string; tier: string }[] };
  component: string;
  lens: string;
}) {
  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Related cells</CardTitle>
        <CardDescription className="text-xs">Same row · same column</CardDescription>
      </CardHeader>
      <CardContent className="flex-1 space-y-3 text-[11px]">
        {related.row.length === 0 && related.column.length === 0 ? (
          <p className="text-[11px] italic text-muted-foreground">No neighbouring cells with primitives yet.</p>
        ) : (
          <>
            <div>
              <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Same row · same component
              </p>
              <div className="mt-1 flex flex-wrap gap-1">
                {related.row.length === 0 ? (
                  <span className="text-[11px] italic text-muted-foreground">No siblings on this row.</span>
                ) : (
                  related.row.map((r) => (
                    <Link
                      key={r.axis_val}
                      to={`/harness/charter/${component}/${r.axis_val}` as never}
                      className="hover:bg-muted"
                    >
                      <Badge variant="outline" className="cursor-pointer text-[10px]">
                        {r.axis_val} · {r.tier}
                      </Badge>
                    </Link>
                  ))
                )}
              </div>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Same column · same lens
              </p>
              <div className="mt-1 flex flex-wrap gap-1">
                {related.column.length === 0 ? (
                  <span className="text-[11px] italic text-muted-foreground">No siblings in this column.</span>
                ) : (
                  related.column.map((c) => (
                    <Link
                      key={c.component}
                      to={`/harness/charter/${c.component}/${lens}` as never}
                      className="hover:bg-muted"
                    >
                      <Badge variant="outline" className="cursor-pointer text-[10px]">
                        {c.component} · {c.tier}
                      </Badge>
                    </Link>
                  ))
                )}
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function ActionHistoryCard({
  rows,
}: {
  rows: {
    id: number;
    kind: string;
    status: string;
    applied_at: string;
    uninstalled_at: string | null;
  }[];
}) {
  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Action history</CardTitle>
        <CardDescription className="text-xs">Recent applies + uninstalls in this cell</CardDescription>
      </CardHeader>
      <CardContent className="flex-1">
        {rows.length === 0 ? (
          <p className="text-[11px] italic text-muted-foreground">No actions taken yet.</p>
        ) : (
          <ul className="space-y-1 text-[11px]">
            {rows.slice(0, 8).map((a) => (
              <li key={a.id} className="flex items-baseline gap-2">
                <span className="num text-[10px] text-muted-foreground">
                  {a.applied_at?.slice(0, 10)}
                </span>
                <span>{a.kind}</span>
                {a.uninstalled_at && (
                  <Badge variant="outline" className="text-[9px]">
                    uninstalled
                  </Badge>
                )}
                {a.status === 'reverted' && !a.uninstalled_at && (
                  <Badge variant="outline" className="text-[9px]">
                    reverted
                  </Badge>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
