import { useState } from 'react';
import { useContextHealth } from '@/hooks/useApi';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { Range } from '@/lib/api';
import { LeakHero } from './LeakHero';
import { CompositionStream } from './CompositionStream';
import { AmortizationCard } from './AmortizationCard';
import { ProjectGradesCard } from './ProjectGradesCard';
import { SessionBubblePlot } from './SessionBubblePlot';
import { ResetEventTimeline } from './ResetEventTimeline';
import { Recommendations } from './Recommendations';
import { LoadingState } from '../charter/loading-states';

const RANGES: { value: Range; label: string }[] = [
  { value: '7d',  label: '7 days' },
  { value: '30d', label: '30 days' },
];

export function ContextHealthTab() {
  const [range, setRange] = useState<Range>('7d');
  const { data, isLoading } = useContextHealth(range);

  // Render the header strip immediately so the range tabs stay clickable
  // through reload — only the data-bound widgets swap to a placeholder.
  return (
    <div className="space-y-6">
      <Header range={range} onRange={setRange} />
      {isLoading || !data ? (
        <LoadingState label="Aggregating context-health windows…" height="h-44" />
      ) : (
        <>
          <LeakHero data={data} />
          <CompositionStream data={data} />
          <div className="grid gap-6 lg:grid-cols-2">
            <AmortizationCard data={data} />
            <ProjectGradesCard data={data} />
          </div>
          <SessionBubblePlot data={data} />
          <ResetEventTimeline data={data} />
          <Recommendations data={data} />
        </>
      )}
    </div>
  );
}

function Header({ range, onRange }: { range: Range; onRange: (r: Range) => void }) {
  return (
    <div className="flex items-center justify-between">
      <div>
        <h2 className="text-base font-semibold">Context health</h2>
        <p className="text-xs text-muted-foreground">
          Where the input dollar goes · the leak vs. an idealised 95% reuse
        </p>
      </div>
      <Tabs value={range} onValueChange={(v) => onRange(v as Range)}>
        <TabsList className="h-8">
          {RANGES.map((r) => (
            <TabsTrigger key={r.value} value={r.value} className="h-6 px-3 text-xs">
              {r.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    </div>
  );
}

