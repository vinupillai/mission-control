import { useState } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import { Card, CardContent } from '@/components/ui/card';
import { StatBox } from '@/components/widgets/StatBox';
import { DoctrineMatrix, type Lens } from '@/components/widgets/charter/DoctrineMatrix';
import { useHarnessCharter } from '@/hooks/useApi';
import { formatCount } from '@/lib/format';

export function HarnessCharterTab() {
  const { data, isLoading } = useHarnessCharter();
  const [_drill, setDrill] = useState<{ component: string; axisVal: string; lens: Lens } | null>(null);

  if (isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-[520px] w-full" />
        <Skeleton className="h-12 w-full" />
      </div>
    );
  }

  const matrix = data?.matrix;
  const summary = data?.summary;

  return (
    <div className="space-y-8">
      {/* Hero placeholder — Phase 2 */}
      <Card>
        <CardContent className="py-6 text-center text-sm text-muted-foreground">
          Hero strip — top-3 priority investments (Phase 2)
        </CardContent>
      </Card>

      {/* Matrix */}
      {matrix ? (
        <DoctrineMatrix
          matrix={matrix}
          onCellClick={(component, axisVal, lens) => setDrill({ component, axisVal, lens })}
        />
      ) : null}

      {/* Aggregate footer */}
      {summary ? (
        <div className="grid gap-3 md:grid-cols-4">
          <StatBox kicker="Covered"
                   value={`${formatCount(summary.deployed)} / ${formatCount(summary.total)}`}
                   sub="of mapped primitives" />
          <StatBox kicker="Active pain"
                   value={formatCount(summary.active_pain_cells)}
                   tone="destructive"
                   sub={`${summary.active_pain_cells === 1 ? 'cell' : 'cells'} firing`} />
          <StatBox kicker="Priority"
                   value={formatCount(summary.priority_count)}
                   tone="primary"
                   sub="= hero count" />
          <StatBox kicker="Primitives mapped"
                   value={formatCount(summary.primitives_mapped)}
                   sub="in doctrine YAML" />
        </div>
      ) : null}

      {/* Practice placeholder — Phase 4 */}
      <Card>
        <CardContent className="py-3 text-center text-xs text-muted-foreground">
          Practice · last 90d (Phase 4)
        </CardContent>
      </Card>
    </div>
  );
}
