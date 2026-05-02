import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Puzzle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { LoadingState, LoadingStrip } from '@/components/widgets/charter/loading-states';
import { StatBox } from '@/components/widgets/StatBox';
import { Takeaway } from '@/components/widgets/charter/Takeaway';
import { PrimitiveRow } from '@/components/widgets/charter/PrimitiveRow';
import { ActionConfirmSheet } from '@/components/widgets/ActionConfirmSheet';
import { primitiveToActionRequest } from '@/components/widgets/charter/primitiveToActionRequest';
import { InsightStrip, type Insight } from '@/components/widgets/charter/InsightStrip';
import { findPriorityGapInTier } from '@/components/widgets/charter/findPrimitive';
import { DrillSheet, type DrillSection } from '@/components/widgets/charter/DrillSheet';
import { useHarnessCharter, useHarnessSkills, useHarnessMcp } from '@/hooks/useApi';
import { useRestoreDrill } from '@/lib/use-restore-drill';
import { formatCount } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import type { CharterPrimitive } from '@/lib/api';

type ExtTier = 'hook' | 'skill' | 'plugin' | 'mcp';

// Each tier's extension cost — context-budget DNA. Hooks live in settings, no
// runtime cost; MCP servers run their own process and pay it on every call.
const TIER_META: Record<ExtTier, { label: string; cost: string }> = {
  hook:   { label: 'Hook',   cost: 'cost-tier 1' },
  skill:  { label: 'Skill',  cost: 'cost-tier 2' },
  plugin: { label: 'Plugin', cost: 'cost-tier 3' },
  mcp:    { label: 'MCP',    cost: 'cost-tier 4' },
};
const TIER_ORDER: ExtTier[] = ['hook', 'skill', 'plugin', 'mcp'];

type TierBucket = {
  tier: ExtTier;
  deployed: string[];
  gap: string[];
};

export function HarnessExtensibilityTab() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: charter, isLoading: loadingCharter } = useHarnessCharter();
  const { data: skills, isLoading: loadingSkills } = useHarnessSkills('30d');
  const { data: mcp, isLoading: loadingMcp } = useHarnessMcp('30d');
  const [applyTarget, setApplyTarget] = useState<CharterPrimitive | null>(null);
  const [unusedMcpDrillOpen, setUnusedMcpDrillOpen] = useState(false);

  // Re-open the unused-MCP drill when ?restore=<key> resolves to it.
  useRestoreDrill((drill) => {
    if (drill.kind === 'unused-mcp') setUnusedMcpDrillOpen(true);
  });
  const [expanded, setExpanded] = useState<Record<ExtTier, boolean>>({
    hook: false, skill: false, plugin: false, mcp: false,
  });

  const primitives = useMemo(
    () => (charter?.primitives ?? []).filter((p) => p.component === 'extensibility'),
    [charter],
  );
  const allPrimitives = charter?.primitives ?? [];

  // Build the 4 tier buckets — deployed = real operational items (skills,
  // mcp servers) plus deployed primitives; gap = primitives still un-installed.
  const tiers: Record<ExtTier, TierBucket> = useMemo(() => {
    const buckets: Record<ExtTier, TierBucket> = {
      hook:   { tier: 'hook',   deployed: [], gap: [] },
      skill:  { tier: 'skill',  deployed: [], gap: [] },
      plugin: { tier: 'plugin', deployed: [], gap: [] },
      mcp:    { tier: 'mcp',    deployed: [], gap: [] },
    };
    for (const p of primitives) {
      const t = p.extension_tier;
      if (t !== 'hook' && t !== 'skill' && t !== 'plugin' && t !== 'mcp') continue;
      if (p.deployed) buckets[t].deployed.push(p.title);
      else            buckets[t].gap.push(p.title);
    }
    // Operational data — deployed skills come from /api/harness/skills and
    // MCP servers from /api/harness/mcp. Deduplicate against primitive titles.
    const skillSet = new Set(buckets.skill.deployed.map(lc));
    for (const s of skills?.items ?? []) {
      if (!skillSet.has(lc(s.label))) {
        buckets.skill.deployed.push(s.label);
        skillSet.add(lc(s.label));
      }
    }
    const mcpSet = new Set(buckets.mcp.deployed.map(lc));
    for (const m of mcp?.servers ?? []) {
      if (!mcpSet.has(lc(m.server))) {
        buckets.mcp.deployed.push(m.server);
        mcpSet.add(lc(m.server));
      }
    }
    return buckets;
  }, [primitives, skills, mcp]);

  const totalDeployed = TIER_ORDER.reduce((s, t) => s + tiers[t].deployed.length, 0);
  const totalGap = TIER_ORDER.reduce((s, t) => s + tiers[t].gap.length, 0);

  // Takeaway picks the dominant tier by deployed count. Quantified.
  const takeawayLine = useMemo(() => {
    if (totalDeployed === 0) {
      return 'No extensions deployed yet — every tier is a greenfield investment.';
    }
    const ranked = [...TIER_ORDER].sort((a, b) => tiers[b].deployed.length - tiers[a].deployed.length);
    const top = ranked[0];
    const topCount = tiers[top].deployed.length;
    return `${TIER_META[top].label} dominates your extension surface with ${formatCount(topCount)} deployed item${topCount === 1 ? '' : 's'} — your harness investment is concentrated there.`;
  }, [tiers, totalDeployed]);

  const onApplied = () => {
    if (applyTarget) toast.success(`Installed ${applyTarget.title}`);
    setApplyTarget(null);
    qc.invalidateQueries({ queryKey: ['harness-charter'] });
    qc.invalidateQueries({ queryKey: ['actions-log'] });
  };
  const action = applyTarget ? primitiveToActionRequest(applyTarget) : null;

  const loadingTiers = loadingSkills || loadingMcp || loadingCharter;

  const extensibilityInsights = useMemo<Insight[]>(() => {
    const out: Insight[] = [];

    // A — lowest-coverage tier with available gaps. Primary: install the
    // highest-leverage gap primitive in that tier. If no primitive exists,
    // drop the CTA — observation + recommendation alone is still actionable.
    const tierCounts = TIER_ORDER.map((t) => ({ tier: t, count: tiers[t].deployed.length }));
    const lowest = [...tierCounts].sort((a, b) => a.count - b.count)[0];
    if (lowest && lowest.count <= 1) {
      const prim = findPriorityGapInTier(allPrimitives, lowest.tier);
      out.push({
        observation: `You have ${formatCount(lowest.count)} ${TIER_META[lowest.tier].label.toLowerCase()} tier item${lowest.count === 1 ? '' : 's'} deployed — ${lowest.tier === 'hook' ? 'the cheapest extension tier in your harness' : 'the lightest tier coverage'}.`,
        recommendation: lowest.tier === 'hook'
          ? 'Hooks are the cheapest context-tier; install one to compound.'
          : `Add a ${TIER_META[lowest.tier].label.toLowerCase()} tier primitive to round out your extension surface.`,
        severity: 'opportunity',
        ctaLabel: prim ? truncateLabel(`Install ${prim.title}`) : undefined,
        onCta: prim ? () => setApplyTarget(prim) : undefined,
      });
    }

    // B — tier dominance — informational only. No clear action exists at the
    // tier level (the "fix" is to install something in the underweighted tier,
    // already covered by insight A). Render as observation-only.
    if (totalDeployed > 0) {
      const ranked = [...tierCounts].sort((a, b) => b.count - a.count);
      const top = ranked[0];
      const share = top.count / totalDeployed;
      if (share > 0.6) {
        out.push({
          observation: `${TIER_META[top.tier].label} dominates your extension surface (${Math.round(share * 100)}%) — your harness investment is concentrated.`,
          recommendation: 'Diversify across tiers — different tiers have different context-cost profiles.',
          severity: 'info',
        });
      }
    }

    // C — unused MCP servers (calls === 0 in 30d). Aggregate insight — open a
    // sheet listing the servers.
    const unusedMcp = (mcp?.servers ?? []).filter((s) => s.calls === 0);
    if (unusedMcp.length > 0) {
      out.push({
        observation: `${formatCount(unusedMcp.length)} MCP server${unusedMcp.length === 1 ? '' : 's'} haven't been called in 30 days.`,
        recommendation: 'Consider disabling unused MCP servers — they bloat tool schemas in every prompt.',
        severity: 'opportunity',
        ctaLabel: 'Review unused MCP',
        onCta: () => setUnusedMcpDrillOpen(true),
      });
    }
    return out;
  }, [tiers, totalDeployed, mcp, allPrimitives, navigate]); // eslint-disable-line react-hooks/exhaustive-deps

  const unusedMcpServers = useMemo(
    () => (mcp?.servers ?? []).filter((s) => s.calls === 0),
    [mcp],
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <Puzzle className="h-5 w-5 text-muted-foreground" />
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">Extensibility</h2>
            <Badge variant="outline" className="text-[10px]">Component 5 · Extensibility</Badge>
            <Badge variant="outline" className="text-[10px]">Axiom 4 · Context as scarce resource</Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Hooks · skills · plugins · MCP — graduated by extension cost-tier. Subsumes the prior Skills and MCP tabs.
          </p>
        </div>
        {loadingTiers ? (
          <div className="ml-auto">
            <LoadingStrip label="Loading extensibility data…" />
          </div>
        ) : null}
      </div>

      {/* Insight strip — observations + one-click actions */}
      <InsightStrip insights={extensibilityInsights} loading={loadingTiers} />

      {/* Primary viz — 4-column tier matrix with deployed / gap counts */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Extension-tier breakdown</CardTitle>
          <CardDescription className="text-xs">
            Hook / skill / plugin / MCP — deployed items vs. mapped gaps. Click a card to reveal full lists.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingTiers ? (
            <LoadingState label="Loading extension tiers…" height="h-48" />
          ) : (
            <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
              {TIER_ORDER.map((t) => (
                <TierCard
                  key={t}
                  bucket={tiers[t]}
                  expanded={expanded[t]}
                  onToggle={() => setExpanded((s) => ({ ...s, [t]: !s[t] }))}
                />
              ))}
            </div>
          )}
          <Takeaway>{takeawayLine}</Takeaway>
        </CardContent>
      </Card>

      {/* Stat strip */}
      <div className="grid gap-3 md:grid-cols-4">
        <StatBox
          kicker="Deployed"
          value={formatCount(totalDeployed)}
          tone="positive"
          sub="across all tiers"
        />
        <StatBox
          kicker="Gap"
          value={formatCount(totalGap)}
          tone="muted"
          sub="primitives un-installed"
        />
        <StatBox
          kicker="Skills tracked"
          value={formatCount(skills?.items?.length ?? 0)}
          tone="primary"
          sub="from /api/harness/skills"
        />
        <StatBox
          kicker="MCP servers"
          value={formatCount(mcp?.servers?.length ?? 0)}
          sub="active in 30d"
        />
      </div>

      {/* Primitives ranked */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Extensibility primitives</CardTitle>
          <CardDescription className="text-xs">
            Hooks · skills · plugins · MCP investments · doc-gardening · golden-principles — sorted by leverage
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingCharter ? (
            <LoadingState label="Loading extensibility primitives…" height="h-32" />
          ) : primitives.length === 0 ? (
            <p className="text-[11px] italic text-muted-foreground">
              No primitives mapped to <code>component: extensibility</code> yet.
            </p>
          ) : (
            <ul className="space-y-2">
              {[...primitives]
                .sort((a, b) => b.leverage - a.leverage)
                .map((p) => (
                  <PrimitiveRow key={p.id} primitive={p} onApply={() => setApplyTarget(p)} />
                ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {action && applyTarget ? (
        <ActionConfirmSheet
          open={!!applyTarget}
          onOpenChange={(o) => !o && setApplyTarget(null)}
          action={action}
          kind={action.kind}
          onApplied={onApplied}
        />
      ) : null}

      <UnusedMcpDrill
        open={unusedMcpDrillOpen}
        onClose={() => setUnusedMcpDrillOpen(false)}
        servers={unusedMcpServers}
      />
    </div>
  );
}

// ─── Unused MCP servers drill — keeps user on Extensibility surface ──────

function UnusedMcpDrill({
  open, onClose, servers,
}: {
  open: boolean;
  onClose: () => void;
  servers: { server: string; tool_count: number }[];
}) {
  const sections: DrillSection[] = [
    {
      title: 'Servers with zero calls in 30 days',
      body: servers.length === 0 ? (
        <p className="text-[11px] italic text-muted-foreground">All MCP servers earned at least one call.</p>
      ) : (
        <ul className="divide-y rounded-md border">
          {servers.map((s) => (
            <li key={s.server} className="flex items-center justify-between px-3 py-2 text-xs">
              <span className="truncate font-medium">{s.server}</span>
              <span className="num text-[10px] text-muted-foreground">
                {formatCount(s.tool_count)} tool{s.tool_count === 1 ? '' : 's'} · 0 calls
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
          Every MCP server ships its tool schemas to the model on every prompt — the schema itself is
          the cost, not the calls. Idle servers tax every loop iteration without paying back.
        </p>
      ),
    },
  ];
  return (
    <DrillSheet
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      kicker="Unused MCP servers"
      title={`${formatCount(servers.length)} server${servers.length === 1 ? '' : 's'} unused in 30d`}
      description="Disable them in your MCP config to shrink the per-prompt tool schema."
      sections={sections}
      returnLabel={'Extensibility · unused MCP'}
      returnTo={'/harness?tab=extensibility'}
      returnDrill={{ kind: 'unused-mcp', id: 'all' }}
    />
  );
}

// ─── Tier card ─────────────────────────────────────────────────────────────

function TierCard({
  bucket, expanded, onToggle,
}: {
  bucket: TierBucket;
  expanded: boolean;
  onToggle: () => void;
}) {
  const meta = TIER_META[bucket.tier];
  const previewCount = 3;
  const deployedPreview = bucket.deployed.slice(0, previewCount);
  const gapPreview = bucket.gap.slice(0, previewCount);
  const Caret = expanded ? ChevronDown : ChevronRight;

  return (
    <div className="flex h-full flex-col rounded-md border bg-muted/10 p-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold">{meta.label}</span>
        <span className="rounded border bg-background px-1.5 py-0.5 text-[9px] uppercase tracking-wider text-muted-foreground">
          {meta.cost}
        </span>
      </div>

      <div className="mt-2 flex items-baseline gap-3">
        <span className="num text-lg font-semibold text-chart-2">{formatCount(bucket.deployed.length)}</span>
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">deployed</span>
        <span className="ml-auto num text-sm text-muted-foreground">{formatCount(bucket.gap.length)}</span>
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">gap</span>
      </div>

      {/* Deployed preview */}
      {bucket.deployed.length > 0 ? (
        <div className="mt-3">
          <div className="text-[10px] uppercase tracking-wider text-chart-2">Deployed</div>
          <ul className="mt-1 space-y-0.5">
            {(expanded ? bucket.deployed : deployedPreview).map((name) => (
              <li key={`d-${name}`} className="truncate text-[11px]">
                {name}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="mt-3 text-[11px] italic text-muted-foreground">No items deployed.</div>
      )}

      {/* Gap preview */}
      {bucket.gap.length > 0 ? (
        <div className="mt-3">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Gap</div>
          <ul className="mt-1 space-y-0.5">
            {(expanded ? bucket.gap : gapPreview).map((name) => (
              <li key={`g-${name}`} className="truncate text-[11px] text-muted-foreground">
                {name}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Toggle — only meaningful when there's something past the preview */}
      {(bucket.deployed.length > previewCount || bucket.gap.length > previewCount) ? (
        <button
          type="button"
          onClick={onToggle}
          className={cn(
            'mt-3 inline-flex items-center gap-1 self-start text-[10px] uppercase tracking-wider',
            'text-muted-foreground transition-colors hover:text-foreground',
          )}
        >
          <Caret className="h-3 w-3" aria-hidden />
          {expanded ? 'collapse' : `show all ${formatCount(bucket.deployed.length + bucket.gap.length)}`}
        </button>
      ) : null}
    </div>
  );
}

const lc = (s: string) => s.toLowerCase();

function truncateLabel(label: string, max = 28): string {
  return label.length <= max ? label : `${label.slice(0, max - 1)}…`;
}
