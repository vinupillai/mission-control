import { useMemo, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { LoadingState, LoadingStrip } from '@/components/widgets/charter/loading-states';
import { StatBox } from '@/components/widgets/StatBox';
import { Takeaway } from '@/components/widgets/charter/Takeaway';
import { PrimitiveRow } from '@/components/widgets/charter/PrimitiveRow';
import { ActionConfirmSheet } from '@/components/widgets/ActionConfirmSheet';
import { primitiveToActionRequest } from '@/components/widgets/charter/primitiveToActionRequest';
import { InsightStrip, type Insight } from '@/components/widgets/charter/InsightStrip';
import { findPrimitiveById, findPriorityGapInComponent } from '@/components/widgets/charter/findPrimitive';
import { DrillSheet, type DrillSection } from '@/components/widgets/charter/DrillSheet';
import { useHarnessCharter, useHarnessPermissions } from '@/hooks/useApi';
import { useRestoreDrill } from '@/lib/use-restore-drill';
import { pushReturnContext } from '@/lib/return-context';
import { formatCount, formatPercent, formatPercentRaw } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import type { CharterPrimitive, HarnessAuditEntry, HarnessPermissionRing } from '@/lib/api';

type PerToolRow = {
  tool: string;
  ring: HarnessAuditEntry['ring'];
  grants: number;
  denies: number;
  total: number;
  denyRate: number;
};

const TOP_TOOLS = 10;

const RING_TONE: Record<HarnessAuditEntry['ring'], { swatch: string; text: string; label: string }> = {
  user:    { swatch: 'bg-chart-2',    text: 'text-chart-2',    label: 'user · auto-approve' },
  sandbox: { swatch: 'bg-chart-1',    text: 'text-chart-1',    label: 'sandbox · ask' },
  kernel:  { swatch: 'bg-chart-5',    text: 'text-chart-5',    label: 'kernel · deny / boundary' },
};

export function HarnessPermissionsTab() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: charter, isLoading: loadingCharter } = useHarnessCharter();
  const { data: perms, isLoading: loadingPerms } = useHarnessPermissions();
  const [applyTarget, setApplyTarget] = useState<CharterPrimitive | null>(null);
  const [topToolDrillOpen, setTopToolDrillOpen] = useState(false);
  const [denyRateDrillOpen, setDenyRateDrillOpen] = useState(false);

  // Re-open the matching permissions drill when ?restore=<key> is present.
  useRestoreDrill((drill) => {
    if (drill.kind === 'top-tool') setTopToolDrillOpen(true);
    else if (drill.kind === 'deny-rate') setDenyRateDrillOpen(true);
  });

  const primitives = useMemo(
    () => (charter?.primitives ?? []).filter((p) => p.component === 'permissions'),
    [charter],
  );
  const allPrimitives = charter?.primitives ?? [];

  // Per-tool decision aggregation from the real audit log. The audit ships
  // grant/deny rows tagged with ring + tool — no defensive `as any` needed.
  const perTool: PerToolRow[] = useMemo(() => {
    const audit = perms?.audit ?? [];
    if (audit.length === 0) return [];
    const map = new Map<string, PerToolRow>();
    for (const a of audit) {
      const key = `${a.tool}::${a.ring}`;
      const row = map.get(key) ?? { tool: a.tool, ring: a.ring, grants: 0, denies: 0, total: 0, denyRate: 0 };
      if (a.outcome === 'grant') row.grants += 1; else row.denies += 1;
      row.total += 1;
      row.denyRate = row.total > 0 ? row.denies / row.total : 0;
      map.set(key, row);
    }
    return Array.from(map.values()).sort((a, b) => b.total - a.total).slice(0, TOP_TOOLS);
  }, [perms]);

  const ringTotals = useMemo(() => {
    const audit = perms?.audit ?? [];
    const totals: Record<HarnessAuditEntry['ring'], { grants: number; denies: number; total: number }> = {
      user:    { grants: 0, denies: 0, total: 0 },
      sandbox: { grants: 0, denies: 0, total: 0 },
      kernel:  { grants: 0, denies: 0, total: 0 },
    };
    for (const a of audit) {
      const t = totals[a.ring];
      if (a.outcome === 'grant') t.grants += 1; else t.denies += 1;
      t.total += 1;
    }
    return totals;
  }, [perms]);

  const onApplied = () => {
    if (applyTarget) toast.success(`Installed ${applyTarget.title}`);
    setApplyTarget(null);
    qc.invalidateQueries({ queryKey: ['harness-charter'] });
    qc.invalidateQueries({ queryKey: ['actions-log'] });
  };
  const action = applyTarget ? primitiveToActionRequest(applyTarget) : null;

  // Real summary fields — no defensive casts.
  const grants = perms?.summary.grants_30d ?? 0;
  const denies = perms?.summary.denies_30d ?? 0;
  const denyRate = perms?.summary.deny_rate ?? 0;
  const ringCount = perms?.rings.length ?? 0;
  const auditLen = perms?.audit.length ?? 0;

  // Drill into a specific tool's detail page, pushing a return-context key so
  // the user lands back on Permissions tab when they back out.
  const drillToToolDetail = (toolName: string, returnLabelPrefix: string) => {
    const key = pushReturnContext({
      label: `${returnLabelPrefix} · ${toolName}`,
      to: '/harness?tab=permissions',
    });
    navigate({ to: `/tool-detail/${encodeURIComponent(toolName)}?return=${key}` as never });
  };

  const permissionsInsights = useMemo<Insight[]>(() => {
    const out: Insight[] = [];

    // Empty audit log — install a logger. The action IS the install; there's
    // no data to drill into yet, so no secondary.
    if (auditLen === 0) {
      const prim =
        findPrimitiveById(allPrimitives, 'permission-trace-logger')
        ?? findPriorityGapInComponent(allPrimitives, 'permissions');
      if (prim) {
        out.push({
          observation: 'No permission decisions logged yet.',
          recommendation: 'Install a permission-trace-logger hook to start capturing your decision pattern.',
          severity: 'info',
          ctaLabel: truncateLabel(`Install ${prim.title}`),
          onCta: () => setApplyTarget(prim),
        });
      } else {
        // No primitive available — observation alone is still useful.
        out.push({
          observation: 'No permission decisions logged yet.',
          recommendation: 'A permission-trace-logger hook would capture grants, denies, and ring usage.',
          severity: 'info',
        });
      }
      return out;
    }

    // A — most-asked tool drives X% of decisions on its ring. Primary: drill
    // into the tool's full detail page; the ring-breakdown sheet is secondary.
    if (perTool.length > 0) {
      const top = perTool[0];
      const totalDecisions = perTool.reduce((s, r) => s + r.total, 0);
      const share = totalDecisions > 0 ? top.total / totalDecisions : 0;
      if (share > 0.2) {
        out.push({
          observation: `${top.tool} drives ${formatPercentRaw(share * 100)} of recent decisions on the ${top.ring} ring.`,
          recommendation: 'Review whether a tighter pattern would auto-approve this tool\'s safe paths.',
          severity: 'opportunity',
          ctaLabel: `View ${truncateLabel(top.tool, 18)} detail`,
          onCta: () => drillToToolDetail(top.tool, 'Permissions · top tool'),
          secondaryCtaLabel: 'Ring breakdown',
          onSecondaryCta: () => setTopToolDrillOpen(true),
        });
      }
    }

    // B — high deny rate. Aggregate insight — open the deny-rate drill.
    if (denyRate > 0.2) {
      out.push({
        observation: `Deny rate is ${formatPercent(denyRate)} — your harness is rejecting many actions.`,
        recommendation: 'This is healthy if your work is exploratory; if it\'s repetitive, consider expanding rules.',
        severity: 'warn',
        ctaLabel: 'Review denies',
        onCta: () => setDenyRateDrillOpen(true),
      });
    }
    return out;
  }, [auditLen, perTool, denyRate, allPrimitives, navigate]); // eslint-disable-line react-hooks/exhaustive-deps

  // Takeaways — both rooted in real per-tool aggregates.
  const takeawayLine = useMemo(() => {
    if (perTool.length === 0) {
      return 'Audit log is empty for the current window — no decisions to score.';
    }
    const denied = perTool.filter((r) => r.denies > 0).sort((a, b) => b.denies - a.denies);
    if (denied.length === 0) {
      return `Top tool by decision volume is ${perTool[0].tool} (${formatCount(perTool[0].total)} grants, 0 denies) — fail-closed boundary is holding without friction.`;
    }
    const top = denied[0];
    return `${top.tool} drove ${formatCount(top.denies)} denies on the ${top.ring} ring (${formatPercentRaw(top.denyRate * 100)} deny rate) — review whether the rule should auto-approve a tighter sub-pattern.`;
  }, [perTool]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <ShieldCheck className="h-5 w-5 text-muted-foreground" />
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">Permissions</h2>
            <Badge variant="outline" className="text-[10px]">Component 3 · Permission system</Badge>
            <Badge variant="outline" className="text-[10px]">Axiom 5 · Fail-closed</Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Graduated authorisation · deny-first defaults · auto-approve baseline · multi-signer (Improvement #3)
          </p>
        </div>
        {(loadingPerms || loadingCharter) ? (
          <div className="ml-auto">
            <LoadingStrip label="Loading permissions data…" />
          </div>
        ) : null}
      </div>

      {/* Insight strip — observations + one-click actions */}
      <InsightStrip insights={permissionsInsights} loading={loadingPerms || loadingCharter} />

      {/* Primary viz — per-tool decision table + ring strip */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Per-tool decisions · 30d</CardTitle>
          <CardDescription className="text-xs">
            Real audit log grouped by <code>tool × ring</code> · top {TOP_TOOLS} by decision volume.
            Grants &amp; denies are concrete entries from <code>HarnessPermissionsResponse.audit</code>.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingPerms ? (
            <LoadingState label="Loading per-tool decisions…" height="h-72" />
          ) : perTool.length === 0 ? (
            <p className="py-8 text-center text-[11px] italic text-muted-foreground">
              No permission audit entries in this window.
            </p>
          ) : (
            <div className="space-y-4">
              <RingStrip totals={ringTotals} />
              <PerToolList rows={perTool} />
            </div>
          )}
          {!loadingPerms ? <Takeaway>{takeawayLine}</Takeaway> : null}
        </CardContent>
      </Card>

      {/* Stat strip */}
      <div className="grid gap-3 md:grid-cols-4">
        <StatBox
          kicker="Grants"
          value={formatCount(grants)}
          tone="positive"
          sub="last 30d"
        />
        <StatBox
          kicker="Denies"
          value={formatCount(denies)}
          tone="peak"
          sub="fail-closed protections"
        />
        <StatBox
          kicker="Deny rate"
          value={formatPercent(denyRate)}
          tone={denyRate > 0.2 ? 'destructive' : 'default'}
          sub="of all decisions"
        />
        <StatBox
          kicker="Permission primitives"
          value={formatCount(primitives.length)}
          tone="muted"
          sub={`across ${formatCount(ringCount)} rings`}
        />
      </div>

      {/* Rings — real `rings` field, real permitted/denied lists */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Decision rings</CardTitle>
          <CardDescription className="text-xs">
            Configured rings · permitted &amp; denied tool patterns from <code>rings[*].permitted / denied</code>
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingPerms ? (
            <LoadingState label="Loading rings…" height="h-32" />
          ) : !perms || perms.rings.length === 0 ? (
            <p className="text-[11px] italic text-muted-foreground">No rings configured.</p>
          ) : (
            <ul className="space-y-3">
              {perms.rings.map((r) => (
                <RingRow key={r.id} ring={r} />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {/* Primitives ranked */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Permission primitives</CardTitle>
          <CardDescription className="text-xs">
            Decision trace · auto-approve baseline · multi-signer rules — sorted by leverage
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingCharter ? (
            <LoadingState label="Loading permission primitives…" height="h-32" />
          ) : primitives.length === 0 ? (
            <p className="text-[11px] italic text-muted-foreground">
              No primitives mapped to <code>component: permissions</code> yet.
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

      <TopToolDrill
        open={topToolDrillOpen}
        onClose={() => setTopToolDrillOpen(false)}
        rows={perTool}
      />
      <DenyRateDrill
        open={denyRateDrillOpen}
        onClose={() => setDenyRateDrillOpen(false)}
        rows={perTool}
        denyRate={denyRate}
        denies={denies}
        grants={grants}
      />
    </div>
  );
}

// ─── Top-tool drill — show ring breakdown for the dominant tool ───────────

function TopToolDrill({
  open, onClose, rows,
}: {
  open: boolean;
  onClose: () => void;
  rows: PerToolRow[];
}) {
  const top = rows[0];
  const totalDecisions = rows.reduce((s, r) => s + r.total, 0);
  const sections: DrillSection[] = top ? [
    {
      title: 'Top tool',
      body: (
        <div className="grid grid-cols-2 gap-3">
          <StatBox kicker="Tool"        value={top.tool} />
          <StatBox kicker="Ring"        value={top.ring} tone="muted" />
          <StatBox kicker="Grants"      value={formatCount(top.grants)} tone="positive" />
          <StatBox kicker="Denies"      value={formatCount(top.denies)} tone={top.denies > 0 ? 'destructive' : 'muted'} />
          <StatBox
            kicker="Deny rate"
            value={formatPercentRaw(top.denyRate * 100)}
            tone={top.denyRate > 0.2 ? 'destructive' : 'default'}
          />
          <StatBox
            kicker="Share of decisions"
            value={formatPercentRaw((top.total / Math.max(totalDecisions, 1)) * 100)}
            tone="primary"
            sub={`${formatCount(top.total)} of ${formatCount(totalDecisions)}`}
          />
        </div>
      ),
    },
    {
      title: 'Why this matters',
      body: (
        <p className="text-xs text-muted-foreground">
          A single tool concentrating decisions usually means your auto-approve baseline is too coarse.
          Tighten the matching pattern in your rules so the tool's safe paths grant silently and only
          edge cases ask.
        </p>
      ),
    },
  ] : [];

  return (
    <DrillSheet
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      kicker="Top tool by decision volume"
      title={top ? top.tool : 'No data'}
      description={top ? `${formatPercentRaw((top.total / Math.max(totalDecisions, 1)) * 100)} of all permission decisions in 30d` : undefined}
      sections={sections}
      drillTo={top ? {
        label: `Open ${top.tool} detail`,
        to: `/tool-detail/${encodeURIComponent(top.tool)}`,
      } : undefined}
      returnLabel={top ? `Permissions · top tool ${top.tool}` : 'Permissions · top tool'}
      returnTo={'/harness?tab=permissions'}
      returnDrill={{ kind: 'top-tool', id: top?.tool ?? 'all' }}
    />
  );
}

// ─── Deny-rate drill — show top-denies breakdown without leaving page ─────

function DenyRateDrill({
  open, onClose, rows, denyRate, denies, grants,
}: {
  open: boolean;
  onClose: () => void;
  rows: PerToolRow[];
  denyRate: number;
  denies: number;
  grants: number;
}) {
  const denied = useMemo(
    () => rows.filter((r) => r.denies > 0).sort((a, b) => b.denies - a.denies).slice(0, 8),
    [rows],
  );
  return (
    <DrillSheet
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      kicker="Deny-rate review"
      title={`Deny rate ${formatPercent(denyRate)}`}
      description={`${formatCount(denies)} denies vs ${formatCount(grants)} grants in 30d`}
      sections={[
        {
          title: 'Top denied tools',
          body: denied.length === 0 ? (
            <p className="text-[11px] italic text-muted-foreground">
              No denies recorded in this window.
            </p>
          ) : (
            <ul className="divide-y rounded-md border">
              {denied.map((r) => (
                <li key={`${r.tool}-${r.ring}`} className="flex items-center justify-between px-3 py-2 text-xs">
                  <span className="truncate font-medium">{r.tool}<span className="ml-2 text-[10px] text-muted-foreground">{r.ring}</span></span>
                  <span className="num text-[10px] text-destructive">
                    {formatCount(r.denies)} denies · {formatPercentRaw(r.denyRate * 100)}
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
              High deny-rate is healthy when work is exploratory — the harness is doing its job.
              When the same tool keeps getting denied for the same reason, that's a rule waiting
              to be widened.
            </p>
          ),
        },
      ]}
      returnLabel={'Permissions · deny rate'}
      returnTo={'/harness?tab=permissions'}
      returnDrill={{ kind: 'deny-rate', id: 'all' }}
    />
  );
}

function truncateLabel(label: string, max = 28): string {
  return label.length <= max ? label : `${label.slice(0, max - 1)}…`;
}

// ─── Ring strip — segmented bar of grants/denies per ring ──────────────────

function RingStrip({
  totals,
}: {
  totals: Record<HarnessAuditEntry['ring'], { grants: number; denies: number; total: number }>;
}) {
  const grandTotal = totals.user.total + totals.sandbox.total + totals.kernel.total;
  if (grandTotal === 0) return null;
  const rings: HarnessAuditEntry['ring'][] = ['user', 'sandbox', 'kernel'];
  return (
    <div>
      <div className="mb-2 flex items-center justify-between text-[10px] uppercase tracking-wider text-muted-foreground">
        <span>Ring distribution</span>
        <span className="num">{formatCount(grandTotal)} decisions</span>
      </div>
      <div className="flex h-3 w-full overflow-hidden rounded">
        {rings.map((r) => {
          const t = totals[r];
          if (t.total === 0) return null;
          const pct = (t.total / grandTotal) * 100;
          return (
            <div
              key={r}
              className={cn(RING_TONE[r].swatch, 'h-full')}
              style={{ width: `${pct}%` }}
              aria-label={`${r} ring ${formatPercentRaw(pct)}`}
            />
          );
        })}
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[10px] text-muted-foreground">
        {rings.map((r) => {
          const t = totals[r];
          if (t.total === 0) return null;
          return (
            <span key={r} className="inline-flex items-center gap-1.5">
              <span aria-hidden className={cn('h-2 w-3 rounded-sm', RING_TONE[r].swatch)} />
              <span>
                {RING_TONE[r].label} · <span className="num">{formatCount(t.grants)} grants</span> ·{' '}
                <span className="num">{formatCount(t.denies)} denies</span>
              </span>
            </span>
          );
        })}
      </div>
    </div>
  );
}

// ─── Per-tool decision rows ────────────────────────────────────────────────

function PerToolList({ rows }: { rows: PerToolRow[] }) {
  const max = Math.max(1, ...rows.map((r) => r.total));
  return (
    <div className="overflow-hidden rounded-md border">
      <div
        className="grid gap-3 border-b bg-muted/30 px-3 py-2 text-[10px] uppercase tracking-wider text-muted-foreground"
        style={{ gridTemplateColumns: '2fr 1fr 1fr 1fr 1.5fr' }}
      >
        <div>Tool · ring</div>
        <div className="text-right">Grants</div>
        <div className="text-right">Denies</div>
        <div className="text-right">Deny rate</div>
        <div>Volume</div>
      </div>
      <ul className="divide-y">
        {rows.map((r, i) => {
          const widthPct = Math.min(100, Math.max(2, (r.total / max) * 100));
          const tone = RING_TONE[r.ring];
          const denyToneClass =
            r.denyRate > 0.2 ? 'text-destructive' :
            r.denyRate > 0.05 ? 'text-chart-1' :
            'text-foreground/80';
          return (
            <li
              key={`${r.tool}-${r.ring}-${i}`}
              className="grid items-center gap-3 px-3 py-2"
              style={{ gridTemplateColumns: '2fr 1fr 1fr 1fr 1.5fr' }}
            >
              <div className="flex items-center gap-2 truncate">
                <span aria-hidden className={cn('h-2 w-2 rounded-sm', tone.swatch)} />
                <span className="truncate text-xs font-medium">{r.tool}</span>
                <span className={cn('text-[10px] uppercase tracking-wider', tone.text)}>{r.ring}</span>
              </div>
              <div className="num text-right text-xs">{formatCount(r.grants)}</div>
              <div className="num text-right text-xs">{formatCount(r.denies)}</div>
              <div className={cn('num text-right text-xs', denyToneClass)}>
                {formatPercentRaw(r.denyRate * 100)}
              </div>
              <div className="flex items-center">
                <div className="h-2 w-full rounded bg-muted/40">
                  <div
                    className={cn('h-2 rounded', tone.swatch, 'opacity-70')}
                    style={{ width: `${widthPct}%` }}
                  />
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ─── Ring detail row — permitted / denied lists ────────────────────────────

function RingRow({ ring }: { ring: HarnessPermissionRing }) {
  const tone = RING_TONE[ring.id];
  return (
    <li className="rounded-md border bg-muted/10 p-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span aria-hidden className={cn('h-2 w-2 rounded-sm', tone.swatch)} />
          <span className="text-xs font-semibold">{ring.label}</span>
          <span className={cn('text-[10px] uppercase tracking-wider', tone.text)}>{ring.id}</span>
        </div>
        <span className="num text-[10px] text-muted-foreground">
          {formatCount(ring.permitted.length)} permitted · {formatCount(ring.denied.length)} denied
        </span>
      </div>
      <p className="mt-1 text-[11px] text-muted-foreground">{ring.description}</p>
      {ring.permitted.length > 0 ? (
        <div className="mt-2">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Permitted</div>
          <div className="mt-1 flex flex-wrap gap-1">
            {ring.permitted.map((p) => (
              <code key={p} className="rounded border bg-background px-1.5 py-0.5 text-[10px]">{p}</code>
            ))}
          </div>
        </div>
      ) : null}
      {ring.denied.length > 0 ? (
        <div className="mt-2">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Denied</div>
          <div className="mt-1 flex flex-wrap gap-1">
            {ring.denied.map((p) => (
              <code key={p} className="rounded border border-destructive/30 bg-destructive/5 px-1.5 py-0.5 text-[10px] text-destructive">{p}</code>
            ))}
          </div>
        </div>
      ) : null}
    </li>
  );
}
