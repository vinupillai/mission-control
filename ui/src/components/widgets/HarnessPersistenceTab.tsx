import { useMemo, useState } from 'react';
import { Database } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { LoadingState, LoadingStrip } from '@/components/widgets/charter/loading-states';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { StatBox } from '@/components/widgets/StatBox';
import { ActionConfirmSheet } from '@/components/widgets/ActionConfirmSheet';
import { primitiveToActionRequest } from '@/components/widgets/charter/primitiveToActionRequest';
import { PrimitiveRow } from '@/components/widgets/charter/PrimitiveRow';
import { InsightStrip, type Insight } from '@/components/widgets/charter/InsightStrip';
import { findPrimitiveById, findPriorityGapInComponent } from '@/components/widgets/charter/findPrimitive';
import { useHarnessCharter, useSessions } from '@/hooks/useApi';
import { formatCount, formatPercentRaw } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import type { CharterPrimitive, SessionRow } from '@/lib/api';

const STRIP_DAYS = 30;
const CELL_W = 22;
const CELL_GAP = 2;
const CELL_H = 56;
const PADDING_X = 20;
const STRIP_W = CELL_W * STRIP_DAYS + PADDING_X * 2;
const STRIP_H = CELL_H + 36;

// A session is "audited" when its JSONL had enough data to compute both
// total_tokens > 0 AND duration_ms > 0. This is a heuristic stand-in for a
// proper audit-completeness signal until /api/persistence/audit lands.
// TODO: real audit-completeness when /api/persistence/audit endpoint lands.
type DayBucket = {
  date: string;          // YYYY-MM-DD (local)
  sessions: number;
  audited: number;
  completeness: number;  // 0..1
};

function isAudited(s: SessionRow): boolean {
  return s.total_tokens > 0 && s.duration_ms != null && s.duration_ms > 0;
}

function localDateKey(iso: string | null): string | null {
  if (!iso) return null;
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return null;
  // Local-day bucketing — matches DNA §23.
  const y = t.getFullYear();
  const m = String(t.getMonth() + 1).padStart(2, '0');
  const d = String(t.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function buildStrip(sessions: SessionRow[], days: number): DayBucket[] {
  const buckets = new Map<string, { sessions: number; audited: number }>();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const out: DayBucket[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const key = `${y}-${m}-${dd}`;
    buckets.set(key, { sessions: 0, audited: 0 });
    out.push({ date: key, sessions: 0, audited: 0, completeness: 0 });
  }
  for (const s of sessions) {
    const key = localDateKey(s.started_at);
    if (!key) continue;
    const b = buckets.get(key);
    if (!b) continue;
    b.sessions += 1;
    if (isAudited(s)) b.audited += 1;
  }
  for (const row of out) {
    const b = buckets.get(row.date)!;
    row.sessions = b.sessions;
    row.audited = b.audited;
    row.completeness = b.sessions > 0 ? b.audited / b.sessions : 0;
  }
  return out;
}

export function HarnessPersistenceTab() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: charter, isLoading: loadingCharter } = useHarnessCharter();
  // Pull plenty of sessions so 30 days of buckets fill — sessions API is local
  // SQLite, 500 rows is cheap and covers all but the busiest months.
  const { data: sessionsData, isLoading: loadingSessions } = useSessions('30d', 500);
  const [applyTarget, setApplyTarget] = useState<CharterPrimitive | null>(null);

  const primitives = useMemo(
    () => (charter?.primitives ?? []).filter((p) => p.component === 'persistence'),
    [charter],
  );
  const allPrimitives = charter?.primitives ?? [];
  const sessions = sessionsData?.items ?? [];

  const strip = useMemo(() => buildStrip(sessions, STRIP_DAYS), [sessions]);

  const stats = useMemo(() => {
    const totalSessions = strip.reduce((s, b) => s + b.sessions, 0);
    const totalAudited = strip.reduce((s, b) => s + b.audited, 0);
    const avgCompleteness = totalSessions > 0 ? totalAudited / totalSessions : 0;
    const activeDays = strip.filter((b) => b.sessions > 0).length;
    const goodDays = strip.filter((b) => b.sessions > 0 && b.completeness >= 0.95).length;
    return { totalSessions, totalAudited, avgCompleteness, activeDays, goodDays };
  }, [strip]);

  const onApplied = () => {
    if (applyTarget) toast.success(`Installed ${applyTarget.title}`);
    setApplyTarget(null);
    qc.invalidateQueries({ queryKey: ['harness-charter'] });
    qc.invalidateQueries({ queryKey: ['actions-log'] });
  };
  const action = applyTarget ? primitiveToActionRequest(applyTarget) : null;

  const persistenceInsights = useMemo<Insight[]>(() => {
    const out: Insight[] = [];
    if (stats.totalSessions === 0) return out;

    // A — audit gap (< 95% completeness). Primary: install validator. If no
    // primitive exists, the observation alone still earns the insight slot.
    if (stats.avgCompleteness < 0.95) {
      const gapPct = (1 - stats.avgCompleteness) * 100;
      const prim =
        findPrimitiveById(allPrimitives, 'session-jsonl-validator')
        ?? findPriorityGapInComponent(allPrimitives, 'persistence');
      out.push({
        observation: `${formatPercentRaw(stats.avgCompleteness * 100)} of sessions are fully audited — ${formatPercentRaw(gapPct)} have incomplete JSONL.`,
        recommendation: 'Install a session-jsonl-validator skill to catch schema drift before it\'s lost.',
        severity: 'warn',
        ctaLabel: prim ? truncateLabel(`Install ${prim.title}`) : undefined,
        onCta: prim ? () => setApplyTarget(prim) : undefined,
      });
    }

    // B — high-volume + imperfect audit = resume coverage opportunity. Broad
    // observation — informational. The fix is the same validator install in
    // insight A; no point duplicating the CTA.
    const sessionsPerDay = stats.activeDays > 0 ? stats.totalSessions / stats.activeDays : 0;
    if (sessionsPerDay > 5 && stats.avgCompleteness < 1) {
      out.push({
        observation: `You'd benefit from a resume-aware persistence model — ${formatCount(Math.round(sessionsPerDay))} sessions per day deserve guaranteed reconstructability.`,
        recommendation: 'Build resume hooks atop a verified JSONL substrate so /continue is always trustworthy.',
        severity: 'opportunity',
      });
    }
    return out;
  }, [stats, allPrimitives, navigate]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <Database className="h-5 w-5 text-muted-foreground" />
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">Persistence</h2>
            <Badge variant="outline" className="text-[10px]">Component 6 · Session persistence</Badge>
            <Badge variant="outline" className="text-[10px]">Axiom 3 · Append-only auditability</Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Append-only JSONL audit · session resume coverage · reconstructability over time.
          </p>
        </div>
        {(loadingSessions || loadingCharter) ? (
          <div className="ml-auto">
            <LoadingStrip label="Loading persistence data…" />
          </div>
        ) : null}
      </div>

      {/* Insight strip — observations + one-click actions */}
      <InsightStrip insights={persistenceInsights} loading={loadingSessions || loadingCharter} />

      {/* Primary viz — 30d audit horizon strip */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Audit horizon · 30d</CardTitle>
          <CardDescription className="text-xs">
            One cell per local day · cell opacity grows with session count · colour encodes
            audit-completeness (deeper = more sessions reconstructable from JSONL · pale = thin).
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingSessions ? (
            <LoadingState label="Loading audit horizon…" height="h-[88px]" />
          ) : strip.length === 0 ? (
            <p className="py-8 text-center text-[11px] italic text-muted-foreground">
              No session data in this range.
            </p>
          ) : (
            <AuditStrip strip={strip} />
          )}
          <ChartLegend
            className="mt-3"
            items={[
              { kind: 'mid',  label: 'full audit (≥ 95%)' },
              { kind: 'high', label: 'partial audit (75–95%)' },
              { kind: 'peak', label: 'thin audit (< 75%)' },
              { kind: 'low',  label: 'no sessions' },
            ]}
          />
        </CardContent>
      </Card>

      {/* Stat strip */}
      <div className="grid gap-3 md:grid-cols-4">
        <StatBox
          kicker="Sessions tracked"
          value={formatCount(stats.totalSessions)}
          tone="primary"
          sub={`across ${formatCount(stats.activeDays)} active days`}
        />
        <StatBox
          kicker="Audit completeness"
          value={stats.totalSessions > 0 ? formatPercentRaw(stats.avgCompleteness * 100) : '—'}
          tone={
            stats.avgCompleteness >= 0.95 ? 'positive' :
            stats.avgCompleteness >= 0.75 ? 'warn' :
                                            'destructive'
          }
          sub="audited / total · 30d"
        />
        <StatBox
          kicker="Resume gap rate"
          value="—"
          tone="muted"
          sub="awaiting /api/persistence/audit"
        />
        <StatBox
          kicker="Persistence primitives"
          value={formatCount(primitives.length)}
          tone="muted"
          sub="mapped to Component 6"
        />
      </div>

      {/* Primitives ranked */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Persistence primitives</CardTitle>
          <CardDescription className="text-xs">
            JSONL audit guards · resume hooks · session-checkpoint skills — sorted by leverage
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingCharter ? (
            <LoadingState label="Loading persistence primitives…" height="h-32" />
          ) : primitives.length === 0 ? (
            <p className="text-[11px] italic text-muted-foreground">
              No primitives mapped to <code>component: persistence</code> yet.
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
    </div>
  );
}

function truncateLabel(label: string, max = 28): string {
  return label.length <= max ? label : `${label.slice(0, max - 1)}…`;
}

// ─── 30-day audit horizon strip ────────────────────────────────────────────

function AuditStrip({ strip }: { strip: DayBucket[] }) {
  const maxSessions = strip.reduce((m, b) => Math.max(m, b.sessions), 0);
  // Tick every ~5 days so the x axis stays legible without crowding.
  const tickEvery = 5;

  return (
    <svg
      viewBox={`0 0 ${STRIP_W} ${STRIP_H}`}
      className="w-full"
      role="img"
      aria-label="Persistence audit · last 30 days"
    >
      {strip.map((b, i) => {
        const x = PADDING_X + i * CELL_W;
        const opacity = maxSessions === 0 ? 0.15 : 0.25 + (b.sessions / maxSessions) * 0.75;
        const tone =
          b.sessions === 0          ? 'fill-muted' :
          b.completeness >= 0.95    ? 'fill-chart-2' :
          b.completeness >= 0.75    ? 'fill-chart-1' :
                                      'fill-chart-5';
        return (
          <Tooltip key={b.date}>
            <TooltipTrigger asChild>
              <rect
                x={x}
                y={0}
                width={CELL_W - CELL_GAP}
                height={CELL_H}
                rx={2}
                className={cn(tone, 'transition-opacity hover:opacity-100')}
                opacity={opacity}
              />
            </TooltipTrigger>
            <TooltipContent>
              <div className="space-y-0.5 text-[11px]">
                <div className="font-medium">{b.date}</div>
                <div className="num text-muted-foreground">
                  {formatCount(b.sessions)} sessions · {b.sessions > 0 ? formatPercentRaw(b.completeness * 100) : '—'} audit
                </div>
                <div className="num text-muted-foreground">
                  {formatCount(b.audited)} reconstructable from JSONL
                </div>
              </div>
            </TooltipContent>
          </Tooltip>
        );
      })}

      {/* X axis labels — every Nth day, plus the last cell */}
      {strip.map((b, i) => {
        if (i % tickEvery !== 0 && i !== strip.length - 1) return null;
        const x = PADDING_X + i * CELL_W + (CELL_W - CELL_GAP) / 2;
        return (
          <text
            key={`tick-${b.date}`}
            x={x}
            y={CELL_H + 14}
            textAnchor="middle"
            className="fill-muted-foreground"
            fontSize="9"
          >
            {b.date.slice(5)}
          </text>
        );
      })}
    </svg>
  );
}
