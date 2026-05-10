import { useMemo, useState } from 'react';
import { Hand, Eye, Sparkles, ChevronRight } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { StatBox } from '@/components/widgets/StatBox';
import { InsightStrip, type Insight } from '@/components/widgets/charter/InsightStrip';
import { DrillSheet, type DrillSection } from '@/components/widgets/charter/DrillSheet';
import { useHarnessSkills, useHarnessSkillRecommendations } from '@/hooks/useApi';
import { useRestoreDrill } from '@/lib/use-restore-drill';
import { useDrillNav } from '@/lib/use-drill-nav';
import { useManifest } from '@/lib/runtime';
import {
  formatCount, formatPercent, formatDuration, formatRelativeTime,
} from '@/lib/format';
import { cn } from '@/lib/utils';
import { usePreference } from '@/lib/preferences';
import type { HarnessSkill, SkillTier, Range, SkillRecommendation, SkillRecommendationMatch } from '@/lib/api';

const RANGES: { value: Range; label: string }[] = [
  { value: '7d',  label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: 'all', label: 'All' },
];

// Three permission tiers — ordered low-blast-radius → high-blast-radius.
// Each tier reframes a *runtime trust level*: autonomous = no confirm,
// supervised = confirm-before-effect, manual = confirm every call. The
// description names the risk the user actually decides on.
type TierMeta = {
  id: SkillTier;
  label: string;
  /** One-line headline shown in the card header. */
  headline: string;
  /** Why this tier exists — surfaces the risk frame instead of leaving it
   *  buried in tooltips. Renders as a sub-paragraph in the tier card. */
  blurb: string;
  /** What it would take to lift a skill UP from this tier. Empty for
   *  autonomous (top tier — nothing higher to climb to). */
  promoteTo: string | null;
  cardClass: string;
  pillTone: 'positive' | 'warn' | 'destructive';
  icon: React.ReactNode;
};

const TIERS: TierMeta[] = [
  {
    id: 'autonomous',
    label: 'Autonomous',
    headline: 'No confirmation · runs hands-off',
    blurb:
      'Read-only or repeatable operations the agent runs without asking. Lowest blast-radius — these can\'t change anything you didn\'t already commit.',
    promoteTo: null,
    cardClass: 'border-chart-2/40 bg-chart-2/[0.04]',
    pillTone: 'positive',
    icon: <Sparkles className="h-4 w-4 text-chart-2" />,
  },
  {
    id: 'supervised',
    label: 'Supervised',
    headline: 'Asks before committing · workspace-scoped',
    blurb:
      'Operations that change state but stay inside your workspace. The agent confirms before each effect — refactors, file writes, allow-listed shell.',
    promoteTo: 'autonomous',
    cardClass: 'border-chart-1/40 bg-chart-1/[0.04]',
    pillTone: 'warn',
    icon: <Eye className="h-4 w-4 text-chart-1" />,
  },
  {
    id: 'manual',
    label: 'Manual',
    headline: 'Always confirms · highest blast-radius',
    blurb:
      'Operations whose blast-radius is broad — sub-agent dispatch, exploratory shell, notebook edits. The agent confirms every single call.',
    promoteTo: 'supervised',
    cardClass: 'border-chart-5/40 bg-chart-5/[0.04]',
    pillTone: 'destructive',
    icon: <Hand className="h-4 w-4 text-chart-5" />,
  },
];

// Trust signal — derived from the tier + observed performance. The user
// doesn't decide tiers in a vacuum; they decide based on whether the
// observed reliability fits the tier's risk frame.
type TrustSignal =
  | { kind: 'idle';        label: 'Idle'; tone: 'muted'; reason: string }
  | { kind: 'healthy';     label: 'Healthy'; tone: 'positive'; reason: string }
  | { kind: 'promotable';  label: 'Promotable'; tone: 'primary'; reason: string }
  | { kind: 'risky';       label: 'Risky for tier'; tone: 'destructive'; reason: string };

// Volume floor below which we don't flag promotion — too few samples to
// trust the error rate. Picked to match the seeded promote_thresholds in
// _SKILL_CATALOGUE (lowest is 20, most are 50–200).
const VOLUME_FLOOR_FOR_PROMOTION = 50;

function computeTrust(s: HarnessSkill): TrustSignal {
  if (s.calls === 0) {
    return { kind: 'idle', label: 'Idle', tone: 'muted',
      reason: 'Never invoked in this range. The model didn\'t reach for it once.' };
  }
  if (s.error_rate > 0.05 && s.calls >= 10 && s.tier !== 'manual') {
    return { kind: 'risky', label: 'Risky for tier', tone: 'destructive',
      reason: `Error rate ${formatPercent(s.error_rate)} on ${formatCount(s.calls)} calls — higher than the tier's risk frame implies.` };
  }
  if (s.tier !== 'autonomous' && s.error_rate < 0.01 && s.calls >= VOLUME_FLOOR_FOR_PROMOTION) {
    return { kind: 'promotable', label: 'Promotable', tone: 'primary',
      reason: `Low errors (${formatPercent(s.error_rate)}) at high volume (${formatCount(s.calls)} calls) — the agent is reliable here, the friction may not be earning its place.` };
  }
  return { kind: 'healthy', label: 'Healthy', tone: 'positive',
    reason: `${formatCount(s.calls)} calls at ${formatPercent(s.error_rate)} error — performance fits the tier.` };
}

export function HarnessSkillsTab() {
  const [{ value: range }, setRange] = usePreference('range.harness');
  const { data, isLoading } = useHarnessSkills(range);
  const { data: recsData } = useHarnessSkillRecommendations(range);
  const recommendations = recsData?.items ?? [];
  const [unusedDrillOpen, setUnusedDrillOpen] = useState(false);
  const [skillDrill, setSkillDrill] = useState<HarnessSkill | null>(null);
  useRestoreDrill((d) => { if (d.kind === 'unused-skills') setUnusedDrillOpen(true); });

  const items = data?.items ?? [];
  const totalCalls = items.reduce((s, x) => s + x.calls, 0);
  const totalErrors = items.reduce((s, x) => s + x.errors, 0);

  // Skills enriched with their derived trust signal — computed once and
  // consumed by both the tier-card grouping and the cross-tab insights.
  const enriched = useMemo(
    () => items.map((s) => ({ skill: s, trust: computeTrust(s) })),
    [items],
  );
  const unusedSkills = useMemo(() => items.filter((s) => s.calls === 0), [items]);
  const promotables = useMemo(
    () => enriched.filter((e) => e.trust.kind === 'promotable'),
    [enriched],
  );
  const risky = useMemo(
    () => enriched.filter((e) => e.trust.kind === 'risky'),
    [enriched],
  );

  // Insights — three real signals: stale catalogue (idle), trust-tier
  // mismatch (risky), and friction-without-payoff (promotable).
  const insights: Insight[] = useMemo(() => {
    const out: Insight[] = [];
    if (risky.length > 0) {
      const top = risky.sort((a, b) => b.skill.error_rate - a.skill.error_rate)[0].skill;
      out.push({
        observation: `${formatCount(risky.length)} skill${risky.length === 1 ? ' is' : 's are'} running riskier than the tier implies — top offender ${top.label} (${formatPercent(top.error_rate)} errors).`,
        recommendation: 'Tighten the gate on the affected skills, or fix the underlying tool reliability.',
        severity: 'critical',
        ctaLabel: `View ${top.label}`,
        onCta: () => setSkillDrill(top),
      });
    }
    if (promotables.length > 0) {
      const top = promotables.sort((a, b) => b.skill.calls - a.skill.calls)[0].skill;
      out.push({
        observation: `${formatCount(promotables.length)} skill${promotables.length === 1 ? '' : 's'} look${promotables.length === 1 ? 's' : ''} promotable — the agent is reliable but still asking each time.`,
        recommendation: 'Lifting them a tier removes friction without changing outcomes.',
        severity: 'opportunity',
        ctaLabel: `View ${top.label}`,
        onCta: () => setSkillDrill(top),
      });
    }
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
  }, [unusedSkills, promotables, risky]);

  return (
    <div className="space-y-6">
      <Header
        range={range} onRange={(v) => setRange({ value: v })}
        skills={items.length}
        totalCalls={totalCalls}
        totalErrors={totalErrors}
      />

      <InsightStrip insights={insights} loading={isLoading} />

      {isLoading ? (
        <Skeleton className="h-[440px] w-full rounded-lg" />
      ) : (
        <div className="space-y-4">
          {TIERS.map((tier) => (
            <TierCard
              key={tier.id}
              tier={tier}
              skills={enriched.filter((e) => e.skill.tier === tier.id)}
              onSkillClick={(s) => setSkillDrill(s)}
            />
          ))}
        </div>
      )}

      <RecommendationsCard items={recommendations} />

      <UnusedSkillsDrill
        open={unusedDrillOpen}
        onClose={() => setUnusedDrillOpen(false)}
        skills={unusedSkills}
      />
      <SkillDetailDrill
        skill={skillDrill}
        onClose={() => setSkillDrill(null)}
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
  range, onRange, skills, totalCalls, totalErrors,
}: {
  range: Range; onRange: (r: Range) => void;
  skills: number; totalCalls: number; totalErrors: number;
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
            Tool clusters detected from your sessions · grouped by the runtime trust level each one runs at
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
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <StatBox kicker="Skills tracked"  value={formatCount(skills)} sub="from your tool patterns" />
        <StatBox kicker="Calls in range"  value={formatCount(totalCalls)} tone="primary" />
        <StatBox
          kicker="Error rate"
          value={formatPercent(errRate)}
          tone={errRate > 0.05 ? 'destructive' : 'positive'}
          sub={`${formatCount(totalErrors)} of ${formatCount(totalCalls)}`}
        />
      </div>
    </div>
  );
}

// ─── TierCard ──────────────────────────────────────────────────────────────
//
// One card per trust tier. Card header carries the headline + risk-frame
// blurb so the tier name is contextualised, not abstract. Body is a list
// of skill rows; each row pairs telemetry with a trust signal that names
// whether the observed performance fits the tier's risk frame.

type EnrichedSkill = { skill: HarnessSkill; trust: TrustSignal };

function TierCard({
  tier, skills, onSkillClick,
}: {
  tier: TierMeta;
  skills: EnrichedSkill[];
  onSkillClick: (s: HarnessSkill) => void;
}) {
  const totalCalls = skills.reduce((s, x) => s + x.skill.calls, 0);
  const totalErrors = skills.reduce((s, x) => s + x.skill.errors, 0);
  const errRate = totalCalls > 0 ? totalErrors / totalCalls : 0;

  return (
    <Card className={cn('border', tier.cardClass)}>
      <CardHeader className="pb-3">
        <div className="flex items-start gap-3">
          <span className="mt-0.5">{tier.icon}</span>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <CardTitle className="text-sm">{tier.label}</CardTitle>
              <Badge variant="outline" className="text-[10px]">{tier.headline}</Badge>
              <Badge variant="outline" className="text-[10px]">
                {formatCount(skills.length)} {skills.length === 1 ? 'skill' : 'skills'}
              </Badge>
            </div>
            <CardDescription className="mt-1 text-xs">
              {tier.blurb}
            </CardDescription>
          </div>
          <div className="flex shrink-0 items-baseline gap-3 text-[10px] uppercase tracking-wider text-muted-foreground">
            <span><span className="num text-foreground">{formatCount(totalCalls)}</span> calls</span>
            <span><span className={cn('num', errRate > 0.05 ? 'text-destructive' : 'text-foreground')}>{formatPercent(errRate)}</span> err</span>
          </div>
        </div>
      </CardHeader>
      <CardContent className="pt-0">
        {skills.length === 0 ? (
          <p className="py-3 text-xs italic text-muted-foreground">
            No skills detected at this trust level in the active window.
          </p>
        ) : (
          <ul className="divide-y rounded-md border">
            {skills
              .slice()
              .sort((a, b) => trustRank(a.trust) - trustRank(b.trust) || b.skill.calls - a.skill.calls)
              .map(({ skill, trust }) => (
                <SkillRow
                  key={skill.id}
                  skill={skill}
                  trust={trust}
                  onClick={() => onSkillClick(skill)}
                />
              ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

// Sort order for skill rows within a tier — risky first (user attention),
// then promotable (opportunity), then idle (long tail), then healthy.
function trustRank(t: TrustSignal): number {
  switch (t.kind) {
    case 'risky':      return 0;
    case 'promotable': return 1;
    case 'idle':       return 2;
    case 'healthy':    return 3;
  }
}

const TRUST_TONE: Record<TrustSignal['kind'], string> = {
  risky:      'border-destructive/40 bg-destructive/[0.08] text-destructive',
  promotable: 'border-chart-1/40 bg-chart-1/[0.08] text-chart-1',
  idle:       'border-border/60 bg-muted/30 text-muted-foreground',
  healthy:    'border-chart-2/40 bg-chart-2/[0.08] text-chart-2',
};

function SkillRow({
  skill, trust, onClick,
}: {
  skill: HarnessSkill;
  trust: TrustSignal;
  onClick: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted/30 focus-visible:bg-muted/30 focus-visible:outline-none"
      >
        {/* Identity column — name + member tools */}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-xs font-medium">{skill.label}</span>
            <span
              className={cn(
                'rounded-md border px-1.5 py-0.5 text-[9px] uppercase tracking-wider',
                TRUST_TONE[trust.kind],
              )}
            >
              {trust.label}
            </span>
          </div>
          <div className="mt-1 flex flex-wrap gap-1">
            {skill.tools.map((t) => (
              <span
                key={t}
                className="num rounded border bg-background/40 px-1 py-0.5 text-[9px] text-muted-foreground"
              >
                {t}
              </span>
            ))}
          </div>
        </div>

        {/* Telemetry column — calls / err / avg / last-used */}
        <div className="hidden shrink-0 items-baseline gap-4 text-right text-[10px] text-muted-foreground sm:flex">
          <span className="num"><span className="text-foreground">{formatCount(skill.calls)}</span> calls</span>
          <span
            className={cn(
              'num',
              skill.error_rate > 0.05 ? 'text-destructive'
                : skill.error_rate > 0.01 ? 'text-chart-1'
                : 'text-foreground',
            )}
          >
            {formatPercent(skill.error_rate)} err
          </span>
          <span className="num">
            {skill.avg_ms != null ? formatDuration(skill.avg_ms) : '—'} avg
          </span>
          <span className="hidden md:inline-block min-w-[80px]">
            {skill.last_ts ? formatRelativeTime(skill.last_ts) : 'never'}
          </span>
        </div>

        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground/60" aria-hidden />
      </button>
    </li>
  );
}

// ─── Per-skill detail sheet ────────────────────────────────────────────────
//
// Opens when the user clicks a skill row. Shows the trust-signal reason,
// member tools as drillable chips, and (for promotable / risky cases) the
// concrete adjustment guidance — what to change in the runtime's
// permission config to remove friction or tighten the gate. Mission
// Control doesn't yet write permission configs directly; surfacing the
// path is the honest first step until a `permission` action kind ships.

function SkillDetailDrill({
  skill, onClose,
}: {
  skill: HarnessSkill | null;
  onClose: () => void;
}) {
  const drillNav = useDrillNav();
  const { manifest } = useManifest();
  if (!skill) return null;
  const trust = computeTrust(skill);
  const tier = TIERS.find((t) => t.id === skill.tier);
  const settingsPath = manifest?.substrate?.settings_path ?? '~/.claude/settings.json';
  const runtimeBrand = manifest?.vocab?.runtime_brand ?? 'your runtime';
  // Claude Code is the canonical case: JSON settings with a `permissions`
  // block carrying allow / deny arrays. Codex uses TOML in `~/.codex/...`
  // with a different schema; when we detect the .toml shape we point the
  // user at runtime docs rather than guessing the wrong format.
  const isJsonSettings = settingsPath.endsWith('.json');

  const sections: DrillSection[] = [
    {
      title: 'What this skill is',
      body: (
        <div className="space-y-2 text-xs">
          <p className="text-muted-foreground">{skill.description}</p>
          <div className="flex flex-wrap gap-1">
            {skill.tools.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => {
                  onClose();
                  drillNav(`/tool-detail/${encodeURIComponent(t)}`, `Skill · ${skill.label}`);
                }}
                className="num rounded border bg-background/60 px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                {t} →
              </button>
            ))}
          </div>
        </div>
      ),
    },
    {
      title: 'Performance · range',
      body: (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <StatBox kicker="Calls" value={formatCount(skill.calls)} tone="primary" />
          <StatBox
            kicker="Error rate"
            value={formatPercent(skill.error_rate)}
            tone={skill.error_rate > 0.05 ? 'destructive' : 'positive'}
            sub={`${formatCount(skill.errors)} of ${formatCount(skill.calls)}`}
          />
          <StatBox
            kicker="Avg duration"
            value={skill.avg_ms != null ? formatDuration(skill.avg_ms) : '—'}
            tone="muted"
          />
          <StatBox
            kicker="Last used"
            value={skill.last_ts ? formatRelativeTime(skill.last_ts) : 'never'}
            tone="muted"
          />
        </div>
      ),
    },
    {
      title: `Trust signal · ${trust.label}`,
      body: <p className="text-xs text-muted-foreground">{trust.reason}</p>,
    },
    trust.kind === 'healthy'
      ? {
          title: 'What to do',
          body: (
            <p className="text-xs text-muted-foreground">
              <span className="font-medium text-foreground">Nothing — performance fits the tier.</span>{' '}
              Revisit only if the volume changes substantially or the error rate climbs above the tier&apos;s
              risk frame.
            </p>
          ),
        }
      : trust.kind === 'idle'
      ? {
          title: 'What to do',
          body: (
            <ol className="ml-4 list-decimal space-y-1.5 text-xs text-muted-foreground">
              <li>
                Skills surface here when the underlying tools are called. The model didn&apos;t reach
                for this pattern in range — that&apos;s the only data point we have.
              </li>
              <li>
                If you have a {runtimeBrand} skill plugin installed under{' '}
                <code className="rounded border bg-background px-1 py-0.5 font-mono text-[10px]">~/.claude/skills/</code>{' '}
                that matches this pattern and you don&apos;t use it, uninstall the plugin folder.
              </li>
              <li>
                If you want it to surface again, invoke the underlying tools in a session — it will
                appear automatically next sync.
              </li>
            </ol>
          ),
        }
      : trust.kind === 'promotable' && tier?.promoteTo
      ? {
          title: `Lift ${skill.label} → ${tier.promoteTo}`,
          body: (
            <div className="space-y-3 text-xs">
              <p className="text-muted-foreground">
                {skill.label} is reliable enough that the per-call confirm is friction without payoff.
                Allow the underlying tools and the agent stops asking each time.
              </p>
              {isJsonSettings ? (
                <ol className="ml-4 list-decimal space-y-2 text-muted-foreground">
                  <li>
                    Open{' '}
                    <code className="rounded border bg-background px-1 py-0.5 font-mono text-[10px] text-foreground">
                      {settingsPath}
                    </code>{' '}
                    in your editor.
                  </li>
                  <li>
                    Add each of the tools below to the{' '}
                    <code className="font-mono text-[10px]">permissions.allow</code> array. If the file
                    doesn&apos;t have a <code className="font-mono text-[10px]">permissions</code> block yet,
                    paste this exact shape:
                    <pre className="mt-1.5 whitespace-pre-wrap rounded-md border bg-muted/40 p-2 font-mono text-[10.5px] text-foreground">{`{
  "permissions": {
    "allow": [${skill.tools.map((t) => `"${t}"`).join(', ')}]
  }
}`}</pre>
                    For finer-grained control on a specific shell command, use{' '}
                    <code className="font-mono text-[10px]">&quot;Bash(git status)&quot;</code> or{' '}
                    <code className="font-mono text-[10px]">&quot;Bash(git diff *)&quot;</code>.
                  </li>
                  <li>Save the file.</li>
                  <li>
                    <span className="font-medium text-foreground">Start a new session.</span>{' '}
                    Open sessions cache the permission set at start — the change won&apos;t take effect
                    on a session already running.
                  </li>
                </ol>
              ) : (
                <p className="text-muted-foreground">
                  {runtimeBrand}&apos;s settings live at{' '}
                  <code className="rounded border bg-background px-1 py-0.5 font-mono text-[10px] text-foreground">
                    {settingsPath}
                  </code>
                  . The format isn&apos;t JSON, so the snippet above doesn&apos;t apply directly — consult
                  your runtime&apos;s permission docs for how to allow these tools:{' '}
                  {skill.tools.map((t, i) => (
                    <span key={t}>
                      {i > 0 ? ', ' : ''}<code className="font-mono text-[10px]">{t}</code>
                    </span>
                  ))}
                  .
                </p>
              )}
            </div>
          ),
        }
      : trust.kind === 'risky'
      ? {
          title: `Tighten the gate on ${skill.label}`,
          body: (
            <div className="space-y-3 text-xs">
              <p className="text-muted-foreground">
                Error rate exceeds what the tier&apos;s risk frame implies. Two paths — diagnose first,
                tighten only if the issue is structural.
              </p>
              <ol className="ml-4 list-decimal space-y-2 text-muted-foreground">
                <li>
                  <span className="font-medium text-foreground">Diagnose first.</span>{' '}
                  Click each tool chip above to drill into{' '}
                  <code className="font-mono text-[10px]">/tool-detail/&lt;tool&gt;</code>. The errors may
                  be a single argv pattern (e.g. one bad <code className="font-mono text-[10px]">Bash</code>{' '}
                  command), not the whole tool — fixing the call is cheaper than tightening permissions.
                </li>
                {isJsonSettings ? (
                  <li>
                    <span className="font-medium text-foreground">If the issue is structural,</span>{' '}
                    move the failing pattern to{' '}
                    <code className="font-mono text-[10px]">permissions.deny</code> in{' '}
                    <code className="rounded border bg-background px-1 py-0.5 font-mono text-[10px] text-foreground">
                      {settingsPath}
                    </code>
                    . Use specific patterns rather than blanket-denying the tool:
                    <pre className="mt-1.5 whitespace-pre-wrap rounded-md border bg-muted/40 p-2 font-mono text-[10.5px] text-foreground">{`{
  "permissions": {
    "deny": ["Bash(rm -rf *)", "Bash(git push --force *)"]
  }
}`}</pre>
                  </li>
                ) : (
                  <li>
                    <span className="font-medium text-foreground">If the issue is structural,</span>{' '}
                    edit your runtime&apos;s permissions config at{' '}
                    <code className="rounded border bg-background px-1 py-0.5 font-mono text-[10px] text-foreground">
                      {settingsPath}
                    </code>{' '}
                    to deny the failing pattern. Consult the runtime&apos;s docs for the exact schema.
                  </li>
                )}
                <li>
                  <span className="font-medium text-foreground">Start a new session</span> for the change
                  to take effect — running sessions keep their original permission set.
                </li>
              </ol>
            </div>
          ),
        }
      : null,
  ].filter(Boolean) as DrillSection[];

  return (
    <DrillSheet
      open={!!skill}
      onOpenChange={(o) => { if (!o) onClose(); }}
      kicker={`Skill · ${tier?.label ?? skill.tier}`}
      title={skill.label}
      description={tier?.headline}
      sections={sections}
    />
  );
}

// ─── Recommendations card ──────────────────────────────────────────────────
//
// External skill suggestions — curated list maintained at
// config/skills/recommendations.json, matched against the user's observed
// tool usage so we surface "your workflow already does this informally,
// formalising it would compound" instead of pushing every recommendation
// regardless of fit.

const MATCH_TONE: Record<SkillRecommendationMatch, string> = {
  high:   'border-chart-2/50 bg-chart-2/[0.06]',
  medium: 'border-chart-1/40 bg-chart-1/[0.05]',
  low:    'border-border/60 bg-muted/15',
};

const MATCH_LABEL: Record<SkillRecommendationMatch, string> = {
  high:   'high match',
  medium: 'partial match',
  low:    'low match',
};

function RecommendationsCard({ items }: { items: SkillRecommendation[] }) {
  const ranked = useMemo(() => items.slice(0, 6), [items]);
  const hasContent = items.length > 0;
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Recommended skills you don&apos;t have yet</CardTitle>
        <CardDescription className="text-xs">
          Curated patterns from published runtime docs and established plugins · ranked by how well
          your observed tool usage already overlaps the recommended pattern. Click through to read
          the original artifact before adding.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {!hasContent ? (
          <p className="py-3 text-xs italic text-muted-foreground">
            Nothing to recommend right now — the recommendation catalogue may be empty or every entry
            is already in your skill set.
          </p>
        ) : (
          <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {ranked.map((r) => (
              <li
                key={r.id}
                className={cn(
                  'flex flex-col gap-2 rounded-md border p-3',
                  MATCH_TONE[r.match],
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold">{r.label}</div>
                    <div className="mt-0.5 text-[10px] uppercase tracking-wider text-muted-foreground">
                      {r.tier} · {MATCH_LABEL[r.match]}
                    </div>
                  </div>
                  <a
                    href={r.source_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="num rounded border bg-background/60 px-1.5 py-0.5 text-[9px] uppercase tracking-wider text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    title={r.source_url}
                  >
                    {r.source} ↗
                  </a>
                </div>
                <p className="text-[11px] leading-snug text-muted-foreground">
                  {r.description}
                </p>
                <div className="flex flex-wrap gap-1">
                  {r.tools.map((t) => (
                    <span
                      key={t}
                      className={cn(
                        'num rounded border px-1 py-0.5 text-[9px]',
                        r.overlap_tools.includes(t)
                          ? 'border-chart-2/40 bg-chart-2/[0.10] text-chart-2'
                          : 'bg-background/40 text-muted-foreground',
                      )}
                      title={r.overlap_tools.includes(t) ? 'You already use this tool' : 'Not yet in your usage'}
                    >
                      {t}
                    </span>
                  ))}
                </div>
                <p className="text-[10.5px] italic leading-snug text-muted-foreground/80">
                  {r.rationale}
                </p>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
