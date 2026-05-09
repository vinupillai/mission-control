import { useState } from 'react';
import { useContextHealth } from '@/hooks/useApi';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { Range } from '@/lib/api';
import { LeakHero } from './LeakHero';
import { CompositionStream } from './CompositionStream';
import { AmortizationCard } from './AmortizationCard';
import { ProjectGradesCard } from './ProjectGradesCard';
import { SessionLeakTape } from './SessionLeakTape';
import { ResetEventTimeline } from './ResetEventTimeline';
import { Recommendations } from './Recommendations';
import { LoadingState } from '../charter/loading-states';
import { LiveChip } from '../LiveChip';

const RANGES: { value: Range; label: string }[] = [
  { value: '7d',  label: '7 days' },
  { value: '30d', label: '30 days' },
];

export function ContextHealthTab() {
  // 30d default — cache discipline is a multi-week signal. 7d windows
  // routinely show only one or two active projects, which makes the
  // grades grid look broken; 30d surfaces the full portfolio without
  // diluting recency too much.
  const [range, setRange] = useState<Range>('30d');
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
          {/* Amortization + Grades subscribe to the same row tracks via
              subgrid (rule 20e) — kicker / description / body (1fr) /
              footer pin to shared tracks so heights match regardless of
              how many tiles the grades card renders. */}
          <div className="grid gap-6 lg:grid-cols-2 lg:grid-rows-[auto_auto_1fr_auto]">
            <AmortizationCard data={data} />
            <ProjectGradesCard data={data} />
          </div>
          <SessionLeakTape data={data} />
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
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold">Context health</h2>
          <LiveChip watchAny />
        </div>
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

