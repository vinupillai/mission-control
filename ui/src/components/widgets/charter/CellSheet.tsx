import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { LoadingState } from '@/components/widgets/charter/loading-states';
import { Separator } from '@/components/ui/separator';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Donut } from '@/components/charts/Donut';
import { MiniBars } from '@/components/charts/MiniBars';
import { ChartLegend, INTENSITY_LEGEND } from '@/components/charts/ChartLegend';
import { useCharterCell } from '@/hooks/useApi';
import { formatCount } from '@/lib/format';
import { useDrillNav } from '@/lib/use-drill-nav';
import { ArrowUpRight, Check, Trash2 } from 'lucide-react';
import type { CharterPrimitive } from '@/lib/api';

export function CellSheet({
  open,
  onOpenChange,
  component,
  lens,
  axisVal,
  onApply,
  onUninstall,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  component: string | null;
  lens: string | null;
  axisVal: string | null;
  onApply: (p: CharterPrimitive) => void;
  onUninstall: (actionId: number) => void;
}) {
  const drillNav = useDrillNav();
  const { data, isLoading } = useCharterCell(component, lens, axisVal);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-[600px] sm:max-w-[600px]">
        <SheetHeader>
          <SheetTitle className="capitalize">{component} × {axisVal}</SheetTitle>
          <SheetDescription className="text-xs">
            Component {component} · {lens === 'control_types' ? 'control type' : 'extension tier'}: {axisVal}
          </SheetDescription>
        </SheetHeader>

        {isLoading || !data ? (
          <div className="mt-4 space-y-4">
            <LoadingState label="Loading cell summary…" height="h-32" />
            <LoadingState label="Loading investments…" height="h-48" />
          </div>
        ) : (
          <div className="mt-4 max-h-[calc(100vh-120px)] space-y-4 overflow-y-auto pr-2">
            {/* Region 1 — Status + Pain trend */}
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-md border bg-muted/20 p-3">
                <p className="text-[10px] uppercase tracking-wider text-muted-foreground">Status</p>
                <Donut
                  size={80}
                  slices={[
                    { label: 'deployed', value: data.summary.deployed_count, colorClass: 'text-chart-2' },
                    { label: 'gap', value: data.summary.gap_count, colorClass: 'text-muted-foreground' },
                  ]}
                  centerLabel={`${formatCount(data.summary.deployed_count)}/${formatCount(data.summary.mapped)}`}
                  centerSub="mapped"
                />
                <ChartLegend
                  className="mt-1 text-[9px]"
                  items={[
                    { kind: 'gate-sealed', label: 'deployed' },
                    { kind: 'gate-proposed', label: 'gap' },
                  ]}
                />
              </div>
              <div className="rounded-md border bg-muted/20 p-3">
                <p className="text-[10px] uppercase tracking-wider text-muted-foreground">Pain trend · 30d</p>
                <MiniBars
                  height={48}
                  bars={data.pain_trend.map((t) => ({ label: t.date, value: t.count }))}
                />
                <div className="flex items-baseline justify-between gap-2">
                  <p className="num text-[10px] text-muted-foreground">peak {formatCount(data.summary.peak_per_day)}×/day</p>
                  <ChartLegend items={INTENSITY_LEGEND} className="text-[9px]" />
                </div>
              </div>
            </div>

            <Separator />

            {/* Region 2 — Investments */}
            <div>
              <p className="mb-2 text-xs font-medium">Investments — ranked by leverage</p>
              <div className="space-y-2">
                {data.investments.length === 0 && (
                  <p className="text-[11px] italic text-muted-foreground">No gaps in this cell.</p>
                )}
                {data.investments.map((inv, i) => (
                  <div key={inv.id} className="rounded-md border p-3 hover:bg-muted/20">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-xs font-medium">{'●'.repeat(Math.max(3 - i, 1))} {inv.title}</span>
                      <span className="num text-[10px] text-muted-foreground">{formatCount(inv.pain)}× / 7d</span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[10px] text-muted-foreground">{inv.description}</p>
                    <div className="mt-2 flex items-center justify-between">
                      <div className="flex gap-1">
                        {inv.charter.axiom != null && <Badge variant="outline" className="text-[10px]">Axiom {inv.charter.axiom}</Badge>}
                        {inv.charter.improvement != null && <Badge variant="outline" className="text-[10px]">Imp #{inv.charter.improvement}</Badge>}
                        <Badge variant="outline" className="text-[10px]">{inv.action.kind}</Badge>
                      </div>
                      <Button size="sm" variant="outline" onClick={() => onApply(inv)}>Install →</Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <Separator />

            {/* Region 3 — Deployed (with outcome + uninstall) */}
            <div>
              <p className="mb-2 text-xs font-medium">Already deployed</p>
              {data.deployed.length === 0 ? (
                <p className="text-[11px] italic text-muted-foreground">Nothing deployed in this cell yet.</p>
              ) : (
                <ul className="space-y-2">
                  {data.deployed.map((d) => (
                    <li key={d.id} className="group rounded-md border p-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 text-[11px]">
                          <Check className="h-3 w-3 text-chart-2" />
                          {d.title}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <OutcomeBadge outcome={d.outcome} />
                          {d.action_id != null && (
                            <button
                              type="button"
                              aria-label="Uninstall"
                              className="opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100"
                              onClick={() => onUninstall(d.action_id!)}
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </div>
                      {d.action_id != null && d.pain_pre + d.pain_post > 0 && (
                        <div className="mt-2 grid grid-cols-2 gap-2 text-[10px]">
                          {/* API only carries the rolled-up pre/post totals,
                              not a per-day distribution — surface the totals
                              directly with a delta arrow rather than a flat
                              fabricated 7-bar shape. */}
                          <div className="rounded border bg-muted/20 px-2 py-1">
                            <p className="text-[9px] uppercase tracking-wider text-muted-foreground">14d pre</p>
                            <p className="num font-medium text-foreground">{formatCount(d.pain_pre)} fires</p>
                          </div>
                          <div className="rounded border bg-muted/20 px-2 py-1">
                            <p className="text-[9px] uppercase tracking-wider text-muted-foreground">14d post</p>
                            <p className={`num font-medium ${d.pain_post < d.pain_pre ? 'text-chart-2' : d.pain_post > d.pain_pre ? 'text-chart-5' : 'text-foreground'}`}>
                              {formatCount(d.pain_post)} fires
                              {d.pain_pre !== d.pain_post && (
                                <span className="ml-1 text-[9px] text-muted-foreground">
                                  {d.pain_post < d.pain_pre ? '↓' : '↑'} {formatCount(Math.abs(d.pain_post - d.pain_pre))}
                                </span>
                              )}
                            </p>
                          </div>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {/* Per-row pre/post is now a numeric delta — no legend needed. */}
            </div>

            <Separator />

            {/* Region 4 — Doctrine references */}
            <div>
              <p className="mb-2 text-xs font-medium">Doctrine references</p>
              {data.doctrine_chips.length === 0 ? (
                <p className="text-[11px] italic text-muted-foreground">No primitives mapped to this cell yet.</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {data.doctrine_chips.map((chip) => (
                    <Badge key={chip} variant="secondary" className="text-[10px]">{chip}</Badge>
                  ))}
                </div>
              )}
            </div>

            <Separator />

            <button
              type="button"
              data-anchor-id={`charter-cell-${component}-${axisVal}`}
              onClick={() =>
                drillNav(
                  `/harness/charter/${component}/${axisVal}`,
                  `Charter · ${component} × ${axisVal}`,
                )
              }
              className="flex items-center gap-1 text-[11px] text-primary hover:underline"
            >
              Go deep · /harness/charter/{component}/{axisVal}
              <ArrowUpRight className="h-3 w-3" />
            </button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

// Outcome chip — colour-coded by direction. Arrow encodes pain trend; the
// shared 14d pre/post MiniBars next to the chip already use the intensity
// ramp legend at the section level, so no per-row legend needed.
function OutcomeBadge({ outcome }: { outcome: string }) {
  const map: Record<string, { label: string; className: string; arrow: string }> = {
    effective:  { label: 'effective',  className: 'bg-chart-2/15 text-chart-2 border-chart-2/30', arrow: '↓' },
    neutral:    { label: 'neutral',    className: 'bg-muted/40 text-muted-foreground border-muted', arrow: '→' },
    regression: { label: 'regression', className: 'bg-chart-5/15 text-chart-5 border-chart-5/30', arrow: '↑' },
    unknown:    { label: 'unknown',    className: 'bg-muted/40 text-muted-foreground border-muted', arrow: '·' },
  };
  const m = map[outcome] ?? map.unknown;
  return (
    <span className={`rounded-md border px-1.5 py-0.5 text-[9px] ${m.className}`}>
      {m.arrow} {m.label}
    </span>
  );
}
