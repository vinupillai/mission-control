import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { LoadingState } from '@/components/widgets/charter/loading-states';
import { StatBox } from '@/components/widgets/StatBox';
import { DoctrinePrimitives } from '@/components/widgets/charter/DoctrinePrimitives';
import { HeroStrip } from '@/components/widgets/charter/HeroStrip';
import { CellSheet } from '@/components/widgets/charter/CellSheet';
import { PracticeLayer } from '@/components/widgets/charter/PracticeLayer';
import { CharterOnboardingCard } from '@/components/widgets/charter/CharterOnboardingCard';
import { ActionConfirmSheet } from '@/components/widgets/ActionConfirmSheet';
import { primitiveToActionRequest } from '@/components/widgets/charter/primitiveToActionRequest';
import { useHarnessCharter } from '@/hooks/useApi';
import { formatCount, formatCountUnit } from '@/lib/format';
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
    <div className="space-y-8">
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

      {summary && summary.total > 0 ? (
        <div className="grid gap-3 md:grid-cols-4">
          <StatBox kicker="Covered"
                   value={`${formatCount(summary.deployed)} / ${formatCount(summary.total)}`}
                   sub="of mapped primitives" />
          <StatBox kicker="Active pain"
                   value={formatCount(summary.active_pain_cells)}
                   tone="destructive"
                   sub={formatCountUnit(summary.active_pain_cells, 'cell') + ' firing'} />
          <StatBox kicker="Priority"
                   value={formatCount(summary.priority_count)}
                   tone="primary"
                   sub="= hero count" />
          <StatBox kicker="Primitives mapped"
                   value={formatCount(summary.primitives_mapped)}
                   sub="in doctrine YAML" />
        </div>
      ) : null}

      <PracticeLayer />

      <CellSheet
        open={!!drill}
        onOpenChange={(o) => !o && setDrill(null)}
        component={drill?.component ?? null}
        lens={drill?.lens ?? null}
        axisVal={drill?.axisVal ?? null}
        onApply={(p) => { setDrill(null); setApplyTarget(p); }}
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
