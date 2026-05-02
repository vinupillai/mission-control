import { useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { LoadingState } from '@/components/widgets/charter/loading-states';
import { Donut } from '@/components/charts/Donut';
import { MiniBars } from '@/components/charts/MiniBars';
import { ChartLegend, INTENSITY_LEGEND } from '@/components/charts/ChartLegend';
import { Badge } from '@/components/ui/badge';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useHarnessPractice } from '@/hooks/useApi';
import { formatCount } from '@/lib/format';
import type { PracticeResponse, PracticeDimensionState } from '@/lib/api';

const THRESHOLDS = {
  techniques:   { healthy: 14, due: 30 },
  reading:      { healthy:  7, due: 14 },
  shipped:      { healthy: 30, due: 90 },
  citations:    { healthy: 30, due: 90 },
  transmission: { healthy:  0, due: 90 },
} as const;

type Dim = keyof typeof THRESHOLDS;

function dot(daysAgo: number | null, dim: Dim): string {
  if (daysAgo === null) return '○';
  if (daysAgo <= THRESHOLDS[dim].healthy) return '◉';
  if (daysAgo <= THRESHOLDS[dim].due) return '◐';
  return '○';
}

function fmt(daysAgo: number | null): string {
  if (daysAgo === null) return '—';
  if (daysAgo === 0) return 'today';
  if (daysAgo === 1) return '1d ago';
  return `${daysAgo}d ago`;
}

export function PracticeLayer() {
  const { data } = useHarnessPractice();
  const [expanded, setExpanded] = useState(false);

  if (!data) return <LoadingState label="Loading practice…" height="h-12" />;

  return (
    <Card>
      <CardContent className="p-3">
        <button
          type="button"
          onClick={() => setExpanded((x) => !x)}
          className="flex w-full items-center justify-between gap-3 text-left"
        >
          <div className="flex items-baseline gap-3">
            <span className="text-xs font-medium">Practice · last 90d</span>
            {!expanded && <CollapsedStrip data={data} />}
          </div>
          {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </button>
        {expanded && <ExpandedGrid data={data} />}
      </CardContent>
    </Card>
  );
}

function CollapsedStrip({ data }: { data: PracticeResponse }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
      <span>{dot(data.techniques.last_days_ago, 'techniques')} Techniques {formatCount(data.techniques.adopted)}/{formatCount(data.techniques.candidate)}</span>
      <span>{dot(data.reading.last_days_ago, 'reading')} Reading {fmt(data.reading.last_days_ago)}</span>
      <span>{dot(data.shipped.last_days_ago, 'shipped')} Shipped {fmt(data.shipped.last_days_ago)}</span>
      <span>{dot(data.citations.last_days_ago, 'citations')} Citations {formatCount(data.citations.count)}</span>
      <span>{dot(data.transmission.last_days_ago, 'transmission')} Transmission {formatCount(data.transmission.count)}</span>
    </div>
  );
}

function ExpandedGrid({ data }: { data: PracticeResponse }) {
  return (
    <div className="mt-3 space-y-2">
      <div className="grid gap-3 md:grid-cols-5">
      <DimensionCard
        title="Techniques"
        viz={
          <Donut
            size={64}
            slices={[
              { label: 'adopted',   value: data.techniques.adopted,     colorClass: 'text-chart-2' },
              { label: 'candidate', value: data.techniques.candidate,   colorClass: 'text-chart-1' },
              { label: 'null',      value: data.techniques.null_result, colorClass: 'text-muted-foreground' },
            ]}
            centerLabel={`${formatCount(data.techniques.adopted)}/${formatCount(data.techniques.candidate)}`}
            centerSub="reg"
          />
        }
        sub={fmt(data.techniques.last_days_ago)}
        emptyHint="Register a candidate in ~/dna/technique-registry.md"
        empty={data.techniques.adopted + data.techniques.candidate === 0}
      />
      <DimensionCard
        title="Reading"
        viz={<MiniBars height={48} bars={weeklyBars(data.reading)} />}
        sub={fmt(data.reading.last_days_ago)}
        emptyHint="Log a reading via the reading-protocol skill"
        empty={data.reading.count === 0}
      />
      <DimensionCard
        title="Shipped"
        viz={<MiniBars height={48} bars={quarterlyBars(data.shipped)} />}
        sub={fmt(data.shipped.last_days_ago)}
        emptyHint="Log an artifact in ~/dna/articles-shipped.jsonl"
        empty={data.shipped.count === 0}
      />
      <DimensionCard
        title="Citations"
        viz={<BubbleField count={data.citations.count} />}
        sub={`${formatCount(data.citations.count)} external`}
        emptyHint="Log a citation in ~/dna/citations.jsonl"
        empty={data.citations.count === 0}
      />
      <DimensionCard
        title="Transmission"
        viz={<BadgeStack count={data.transmission.count} />}
        sub={`${formatCount(data.transmission.count)} active`}
        emptyHint="Log a transmission in ~/dna/transmissions.jsonl"
        empty={data.transmission.count === 0}
      />
      </div>
      <ChartLegend
        items={[
          { kind: 'gate-sealed',   label: 'adopted' },
          { kind: 'gate-flight',   label: 'candidate' },
          { kind: 'gate-proposed', label: 'null result' },
          ...INTENSITY_LEGEND,
        ]}
        className="text-[9px]"
      />
    </div>
  );
}

function DimensionCard({
  title, viz, sub, emptyHint, empty,
}: {
  title: string;
  viz: React.ReactNode;
  sub: string;
  emptyHint: string;
  empty: boolean;
}) {
  return (
    <div className="rounded-md border bg-muted/20 p-3">
      <p className="text-[10px] uppercase tracking-wider text-muted-foreground">{title}</p>
      <div className="mt-2 flex h-16 items-center justify-center">
        {empty ? (
          <p className="text-[9px] italic text-muted-foreground text-center">{emptyHint}</p>
        ) : (
          viz
        )}
      </div>
      <p className="num text-[10px] text-muted-foreground">{sub}</p>
    </div>
  );
}

function BubbleField({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <div className="flex flex-wrap items-center justify-center gap-1">
      {Array.from({ length: Math.min(count, 8) }).map((_, i) => (
        <span key={i} className="h-2 w-2 rounded-full bg-chart-1/60" />
      ))}
    </div>
  );
}

function BadgeStack({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {Array.from({ length: count }).map((_, i) => (
        <Badge key={i} variant="secondary" className="text-[10px]">mentee {i + 1}</Badge>
      ))}
    </div>
  );
}

function weeklyBars(state: PracticeDimensionState) {
  const now = Date.now();
  const weekMs = 7 * 24 * 60 * 60 * 1000;
  const buckets = Array.from({ length: 12 }).map((_, i) => ({ label: `w${12 - i}`, value: 0 }));
  for (const entry of state.entries) {
    const ts = (entry as { ts?: string }).ts;
    if (!ts) continue;
    const t = Date.parse(ts);
    if (Number.isNaN(t)) continue;
    const weeksAgo = Math.floor((now - t) / weekMs);
    if (weeksAgo >= 0 && weeksAgo < 12) {
      buckets[11 - weeksAgo].value += 1;
    }
  }
  return buckets;
}

function quarterlyBars(state: PracticeDimensionState) {
  const now = Date.now();
  const quarterMs = 91 * 24 * 60 * 60 * 1000;
  const buckets = Array.from({ length: 4 }).map((_, i) => ({ label: `Q${4 - i}`, value: 0 }));
  for (const entry of state.entries) {
    const ts = (entry as { ts?: string }).ts;
    if (!ts) continue;
    const t = Date.parse(ts);
    if (Number.isNaN(t)) continue;
    const quartersAgo = Math.floor((now - t) / quarterMs);
    if (quartersAgo >= 0 && quartersAgo < 4) {
      buckets[3 - quartersAgo].value += 1;
    }
  }
  return buckets;
}
