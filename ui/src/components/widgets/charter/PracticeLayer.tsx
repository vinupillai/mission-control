import { useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { LoadingState } from '@/components/widgets/charter/loading-states';
import { MiniBars } from '@/components/charts/MiniBars';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { ChevronDown, ChevronUp, ExternalLink } from 'lucide-react';
import { useHarnessPractice } from '@/hooks/useApi';
import { formatCount } from '@/lib/format';
import { DimensionNarrativeCard } from '@/components/widgets/charter/DimensionNarrativeCard';
import { PracticeEntriesSheet } from '@/components/widgets/charter/PracticeEntriesSheet';
import type { PracticeResponse, PracticeDimensionState } from '@/lib/api';

const THRESHOLDS = {
  techniques:   { healthy: 14, due: 30 },
  reading:      { healthy:  7, due: 14 },
  shipped:      { healthy: 30, due: 90 },
  citations:    { healthy: 30, due: 90 },
  transmission: { healthy:  0, due: 90 },
} as const;

type Dim = keyof typeof THRESHOLDS;

type SheetTarget =
  | { kind: 'reading'; state: PracticeDimensionState }
  | { kind: 'shipped'; state: PracticeDimensionState }
  | { kind: 'citations'; state: PracticeDimensionState }
  | { kind: 'transmission'; state: PracticeDimensionState };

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
  const [sheet, setSheet] = useState<SheetTarget | null>(null);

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
        {expanded && <ExpandedGrid data={data} onOpenSheet={setSheet} />}
      </CardContent>

      {sheet ? <SheetSwitch target={sheet} onClose={() => setSheet(null)} /> : null}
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

function ExpandedGrid({
  data,
  onOpenSheet,
}: {
  data: PracticeResponse;
  onOpenSheet: (target: SheetTarget) => void;
}) {
  return (
    <div className="mt-3 space-y-2">
      <div className="grid items-stretch gap-3 md:grid-cols-5">
        {/* TECHNIQUES — segmented bar (adopted / candidate / null) */}
        <DimensionNarrativeCard
          kicker="Techniques"
          question="Am I systematizing what I learn?"
          entries={[]}
          count={data.techniques.adopted + data.techniques.candidate + data.techniques.null_result}
          daysAgo={data.techniques.last_days_ago}
          empty={data.techniques.adopted + data.techniques.candidate === 0}
          customHero={<TechniquesHero techniques={data.techniques} />}
          viz={<TechniquesSegmented techniques={data.techniques} />}
          emptyHint={
            <span>
              Register a candidate in <code className="rounded bg-muted px-1 text-[10px]">~/dna/technique-registry.md</code> with a <code className="rounded bg-muted px-1 text-[10px]">status:</code> line.
            </span>
          }
        />

        {/* READING — 12-week cadence sparkline-as-bars */}
        <DimensionNarrativeCard
          kicker="Reading"
          question="Am I keeping current?"
          entries={data.reading.entries}
          count={data.reading.count}
          daysAgo={data.reading.last_days_ago}
          headline={(e) => (e.title as string) ?? null}
          secondary={(e) => {
            const note = e.note as string | undefined;
            const minutes = e.minutes as number | undefined;
            return [note, minutes ? `${minutes} min read` : null].filter(Boolean).join(' · ') || null;
          }}
          externalUrl={(e) => (e.url as string) ?? null}
          viz={<MiniBars height={40} bars={weeklyBars(data.reading)} />}
          emptyHint={
            <span>
              Log your first read via <code className="rounded bg-muted px-1 text-[10px]">acc reading log</code> — the recent OpenAI Codex piece would be a fine starter.
            </span>
          }
          onOpenSheet={data.reading.entries.length > 0 ? () => onOpenSheet({ kind: 'reading', state: data.reading }) : undefined}
        />

        {/* SHIPPED — 4 quarter bars */}
        <DimensionNarrativeCard
          kicker="Shipped"
          question="Am I contributing back?"
          entries={data.shipped.entries}
          count={data.shipped.count}
          daysAgo={data.shipped.last_days_ago}
          headline={(e) => (e.title as string) ?? null}
          secondary={(e) => {
            const platform = e.platform as string | undefined;
            const kind = e.kind as string | undefined;
            return [kind, platform].filter(Boolean).join(' · ') || null;
          }}
          externalUrl={(e) => (e.url as string) ?? null}
          viz={<MiniBars height={40} bars={quarterlyBars(data.shipped)} />}
          emptyHint={
            <span>
              Append to <code className="rounded bg-muted px-1 text-[10px]">~/dna/articles-shipped.jsonl</code> when an article goes live — title, url, platform, kind.
            </span>
          }
          onOpenSheet={data.shipped.entries.length > 0 ? () => onOpenSheet({ kind: 'shipped', state: data.shipped }) : undefined}
        />

        {/* CITATIONS — chip cluster of cited_by sources */}
        <DimensionNarrativeCard
          kicker="Citations"
          question="Is my work landing externally?"
          entries={data.citations.entries}
          count={data.citations.count}
          daysAgo={data.citations.last_days_ago}
          headline={(e) => {
            const cited = e.cited_by as string | undefined;
            const quote = e.quote as string | undefined;
            return cited ? `${cited}${quote ? ` — "${truncate(quote, 60)}"` : ''}` : null;
          }}
          secondary={(e) => (e.url as string) ?? null}
          externalUrl={(e) => (e.url as string) ?? null}
          viz={<CitationChips entries={data.citations.entries} />}
          emptyHint={
            <span>
              When someone cites your work, log it to <code className="rounded bg-muted px-1 text-[10px]">~/dna/citations.jsonl</code>. Worth responding when reach is high.
            </span>
          }
          onOpenSheet={data.citations.entries.length > 0 ? () => onOpenSheet({ kind: 'citations', state: data.citations }) : undefined}
        />

        {/* TRANSMISSION — mentee badge stack */}
        <DimensionNarrativeCard
          kicker="Transmission"
          question="Am I propagating?"
          entries={data.transmission.entries}
          count={data.transmission.count}
          daysAgo={data.transmission.last_days_ago}
          headline={(e) => {
            const mentee = e.mentee as string | undefined;
            const topic = e.topic as string | undefined;
            return mentee ? `${mentee}${topic ? ` · ${topic}` : ''}` : null;
          }}
          secondary={(e) => (e.topic as string) ?? null}
          viz={<MenteeBadges entries={data.transmission.entries} />}
          emptyHint={
            <span>
              Log a mentee + topic to <code className="rounded bg-muted px-1 text-[10px]">~/dna/transmissions.jsonl</code> when knowledge propagates.
            </span>
          }
          onOpenSheet={data.transmission.entries.length > 0 ? () => onOpenSheet({ kind: 'transmission', state: data.transmission }) : undefined}
        />
      </div>
      <ChartLegend
        items={[
          { kind: 'gate-sealed',   label: 'adopted' },
          { kind: 'gate-flight',   label: 'candidate' },
          { kind: 'gate-proposed', label: 'null result' },
          { kind: 'low',           label: 'low' },
          { kind: 'mid',           label: 'mid' },
          { kind: 'high',          label: 'high' },
          { kind: 'peak',          label: 'peak' },
        ]}
        className="text-[9px]"
      />
    </div>
  );
}

// ─── Per-dimension viz pieces ──────────────────────────────────────────────

function TechniquesHero({ techniques }: { techniques: PracticeResponse['techniques'] }) {
  const total = techniques.adopted + techniques.candidate + techniques.null_result;
  if (total === 0) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div className="flex items-baseline gap-1.5 text-[11px]">
          <span className="text-muted-foreground/80 shrink-0">Last activity:</span>
          <span className="num text-foreground/90">{fmt(techniques.last_days_ago)}</span>
          <span className="ml-auto inline-flex shrink-0 items-center gap-0.5 text-[10px] text-muted-foreground">
            <span>file</span>
            <ExternalLink className="h-2.5 w-2.5" aria-hidden />
          </span>
        </div>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-[320px]">
        <div className="space-y-1 text-[11px] leading-snug">
          <p className="text-foreground">{formatCount(techniques.adopted)} adopted · {formatCount(techniques.candidate)} candidate · {formatCount(techniques.null_result)} null-result</p>
          <p className="text-muted-foreground break-all">~/dna/technique-registry.md (mtime as proxy for last edit)</p>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

function TechniquesSegmented({ techniques }: { techniques: PracticeResponse['techniques'] }) {
  const total = techniques.adopted + techniques.candidate + techniques.null_result;
  if (total === 0) return null;
  const seg = [
    { key: 'adopted',   value: techniques.adopted,     cls: 'bg-chart-2' },
    { key: 'candidate', value: techniques.candidate,   cls: 'bg-chart-1' },
    { key: 'null',      value: techniques.null_result, cls: 'bg-muted-foreground/40' },
  ];
  return (
    <div className="flex w-full flex-col gap-1">
      <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted/40">
        {seg.map((s) => {
          if (s.value === 0) return null;
          const w = (s.value / total) * 100;
          return (
            <Tooltip key={s.key}>
              <TooltipTrigger asChild>
                <div className={`h-full ${s.cls}`} style={{ width: `${w}%` }} aria-label={`${s.key}: ${s.value}`} />
              </TooltipTrigger>
              <TooltipContent side="top">
                <span className="text-[11px]">{s.key}: {formatCount(s.value)} ({Math.round(w)}%)</span>
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>
      <div className="num flex items-baseline justify-between text-[10px] text-muted-foreground">
        <span>{formatCount(techniques.adopted)} adopted</span>
        <span>{formatCount(techniques.candidate)} candidate</span>
      </div>
    </div>
  );
}

function CitationChips({ entries }: { entries: Record<string, unknown>[] }) {
  if (entries.length === 0) return null;
  // Show up to 6 most recent citations as chips of `cited_by`.
  const recent = entries.slice(-6).reverse();
  return (
    <div className="flex flex-wrap justify-center gap-1">
      {recent.map((e, i) => {
        const cited = (e.cited_by as string | undefined) ?? 'unknown';
        const url = e.url as string | undefined;
        const chip = (
          <Badge variant="secondary" className="text-[10px]">
            {truncate(cited, 24)}
          </Badge>
        );
        return (
          <Tooltip key={i}>
            <TooltipTrigger asChild>
              {url ? (
                <a href={url} target="_blank" rel="noreferrer" onClick={(ev) => ev.stopPropagation()}>
                  {chip}
                </a>
              ) : (
                chip
              )}
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-[280px]">
              <div className="space-y-1 text-[11px] leading-snug">
                <p className="text-foreground">{cited}</p>
                {(e.quote as string | undefined) ? (
                  <p className="italic text-muted-foreground">&ldquo;{truncate(e.quote as string, 120)}&rdquo;</p>
                ) : null}
              </div>
            </TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}

function MenteeBadges({ entries }: { entries: Record<string, unknown>[] }) {
  if (entries.length === 0) return null;
  // Unique mentees, most recent first.
  const seen = new Set<string>();
  const uniques: { mentee: string; topic?: string; verified?: boolean }[] = [];
  for (let i = entries.length - 1; i >= 0 && uniques.length < 6; i--) {
    const e = entries[i];
    const mentee = (e.mentee as string | undefined) ?? '?';
    if (seen.has(mentee)) continue;
    seen.add(mentee);
    uniques.push({
      mentee,
      topic: e.topic as string | undefined,
      verified: e.verified as boolean | undefined,
    });
  }
  return (
    <div className="flex flex-wrap justify-center gap-1">
      {uniques.map((u, i) => (
        <Tooltip key={i}>
          <TooltipTrigger asChild>
            <Badge variant={u.verified ? 'default' : 'secondary'} className="text-[10px]">
              {truncate(u.mentee, 14)}
            </Badge>
          </TooltipTrigger>
          <TooltipContent side="top">
            <span className="text-[11px]">
              {u.mentee}{u.topic ? ` · ${u.topic}` : ''}{u.verified ? ' · verified' : ''}
            </span>
          </TooltipContent>
        </Tooltip>
      ))}
    </div>
  );
}

// ─── Sheet routing ─────────────────────────────────────────────────────────

function SheetSwitch({ target, onClose }: { target: SheetTarget; onClose: () => void }) {
  switch (target.kind) {
    case 'reading':
      return (
        <PracticeEntriesSheet
          open
          onOpenChange={(o) => !o && onClose()}
          title="Reading"
          description="Articles, papers, and source material captured to ~/dna/reading-log.jsonl"
          state={target.state}
          renderEntry={(e) => ({
            headline: (e.title as string) ?? null,
            secondary: (e.note as string) ?? null,
            href: (e.url as string) ?? null,
            badge: e.minutes ? `${e.minutes} min` : null,
          })}
        />
      );
    case 'shipped':
      return (
        <PracticeEntriesSheet
          open
          onOpenChange={(o) => !o && onClose()}
          title="Shipped"
          description="Artifacts published — logged to ~/dna/articles-shipped.jsonl"
          state={target.state}
          renderEntry={(e) => ({
            headline: (e.title as string) ?? null,
            secondary: [(e.platform as string) ?? null, (e.kind as string) ?? null].filter(Boolean).join(' · ') || null,
            href: (e.url as string) ?? null,
            badge: (e.kind as string) ?? null,
          })}
        />
      );
    case 'citations':
      return (
        <PracticeEntriesSheet
          open
          onOpenChange={(o) => !o && onClose()}
          title="Citations"
          description="External references — logged to ~/dna/citations.jsonl"
          state={target.state}
          renderEntry={(e) => ({
            headline: (e.cited_by as string) ?? null,
            secondary: (e.quote as string) ?? null,
            href: (e.url as string) ?? null,
            badge: e.reach ? `reach ${formatCount(e.reach as number)}` : null,
          })}
        />
      );
    case 'transmission':
      return (
        <PracticeEntriesSheet
          open
          onOpenChange={(o) => !o && onClose()}
          title="Transmission"
          description="Knowledge propagation — logged to ~/dna/transmissions.jsonl"
          state={target.state}
          renderEntry={(e) => ({
            headline: (e.mentee as string) ?? null,
            secondary: (e.topic as string) ?? null,
            href: null,
            badge: (e.verified as boolean | undefined) ? 'verified' : null,
          })}
        />
      );
  }
}

// ─── Bucketing helpers ─────────────────────────────────────────────────────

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

function truncate(s: string, n: number): string {
  if (s.length <= n) return s;
  return `${s.slice(0, n - 1)}…`;
}
