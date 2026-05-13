import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useRouter } from '@tanstack/react-router';
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Repeat,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { ScrollArea, ScrollBar } from '@/components/ui/scroll-area';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { ActionButton } from '@/components/widgets/ActionButton';
import { StatBox } from '@/components/widgets/StatBox';
import { ConfidencePill } from './PatternsBriefing/ConfidencePill';
import { CacheBustView } from './PatternsBriefing/CacheBustView';
import { StuckLoopView } from './PatternsBriefing/StuckLoopView';
import { SkillEmergenceView } from './PatternsBriefing/SkillEmergenceView';
import { InstructionDecayView } from './PatternsBriefing/InstructionDecayView';
import { usePatternsIntelligence } from '@/hooks/useApi';
import {
  formatCost,
  formatCount,
  formatCountUnit,
  formatDuration,
  formatPercent,
  formatRelativeTime,
  formatTokens,
} from '@/lib/format';
import type {
  ActionKind,
  ActionRequest,
  PatternEvidence,
  PatternImpact,
  PatternImpactHorizon,
  PatternIntelligence,
  PatternKind,
  PatternRange,
  SkillEmergenceDetail,
} from '@/lib/api';
import { cn } from '@/lib/utils';

/**
 * Pattern detail — the canonical drill surface for a single forensic pattern.
 * Replaces the cramped `<EvidenceSheet>` overlay with a real route at
 * `/patterns/$id`. Layout: breadcrumb → header (title + Apply CTA) → instance
 * tabs (when applicable) → kind-specific viz → why-this-matters card.
 *
 * Search params:
 *   - `range`    — which range was active in the briefing (default 30d).
 *                   Reused as the React-Query key, so the briefing's cache
 *                   covers this view (no extra request).
 *   - `instance` — selected session_id within the pattern's evidence list.
 *   - `group`    — the action verb tab the briefing was on (used to wire the
 *                   breadcrumb back to the right sub-tab).
 */

const RANGE_FALLBACK: PatternRange = '30d';

export function PatternDetailPage({
  id,
  range,
  instance,
  group,
}: {
  id: string;
  range: PatternRange | undefined;
  instance: string | undefined;
  group: ActionKind | undefined;
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const effectiveRange = range ?? RANGE_FALLBACK;
  const { data, isLoading, isFetching, isError } = usePatternsIntelligence(effectiveRange);

  const pattern = useMemo(
    () => data?.patterns.find((p) => p.id === id) ?? null,
    [data, id],
  );

  // Sort evidence by impact (worst first), then by ts desc as a stable tie-breaker.
  // The first row is the default selection — matches what the briefing-row
  // preview line surfaces. Computed unconditionally (returns [] when pattern
  // is null) so hook order is stable across loading / error / loaded renders.
  const sortedEvidence = useMemo(
    () => (pattern ? sortEvidence(pattern.evidence, pattern.kind) : []),
    [pattern],
  );

  const useTabs = !!pattern && pattern.kind !== 'skill_emergence' && sortedEvidence.length > 1;
  // The tab identity is composite (`session_id::ts`) — each evidence ROW is a
  // distinct loop instance even when the session_id repeats. Older bookmarks
  // pass just `session_id`; we resolve those to the first matching row so
  // links don't 404 silently.
  const activeInstance = useMemo(() => {
    if (!useTabs) return undefined;
    if (instance) {
      const exact = sortedEvidence.find((e) => tabValue(e) === instance);
      if (exact) return tabValue(exact);
      const legacy = sortedEvidence.find((e) => e.session_id === instance);
      if (legacy) return tabValue(legacy);
    }
    const first = sortedEvidence[0];
    return first ? tabValue(first) : undefined;
  }, [instance, sortedEvidence, useTabs]);

  // The breadcrumb's "back to briefing" link should restore whichever group
  // the user came from. Falls back to the recommended-action verb on the
  // pattern itself, then to a sane default per kind. The new 'review'
  // verb (instruction_decay) doesn't map to a briefing tab, so we skip
  // it — the kind default takes over.
  const actionKindForGroup =
    pattern?.recommended_action?.kind && pattern.recommended_action.kind !== 'review'
      ? (pattern.recommended_action.kind as ActionKind)
      : undefined;
  const resolvedGroup: ActionKind = group
    ?? actionKindForGroup
    ?? (pattern ? defaultGroupForKind(pattern.kind) : 'hook');

  const goBackToLibrary = () =>
    navigate({
      to: '/library',
      search: { tab: 'patterns', group: resolvedGroup } as never,
    });

  const goBack = () => {
    if (window.history.length > 1) router.history.back();
    else goBackToLibrary();
  };

  if (isError) {
    return (
      <div className="space-y-6">
        <BackButton onClick={goBack} />
        <Card>
          <CardHeader>
            <CardTitle>Pattern not found</CardTitle>
            <CardDescription className="num text-xs">{id}</CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }
  // Show the layout-shaped skeleton while:
  //   • the first request is in flight (no data anywhere), OR
  //   • we have data but the requested pattern isn't in it AND a fetch is
  //     still in progress (the user may have arrived via a deep link whose
  //     range doesn't match the placeholder data carried over from elsewhere
  //     — wait for the fetch to settle before rendering "not in window").
  if (isLoading || !data) return <Loading onBack={goBack} />;
  if (!pattern && isFetching) return <Loading onBack={goBack} />;
  if (!pattern) {
    return (
      <div className="space-y-6">
        <BackButton onClick={goBack} />
        <Card>
          <CardHeader>
            <CardTitle>Pattern not in this window</CardTitle>
            <CardDescription className="text-xs">
              Pattern <span className="font-mono">{id}</span> isn’t present in
              the <span className="font-mono">{effectiveRange}</span> intelligence
              cache. The detector may have rotated it out, or the range is wrong.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="outline" size="sm" onClick={goBackToLibrary}>
              Back to patterns briefing
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const tone = TONE[pattern.kind];

  const onInstanceChange = (value: string) => {
    navigate({
      to: '/patterns/$id',
      params: { id: pattern.id },
      search: {
        range: effectiveRange,
        instance: value,
        group: resolvedGroup,
      } as never,
    });
  };

  return (
    <div className="min-w-0 space-y-6">
      <BreadcrumbBar pattern={pattern} group={resolvedGroup} />

      <HeaderCard
        pattern={pattern}
        tone={tone}
      />

      {useTabs && (
        <InstanceTabs
          evidence={sortedEvidence}
          kind={pattern.kind}
          active={activeInstance}
          onChange={onInstanceChange}
        >
          <KindBody pattern={pattern} instance={activeInstance} range={effectiveRange} />
        </InstanceTabs>
      )}

      {!useTabs && (
        <div className="min-w-0">
          <KindBody pattern={pattern} instance={activeInstance} range={effectiveRange} />
        </div>
      )}

      <WhyThisMattersCard pattern={pattern} />
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Breadcrumb — Library · Patterns · {Group} · {Title}. The first three are
// links back to the briefing tab; the last is plain text.

function BreadcrumbBar({
  pattern,
  group,
}: {
  pattern: PatternIntelligence;
  group: ActionKind;
}) {
  return (
    <Breadcrumb>
      <BreadcrumbList>
        <BreadcrumbItem>
          <BreadcrumbLink asChild>
            <Link to="/library" search={{ tab: 'patterns' } as never}>
              Library
            </Link>
          </BreadcrumbLink>
        </BreadcrumbItem>
        <BreadcrumbSeparator>
          <ChevronRight />
        </BreadcrumbSeparator>
        <BreadcrumbItem>
          <BreadcrumbLink asChild>
            <Link to="/library" search={{ tab: 'patterns' } as never}>
              Patterns
            </Link>
          </BreadcrumbLink>
        </BreadcrumbItem>
        <BreadcrumbSeparator>
          <ChevronRight />
        </BreadcrumbSeparator>
        <BreadcrumbItem>
          <BreadcrumbLink asChild>
            <Link
              to="/library"
              search={{ tab: 'patterns', group } as never}
            >
              {GROUP_LABEL[group]}
            </Link>
          </BreadcrumbLink>
        </BreadcrumbItem>
        <BreadcrumbSeparator>
          <ChevronRight />
        </BreadcrumbSeparator>
        <BreadcrumbItem>
          <BreadcrumbPage className="truncate font-normal text-foreground">
            {pattern.title}
          </BreadcrumbPage>
        </BreadcrumbItem>
      </BreadcrumbList>
    </Breadcrumb>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Header card — kicker + confidence + impact + title + counterfactual + Apply
// CTA pinned to the right. Apply is always visible above the fold. The
// action-kind badge (HOOK/SKILL/MEMORY) sits next to the kicker, and a
// 3-tile metric strip + italic action-description line absorb the rest of
// the unique metadata that previously lived in the deleted recommended-action
// card. No data on this page is duplicated.

function HeaderCard({
  pattern,
  tone,
}: {
  pattern: PatternIntelligence;
  tone: ToneDef;
}) {
  const action = pattern.recommended_action;
  const tiles = headerTiles(pattern);
  return (
    <Card className="min-w-0">
      <CardHeader className="flex flex-col gap-3 space-y-0 p-5 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0 flex-1 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className={cn('flex h-3.5 w-3.5 items-center justify-center', tone.iconClass)}>
              {tone.icon}
            </span>
            <span className={cn('text-[10px] uppercase tracking-wider', tone.iconClass)}>
              {tone.label}
            </span>
            {action && (
              <Badge
                variant="secondary"
                className="num shrink-0 text-[10px] uppercase tracking-wider"
              >
                {action.kind === 'review' ? 'review' : ACTION_KIND_LABEL[action.kind]}
              </Badge>
            )}
            <ConfidencePill confidence={pattern.confidence} />
            <span className="ml-1 flex items-baseline gap-1.5">
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                {pattern.impact.kind === 'cost'
                  ? 'Recoverable'
                  : pattern.impact.kind === 'time'
                    ? 'Time burned'
                    : 'Errors'}
              </span>
              <span
                className={cn(
                  'num text-lg font-semibold tabular-nums',
                  pattern.impact.kind === 'cost'
                    ? 'text-chart-5'
                    : pattern.impact.kind === 'time'
                      ? 'text-chart-1'
                      : 'text-destructive',
                )}
              >
                {formatHeroImpact(pattern.impact)}
              </span>
            </span>
          </div>
          <CardTitle className="truncate text-xl sm:text-2xl font-semibold tracking-tight">
            {pattern.title}
          </CardTitle>
          <CardDescription className="text-sm">
            {pattern.impact.counterfactual}
          </CardDescription>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {tiles.map((t, i) => (
              <StatBox
                key={i}
                kicker={t.kicker}
                value={t.value}
                sub={t.sub}
                tone={t.tone}
              />
            ))}
          </div>
          {action && (
            <p className="text-xs italic text-muted-foreground">
              {action.description}
            </p>
          )}
        </div>
        <div className="shrink-0 self-start">
          <ApplyCTA pattern={pattern} />
        </div>
      </CardHeader>
    </Card>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// headerTiles — per-kind 3-metric strip. Picks supplementary numbers (NOT the
// hero impact, which lives in the identity row) so the strip and the hero
// don't duplicate each other. Falls back to "—" when a field is missing so
// the grid shape stays uniform.

type HeaderTile = {
  kicker: string;
  value: string;
  sub: string;
  tone: 'default' | 'primary' | 'positive' | 'peak' | 'muted';
};

function headerTiles(pattern: PatternIntelligence): HeaderTile[] {
  const sessionsCount = scopeSessionCount(pattern);

  if (pattern.kind === 'cache_bust') {
    // The detector's confidence_factors text carries the full-cluster total
    // ("6,272,857 cache-create tokens attributed"). Evidence rows are capped
    // at 8, so summing them is a lower bound — prefer the factor text and
    // fall back to the row sum when the line is absent.
    const tokensRecoverable = (() => {
      for (const f of pattern.confidence_factors) {
        const m = f.match(/([\d,]+)\s+cache-create tokens/i);
        if (m) return parseInt(m[1].replace(/,/g, ''), 10);
      }
      return pattern.evidence.reduce(
        (s, e) => s + ((e.detail as { tokens?: number }).tokens ?? 0),
        0,
      );
    })();
    const probe = noisePatternLabel(pattern);
    return [
      {
        kicker: 'Sessions affected',
        value: formatCount(sessionsCount),
        sub: 'where this pattern fires',
        tone: 'primary',
      },
      {
        kicker: 'Tokens recoverable',
        value: tokensRecoverable > 0 ? formatTokens(tokensRecoverable) : '—',
        sub: tokensRecoverable > 0 ? 'across detected occurrences' : 'no token data',
        tone: 'peak',
      },
      {
        kicker: 'Noise pattern',
        value: probe.label,
        sub: probe.sub,
        tone: 'default',
      },
    ];
  }

  if (pattern.kind === 'skill_emergence') {
    const occurrences = (() => {
      const m = pattern.title.match(/\(×(\d+)\)/);
      if (m) return parseInt(m[1], 10);
      for (const e of pattern.evidence) {
        const d = e.detail as SkillEmergenceDetail;
        if (Array.isArray(d.firing_timestamps) && d.firing_timestamps.length > 0) {
          return d.firing_timestamps.length;
        }
      }
      return pattern.evidence.length;
    })();
    return [
      {
        kicker: 'Occurrences',
        value: formatCount(occurrences),
        sub: 'in the active range',
        tone: 'primary',
      },
      {
        kicker: 'Sessions',
        value: formatCount(sessionsCount),
        sub: 'where this sequence fired',
        tone: 'default',
      },
      {
        kicker: 'Time per use',
        value: '~30 s',
        sub: 'estimated saving when sealed',
        tone: 'positive',
      },
    ];
  }

  // stuck_loop — "N loop instances" in confidence_factors is the cluster
  // total (across all detected loops, not just the 8-row evidence sample).
  // Each evidence row's `detail.count` is the *length* of that one loop run,
  // so summing detail.count would conflate length with frequency. Prefer the
  // factor text; fall back to evidence-row count when missing.
  const loopInstances = (() => {
    for (const f of pattern.confidence_factors) {
      const m = f.match(/(\d+)\s+loop instances?/i);
      if (m) return parseInt(m[1], 10);
    }
    return pattern.evidence.length;
  })();
  const breakout = mostCommonBreakout(pattern);
  return [
    {
      kicker: 'Occurrences',
      value: loopInstances > 0 ? formatCount(loopInstances) : '—',
      sub: loopInstances > 0 ? 'loop firings detected' : 'no loop data',
      tone: 'primary',
    },
    {
      kicker: 'Sessions',
      value: formatCount(sessionsCount),
      sub: 'where this loop appeared',
      tone: 'default',
    },
    {
      kicker: 'Breakout move',
      value: breakout ?? '—',
      sub: breakout ? 'what unstuck similar sessions' : 'no breakout observed',
      tone: 'positive',
    },
  ];
}

/** Cache_bust evidence carries the noise probe id — map it to a human label
 *  with a short qualifier. Falls back to the raw probe id, then to "regex
 *  match" when nothing is known. */
function noisePatternLabel(pattern: PatternIntelligence): { label: string; sub: string } {
  const probe = (() => {
    for (const e of pattern.evidence) {
      const d = e.detail as { probe?: string };
      if (typeof d.probe === 'string' && d.probe.length > 0) return d.probe;
    }
    return null;
  })();
  if (!probe) return { label: 'regex match', sub: 'detector noise probe' };
  const labels: Record<string, { label: string; sub: string }> = {
    'iso-timestamp':   { label: 'ISO timestamps',  sub: 'YYYY-MM-DDThh:mm:ss' },
    'clock-timestamp': { label: 'Clock stamps',    sub: '[HH:MM:SS]' },
    'epoch-mtime':     { label: 'Epoch mtime',     sub: 'mtime=<unix>' },
    'hex-id-32':       { label: 'Long hex IDs',    sub: '32–40 char hashes' },
    'uuid-v4':         { label: 'UUIDs',           sub: 'v4 GUID format' },
    'abs-user-path':   { label: 'User paths',      sub: '/Users/<name>/…' },
    'size-bytes':      { label: 'Variable sizes',  sub: 'KB/MB/GB byte counts' },
  };
  return labels[probe] ?? { label: probe, sub: 'detector noise probe' };
}

/** Stuck-loop evidence carries `breakout_tool` per row — pick the most common
 *  non-null value across the sample. Returns null when no breakout was ever
 *  observed (e.g., every loop ended with the session itself). */
function mostCommonBreakout(pattern: PatternIntelligence): string | null {
  const tally = new Map<string, number>();
  for (const e of pattern.evidence) {
    const t = (e.detail as { breakout_tool?: string | null }).breakout_tool;
    if (t) tally.set(t, (tally.get(t) ?? 0) + 1);
  }
  let best: { tool: string; n: number } | null = null;
  for (const [tool, n] of tally) {
    if (!best || n > best.n) best = { tool, n };
  }
  return best?.tool ?? null;
}

// ────────────────────────────────────────────────────────────────────────────
// Instance tabs — one tab per recorded evidence row. Tab body is whatever the
// kind-specific viz renders for that selected instance. Only used when there
// are 2+ evidence rows AND the kind benefits from a per-instance switcher
// (cache_bust, stuck_loop). skill_emergence shares all evidence at once.

function InstanceTabs({
  evidence,
  kind,
  active,
  onChange,
  children,
}: {
  evidence: PatternEvidence[];
  kind: PatternKind;
  active: string | undefined;
  onChange: (value: string) => void;
  children: React.ReactNode;
}) {
  const value = active ?? (evidence[0] ? tabValue(evidence[0]) : '');
  const activeIdx = Math.max(0, evidence.findIndex((e) => tabValue(e) === value));
  return (
    <Tabs value={value} onValueChange={(v) => onChange(v)} className="min-w-0">
      <div className="min-w-0 space-y-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
            Instances
          </span>
          <span className="num text-[10px] tabular-nums text-muted-foreground">
            instance {activeIdx + 1} of {evidence.length}
          </span>
        </div>
        <ScrollableTabStrip>
          <TabsList className="inline-flex h-auto w-max flex-nowrap gap-1 bg-transparent p-0">
            {evidence.map((e) => (
              <TabsTrigger
                key={tabValue(e)}
                value={tabValue(e)}
                className={cn(
                  'h-auto shrink-0 gap-2 whitespace-nowrap rounded-md border border-border bg-card px-3 py-2 text-left text-muted-foreground transition-colors',
                  'hover:text-foreground',
                  'data-[state=active]:bg-chart-1/10 data-[state=active]:text-chart-1',
                  'data-[state=active]:ring-1 data-[state=active]:ring-chart-1/40',
                  'data-[state=active]:shadow-none',
                )}
              >
                <span className="num shrink-0 font-mono text-[10px] tabular-nums">
                  {e.session_id.slice(0, 8)}
                </span>
                <span className="num shrink-0 text-[11px] tabular-nums">
                  {instanceTabSummary(kind, e)}
                </span>
              </TabsTrigger>
            ))}
          </TabsList>
        </ScrollableTabStrip>
      </div>
      <TabsContent value={value} className="mt-4 min-w-0">
        {children}
      </TabsContent>
    </Tabs>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// ScrollableTabStrip — wraps the shadcn `<ScrollArea>` with floating chevron
// affordances on overflow. Chevrons fade in only when the strip actually
// overflows; left/right hide individually at scroll boundaries. Edge gradient
// masks soften the clip under each chevron.

function ScrollableTabStrip({ children }: { children: React.ReactNode }) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [overflows, setOverflows] = useState(false);
  const [atStart, setAtStart] = useState(true);
  const [atEnd, setAtEnd] = useState(true);

  useEffect(() => {
    // Radix ScrollArea exposes the scrollable element as
    // `[data-radix-scroll-area-viewport]` inside the wrapper. We resolve it
    // once mounted and observe scroll + size changes from there.
    const root = viewportRef.current;
    if (!root) return;
    const viewport = root.querySelector<HTMLDivElement>(
      '[data-radix-scroll-area-viewport]',
    );
    if (!viewport) return;

    const update = () => {
      const { scrollLeft, scrollWidth, clientWidth } = viewport;
      const overflow = scrollWidth > clientWidth + 1;
      setOverflows(overflow);
      setAtStart(scrollLeft <= 0);
      setAtEnd(scrollLeft + clientWidth >= scrollWidth - 1);
    };

    update();
    viewport.addEventListener('scroll', update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(viewport);
    // The inner content (TabsList) drives scrollWidth; observe its first
    // child too so adding/removing tabs recomputes overflow.
    const inner = viewport.firstElementChild;
    if (inner) ro.observe(inner);
    window.addEventListener('resize', update);

    return () => {
      viewport.removeEventListener('scroll', update);
      ro.disconnect();
      window.removeEventListener('resize', update);
    };
  }, []);

  const scrollBy = (delta: number) => {
    const root = viewportRef.current;
    if (!root) return;
    const viewport = root.querySelector<HTMLDivElement>(
      '[data-radix-scroll-area-viewport]',
    );
    viewport?.scrollBy({ left: delta, behavior: 'smooth' });
  };

  const showLeft = overflows && !atStart;
  const showRight = overflows && !atEnd;

  return (
    <div className="relative min-w-0">
      <ScrollArea ref={viewportRef} className="w-full">
        {children}
        <ScrollBar orientation="horizontal" />
      </ScrollArea>

      {/* Edge fades — only render alongside their chevron so non-overflowing
          strips stay flat. */}
      {showLeft && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-y-0 left-0 z-[5] w-8 bg-gradient-to-r from-background to-transparent"
        />
      )}
      {showRight && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-y-0 right-0 z-[5] w-8 bg-gradient-to-l from-background to-transparent"
        />
      )}

      <Button
        type="button"
        variant="outline"
        size="icon"
        onClick={() => scrollBy(-200)}
        aria-label="Scroll instances left"
        tabIndex={showLeft ? 0 : -1}
        className={cn(
          'absolute left-1 top-1/2 z-10 h-6 w-6 -translate-y-1/2 rounded-full',
          'bg-background/70 backdrop-blur-sm transition-opacity duration-150',
          showLeft ? 'opacity-100' : 'pointer-events-none opacity-0',
        )}
      >
        <ChevronLeft className="h-3.5 w-3.5" />
      </Button>
      <Button
        type="button"
        variant="outline"
        size="icon"
        onClick={() => scrollBy(200)}
        aria-label="Scroll instances right"
        tabIndex={showRight ? 0 : -1}
        className={cn(
          'absolute right-1 top-1/2 z-10 h-6 w-6 -translate-y-1/2 rounded-full',
          'bg-background/70 backdrop-blur-sm transition-opacity duration-150',
          showRight ? 'opacity-100' : 'pointer-events-none opacity-0',
        )}
      >
        <ChevronRight className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}

/** Composite value for a single evidence row — distinguishes multiple loop
 * instances within the same session_id. */
function tabValue(e: PatternEvidence): string {
  return `${e.session_id}::${e.ts}`;
}

function instanceTabSummary(kind: PatternKind, e: PatternEvidence): string {
  if (kind === 'stuck_loop') {
    const d = e.detail as {
      count?: number;
      duration_ms?: number;
      breakout_tool?: string | null;
    };
    const bits: string[] = [];
    if (d.count != null && d.duration_ms != null) {
      bits.push(`${d.count}× over ${formatDuration(d.duration_ms)}`);
    }
    if (d.breakout_tool) bits.push(`breaks via ${d.breakout_tool}`);
    return bits.join(' · ') || formatRelativeTime(e.ts);
  }
  if (kind === 'cache_bust') {
    const d = e.detail as { tokens?: number };
    if (d.tokens != null) return `${formatTokensInline(d.tokens)} cache-create · ${formatRelativeTime(e.ts)}`;
    return formatRelativeTime(e.ts);
  }
  return formatRelativeTime(e.ts);
}

function formatTokensInline(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2)} k`;
  return n.toLocaleString();
}

// ────────────────────────────────────────────────────────────────────────────
// Kind-specific body — dispatches to the existing viz components. Each viz
// has been adapted to accept `instance` from its parent and to drop its
// internal session-list switcher in favour of the route-level tabs.

function KindBody({
  pattern,
  instance,
  range,
}: {
  pattern: PatternIntelligence;
  instance: string | undefined;
  range: PatternRange;
}) {
  if (pattern.kind === 'cache_bust') {
    return <CacheBustView pattern={pattern} instance={instance} />;
  }
  if (pattern.kind === 'stuck_loop') {
    return <StuckLoopView pattern={pattern} instance={instance} />;
  }
  if (pattern.kind === 'instruction_decay') {
    return <InstructionDecayView pattern={pattern} />;
  }
  return <SkillEmergenceView pattern={pattern} range={range} />;
}

// ────────────────────────────────────────────────────────────────────────────
// Why-this-matters card — three interactive visualisations:
//   1. Signal-strength gauge   (confidence + factor breakdown on hover)
//   2. Counterfactual impact   (cumulative actual vs counterfactual line)
//   3. Scope distribution      (sessions-affected dot grid OR arg-shape stack
//                               for skill_emergence)
// The card replaces the prior text-bullet layout; tone tracks pattern kind so
// each viz inherits the colour the briefing already uses.

function WhyThisMattersCard({ pattern }: { pattern: PatternIntelligence }) {
  return (
    <Card className="min-w-0">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Why this matters</CardTitle>
        <CardDescription className="text-xs">
          The case for applying this fix.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <TooltipProvider delayDuration={80}>
          <div className="grid grid-cols-1 items-stretch gap-3 md:grid-cols-3">
            <SignalStrength pattern={pattern} />
            <CounterfactualImpact pattern={pattern} />
            <ScopeDistribution pattern={pattern} />
          </div>
        </TooltipProvider>
      </CardContent>
    </Card>
  );
}

/** Authoritative scope count. Used by `<RankedSessionList>` and the page
 * header. Prefers the detector's `confidence_factors` text ("N affected
 * sessions" for cache_bust/stuck_loop; "N sessions show the pattern" for
 * skill_emergence). Falls back to distinct evidence session_ids when nothing
 * matches — evidence is capped at 8 rows so this is a lower bound. */
function scopeSessionCount(pattern: PatternIntelligence): number {
  for (const f of pattern.confidence_factors) {
    const m =
      f.match(/(\d+)\s+affected sessions?/i) ??
      f.match(/(\d+)\s+sessions?\s+show/i);
    if (m) return parseInt(m[1], 10);
  }
  return new Set(pattern.evidence.map((e) => e.session_id)).size;
}

// ────────────────────────────────────────────────────────────────────────────
// Visualisation 1 — "Is this a real pattern?"
// Each detector signal becomes a checklist row with a green tick — concrete,
// scannable proof beats an abstract gauge. Confidence percentage demoted to a
// pill in the header. Footer gives detection age.

function SignalStrength({ pattern }: { pattern: PatternIntelligence }) {
  const tone = VIZ_TONE[pattern.kind];
  const pct = formatPercent(pattern.confidence);
  const factors = pattern.confidence_factors;
  const detectorLabel = DETECTOR_LABEL[pattern.kind];

  return (
    <VizFrame
      label="Is this a real pattern?"
      kicker="Signal strength"
      headerExtra={
        <Badge
          variant="secondary"
          className={cn('num shrink-0 text-[10px] tabular-nums', tone.text)}
        >
          {pct}
        </Badge>
      }
      footer={`detected ${formatRelativeTime(pattern.detected_at)}`}
      align="start"
    >
      {factors.length === 0 ? (
        <div className="rounded-md border border-dashed border-border/60 px-3 py-4 text-center text-[11px] text-muted-foreground">
          No detector signals captured.
        </div>
      ) : (
        <ul className="w-full space-y-1.5">
          <li className="text-[10px] uppercase tracking-wider text-muted-foreground/80">
            {detectorLabel}
          </li>
          {factors.map((f, i) => {
            const parsed = parseFactorLine(f);
            return (
              <li
                key={i}
                className="flex items-start gap-2 text-[11px] leading-snug text-foreground/90"
              >
                <Check
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-chart-2"
                  aria-hidden
                />
                <span className="num tabular-nums">
                  {parsed.metric && (
                    <span className="font-semibold">{parsed.metric}</span>
                  )}
                  {parsed.metric && parsed.descriptor && (
                    <span className="text-muted-foreground"> · </span>
                  )}
                  {parsed.descriptor && <span>{parsed.descriptor}</span>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </VizFrame>
  );
}

/** Detector lines come in shapes like:
 *   "8 affected sessions"
 *   "6,272,857 cache-create tokens attributed"
 *   "p<0.01 baseline deviation"
 *   "regex match: iso-timestamp"
 *  Split a leading metric (number / p-value / short token) from the
 *  human descriptor so the row reads "<bold metric> · <descriptor>".
 *  Falls back to the raw string when no obvious metric prefix exists. */
function parseFactorLine(s: string): { metric: string | null; descriptor: string } {
  const trimmed = s.trim();
  // Pattern: leading numeric (with optional comma grouping + suffix) then descriptor.
  const numericLead = trimmed.match(
    /^(\d[\d,]*(?:\.\d+)?\s*(?:k|M|B|%|×|x)?)\s+(.+)$/i,
  );
  if (numericLead) {
    return { metric: numericLead[1], descriptor: numericLead[2] };
  }
  // p<0.01, p=0.05, etc.
  const pValue = trimmed.match(/^(p\s*[<>=]\s*[\d.]+)\s+(.+)$/i);
  if (pValue) return { metric: pValue[1], descriptor: pValue[2] };
  // "regex match: iso-timestamp" → metric = "regex match", descriptor = remainder
  const colon = trimmed.match(/^([^:]{1,18}):\s*(.+)$/);
  if (colon) return { metric: colon[1], descriptor: colon[2] };
  return { metric: null, descriptor: trimmed };
}

const DETECTOR_LABEL: Record<PatternKind, string> = {
  cache_bust: 'Cache-leak detector — signals checked',
  stuck_loop: 'Loop detector — signals checked',
  skill_emergence: 'Skill detector — signals checked',
  instruction_decay: 'Instruction-decay auditor — judgment factors',
};

// ────────────────────────────────────────────────────────────────────────────
// Visualisation 2 — "What does this cost?"
// Forensic micro-narrative: actual historical waste, then a before-vs-after
// stacked bar comparison so the savings delta is the visual lede.

function CounterfactualImpact({ pattern }: { pattern: PatternIntelligence }) {
  const tone = VIZ_TONE[pattern.kind];
  const beforeLabel = formatHeroImpact(pattern.impact);
  const afterLabel = pattern.impact.kind === 'cost' ? formatCost(0) : '0';
  const horizonLabel = HORIZON_LABEL[pattern.impact.horizon];

  // Earliest evidence ts → "since YYYY-MM-DD". Fall back to detected_at.
  const sinceIso = useMemo(() => {
    let earliest: number | null = null;
    for (const e of pattern.evidence) {
      const t = Date.parse(e.ts);
      if (!Number.isNaN(t) && (earliest === null || t < earliest)) earliest = t;
    }
    if (pattern.kind === 'skill_emergence') {
      for (const t of firingTimestamps(pattern)) {
        const ms = Date.parse(t);
        if (!Number.isNaN(ms) && (earliest === null || ms < earliest)) {
          earliest = ms;
        }
      }
    }
    return earliest != null
      ? new Date(earliest).toISOString()
      : pattern.detected_at;
  }, [pattern]);

  const sinceLabel = useMemo(() => {
    const d = new Date(sinceIso);
    return Number.isNaN(d.getTime()) ? '—' : localDayKey(d);
  }, [sinceIso]);

  // The hero figure already lives in the page header AND `impact.counterfactual`
  // appears there as the description. This column re-frames the same fact as
  // a before/after VISUAL — the bars carry the story. The Today bar's inline
  // label is the only place the dollar figure repeats, and it's load-bearing
  // for the bar's meaning (without it the row says "today: a bar"). The
  // counterfactual sentence is intentionally not repeated.
  return (
    <VizFrame
      label="What does this cost?"
      kicker="Counterfactual impact"
      footer={`since ${sinceLabel} · ${horizonLabel}`}
      align="start"
    >
      <BeforeAfterBars
        beforeLabel={beforeLabel}
        afterLabel={afterLabel}
        tone={tone}
      />
    </VizFrame>
  );
}

/** Two horizontal bars stacked vertically. Top bar = current waste rendered
 *  full-width in the kind's tone; bottom bar = fix-applied baseline rendered
 *  as a 1px chart-2 line at zero. Inline labels carry both the role and the
 *  value so no separate legend is needed (DNA 15a). */
function BeforeAfterBars({
  beforeLabel,
  afterLabel,
  tone,
}: {
  beforeLabel: string;
  afterLabel: string;
  tone: VizTone;
}) {
  return (
    <div className="space-y-2">
      <div className="space-y-1">
        <div className="flex items-baseline justify-between text-[10px] uppercase tracking-wider text-muted-foreground">
          <span>Today</span>
          <span className={cn('num font-semibold tabular-nums', tone.text)}>
            {beforeLabel}
          </span>
        </div>
        <div className="h-3 w-full overflow-hidden rounded-sm bg-muted/40">
          <div className={cn('h-full w-full rounded-sm', tone.bg)} />
        </div>
      </div>
      <div className="space-y-1">
        <div className="flex items-baseline justify-between text-[10px] uppercase tracking-wider text-muted-foreground">
          <span>After fix</span>
          <span className="num font-semibold tabular-nums text-chart-2">
            {afterLabel}
          </span>
        </div>
        <div className="relative h-3 w-full overflow-hidden rounded-sm bg-muted/40">
          {/* Single 2px sliver at the left edge as the "near-zero" baseline. */}
          <div className="absolute inset-y-0 left-0 w-[2px] rounded-sm bg-chart-2" />
        </div>
      </div>
    </div>
  );
}

const HORIZON_LABEL: Record<PatternImpactHorizon, string> = {
  day: 'last 24 hours',
  week: 'last 7 days',
  month: 'last 30 days',
  historical: 'historical total',
};

// ────────────────────────────────────────────────────────────────────────────
// Visualisation 3 — Scope / distribution.
// Two flavours, picked by kind:
//   • cache_bust / stuck_loop → affected-sessions dot grid (waffle).
//   • skill_emergence         → arg-shape distribution per slot.

function ScopeDistribution({ pattern }: { pattern: PatternIntelligence }) {
  if (pattern.kind === 'skill_emergence') {
    return <ArgShapeDistribution pattern={pattern} />;
  }
  return <RankedSessionList pattern={pattern} />;
}

/** Per-session aggregation derived from the evidence sample. Sums occurrences
 *  per session_id, picks the latest timestamp, and prefers the project label
 *  from the most recent evidence row that carried one. Sorted by occurrence
 *  count (desc) so callers can `slice(0, K)` for the top-K. */
type ScopeRow = {
  sessionId: string;
  project: string | null;
  count: number;
  lastTs: string;
};

function aggregateScopeRows(pattern: PatternIntelligence): ScopeRow[] {
  const map = new Map<string, ScopeRow>();
  for (const e of pattern.evidence) {
    const detail = e.detail as { project?: string | null; count?: number };
    // For stuck_loop, evidence rows carry an aggregate `count` per session;
    // for cache_bust each row is one occurrence (count = 1). Falling back to
    // 1 when absent keeps both detector shapes honest.
    const occurrences = typeof detail.count === 'number' ? detail.count : 1;
    const prev = map.get(e.session_id);
    const project = detail.project ?? prev?.project ?? null;
    const next: ScopeRow = prev
      ? {
          ...prev,
          project: project ?? prev.project,
          count: prev.count + occurrences,
          lastTs: Date.parse(e.ts) > Date.parse(prev.lastTs) ? e.ts : prev.lastTs,
        }
      : { sessionId: e.session_id, project, count: occurrences, lastTs: e.ts };
    map.set(e.session_id, next);
  }
  return Array.from(map.values()).sort((a, b) => b.count - a.count);
}

// ────────────────────────────────────────────────────────────────────────────
// Scope viz — ranked session list. Replaces the prior 3-mode dispatcher
// (single card / waffle / density bar) which mis-fired at low N (giant bars
// for N=2) and went abstract at high N (cells without meaning). A ranked list
// scales cleanly across N=1, 3, 12, 50: the user always sees concrete sessions
// with project / id / occurrence count / last-seen, plus a one-line
// concentration insight that varies by data shape.

const RANKED_LIST_TOP = 8;

function RankedSessionList({ pattern }: { pattern: PatternIntelligence }) {
  const tone = VIZ_TONE[pattern.kind];
  const totalAffected = useMemo(() => scopeSessionCount(pattern), [pattern]);
  const rows = useMemo(() => aggregateScopeRows(pattern), [pattern]);

  // Distinct projects across the sample. Used by the "across K projects"
  // insight branch — the count comes from the sampled rows, not the
  // (capped) evidence list.
  const distinctProjects = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) if (r.project) set.add(r.project);
    return set.size;
  }, [rows]);

  const insight = useMemo(
    () =>
      buildConcentrationInsight({
        totalAffected,
        rows,
        distinctProjects,
      }),
    [totalAffected, rows, distinctProjects],
  );

  const visible = rows.slice(0, RANKED_LIST_TOP);
  const overflow = Math.max(0, totalAffected - visible.length);
  const footer = `affected sessions: ${formatCount(totalAffected)}`;

  return (
    <VizFrame
      label="Where does this happen?"
      kicker="Scope"
      footer={footer}
      align="start"
    >
      {totalAffected === 0 || rows.length === 0 ? (
        <div className="w-full rounded-md border border-dashed border-border/60 px-3 py-4 text-center text-[11px] text-muted-foreground">
          No affected sessions.
        </div>
      ) : (
        <div className="w-full space-y-2">
          <p className="text-[11px] leading-snug text-muted-foreground">
            {insight}
          </p>
          <ul className="space-y-1">
            {visible.map((row) => (
              <RankedSessionRow key={row.sessionId} row={row} tone={tone} />
            ))}
          </ul>
          {overflow > 0 && (
            <p className="num pt-0.5 text-[10px] tabular-nums text-muted-foreground">
              + {formatCount(overflow)} more{' '}
              {overflow === 1 ? 'session' : 'sessions'}
              {distinctProjects > 1
                ? ` in ${formatCount(distinctProjects)} total projects`
                : ''}
            </p>
          )}
        </div>
      )}
    </VizFrame>
  );
}

function RankedSessionRow({ row, tone }: { row: ScopeRow; tone: VizTone }) {
  const projectLabel = row.project ? shortProject(row.project) : null;
  const truncatedProject = projectLabel
    ? projectLabel.length > 24
      ? `${projectLabel.slice(0, 23)}…`
      : projectLabel
    : null;
  const idPrefix = row.sessionId.slice(0, 8);
  const lastSeen = row.lastTs ? formatRelativeTime(row.lastTs) : '—';
  return (
    <li>
      <button
        type="button"
        onClick={() =>
          window.open(
            `/sessions/${encodeURIComponent(row.sessionId)}`,
            '_blank',
            'noopener,noreferrer',
          )
        }
        className="group flex w-full items-center gap-2 rounded-md border border-transparent bg-muted/15 px-2 py-1.5 text-left transition-colors hover:border-foreground/20 hover:bg-muted/30"
        aria-label={`Open replay for session ${idPrefix}`}
      >
        <span
          className={cn('h-7 w-[3px] shrink-0 rounded-sm', tone.bg)}
          aria-hidden
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium text-foreground">
            {truncatedProject ?? idPrefix}
          </span>
          {truncatedProject && (
            <span className="num font-mono text-[11px] tabular-nums text-muted-foreground">
              {idPrefix}
            </span>
          )}
        </div>
        <div className="flex shrink-0 flex-col items-end">
          <span className="num text-sm font-semibold tabular-nums text-foreground">
            {formatCount(row.count)}×
          </span>
          <span className="num text-[11px] tabular-nums text-muted-foreground">
            {lastSeen}
          </span>
        </div>
      </button>
    </li>
  );
}

/** One-line concentration insight that varies with data shape. The detector
 *  may report a higher `totalAffected` than the evidence sample carries — the
 *  insight prefers the authoritative count when describing N. */
function buildConcentrationInsight({
  totalAffected,
  rows,
  distinctProjects,
}: {
  totalAffected: number;
  rows: ScopeRow[];
  distinctProjects: number;
}): string {
  if (totalAffected <= 0 || rows.length === 0) return 'No affected sessions';

  if (totalAffected === 1) {
    const only = rows[0];
    const label = only.project ? shortProject(only.project) : only.sessionId.slice(0, 8);
    return `Found in 1 session — ${label}`;
  }

  // All sampled rows in the same project — cleanest concentration signal.
  if (distinctProjects === 1 && rows[0].project) {
    return `All in ${shortProject(rows[0].project)}`;
  }

  const totalCount = rows.reduce((s, r) => s + r.count, 0);
  const topPct = totalCount > 0 ? rows[0].count / totalCount : 0;

  if (totalAffected >= 3 && topPct > 0.5) {
    return `Concentrated: top session accounts for ${formatPercent(topPct)} of occurrences`;
  }

  if (totalAffected > 15) {
    return distinctProjects > 1
      ? `Spread across ${formatCount(totalAffected)} sessions in ${formatCount(distinctProjects)} projects — showing top ${RANKED_LIST_TOP}`
      : `Distributed across ${formatCount(totalAffected)} sessions — showing top ${RANKED_LIST_TOP}`;
  }

  if (totalAffected >= 4) {
    const shownLabel = totalAffected > RANKED_LIST_TOP
      ? `top ${RANKED_LIST_TOP} below`
      : 'all listed below';
    return `Spread across ${formatCount(totalAffected)} sessions — ${shownLabel}`;
  }

  // 2 ≤ N ≤ 3, no dominant top — call it steady.
  return `Steady across ${formatCount(totalAffected)} sessions`;
}

/** Compact project label — strips the user's home prefix and the leading
 *  "projects/" so common paths like "/Users/<name>/Documents/personal/projects/foo"
 *  render as "foo". Falls back to the original string if no prefix matches. */
function shortProject(project: string): string {
  const home = project.replace(/^\/Users\/[^/]+\//, '~/');
  const idx = home.lastIndexOf('/projects/');
  if (idx >= 0) return home.slice(idx + '/projects/'.length);
  return home;
}

function ArgShapeDistribution({ pattern }: { pattern: PatternIntelligence }) {
  const tone = VIZ_TONE[pattern.kind];

  // Tally arg-shape variants per slot (mirrors SkillEmergenceView). A stable
  // pattern shows few unique shapes per slot; a noisy "skill" shows many.
  const slots = useMemo(() => {
    const ngram = (() => {
      for (const e of pattern.evidence) {
        const d = e.detail as SkillEmergenceDetail;
        if (Array.isArray(d.ngram) && d.ngram.length) return d.ngram;
      }
      return [] as string[];
    })();
    const counts: Map<string, number>[] = ngram.map(() => new Map());
    for (const e of pattern.evidence) {
      const d = e.detail as SkillEmergenceDetail;
      if (!Array.isArray(d.arg_shapes)) continue;
      d.arg_shapes.forEach((s, i) => {
        if (i < counts.length && s) {
          counts[i].set(s, (counts[i].get(s) ?? 0) + 1);
        }
      });
    }
    return ngram.map((tool, i) => ({
      tool,
      variants: Array.from(counts[i].entries())
        .sort((a, b) => b[1] - a[1])
        .map(([shape, n]) => ({ shape, n })),
    }));
  }, [pattern.evidence]);

  const stability = useMemo(() => {
    if (slots.length === 0) return 0;
    // Stability score = 1 / avg(unique_shapes_per_slot). 1.0 = every slot has
    // a single recurring shape; near 0 = noise.
    const avgUnique =
      slots.reduce((s, sl) => s + Math.max(1, sl.variants.length), 0) /
      slots.length;
    return 1 / avgUnique;
  }, [slots]);

  return (
    <VizFrame
      label="Where does this happen?"
      kicker="Sequence stability"
      sub="Fewer bars per slot ⇒ stronger skill candidate."
      footer={`stability ${formatPercent(stability)}`}
      align="start"
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <div className="w-full space-y-1.5 py-1">
            {slots.length === 0 && (
              <div className="rounded-md border border-dashed border-border/60 px-3 py-4 text-center text-[11px] text-muted-foreground">
                No arg-shape data captured.
              </div>
            )}
            {slots.map((sl, i) => {
              const total = sl.variants.reduce((s, v) => s + v.n, 0);
              return (
                <div key={i} className="flex items-center gap-2">
                  <span className="num w-12 shrink-0 truncate font-mono text-[10px] tabular-nums text-muted-foreground">
                    {sl.tool}
                  </span>
                  <div className="flex h-3 flex-1 overflow-hidden rounded-sm bg-muted/40">
                    {sl.variants.map((v, vi) => (
                      <div
                        key={vi}
                        className={cn(tone.bg, vi > 0 && 'opacity-60')}
                        style={{
                          width: `${(v.n / Math.max(1, total)) * 100}%`,
                          marginLeft: vi === 0 ? 0 : 1,
                        }}
                      />
                    ))}
                  </div>
                  <span className="num w-6 shrink-0 text-right font-mono text-[10px] tabular-nums text-muted-foreground">
                    {sl.variants.length}
                  </span>
                </div>
              );
            })}
          </div>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-[280px]">
          <div className="space-y-1 text-[11px] leading-snug">
            <div className="num tabular-nums">
              Stability <span className="font-semibold">{formatPercent(stability)}</span>
            </div>
            <div className="opacity-80">
              {slots.map((sl) => (
                <div key={sl.tool} className="num font-mono text-[10px] tabular-nums">
                  · {sl.tool}: {formatCountUnit(sl.variants.length, 'shape')}
                </div>
              ))}
            </div>
          </div>
        </TooltipContent>
      </Tooltip>
    </VizFrame>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Shared frame — every column is a Card with an identical 4-region layout so
// kickers, titles, viz bodies, and footers line up across all three columns
// regardless of the intrinsic shape of each viz.
//
//   row 1 — kicker (uppercase) + optional pill on the right (h-5)
//   row 2 — question title (sm), aka the "answer-shaped" framing
//   row 3 — viz body (flex-1, min-h-[180px], aligned start | center)
//   row 4 — footer (h-5, mt-auto, muted, tabular-nums)
//
// `label` is the question ("Is this a real pattern?"); `kicker` is the short
// uppercase tag ("Signal strength"). `align="start"` keeps content top-aligned
// when the body is taller than the column min-height (checklist, narrative).

function VizFrame({
  label,
  kicker,
  sub,
  headerExtra,
  footer,
  align = 'center',
  children,
}: {
  label: string;
  kicker?: string;
  sub?: string;
  headerExtra?: React.ReactNode;
  footer?: React.ReactNode;
  align?: 'start' | 'center';
  children: React.ReactNode;
}) {
  return (
    <Card className="flex h-full min-w-0 flex-col">
      <CardContent className="flex flex-1 flex-col gap-2 p-4">
        <div className="flex h-5 items-center justify-between gap-2">
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
            {kicker ?? label}
          </span>
          {headerExtra}
        </div>
        {kicker && (
          <p className="text-sm font-medium leading-tight text-foreground">
            {label}
          </p>
        )}
        {sub && (
          <p className="text-[11px] leading-snug text-muted-foreground/80">
            {sub}
          </p>
        )}
        <div
          className={cn(
            'flex min-h-[140px] flex-1 flex-col',
            align === 'center' ? 'items-center justify-center' : 'items-stretch justify-start',
          )}
        >
          {children}
        </div>
        <div className="num mt-auto flex h-5 w-full items-center justify-center text-center text-[10px] tabular-nums text-muted-foreground">
          {footer ?? null}
        </div>
      </CardContent>
    </Card>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Tone — per-kind palette for the three visualisations. Tracks the chart
// colour the briefing already uses for that kind.

type VizTone = {
  text: string;     // text-* class for SVG strokes / arc fill
  bg: string;       // bg-* class for solid blocks (dots, bars)
  fill: string;     // text-*/15 for tinted area fills
};

const VIZ_TONE: Record<PatternKind, VizTone> = {
  cache_bust: {
    text: 'text-chart-5',
    bg: 'bg-chart-5',
    fill: 'text-chart-5/15',
  },
  stuck_loop: {
    text: 'text-chart-1',
    bg: 'bg-chart-1',
    fill: 'text-chart-1/15',
  },
  skill_emergence: {
    text: 'text-chart-2',
    bg: 'bg-chart-2',
    fill: 'text-chart-2/15',
  },
  instruction_decay: {
    text: 'text-destructive',
    bg: 'bg-destructive',
    fill: 'text-destructive/15',
  },
};

// ────────────────────────────────────────────────────────────────────────────
// Helpers — local-day bucketing (UTC bucketing breaks evening sessions).

function localDayKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function firingTimestamps(pattern: PatternIntelligence): string[] {
  for (const e of pattern.evidence) {
    const d = e.detail as SkillEmergenceDetail;
    if (Array.isArray(d.firing_timestamps) && d.firing_timestamps.length > 0) {
      return d.firing_timestamps;
    }
  }
  return [];
}

// ────────────────────────────────────────────────────────────────────────────
// Apply CTA — converts the recommended_action payload into the canonical
// discriminated ActionRequest the confirm sheet expects.

function ApplyCTA({ pattern }: { pattern: PatternIntelligence }) {
  const action = pattern.recommended_action;
  if (!action) return null;
  // Review verb is a navigation, not an installable action — render the
  // drill button instead. Used by instruction_decay patterns where the
  // remediation is "open the session and look at what was missed."
  if (action.kind === 'review' && action.target_session_id) {
    return (
      <Button
        size="sm"
        variant="default"
        onClick={() =>
          window.location.assign(`/session/${action.target_session_id}?decay_report=1`)
        }
      >
        {action.label}
      </Button>
    );
  }
  const request = buildActionRequest(action.kind as ActionKind, (action.payload ?? {}) as Record<string, unknown>);
  if (!request) return null;
  return (
    <ActionButton
      label={action.label}
      kind={action.kind as ActionKind}
      action={request}
      variant="default"
      size="default"
    />
  );
}

/**
 * Canonical request-builder used by the apply CTA on this page AND by
 * `<CaseRow>` in the briefing. Lifted from the deleted `<EvidenceSheet>` so
 * the dependency graph collapses cleanly onto this file.
 */
export function buildActionRequest(
  kind: ActionKind,
  payload: Record<string, unknown>,
): ActionRequest | null {
  const base = { ...payload, dry_run: true };
  switch (kind) {
    case 'skill':
      return { kind: 'skill', payload: base as ActionRequest['payload'] & { name: string; description: string; content: string } };
    case 'hook':
      return { kind: 'hook', payload: base as ActionRequest['payload'] & { event: 'PreToolUse' | 'PostToolUse' | 'Stop' | 'Notification'; matcher: string; command: string; description: string } };
    case 'agent':
      return { kind: 'agent', payload: base as ActionRequest['payload'] & { name: string; description: string; tools: string[]; system_prompt: string } };
    case 'memory':
      return { kind: 'memory', payload: base as ActionRequest['payload'] & { type: 'user' | 'feedback' | 'project' | 'reference'; name: string; description: string; content: string } };
    case 'claude_md':
      return { kind: 'claude_md', payload: base as ActionRequest['payload'] & { scope: 'global' | 'project'; section: string; content: string } };
    case 'command':
      return { kind: 'command', payload: base as ActionRequest['payload'] & { name: string; prompt: string } };
    default:
      return null;
  }
}

// ────────────────────────────────────────────────────────────────────────────
// Helpers

function formatHeroImpact(impact: PatternImpact): string {
  switch (impact.kind) {
    case 'cost':   return formatCost(impact.estimate);
    case 'time':   return formatDuration(impact.estimate * 60_000);
    case 'errors': return formatCount(impact.estimate);
  }
}

function defaultGroupForKind(kind: PatternKind): ActionKind {
  switch (kind) {
    case 'cache_bust':        return 'hook';
    case 'skill_emergence':   return 'skill';
    case 'stuck_loop':        return 'memory';
    // instruction_decay's action verb is 'review', not an installable
    // ActionKind. The breadcrumb falls back to a sane default group;
    // 'memory' is the loosest fit (the user's response will likely be
    // a CLAUDE.md tightening rather than a primitive install).
    case 'instruction_decay': return 'memory';
  }
}

function sortEvidence(evidence: PatternEvidence[], kind: PatternKind): PatternEvidence[] {
  const score = (e: PatternEvidence): number => {
    const d = e.detail as { count?: number; tokens?: number; duration_ms?: number };
    if (kind === 'stuck_loop') return d.count ?? 0;
    if (kind === 'cache_bust') return d.tokens ?? 0;
    return new Date(e.ts).getTime();
  };
  return [...evidence].sort((a, b) => {
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return new Date(b.ts).getTime() - new Date(a.ts).getTime();
  });
}

// ────────────────────────────────────────────────────────────────────────────
// Tone + group label tables

type ToneDef = {
  iconClass: string;
  icon: React.ReactNode;
  label: string;
};

const TONE: Record<PatternKind, ToneDef> = {
  cache_bust: {
    iconClass: 'text-chart-5',
    icon: <ShieldAlert className="h-3.5 w-3.5" />,
    label: 'Cache leak',
  },
  stuck_loop: {
    iconClass: 'text-chart-1',
    icon: <Repeat className="h-3.5 w-3.5" />,
    label: 'Stuck loop',
  },
  skill_emergence: {
    iconClass: 'text-chart-2',
    icon: <Sparkles className="h-3.5 w-3.5" />,
    label: 'Emergent skill',
  },
  instruction_decay: {
    iconClass: 'text-destructive',
    icon: <ShieldAlert className="h-3.5 w-3.5" />,
    label: 'Instruction decay',
  },
};

const GROUP_LABEL: Record<ActionKind, string> = {
  hook: 'Hooks',
  skill: 'Skills',
  memory: 'Memory',
  claude_md: 'CLAUDE.md',
  command: 'Commands',
  agent: 'Agents',
};

/** Compact uppercase label for the action-kind badge in the header. Picked
 *  to be short enough to fit alongside the kicker + confidence pill. */
const ACTION_KIND_LABEL: Record<ActionKind, string> = {
  hook: 'HOOK',
  skill: 'SKILL',
  memory: 'MEMORY',
  claude_md: 'CLAUDE.MD',
  command: 'COMMAND',
  agent: 'AGENT',
};

// ────────────────────────────────────────────────────────────────────────────

function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="ghost" size="sm" className="-ml-2 gap-1.5 text-muted-foreground" onClick={onClick}>
      <ArrowLeft className="h-3.5 w-3.5" /> Back
    </Button>
  );
}

/**
 * Layout-shaped skeleton — mirrors the detail page's five regions so the
 * card chrome appears instantly and content lands in place without shifting.
 *
 *   1. Breadcrumb                 → 4-segment skeleton row
 *   2. Header card                → identity row + title + description +
 *                                    3-tile metric strip + action description +
 *                                    Apply CTA pinned right
 *   3. Instance tab strip         → horizontal chip row (rendered when
 *                                    multi-instance — we always show it here
 *                                    since we can't yet know the kind)
 *   4. Kind-specific viz body     → tall card placeholder
 *   5. Why-this-matters card      → 3-column grid of viz placeholders
 */
function Loading({ onBack }: { onBack: () => void }) {
  return (
    <div className="min-w-0 space-y-6">
      <BackButton onClick={onBack} />

      {/* Region 1 — breadcrumb */}
      <Skeleton className="h-4 w-64" />

      {/* Region 2 — header card */}
      <Card className="min-w-0">
        <CardHeader className="flex flex-col gap-3 space-y-0 p-5 md:flex-row md:items-start md:justify-between">
          <div className="min-w-0 flex-1 space-y-3">
            {/* Identity row — kicker, action-kind badge, confidence pill, hero impact */}
            <div className="flex flex-wrap items-center gap-2">
              <Skeleton className="h-3.5 w-3.5 rounded" />
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-5 w-16 rounded-full" />
              <Skeleton className="h-5 w-20 rounded-full" />
              <Skeleton className="ml-1 h-6 w-28" />
            </div>
            <Skeleton className="h-7 w-2/3" />
            <div className="space-y-2">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-3/4" />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {Array.from({ length: 3 }).map((_, i) => (
                <Skeleton key={i} className="h-20 w-full rounded-lg" />
              ))}
            </div>
            <Skeleton className="h-3 w-1/2" />
          </div>
          <Skeleton className="h-9 w-32 shrink-0 rounded-md md:self-start" />
        </CardHeader>
      </Card>

      {/* Region 3 — instance tab strip */}
      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-3 w-24" />
        </div>
        <div className="flex gap-1 overflow-hidden">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-9 w-40 shrink-0 rounded-md" />
          ))}
        </div>
      </div>

      {/* Region 4 — kind-specific viz body */}
      <Skeleton className="h-72 w-full rounded-lg" />

      {/* Region 5 — why-this-matters 3-column grid */}
      <Card className="min-w-0">
        <CardHeader className="pb-3">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="mt-1.5 h-3 w-56" />
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 items-stretch gap-3 md:grid-cols-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-64 w-full rounded-lg" />
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
