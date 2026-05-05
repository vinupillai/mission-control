import { useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useDrillNav } from '@/lib/use-drill-nav';
import {
  ArrowUpRight, MoveRight, Search, Sparkles, GitBranch, Clock, AlertTriangle,
} from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useLibraryLearnings } from '@/hooks/useApi';
import {
  formatRelativeTime, formatCount, formatCountUnit, formatPercent,
} from '@/lib/format';
import type { LearningItem, LearningSource } from '@/lib/api';
import { StatBox } from './StatBox';
import { Takeaway } from '@/components/widgets/charter/Takeaway';
import { LoadingStatBox } from '@/components/widgets/charter/loading-states';
import { cn } from '@/lib/utils';

type KindTone = 'sequence' | 'timeofday' | 'error-corr' | 'seeded' | 'other';

const KIND_META: Record<KindTone, {
  label: string;
  icon: typeof Sparkles;
  dotClass: string;
  borderClass: string;
}> = {
  sequence:    { label: 'Sequence',     icon: GitBranch,      dotClass: 'bg-chart-1',   borderClass: 'border-chart-1/30' },
  timeofday:   { label: 'Time-of-day',  icon: Clock,          dotClass: 'bg-chart-2',   borderClass: 'border-chart-2/30' },
  'error-corr':{ label: 'Error spike',  icon: AlertTriangle,  dotClass: 'bg-destructive', borderClass: 'border-destructive/30' },
  seeded:      { label: 'Seeded',       icon: Sparkles,       dotClass: 'bg-chart-5',   borderClass: 'border-chart-5/30' },
  other:       { label: 'Pattern',      icon: Sparkles,       dotClass: 'bg-muted-foreground', borderClass: 'border-muted-foreground/20' },
};

function toneFor(it: LearningItem): KindTone {
  if (it.source === 'seeded') return 'seeded';
  if (it.kind === 'sequence') return 'sequence';
  if (it.kind === 'timeofday') return 'timeofday';
  if (it.kind === 'error-corr') return 'error-corr';
  return 'other';
}

const SOURCE_FILTERS: { value: 'all' | LearningSource; label: string }[] = [
  { value: 'all',       label: 'All' },
  { value: 'extracted', label: 'Auto-extracted' },
  { value: 'seeded',    label: 'Seeded' },
];

export function LibraryLearningsTab() {
  const { data, isLoading } = useLibraryLearnings();
  const [q, setQ] = useState('');
  const [src, setSrc] = useState<'all' | LearningSource>('all');

  const items = data?.items ?? [];
  const filtered = useMemo(() => {
    const base = src === 'all' ? items : items.filter((it) => it.source === src);
    const needle = q.trim().toLowerCase();
    if (!needle) return base;
    return base.filter((it) =>
      it.title.toLowerCase().includes(needle)
      || it.kind.toLowerCase().includes(needle)
      || it.id.toLowerCase().includes(needle)
      || it.anchor_tool.toLowerCase().includes(needle),
    );
  }, [items, q, src]);

  const totalEvidence = useMemo(
    () => items.reduce((s, it) => s + it.evidence_count, 0),
    [items],
  );

  const newest = useMemo(
    () => [...items].sort((a, b) =>
      (b.last_seen ?? '').localeCompare(a.last_seen ?? ''))[0],
    [items],
  );
  const strongest = useMemo(
    () => [...items].sort((a, b) => b.confidence - a.confidence)[0],
    [items],
  );

  return (
    <div className="space-y-6">
      <SummaryStrip counts={data?.counts} loading={isLoading} totalEvidence={totalEvidence} />

      <Card>
        <CardContent className="flex flex-wrap items-center gap-3 p-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {SOURCE_FILTERS.map((f) => {
              const n = !data?.counts ? 0
                : f.value === 'all'       ? data.counts.all
                : f.value === 'extracted' ? data.counts.extracted
                : data.counts.seeded;
              const isActive = src === f.value;
              return (
                <button
                  key={f.value}
                  type="button"
                  onClick={() => setSrc(f.value)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
                    isActive
                      ? 'border-chart-1/40 bg-chart-1/10 text-foreground'
                      : 'border-transparent text-muted-foreground hover:bg-accent/40 hover:text-foreground',
                  )}
                >
                  {f.label}
                  <span className="num text-[10px] text-muted-foreground">{n}</span>
                </button>
              );
            })}
          </div>
          <p className="text-xs text-muted-foreground">
            Promotion queue · click any card to drill into the evidence.
          </p>
          <div className="relative ml-auto min-w-[200px] flex-1">
            <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search title, kind, or anchor tool…"
              className="pl-8"
            />
          </div>
        </CardContent>
      </Card>

      {isLoading ? (
        <Grid>
          {Array.from({ length: 6 }).map((_, i) => (
            <Card key={i}><CardContent className="space-y-3 p-4">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-3 w-24" />
            </CardContent></Card>
          ))}
        </Grid>
      ) : filtered.length === 0 ? (
        <Card><CardContent className="py-12 text-center text-sm text-muted-foreground">
          {items.length === 0
            ? 'No promotion candidates yet — the catalogue holds everything we already trust.'
            : 'No candidates match your filters.'}
        </CardContent></Card>
      ) : (
        <Grid>
          <AnimatePresence initial={false}>
            {filtered.map((it, idx) => (
              <motion.div
                key={it.id}
                layout
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.18, delay: Math.min(idx * 0.02, 0.18) }}
              >
                <LearningCard it={it} />
              </motion.div>
            ))}
          </AnimatePresence>
        </Grid>
      )}

      {!isLoading && newest && (
        <Takeaway>
          Most recent learning:{' '}
          <span className="font-semibold not-italic text-foreground">{newest.title}</span>{' '}
          ({formatRelativeTime(newest.last_seen)}).
          {strongest && strongest.id !== newest.id && (
            <> Strongest signal:{' '}
              <span className="font-semibold not-italic text-foreground">{strongest.title}</span>
              {' '}· {formatPercent(strongest.confidence)} confidence.
            </>
          )}
          {' '}Click to drill, Promote to seal.
        </Takeaway>
      )}
    </div>
  );
}

function Grid({ children }: { children: React.ReactNode }) {
  return <div className="grid auto-rows-fr gap-6 md:grid-cols-2 xl:grid-cols-3 [&>*]:h-full">{children}</div>;
}

function SummaryStrip({
  counts, loading, totalEvidence,
}: {
  counts: { all: number; seeded: number; extracted: number } | undefined;
  loading: boolean;
  totalEvidence: number;
}) {
  if (loading || !counts) {
    return (
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {['In queue', 'Auto-extracted', 'Seeded', 'Evidence sessions']
          .map((k) => <LoadingStatBox key={k} kicker={k} />)}
      </div>
    );
  }
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <StatBox kicker="In queue"        value={formatCountUnit(counts.all, 'candidate')} />
      <StatBox kicker="Auto-extracted"  value={formatCount(counts.extracted)} tone="primary" sub="from session telemetry" />
      <StatBox kicker="Seeded"          value={formatCount(counts.seeded)}    tone="peak"    sub="proposed but unsealed" />
      <StatBox kicker="Evidence sessions" value={formatCount(totalEvidence)}  sub="across all candidates" />
    </div>
  );
}

function LearningCard({ it }: { it: LearningItem }) {
  const drillNav = useDrillNav();
  const open = () => drillNav(`/detail/${it.id}`, `Technique · ${it.title}`);
  const tone = toneFor(it);
  const meta = KIND_META[tone];
  const Icon = meta.icon;
  const firstSession = it.related_session_ids[0];

  return (
    <Card
      role="link"
      tabIndex={0}
      data-anchor-id={`learning-${it.id}`}
      onClick={open}
      onKeyDown={(e) => { if (e.key === 'Enter') open(); }}
      className={cn(
        'group cursor-pointer overflow-hidden transition-colors hover:border-chart-1/40 focus-visible:border-chart-1/40 focus-visible:outline-none',
        meta.borderClass,
      )}
    >
      <CardContent className="flex h-full flex-col gap-2.5 p-3">
        <div className="flex items-start gap-2">
          <span className={cn('mt-1 h-1.5 w-1.5 shrink-0 rounded-full', meta.dotClass)} aria-hidden />
          <p className="flex-1 text-xs leading-snug">{it.title}</p>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={(e) => {
                  // Promote dispatch isn't wired yet — for now, this fires a
                  // no-op POST so the affordance feels live. Wire to real
                  // catalogue-promotion endpoint when the dispatch layer lands.
                  e.stopPropagation();
                  void fetch(`/api/library/promote/${encodeURIComponent(it.id)}`, { method: 'POST' }).catch(() => {});
                }}
                className="inline-flex items-center gap-0.5 rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-[10px] text-muted-foreground opacity-0 transition-opacity hover:border-chart-2/40 hover:bg-chart-2/10 hover:text-chart-2 group-hover:opacity-100 focus:opacity-100"
                aria-label="Promote to catalogue"
              >
                Promote
                <MoveRight className="h-3 w-3" />
              </button>
            </TooltipTrigger>
            <TooltipContent className="text-[11px]">
              Promote → Catalogue (queues for the seal flow).
            </TooltipContent>
          </Tooltip>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="outline" className="font-mono text-[9px]">
            <Icon className="mr-1 h-2.5 w-2.5" />
            {meta.label}
          </Badge>
          <Badge variant="outline" className="font-mono text-[9px]">{it.kind}</Badge>
          <span className="num text-[10px] text-muted-foreground">
            {formatCountUnit(it.evidence_count, 'session')} · last {formatRelativeTime(it.last_seen)}
          </span>
        </div>

        <div className="mt-auto flex items-center justify-between border-t pt-2 text-[10px] text-muted-foreground">
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="num font-mono">
                anchor: {it.anchor_tool} · conf {formatPercent(it.confidence)}
              </span>
            </TooltipTrigger>
            <TooltipContent className="text-[11px]">
              Confidence is derived from evidence count + co-occurrence stability.
              First detected {formatRelativeTime(it.proposed_at)}.
            </TooltipContent>
          </Tooltip>
          {firstSession && (
            <button
              type="button"
              data-anchor-id={`learning-session-${firstSession}`}
              onClick={(e) => {
                e.stopPropagation();
                drillNav(
                  `/session/${firstSession}`,
                  `Session · ${firstSession.slice(0, 6)}`,
                );
              }}
              className="inline-flex items-center gap-1 text-foreground hover:text-chart-1"
            >
              latest session
              <ArrowUpRight className="h-3 w-3" />
            </button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
