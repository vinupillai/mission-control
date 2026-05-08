import { useMemo, useState } from 'react';
import { ArrowUp, Hand, Eye, Sparkles } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { StatBox } from '@/components/widgets/StatBox';
import { InsightStrip, type Insight } from '@/components/widgets/charter/InsightStrip';
import { DrillSheet, type DrillSection } from '@/components/widgets/charter/DrillSheet';
import { useHarnessSkills } from '@/hooks/useApi';
import { useRestoreDrill } from '@/lib/use-restore-drill';
import {
  formatCount, formatPercent, formatDuration, formatRelativeTime,
} from '@/lib/format';
import { cn } from '@/lib/utils';
import { usePreference } from '@/lib/preferences';
import type { HarnessSkill, SkillTier, Range } from '@/lib/api';

const RANGES: { value: Range; label: string }[] = [
  { value: '7d',  label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: 'all', label: 'All' },
];

// Three rungs · ordered top → bottom (autonomous on top — climbing the ladder
// goes UP toward more autonomy). Promotion arrows from a lane point to the
// lane immediately above.
type TierMeta = {
  id: SkillTier;
  label: string;
  sub: string;
  laneClass: string;
  icon: React.ReactNode;
};

const TIERS: TierMeta[] = [
  { id: 'autonomous', label: 'Autonomous', sub: 'No ask · low risk',  laneClass: 'border-chart-2/40 bg-chart-2/[0.05]', icon: <Sparkles className="h-3.5 w-3.5 text-chart-2" /> },
  { id: 'supervised', label: 'Supervised', sub: 'Ask before commit',  laneClass: 'border-chart-1/40 bg-chart-1/[0.04]', icon: <Eye      className="h-3.5 w-3.5 text-chart-1" /> },
  { id: 'manual',     label: 'Manual',     sub: 'Always confirm',     laneClass: 'border-chart-5/40 bg-chart-5/[0.04]', icon: <Hand     className="h-3.5 w-3.5 text-chart-5" /> },
];

export function HarnessSkillsTab() {
  const [{ value: range }, setRange] = usePreference('range.harness');
  const { data, isLoading } = useHarnessSkills(range);
  const [unusedDrillOpen, setUnusedDrillOpen] = useState(false);
  useRestoreDrill((d) => { if (d.kind === 'unused-skills') setUnusedDrillOpen(true); });

  const items = data?.items ?? [];
  const promotionCandidates = items.filter((s) => s.promote);
  const totalCalls = items.reduce((s, x) => s + x.calls, 0);
  const totalErrors = items.reduce((s, x) => s + x.errors, 0);

  // Never-invoked skills — the same zero-call signal the MCP tab surfaces,
  // extended to skills per the audit. Skills installed but never called are
  // dead weight in the catalogue; the user should disable / uninstall them.
  const unusedSkills = useMemo(() => items.filter((s) => s.calls === 0), [items]);

  const insights: Insight[] = useMemo(() => {
    const out: Insight[] = [];
    if (unusedSkills.length > 0) {
      out.push({
        observation: `${formatCount(unusedSkills.length)} skill${unusedSkills.length === 1 ? '' : 's'} never invoked in this range.`,
        recommendation: 'Idle skills add catalogue noise without earning their slot — review and disable.',
        severity: 'opportunity',
        ctaLabel: 'Review unused skills',
        onCta: () => setUnusedDrillOpen(true),
      });
    }
    return out;
  }, [unusedSkills]);

  const byTier = (id: SkillTier) => items.filter((s) => s.tier === id);

  return (
    <div className="space-y-6">
      <Header
        range={range} onRange={(v) => setRange({ value: v })}
        skills={items.length}
        promote={promotionCandidates.length}
        totalCalls={totalCalls}
        totalErrors={totalErrors}
      />

      <InsightStrip insights={insights} loading={isLoading} />

      {isLoading ? (
        <Skeleton className="h-[440px] w-full rounded-lg" />
      ) : (
        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-baseline justify-between gap-2">
              <div>
                <CardTitle className="text-sm">Autonomy ladder</CardTitle>
                <CardDescription className="text-xs">
                  Vertical rung = autonomy tier · horizontal position = promotion progress · arrows mark candidates climbing to the rung above
                </CardDescription>
              </div>
              <ChartLegend
                items={[
                  { kind: 'mid',    label: 'autonomous · top rung' },
                  { kind: 'high',   label: 'supervised · middle' },
                  { kind: 'peak',   label: 'manual · bottom' },
                  { kind: 'now',    label: 'promotion candidate' },
                  { kind: 'target', label: 'promotion threshold' },
                ]}
              />
            </div>
          </CardHeader>
          <CardContent className="space-y-2">
            {/* Top → bottom: autonomous → supervised → manual */}
            {TIERS.map((tier) => (
              <Lane key={tier.id} tier={tier} items={byTier(tier.id)} />
            ))}
          </CardContent>
        </Card>
      )}
      <UnusedSkillsDrill
        open={unusedDrillOpen}
        onClose={() => setUnusedDrillOpen(false)}
        skills={unusedSkills}
      />
    </div>
  );
}

// ─── Never-invoked skills drill ────────────────────────────────────────────

function UnusedSkillsDrill({
  open, onClose, skills,
}: {
  open: boolean;
  onClose: () => void;
  skills: HarnessSkill[];
}) {
  const sections: DrillSection[] = [
    {
      title: 'Skills with zero invocations in this range',
      body: skills.length === 0 ? (
        <p className="text-[11px] italic text-muted-foreground">Every skill was called at least once.</p>
      ) : (
        <ul className="divide-y rounded-md border">
          {skills.map((s) => (
            <li key={s.id} className="flex items-center justify-between px-3 py-2 text-xs">
              <div className="min-w-0">
                <span className="truncate font-medium">{s.label}</span>
                <span className="ml-2 text-[10px] uppercase tracking-wider text-muted-foreground">{s.tier}</span>
              </div>
              <span className="num text-[10px] text-muted-foreground">
                last used {s.last_ts ? formatRelativeTime(s.last_ts) : 'never'}
              </span>
            </li>
          ))}
        </ul>
      ),
    },
    {
      title: 'Why this matters',
      body: (
        <p className="text-xs text-muted-foreground">
          A skill the model never reaches for is a skill the model has forgotten about. Either the
          discovery prompt is wrong, the use case is gone, or the skill never earned its slot.
          Disabling reduces catalogue noise on every loop.
        </p>
      ),
    },
  ];
  return (
    <DrillSheet
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      kicker="Unused skills"
      title={`${formatCount(skills.length)} skill${skills.length === 1 ? '' : 's'} never invoked`}
      description="Review whether each skill should be disabled or its discovery prompt rewritten."
      sections={sections}
      returnLabel={'Skills · unused'}
      returnTo={'/harness?tab=skills'}
      returnDrill={{ kind: 'unused-skills', id: 'all' }}
    />
  );
}

function Header({
  range, onRange, skills, promote, totalCalls, totalErrors,
}: {
  range: Range; onRange: (r: Range) => void;
  skills: number; promote: number; totalCalls: number; totalErrors: number;
}) {
  const errRate = totalCalls > 0 ? totalErrors / totalCalls : 0;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <div className="flex items-center">
            <h2 className="text-base font-semibold">Skill catalogue</h2>
          </div>
          <p className="text-xs text-muted-foreground">
            Detected from tool patterns · graduated by autonomy tier
          </p>
        </div>
        <Tabs value={range} onValueChange={(v) => onRange(v as Range)}>
          <TabsList className="h-8">
            {RANGES.map((r) => (
              <TabsTrigger key={r.value} value={r.value} className="h-6 px-3 text-xs">{r.label}</TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatBox kicker="Skills tracked"        value={formatCount(skills)} />
        <StatBox kicker="Promotion candidates"  value={formatCount(promote)}    tone={promote > 0 ? 'positive' : 'muted'} sub="ready to climb" />
        <StatBox kicker="Calls in range"        value={formatCount(totalCalls)} tone="primary" />
        <StatBox kicker="Error rate"            value={formatPercent(errRate)}  tone={errRate > 0.05 ? 'destructive' : 'positive'} sub={`${formatCount(totalErrors)} of ${formatCount(totalCalls)}`} />
      </div>
    </div>
  );
}

// ─── Lane (horizontal swimlane) ─────────────────────────────────────────────
//
// Each lane is a horizontal track. Skills are absolutely positioned along
// the X axis by `promote_score` (0–100): far left = far from promotion,
// far right = ready. Promotion candidates render with a chart-5 ring and
// an upward arrow above the chip pointing to the lane above.

const LANE_HEIGHT = 92;       // px — enough vertical room for a skill chip
const CHIP_WIDTH = 168;       // px — a single skill chip's width

function Lane({
  tier, items,
}: {
  tier: TierMeta;
  items: HarnessSkill[];
}) {
  // Sort by promote_score so chips with the highest scores draw last (on top).
  const sorted = [...items].sort((a, b) => a.promote_score - b.promote_score);
  return (
    <div className={cn('rounded-lg border px-3 pb-3 pt-2', tier.laneClass)}>
      <div className="mb-2 flex items-center justify-between">
        <div className="flex items-center gap-2">
          {tier.icon}
          <span className="text-sm font-semibold">{tier.label}</span>
          <Badge variant="outline" className="text-[10px]">
            {formatCount(items.length)} {items.length === 1 ? 'skill' : 'skills'}
          </Badge>
        </div>
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{tier.sub}</span>
      </div>

      {items.length === 0 ? (
        <p className="px-1 py-3 text-xs text-muted-foreground">No skills currently on this rung.</p>
      ) : (
        <div
          className="relative w-full overflow-visible rounded-md border border-border/40 bg-background/40"
          style={{ height: LANE_HEIGHT }}
        >
          {/* Rail axis — quiet horizontal line representing promotion progress */}
          <span aria-hidden className="absolute inset-x-3 top-1/2 h-px -translate-y-1/2 bg-border/50" />
          {/* Promotion threshold line — far-right edge is "ready" */}
          <span aria-hidden className="absolute right-3 top-3 bottom-3 w-px bg-chart-1/40" title="promotion threshold" />
          <span className="absolute left-2 top-1.5 text-[9px] uppercase tracking-wider text-muted-foreground">
            far from promotion
          </span>
          <span className="absolute right-2 top-1.5 text-[9px] uppercase tracking-wider text-muted-foreground">
            ready to climb
          </span>

          {sorted.map((s) => (
            <SkillChip key={s.id} skill={s} />
          ))}
        </div>
      )}
    </div>
  );
}

function SkillChip({ skill }: { skill: HarnessSkill }) {
  // Position along the rail by promote_score (0..100). When skills don't
  // have a meaningful score (calls === 0) we park them at the left edge.
  // The chip is anchored by its centre to `score%` of the rail.
  const score = clampPct(skill.promote_score);

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          className="absolute top-1/2 -translate-y-1/2"
          style={{
            // Map [0,100] → [0%, 100%]. Inset by half a chip so chips never
            // overflow the rail.
            left: `calc(${score}% - ${CHIP_WIDTH / 2}px)`,
            width: CHIP_WIDTH,
          }}
        >
          <div className={cn(
            'group relative cursor-default rounded-md border bg-background/95 px-2 py-1.5 shadow-sm transition-shadow hover:shadow-md',
            skill.calls === 0 ? 'opacity-60' : 'opacity-100',
            skill.promote && 'ring-2 ring-chart-5/60',
          )}>
            <div className="flex items-center justify-between gap-1.5">
              <span className="truncate text-[11px] font-medium leading-none">{skill.label}</span>
              {skill.promote && (
                <span
                  aria-hidden
                  title="Promotion candidate"
                  className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-chart-5/15 text-chart-5"
                >
                  <ArrowUp className="h-3 w-3" />
                </span>
              )}
            </div>
            <div className="mt-1.5 grid grid-cols-3 gap-1">
              <StatBox tone="muted" kicker="calls"
                value={formatCount(skill.calls)}
                className="rounded px-1 py-0.5"
              />
              <StatBox tone={skill.error_rate > 0.05 ? 'destructive' : 'muted'} kicker="err"
                value={formatPercent(skill.error_rate)}
                className="rounded px-1 py-0.5"
              />
              <StatBox tone="muted" kicker="avg"
                value={skill.avg_ms != null ? formatDuration(skill.avg_ms) : '—'}
                className="rounded px-1 py-0.5"
              />
            </div>
          </div>
          {/* Upward arrow — connects visually to the lane above */}
          {skill.promote && (
            <span
              aria-hidden
              className="pointer-events-none absolute -top-2.5 left-1/2 inline-flex -translate-x-1/2 items-center justify-center text-chart-5"
            >
              <ArrowUp className="h-3.5 w-3.5" />
            </span>
          )}
        </div>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-xs space-y-1 text-[11px]">
        <div className="font-medium">{skill.label}</div>
        <div className="text-muted-foreground">{skill.description}</div>
        <div className="flex flex-wrap gap-1 pt-1">
          {skill.tools.map((t) => (
            <span key={t} className="num rounded bg-muted/50 px-1 py-0.5 text-[9px] text-muted-foreground">{t}</span>
          ))}
        </div>
        <div className="num text-muted-foreground">
          {formatCount(skill.calls)} calls · {formatCount(skill.sessions)} sessions ·
          {' '}error rate {formatPercent(skill.error_rate)}
        </div>
        <div className="num text-muted-foreground">
          promote score: {Math.round(skill.promote_score)} / 100
          {skill.promote_threshold != null && ` · threshold ${formatCount(skill.promote_threshold)}`}
        </div>
        <div className="text-muted-foreground">
          last used {skill.last_ts ? formatRelativeTime(skill.last_ts) : 'never'}
        </div>
        {skill.promote && (
          <div className="text-chart-5">Eligible to climb to the next rung.</div>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

function clampPct(n: number): number {
  if (Number.isNaN(n)) return 0;
  return Math.max(0, Math.min(100, n));
}
