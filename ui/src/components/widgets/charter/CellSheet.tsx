import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Separator } from '@/components/ui/separator';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Donut } from '@/components/charts/Donut';
import { MiniBars } from '@/components/charts/MiniBars';
import { ChartLegend, INTENSITY_LEGEND } from '@/components/charts/ChartLegend';
import { useCharterCell } from '@/hooks/useApi';
import { useNavigate } from '@tanstack/react-router';
import { ArrowUpRight, Check } from 'lucide-react';
import type { CharterPrimitive } from '@/lib/api';

export function CellSheet({
  open,
  onOpenChange,
  component,
  lens,
  axisVal,
  onApply,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  component: string | null;
  lens: string | null;
  axisVal: string | null;
  onApply: (p: CharterPrimitive) => void;
}) {
  const navigate = useNavigate();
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
            <Skeleton className="h-32" />
            <Skeleton className="h-48" />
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
                  centerLabel={`${data.summary.deployed_count}/${data.summary.mapped}`}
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
                  <p className="num text-[10px] text-muted-foreground">peak {data.summary.peak_per_day}×/day</p>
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
                      <span className="num text-[10px] text-muted-foreground">{inv.pain}× / 7d</span>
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

            {/* Region 3 — Deployed */}
            {data.deployed.length > 0 && (
              <div>
                <p className="mb-2 text-xs font-medium">Already deployed</p>
                <ul className="space-y-1">
                  {data.deployed.map((d) => (
                    <li key={d.id} className="flex items-center gap-2 text-[11px]">
                      <Check className="h-3 w-3 text-chart-2" />
                      <span>{d.title}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <Separator />

            {/* Region 4 — Doctrine references */}
            <div>
              <p className="mb-2 text-xs font-medium">Doctrine references</p>
              <div className="flex flex-wrap gap-1.5">
                {data.doctrine_chips.map((chip) => (
                  <Badge key={chip} variant="secondary" className="text-[10px]">{chip}</Badge>
                ))}
              </div>
            </div>

            <Separator />

            <button
              type="button"
              onClick={() => navigate({ to: `/harness/charter/${component}/${axisVal}` as never })}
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
