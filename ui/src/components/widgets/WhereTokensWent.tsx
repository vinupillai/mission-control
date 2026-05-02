import { useDrillNav } from '@/lib/use-drill-nav';
import { useByProject, useByTool } from '@/hooks/useApi';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';
import { RankList, type RankItem } from './RankList';
import { formatTokens, formatCost, formatCount, formatCountUnit } from '@/lib/format';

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

  const toolItems: RankItem[] = (tools.data?.items ?? []).map((t) => ({
    label: t.tool_name,
    value: formatCountUnit(t.calls, 'call'),
    share: t.share,
    badge: t.errors > 0 ? formatCountUnit(t.errors, 'err', 'err') : undefined,
    badgeTone: t.errors > 0 ? 'destructive' : 'muted',
  }));

  const totalProjects = projects.data?.items.length ?? 0;
  const totalToolCalls = (tools.data?.items ?? []).reduce((s, t) => s + t.calls, 0);

  return (
    <Card className={cn('flex h-full flex-col', className)}>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="text-sm">Where today's work went</CardTitle>
            <CardDescription className="text-xs">
              {formatCountUnit(totalProjects, 'project')} · {formatCountUnit(totalToolCalls, 'tool call')}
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
            {projects.isLoading ? <Loading /> : <RankList items={projectItems} empty="No project activity today." />}
          </TabsContent>
          <TabsContent value="tools" className="flex-1">
            {tools.isLoading ? <Loading /> : <RankList items={toolItems} empty="No tool activity today." />}
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}

function Loading() {
  return (
    <div className="space-y-3">
      {Array.from({ length: 4 }).map((_, i) => (
        <Skeleton key={i} className="h-9 w-full" />
      ))}
    </div>
  );
}
