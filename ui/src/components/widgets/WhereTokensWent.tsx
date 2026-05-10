import { ArrowUpRight } from 'lucide-react';
import { useDrillNav } from '@/lib/use-drill-nav';
import { useByProject, useByTool } from '@/hooks/useApi';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { RankList, type RankItem } from './RankList';
import { Takeaway } from './charter/Takeaway';
import { LoadingRow } from './charter/loading-states';
import { formatTokens, formatCost, formatCount, formatCountUnit, formatPercent } from '@/lib/format';

/** Today's tokens by project. The card answers "what consumed today's
 *  tokens?" — the canonical home for daily project share.
 *
 *  Tools used to live here as a second tab, but tools have a canonical
 *  home at /harness/tools (full catalogue, p50/p95, retry semantics).
 *  We keep a single inline "Top tool" launchpad strip at the bottom so
 *  the user can pivot in one click without re-rendering the same data
 *  the harness page already owns. */
export function WhereTokensWent({ className }: { className?: string }) {
  const drillNav = useDrillNav();
  const projects = useByProject('today', 8);
  const tools = useByTool('today', 1);

  const projectItems: RankItem[] = (projects.data?.items ?? []).map((p) => ({
    label: p.project,
    value: `${formatTokens(p.tokens)} · ${formatCost(p.cost)}`,
    share: p.share,
    badge: formatCountUnit(p.sessions, 'sess', 'sess'),
    onClick: () => drillNav(`/project/${p.project}`, `Project · ${p.project}`),
    anchorId: `rank-project-${p.project}`,
  }));

  const totalProjects = projects.data?.items.length ?? 0;
  const totalToolCalls = (tools.data?.items ?? []).reduce((s, t) => s + t.calls, 0);
  const topTool = tools.data?.items?.[0];

  const projectTakeaway = derivProjectTakeaway(projects.data?.items ?? []);

  return (
    <Card className={cn('flex h-full flex-col', className)}>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="text-sm">Where today's tokens went</CardTitle>
            <CardDescription className="text-xs">
              {formatCountUnit(totalProjects, 'project')} · click any row to open
            </CardDescription>
          </div>
          <span className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
            <span className="num text-xl sm:text-2xl font-semibold tracking-tight">
              {formatCount(totalToolCalls)}
            </span>
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
              calls
            </span>
          </span>
        </div>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-3">
        {projects.isLoading ? (
          <Loading />
        ) : (
          <>
            <RankList items={projectItems} empty="No project activity today." />
            {projectTakeaway && <Takeaway>{projectTakeaway}</Takeaway>}
          </>
        )}
        {topTool && (
          <button
            type="button"
            data-anchor-id={`tokens-top-tool-${topTool.tool_name}`}
            onClick={() => drillNav(
              `/tool-detail/${encodeURIComponent(topTool.tool_name)}`,
              `Tool · ${topTool.tool_name}`,
            )}
            className="group mt-auto flex items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/40 px-3 py-2 text-left text-xs transition-colors hover:border-foreground/30 hover:bg-accent/40"
          >
            <span className="min-w-0">
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Top tool
              </span>{' '}
              <span className="font-medium">{topTool.tool_name}</span>
              <span className="num text-muted-foreground">
                {' · '}
                {formatCountUnit(topTool.calls, 'call')} · {formatPercent(topTool.share)}
              </span>
            </span>
            <ArrowUpRight className="h-3 w-3 shrink-0 text-muted-foreground/60 group-hover:text-foreground" />
          </button>
        )}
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
