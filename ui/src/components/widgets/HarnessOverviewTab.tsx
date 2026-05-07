import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowRight, Activity } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { LoadingState, LoadingStrip } from '@/components/widgets/charter/loading-states';
import { VitalsRow } from '@/components/widgets/charter/VitalsRow';
import { AnomalyBoard } from '@/components/widgets/charter/AnomalyBoard';
import { ActiveNow } from '@/components/widgets/charter/ActiveNow';
import { NarrativeTimeline } from '@/components/widgets/charter/NarrativeTimeline';
import { Engineer360 } from '@/components/widgets/charter/Engineer360';
import { CostEconomy } from '@/components/widgets/charter/CostEconomy';
import { ReliabilityScorecard } from '@/components/widgets/charter/ReliabilityScorecard';
import { HeroStrip } from '@/components/widgets/charter/HeroStrip';
import { ActionConfirmSheet } from '@/components/widgets/ActionConfirmSheet';
import { primitiveToActionRequest } from '@/components/widgets/charter/primitiveToActionRequest';
import { useHarnessCharter, useActionsLog } from '@/hooks/useApi';
import { useRestoreDrill } from '@/lib/use-restore-drill';
import type { CharterPrimitive } from '@/lib/api';

/**
 * Harness Mission Control — the always-default landing tab and the daily-
 * return surface. Every section concludes with a takeaway line and offers
 * one-click Apply where a matching primitive exists.
 *
 * Order of sections (visually distinct paradigms — DNA 20d):
 *   1. Vitals row            5-cell traffic-light strip (telemetry-driven)
 *   2. Anomaly board         ranked list w/ inline Apply CTA
 *   3. Active now            3-card live monitor
 *   4. Harness narrative     area + line + install markers
 *   5. Engineer 360°         4-mini-card personal-arc grid
 *   6. Cost & token economy  number+sparkline / donut / ranked list
 *   7. Reliability           horizontal bars + gauge
 *   8. Investment backlog    hero card grid (top-3 priorities)
 *
 * `applyTarget` routes one-click installs from AnomalyBoard + Investment
 * backlog through ActionConfirmSheet (same dispatch flow as HeroStrip).
 */
export function HarnessOverviewTab() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: charter } = useHarnessCharter();
  // Top-of-page "still loading" hint — only when at least one downstream
  // hook hasn't yielded its first response. Flicker-free across refetches.
  const { data: actionsForHint } = useActionsLog(5);
  const anyLoading = !charter || !actionsForHint;
  const [applyTarget, setApplyTarget] = useState<CharterPrimitive | null>(null);
  // When the user lands here via a ReturnBanner click (?restore=<key>), this
  // holds the original anomaly id so AnomalyBoard reopens its drill sheet.
  const [restoreAnomalyId, setRestoreAnomalyId] = useState<string | null>(null);

  useRestoreDrill((drill) => {
    if (drill.kind === 'anomaly') setRestoreAnomalyId(drill.id);
  });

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
            Vitals · what just broke · what's running · the harness arc · cost · reliability · investments
          </p>
        </div>
        {anyLoading ? (
          <div className="ml-auto">
            <LoadingStrip label="Loading harness state…" />
          </div>
        ) : null}
      </div>

      {/* 1 · Vitals — telemetry-driven 30d health verdicts. The previous
            TodaysBrief above this card was deleted (2026-05-08): all three
            of its columns measured Mission Control's own catalog/action
            state instead of user engineering activity, and what little
            value it tried to add duplicated useBaseline (Today hub) plus
            the ActiveNow / CostEconomy / AnomalyBoard cards below. The
            page reads cleaner without it — no zero-state credibility
            crater, every above-fold stat is now telemetry-grounded. */}
      <VitalsRow />

      {/* 3 · Anomaly board (one-click) */}
      <AnomalyBoard
        onApply={(p) => setApplyTarget(p)}
        initialSelectedId={restoreAnomalyId}
      />

      {/* 4 · Active now */}
      <ActiveNow />

      {/* 5 · Narrative timeline */}
      <NarrativeTimeline />

      {/* 6 · Engineer 360° */}
      <Engineer360 />

      {/* 7 · Cost economy */}
      <CostEconomy />

      {/* 8 · Reliability scorecard */}
      <ReliabilityScorecard />

      {/* 9 · Investment backlog */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Investment backlog</CardTitle>
          <CardDescription className="text-xs">
            Top-3 doctrine gaps from the charter — installable in &lt; 30 minutes each
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {!charter ? (
            <LoadingState label="Loading investment backlog…" height="h-40" />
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
