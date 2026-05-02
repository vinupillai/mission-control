import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowRight, Activity } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { VitalsRow } from '@/components/widgets/charter/VitalsRow';
import { AnomalyBoard } from '@/components/widgets/charter/AnomalyBoard';
import { NarrativeTimeline } from '@/components/widgets/charter/NarrativeTimeline';
import { CostEconomy } from '@/components/widgets/charter/CostEconomy';
import { ReliabilityScorecard } from '@/components/widgets/charter/ReliabilityScorecard';
import { HeroStrip } from '@/components/widgets/charter/HeroStrip';
import { ActionConfirmSheet } from '@/components/widgets/ActionConfirmSheet';
import { primitiveToActionRequest } from '@/components/widgets/charter/primitiveToActionRequest';
import { useHarnessCharter } from '@/hooks/useApi';
import type { CharterPrimitive } from '@/lib/api';

/**
 * Harness Mission Control — the always-default landing tab.
 *
 * Six sections, each rendered with a different visual paradigm so the eye
 * can navigate by glance (DNA 20d):
 *   1. Vitals row              traffic-light strip (6 cells)
 *   2. Anomaly board           ranked escalation list
 *   3. Narrative timeline      area + line + markers
 *   4. Cost & token economy    sparkline / donut / ranked list
 *   5. Reliability scorecard   horizontal bars + gauge
 *   6. Investment backlog      hero card grid (top-3 charter priorities)
 *
 * Charter remains a peer tab — this surface is for the daily rhythm; Charter
 * is the doctrine map. The narrative banner above every harness tab still
 * applies (RouteStub renders it).
 */
export function HarnessOverviewTab() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: charter, isLoading } = useHarnessCharter();
  const [applyTarget, setApplyTarget] = useState<CharterPrimitive | null>(null);

  const hero = charter?.hero ?? [];

  const onApplied = () => {
    if (applyTarget) toast.success(`Installed ${applyTarget.title}`);
    setApplyTarget(null);
    qc.invalidateQueries({ queryKey: ['harness-charter'] });
    qc.invalidateQueries({ queryKey: ['actions-log'] });
  };
  const action = applyTarget ? primitiveToActionRequest(applyTarget) : null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <Activity className="h-5 w-5 text-muted-foreground" />
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">Mission Control</h2>
            <Badge variant="outline" className="text-[10px]">Overview</Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Is everything OK · what just broke · did installs work · where the cost is going · what's reliable
          </p>
        </div>
      </div>

      {/* 1 · Vitals */}
      <VitalsRow />

      {/* 2 · Anomaly board */}
      <AnomalyBoard />

      {/* 3 · Narrative timeline */}
      <NarrativeTimeline />

      {/* 4 · Cost economy */}
      <CostEconomy />

      {/* 5 · Reliability scorecard */}
      <ReliabilityScorecard />

      {/* 6 · Investment backlog */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Investment backlog</CardTitle>
          <CardDescription className="text-xs">
            Top-3 doctrine gaps from the charter — installable in &lt; 30 minutes each
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {isLoading ? (
            <Skeleton className="h-40 w-full" />
          ) : hero.length === 0 ? (
            <p className="py-4 text-center text-[11px] italic text-muted-foreground">
              No priority gaps right now — the doctrine reads complete.
            </p>
          ) : (
            <HeroStrip hero={hero} onApply={(p) => setApplyTarget(p)} />
          )}
          <button
            type="button"
            onClick={() => navigate({ to: '/harness', search: { tab: 'charter' } as never })}
            className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
          >
            Open Charter for full doctrine map
            <ArrowRight className="h-3 w-3" />
          </button>
        </CardContent>
      </Card>

      {action && applyTarget ? (
        <ActionConfirmSheet
          open={!!applyTarget}
          onOpenChange={(o) => !o && setApplyTarget(null)}
          action={action}
          kind={action.kind}
          onApplied={onApplied}
        />
      ) : null}
    </div>
  );
}
