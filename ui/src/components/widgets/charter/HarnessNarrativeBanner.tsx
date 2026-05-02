import { Card, CardContent } from '@/components/ui/card';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { LoadingState } from '@/components/widgets/charter/loading-states';
import { Flame, Target, Package, Sparkles } from 'lucide-react';
import { useHarnessCharter, useActionsLog } from '@/hooks/useApi';
import { formatCount, formatPercentRaw, formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * Always-on harness situational-awareness banner. Renders above every harness
 * tab (Charter / Loop / Tools / ... ).
 *
 * Answers "where am I in my harness today" in 5 numbers:
 *   coverage · pain components · priority gaps · last install · practice status
 */
export function HarnessNarrativeBanner() {
  const { data: charter } = useHarnessCharter();
  const { data: actions, isLoading: loadingActions } = useActionsLog(5);

  if (!charter) {
    return <LoadingState label="Loading harness banner…" height="h-12" />;
  }

  const { summary, primitives = [] } = charter;
  const coveragePct = summary.total > 0
    ? Math.round((summary.deployed / summary.total) * 100)
    : 0;

  // Components with active pain — count distinct components where any primitive has pain_norm > 0.1
  const painfulComponents = new Set(
    primitives.filter((p) => p.pain_norm > 0.1).map((p) => p.component),
  );

  // Last install — most recent applied (non-uninstalled) action from actions_log
  const lastInstall = (actions?.items ?? [])
    .filter((a) => a.status === 'applied')
    .sort((a, b) => (b.applied_at ?? '').localeCompare(a.applied_at ?? ''))[0];

  return (
    <Card className="border-border/60 bg-muted/20">
      <CardContent className="flex flex-wrap items-center gap-x-6 gap-y-1.5 px-4 py-2.5 text-[12px]">
        <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
          Your harness today
        </span>

        <BannerStat
          icon={<Package className="h-3 w-3" />}
          tooltip="Primitives deployed of total mapped in the doctrine YAML"
          label="coverage"
          value={
            <>
              <span className="num text-foreground">
                {formatCount(summary.deployed)} / {formatCount(summary.total)}
              </span>
              <span className="num text-muted-foreground">
                {' · '}{formatPercentRaw(coveragePct)}
              </span>
            </>
          }
        />

        <BannerStat
          icon={<Flame className={cn('h-3 w-3', painfulComponents.size > 0 ? 'text-chart-5' : 'text-muted-foreground')} />}
          tooltip="Charter components currently firing detected pain (pain_norm > 0.1)"
          label="components in pain"
          value={
            <span className={cn('num', painfulComponents.size > 0 ? 'text-chart-5 font-medium' : 'text-muted-foreground')}>
              {formatCount(painfulComponents.size)}
            </span>
          }
        />

        <BannerStat
          icon={<Target className={cn('h-3 w-3', summary.priority_count > 0 ? 'text-chart-1' : 'text-muted-foreground')} />}
          tooltip="Priority-tier gap primitives — top of the install queue"
          label="priority"
          value={
            <span className={cn('num', summary.priority_count > 0 ? 'text-chart-1 font-medium' : 'text-muted-foreground')}>
              {formatCount(summary.priority_count)} {summary.priority_count === 1 ? 'gap' : 'gaps'}
            </span>
          }
        />

        <BannerStat
          icon={<Sparkles className="h-3 w-3" />}
          tooltip="Most recent applied action — install timestamp + primitive id"
          label="last install"
          value={
            loadingActions ? (
              <span className="text-muted-foreground">…</span>
            ) : lastInstall ? (
              <>
                <span className="num text-muted-foreground">{lastInstall.kind}</span>
                <span className="text-muted-foreground"> · </span>
                <span className="num text-foreground">{formatRelativeTime(lastInstall.applied_at ?? '')}</span>
              </>
            ) : (
              <span className="italic text-muted-foreground">none yet</span>
            )
          }
        />
      </CardContent>
    </Card>
  );
}

function BannerStat({
  icon, label, value, tooltip,
}: {
  icon: React.ReactNode;
  label: string;
  value: React.ReactNode;
  tooltip: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex items-center gap-1.5 cursor-help">
          {icon}
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</span>
          {value}
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        <p className="text-[11px] max-w-[260px]">{tooltip}</p>
      </TooltipContent>
    </Tooltip>
  );
}
