import { useState } from 'react';
import { Compass } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { LoadingState, LoadingStrip } from '@/components/widgets/charter/loading-states';
import { StatBox } from '@/components/widgets/StatBox';
import { DoctrinePrimitives } from '@/components/widgets/charter/DoctrinePrimitives';
import { HeroStrip } from '@/components/widgets/charter/HeroStrip';
import { CellSheet } from '@/components/widgets/charter/CellSheet';
import { PracticeLayer } from '@/components/widgets/charter/PracticeLayer';
import { CharterOnboardingCard } from '@/components/widgets/charter/CharterOnboardingCard';
import { ActionConfirmSheet } from '@/components/widgets/ActionConfirmSheet';
import { primitiveToActionRequest } from '@/components/widgets/charter/primitiveToActionRequest';
import { useHarnessCharter } from '@/hooks/useApi';
import { formatCount } from '@/lib/format';
import type { CharterPrimitive } from '@/lib/api';

export function HarnessCharterTab() {
  const qc = useQueryClient();
  const { data } = useHarnessCharter();
  const [drill, setDrill] = useState<{ component: string; axisVal: string; lens: 'control_types' | 'extension_tiers' } | null>(null);
  const [applyTarget, setApplyTarget] = useState<CharterPrimitive | null>(null);

  const summary = data?.summary;
  const primitives = data?.primitives ?? [];
  const loading = !data;

  const onApplied = () => {
    if (applyTarget) {
      toast.success(`Installed ${applyTarget.title}`);
    }
    setApplyTarget(null);
    qc.invalidateQueries({ queryKey: ['harness-charter'] });
    qc.invalidateQueries({ queryKey: ['charter-cell'] });
    qc.invalidateQueries({ queryKey: ['actions-log'] });
  };

  // Uninstall handler — native confirm() is intentional for now; a shadcn
  // <AlertDialog> wrap is on the Phase 6 polish list. We invalidate the
  // same three caches as onApplied so the matrix tier and cell summary
  // both flip back to 'gap' on next refetch.
  const onUninstall = async (actionId: number) => {
    if (!confirm('Uninstall this item? It will delete the installed file.')) return;
    try {
      const res = await fetch('/api/actions/uninstall', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action_id: actionId }),
      });
      if (!res.ok) throw new Error(`uninstall failed (${res.status})`);
      toast.success('Uninstalled');
      qc.invalidateQueries({ queryKey: ['harness-charter'] });
      qc.invalidateQueries({ queryKey: ['charter-cell'] });
      qc.invalidateQueries({ queryKey: ['actions-log'] });
    } catch (e) {
      toast.error(`Uninstall failed: ${(e as Error).message}`);
    }
  };

  const action = applyTarget ? primitiveToActionRequest(applyTarget) : null;

  const yamlEmpty = !!data && data.primitives.length === 0;

  return (
    <div className="space-y-6">
      {/* Header — title + plain-English blurb + integrated stat strip.
          Mirrors the Skills + Tools tab rhythm so the Charter screen
          reads as the same paradigm: top-of-page status, then actionable
          insights, then grouped browse, then practice tracking. */}
      <Header loading={loading} summary={summary} />

      {yamlEmpty ? <CharterOnboardingCard /> : null}

      {/* Hero strip + primitives only render when the YAML has content. With
          an empty YAML there's no priority to compute and no primitive to
          show — the OnboardingCard above is the user's first action. */}
      {!yamlEmpty ? (
        loading ? (
          <LoadingState label="Loading priority hero strip…" height="h-32" />
        ) : (
          <HeroStrip
            hero={data?.hero ?? []}
            onApply={(p) => setApplyTarget(p)}
          />
        )
      ) : null}

      {!yamlEmpty ? (
        loading ? (
          <LoadingState label="Loading doctrine primitives…" height="h-[520px]" />
        ) : (
          <DoctrinePrimitives
            primitives={primitives}
            onApply={(p) => setApplyTarget(p)}
            onChipClick={(component, controlType) =>
              setDrill({ component, axisVal: controlType, lens: 'control_types' })
            }
          />
        )
      ) : null}

      <PracticeLayer />

      <CellSheet
        open={!!drill}
        onOpenChange={(o) => !o && setDrill(null)}
        component={drill?.component ?? null}
        lens={drill?.lens ?? null}
        axisVal={drill?.axisVal ?? null}
        // Don't close CellSheet when launching ActionConfirmSheet — keep
        // it open underneath so cancelling the install returns the user
        // to where they were picking. Radix stacks the inner sheet on top
        // and traps focus there until it closes, then focus returns to
        // the parent.
        onApply={(p) => setApplyTarget(p)}
        onUninstall={onUninstall}
      />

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

// ─── Header — title + blurb + integrated stat strip ───────────────────────
//
// Same shape as the Skills + Tools tab Headers. Stats are friendlier than
// the previous bottom-strip: "Coverage" reads "1 / 12" with "in place"
// caption, "Top recommendations" replaces "Priority", "Active signal"
// replaces "Active pain", "Recommendations" replaces "Primitives mapped".

function Header({
  loading,
  summary,
}: {
  loading: boolean;
  summary?: {
    deployed: number;
    total: number;
    active_pain_cells: number;
    priority_count: number;
    primitives_mapped: number;
  };
}) {
  const ready = !loading && summary && summary.total > 0;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Compass className="h-5 w-5 text-muted-foreground" />
          <div>
            <h2 className="text-base font-semibold">Charter</h2>
            <p className="text-xs text-muted-foreground">
              What's in your harness today and what to add next — recommendations grouped by the part of the agent runtime they touch.
            </p>
          </div>
        </div>
        {loading ? (
          <div className="ml-auto"><LoadingStrip label="Loading charter…" /></div>
        ) : null}
      </div>
      {ready ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <StatBox
            kicker="Coverage"
            value={`${formatCount(summary!.deployed)} / ${formatCount(summary!.total)}`}
            tone="primary"
            sub="recommendations in place"
          />
          <StatBox
            kicker="Top recommendations"
            value={formatCount(summary!.priority_count)}
            tone={summary!.priority_count > 0 ? 'positive' : 'muted'}
            sub="surfaced as the next 3 to install"
          />
          <StatBox
            kicker="Active signal"
            value={formatCount(summary!.active_pain_cells)}
            tone={summary!.active_pain_cells > 0 ? 'destructive' : 'positive'}
            sub={summary!.active_pain_cells === 1
              ? 'slice firing detectors'
              : 'slices firing detectors'}
          />
          <StatBox
            kicker="Recommendations"
            value={formatCount(summary!.primitives_mapped)}
            sub="curated from harness doctrine"
          />
        </div>
      ) : null}
    </div>
  );
}
