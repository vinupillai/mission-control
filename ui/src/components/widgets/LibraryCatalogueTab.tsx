import { useMemo } from 'react';
import { Receipt, ChevronRight, ExternalLink } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { LoadingState, LoadingStrip } from '@/components/widgets/charter/loading-states';
import { Badge } from '@/components/ui/badge';
import { StatBox } from '@/components/widgets/StatBox';
import { useLibraryOutcomes } from '@/hooks/useApi';
import { useDrillNav } from '@/lib/use-drill-nav';
import { usePreference } from '@/lib/preferences';
import { formatCount, formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { OutcomeRow, OutcomeVerdict, Range } from '@/lib/api';

const RANGES: { value: Range; label: string }[] = [
  { value: '7d',  label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: 'all', label: 'All' },
];

// ─── Plain-English mapping for action verbs + verdicts ────────────────────

const ACTION_KIND_LABEL: Record<string, string> = {
  skill:     'Skill',
  hook:      'Hook',
  agent:     'Sub-agent',
  memory:    'Memory note',
  claude_md: 'Project memory',
  command:   'Slash command',
};

type VerdictMeta = {
  label: string;
  tone: 'positive' | 'destructive' | 'muted' | 'primary';
  badgeClass: string;
  rowClass: string;
  describe: (row: OutcomeRow) => string;
};

const VERDICT_META: Record<OutcomeVerdict, VerdictMeta> = {
  working: {
    label: 'Working',
    tone: 'positive',
    badgeClass: 'border-chart-2/40 bg-chart-2/[0.08] text-chart-2',
    rowClass: 'border-chart-2/30',
    describe: (r) =>
      `Detector signal dropped from ${formatCount(r.signal_pre_14d)} to ${formatCount(r.signal_post_14d)} over the 14 days after install — ${formatCount(Math.abs(r.delta))} fewer fires.`,
  },
  regression: {
    label: 'Regression',
    tone: 'destructive',
    badgeClass: 'border-destructive/40 bg-destructive/[0.08] text-destructive',
    rowClass: 'border-destructive/30',
    describe: (r) =>
      `Detector signal climbed from ${formatCount(r.signal_pre_14d)} to ${formatCount(r.signal_post_14d)} over the 14 days after install — ${formatCount(r.delta)} more fires. Worth investigating.`,
  },
  steady: {
    label: 'Steady',
    tone: 'muted',
    badgeClass: 'border-border bg-muted/30 text-muted-foreground',
    rowClass: 'border-border',
    describe: (r) =>
      `Held flat — ${formatCount(r.signal_pre_14d)} fires before, ${formatCount(r.signal_post_14d)} after. Install didn't move the needle either way.`,
  },
  not_yet_measurable: {
    label: 'Not yet measurable',
    tone: 'muted',
    badgeClass: 'border-chart-1/40 bg-chart-1/[0.06] text-chart-1',
    rowClass: 'border-chart-1/20',
    describe: () =>
      'No detector fires in the 14 days before or after — the signal hasn\'t had a chance to prove or disprove itself yet. Check back when activity picks up.',
  },
  orphaned: {
    label: 'No detector link',
    tone: 'muted',
    badgeClass: 'border-border bg-muted/20 text-muted-foreground',
    rowClass: 'border-border/60',
    describe: () =>
      'No detector pattern was linked at install time, so there\'s no signal to compare against. Common for charter primitives installed manually rather than from a pattern card.',
  },
};

function plural(noun: string, n: number): string {
  if (n === 1) return noun;
  if (noun.endsWith('y')) return noun.slice(0, -1) + 'ies';
  return noun + 's';
}

// ─── Tab body ──────────────────────────────────────────────────────────────

export function LibraryCatalogueTab() {
  const [{ value: range }, setRange] = usePreference('range.library');
  const { data, isLoading } = useLibraryOutcomes(range);

  const items = data?.items ?? [];
  const counts = data?.counts;

  // Pick a "winner" + "loser" to name in the takeaway — the user wants
  // a concrete read, not just aggregate counts.
  const winner = useMemo(
    () => items.find((it) => it.verdict === 'working') ?? null,
    [items],
  );
  const loser = useMemo(
    () => items.find((it) => it.verdict === 'regression') ?? null,
    [items],
  );

  return (
    <div className="space-y-6">
      <Header
        loading={isLoading}
        counts={counts}
        range={range}
        onRange={(v) => setRange({ value: v })}
        winner={winner}
        loser={loser}
      />

      {isLoading ? (
        <LoadingState label="Loading outcome ledger…" height="h-72" />
      ) : items.length === 0 ? (
        <EmptyState range={range} />
      ) : (
        <OutcomeList items={items} />
      )}
    </div>
  );
}

// ─── Header — title, blurb, integrated stats, range tabs ──────────────────

function Header({
  loading, counts, range, onRange, winner, loser,
}: {
  loading: boolean;
  counts?: { all: number; working: number; regression: number; steady: number; not_yet_measurable: number; orphaned: number };
  range: Range;
  onRange: (r: Range) => void;
  winner: OutcomeRow | null;
  loser: OutcomeRow | null;
}) {
  // Takeaway names a concrete winner / loser when present so the strip
  // doesn't read as "0 of 12 working" — it points the user at a row.
  const takeaway = (() => {
    if (loading || !counts) return 'Loading the install history…';
    if (counts.all === 0) {
      return 'Nothing installed yet in this range. Install actions surface here once Mission Control writes them to your harness.';
    }
    const bits: string[] = [];
    if (winner) bits.push(`${winner.display_name} is suppressing the signal it was installed to fix`);
    if (loser)  bits.push(`${loser.display_name} got noisier after install — worth checking`);
    if (bits.length === 0) {
      return `${formatCount(counts.all)} ${plural('install', counts.all)} in range — none have measurable outcome yet. Check back as detector signal accumulates.`;
    }
    return bits.join(' · ') + '.';
  })();

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Receipt className="h-5 w-5 text-muted-foreground" />
          <div>
            <h2 className="text-base font-semibold">Outcomes</h2>
            <p className="text-xs text-muted-foreground">{takeaway}</p>
          </div>
        </div>
        <div className="ml-auto flex items-center gap-3">
          {loading ? <LoadingStrip label="Loading outcomes…" /> : null}
          <Tabs value={range} onValueChange={(v) => onRange(v as Range)}>
            <TabsList className="h-8">
              {RANGES.map((r) => (
                <TabsTrigger key={r.value} value={r.value} className="h-6 px-3 text-xs">{r.label}</TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
      </div>

      {counts ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <StatBox
            kicker="Installs in range"
            value={formatCount(counts.all)}
            tone="primary"
            sub="closing-loop receipts"
          />
          <StatBox
            kicker="Working"
            value={formatCount(counts.working)}
            tone={counts.working > 0 ? 'positive' : 'muted'}
            sub="detector signal dropped"
          />
          <StatBox
            kicker="Need attention"
            value={formatCount(counts.regression)}
            tone={counts.regression > 0 ? 'destructive' : 'muted'}
            sub="signal climbed after install"
          />
          <StatBox
            kicker="Awaiting signal"
            value={formatCount(counts.not_yet_measurable + counts.steady + counts.orphaned)}
            tone="muted"
            sub="held flat or no detector link"
          />
        </div>
      ) : null}
    </div>
  );
}

// ─── List of outcome rows ──────────────────────────────────────────────────

function OutcomeList({ items }: { items: OutcomeRow[] }) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Closing-loop receipts</CardTitle>
        <CardDescription className="text-xs">
          One row per install — what was added, when, and how the detector signal behaved in the 14 days after.
          Working installs lead, then regressions (need attention), then everything else.
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-0">
        <ul className="divide-y rounded-md border">
          {items.map((row) => <OutcomeRowItem key={row.action_id} row={row} />)}
        </ul>
      </CardContent>
    </Card>
  );
}

// ─── One row ──────────────────────────────────────────────────────────────

function OutcomeRowItem({ row }: { row: OutcomeRow }) {
  const drillNav = useDrillNav();
  const meta = VERDICT_META[row.verdict];
  const kindLabel = ACTION_KIND_LABEL[row.kind] ?? row.kind;
  const isUninstalled = row.uninstalled_at != null;

  // Click-through: if there's a linked pattern, drill into the pattern's
  // detail page (real telemetry behind the install). Otherwise route to
  // /actions where the user can inspect the install record itself.
  const onOpen = () => {
    if (row.pattern_id) {
      drillNav(`/patterns/${encodeURIComponent(row.pattern_id)}`, `Outcome · ${row.display_name}`);
    } else {
      drillNav('/actions', `Outcome · ${row.display_name}`);
    }
  };

  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className={cn(
          'flex w-full items-start gap-3 px-3 py-3 text-left transition-colors hover:bg-muted/30 focus-visible:bg-muted/30 focus-visible:outline-none',
          isUninstalled && 'opacity-60',
        )}
      >
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-medium">{row.display_name}</span>
            <span className={cn('rounded-md border px-1.5 py-0.5 text-[10px] uppercase tracking-wider', meta.badgeClass)}>
              {meta.label}
            </span>
            <Badge variant="outline" className="text-[10px]">{kindLabel}</Badge>
            {isUninstalled ? (
              <Badge variant="outline" className="border-muted-foreground/40 text-[10px] text-muted-foreground">
                uninstalled
              </Badge>
            ) : null}
          </div>
          <p className="text-xs leading-snug text-muted-foreground">
            {meta.describe(row)}
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-muted-foreground">
            <span className="num">installed {row.applied_at ? formatRelativeTime(row.applied_at) : '—'}</span>
            {row.pattern_id ? (
              <span className="inline-flex items-center gap-1">
                <ExternalLink className="h-2.5 w-2.5" aria-hidden />
                triggered by detector <code className="font-mono">{row.pattern_id}</code>
              </span>
            ) : (
              <span>installed manually — no detector link</span>
            )}
            {row.target_path ? (
              <span className="num font-mono opacity-70">{row.target_path}</span>
            ) : null}
          </div>
        </div>
        <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground/60" aria-hidden />
      </button>
    </li>
  );
}

function EmptyState({ range }: { range: Range }) {
  return (
    <Card>
      <CardContent className="flex flex-col items-center justify-center gap-3 py-12 text-center">
        <Receipt className="h-6 w-6 text-muted-foreground" />
        <p className="text-sm font-medium">No installs in {range}</p>
        <p className="max-w-md text-xs text-muted-foreground">
          The outcome ledger fills in as Mission Control writes installs to your harness — open a pattern card and click Install,
          or accept a recommendation from a Charter primitive. Each install lands here as a closing-loop receipt with a 14-day
          before/after read on the underlying signal.
        </p>
      </CardContent>
    </Card>
  );
}
