import { useDrillNav } from '@/lib/use-drill-nav';
import { useByProject, useByTool } from '@/hooks/useApi';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';
import { RankList, type RankItem } from './RankList';
import { Takeaway } from './charter/Takeaway';
import { LoadingRow } from './charter/loading-states';
import { formatTokens, formatCost, formatCount, formatCountUnit, formatPercent } from '@/lib/format';

/** Two-tab card: today's tokens by project, today's tool calls by name. */
export function WhereTokensWent({ className }: { className?: string }) {
  const drillNav = useDrillNav();
  const projects = useByProject('today', 8);
  const tools = useByTool('today', 8);

  const projectItems: RankItem[] = (projects.data?.items ?? []).map((p) => ({
    label: p.project,
    value: `${formatTokens(p.tokens)} · ${formatCost(p.cost)}`,
    share: p.share,
    badge: formatCountUnit(p.sessions, 'sess', 'sess'),
    onClick: () => drillNav(`/project/${p.project}`, `Project · ${p.project}`),
  }));

  // Tool rows now drill to /tool-detail/{tool} — closes the previous gap
  // where they had no click affordance even though the row visual implied one.
  const toolItems: RankItem[] = (tools.data?.items ?? []).map((t) => ({
    label: t.tool_name,
    value: formatCountUnit(t.calls, 'call'),
    share: t.share,
    badge: t.errors > 0 ? formatCountUnit(t.errors, 'err', 'err') : undefined,
    badgeTone: t.errors > 0 ? 'destructive' : 'muted',
    onClick: () => drillNav(
      `/tool-detail/${encodeURIComponent(t.tool_name)}`,
      `Tool · ${t.tool_name}`,
    ),
  }));

  const totalProjects = projects.data?.items.length ?? 0;
  const totalToolCalls = (tools.data?.items ?? []).reduce((s, t) => s + t.calls, 0);

  // Specific takeaway lines — name the dominant entity rather than describing
  // shape generically. Only render when there's a real story to tell.
  const projectTakeaway = derivProjectTakeaway(projects.data?.items ?? []);
  const toolTakeaway = derivToolTakeaway(tools.data?.items ?? []);

  return (
    <Card className={cn('flex h-full flex-col', className)}>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="text-sm">Where today's work went</CardTitle>
            <CardDescription className="text-xs">
              {formatCountUnit(totalProjects, 'project')} · {formatCountUnit(totalToolCalls, 'tool call')} · click any row to open
            </CardDescription>
          </div>
          <span className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
            <span className="num text-2xl font-semibold tracking-tight">
              {formatCount(totalToolCalls)}
            </span>
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
              calls
            </span>
          </span>
        </div>
      </CardHeader>
      <CardContent className="flex-1">
        <Tabs defaultValue="projects" className="flex h-full flex-col">
          <TabsList className="mb-4 h-8 self-start">
            <TabsTrigger value="projects" className="h-6 px-3 text-xs">By project</TabsTrigger>
            <TabsTrigger value="tools" className="h-6 px-3 text-xs">By tool</TabsTrigger>
          </TabsList>
          <TabsContent value="projects" className="flex-1">
            {projects.isLoading ? (
              <Loading />
            ) : (
              <>
                <RankList items={projectItems} empty="No project activity today." />
                {projectTakeaway && <Takeaway>{projectTakeaway}</Takeaway>}
              </>
            )}
          </TabsContent>
          <TabsContent value="tools" className="flex-1">
            {tools.isLoading ? (
              <Loading />
            ) : (
              <>
                <RankList items={toolItems} empty="No tool activity today." />
                {toolTakeaway && <Takeaway>{toolTakeaway}</Takeaway>}
              </>
            )}
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}

function Loading() {
  return (
    <div className="space-y-2">
      <LoadingRow />
      <LoadingRow />
      <LoadingRow />
      <LoadingRow />
    </div>
  );
}

function derivProjectTakeaway(items: { project: string; share: number; tokens: number }[]): React.ReactNode {
  if (items.length < 2) return null;
  const top = items[0];
  if (top.share >= 0.6) {
    return (
      <>
        <span className="font-semibold">{top.project}</span> dominates today at{' '}
        <span className="num">{formatPercent(top.share)}</span> of all tokens — click to open the project view.
      </>
    );
  }
  if (items.length >= 3) {
    const topThreeShare = items.slice(0, 3).reduce((s, p) => s + p.share, 0);
    return (
      <>
        Top 3 projects carry <span className="num">{formatPercent(topThreeShare)}</span> of today's tokens — work is spread evenly.
      </>
    );
  }
  return null;
}

function derivToolTakeaway(items: { tool_name: string; calls: number; share: number; errors: number }[]): React.ReactNode {
  if (items.length === 0) return null;
  const top = items[0];
  // Error-shaped story takes precedence — it's the actionable bit.
  const errorBearing = items.filter((t) => t.errors > 0);
  if (errorBearing.length === 1 && errorBearing[0].errors >= 2) {
    return (
      <>
        Every error today comes from <span className="font-semibold">{errorBearing[0].tool_name}</span> ({formatCountUnit(errorBearing[0].errors, 'error')}) — click to drill in.
      </>
    );
  }
  if (top.share >= 0.4) {
    return (
      <>
        <span className="font-semibold">{top.tool_name}</span> drives{' '}
        <span className="num">{formatPercent(top.share)}</span> of all tool calls today.
      </>
    );
  }
  return null;
}
