import { ChevronRight, ListTree } from 'lucide-react';
import {
  Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle,
} from '@/components/ui/sheet';
import { formatCost, formatPercent, formatTokens } from '@/lib/format';
import { cn } from '@/lib/utils';
import { letterGrade, type ProjectAgg } from './cache-actions';

/**
 * List-view sheet showing every project, not just the top tiles.
 *
 * The grades card itself caps at 9 tiles + worst-significant — fine
 * for at-a-glance reads but doesn't scale past ~12. When the
 * portfolio has more projects than that, the card surfaces a "Show
 * all (N)" button that opens this sheet. Each row clicks through to
 * the per-project ProjectCacheActionSheet (the existing per-project
 * detail surface), so the navigation model stays consistent: one
 * detail sheet per project, the all-projects sheet is just a
 * scalable way to find one.
 */
export function AllProjectsSheet({
  projects, onOpenChange, onSelectProject,
}: {
  projects: ProjectAgg[] | null;
  onOpenChange: (open: boolean) => void;
  onSelectProject: (p: ProjectAgg) => void;
}) {
  const open = projects !== null;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-0 overflow-hidden sm:max-w-md"
      >
        <SheetHeader className="shrink-0 space-y-1.5 pb-3">
          <SheetTitle className="flex items-center gap-2 text-base">
            <ListTree className="h-4 w-4 text-chart-1" />
            All projects
            {projects ? (
              <span className="num rounded-full border bg-muted/40 px-2 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
                {projects.length}
              </span>
            ) : null}
          </SheetTitle>
          <SheetDescription className="text-xs">
            Sorted by billable input. Click any project for its personalised cache action plan.
          </SheetDescription>
        </SheetHeader>

        {projects ? (
          <ul className="flex flex-1 flex-col gap-1.5 overflow-y-auto pr-1">
            {projects.map((p) => (
              <ProjectRow
                key={p.project}
                project={p}
                onClick={() => onSelectProject(p)}
              />
            ))}
          </ul>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function ProjectRow({ project: p, onClick }: { project: ProjectAgg; onClick: () => void }) {
  const g = letterGrade(p.reuse);
  const drillable = p.project !== '(no project)';
  return (
    <li>
      <button
        type="button"
        onClick={drillable ? onClick : undefined}
        disabled={!drillable}
        className={cn(
          'group grid w-full grid-cols-[40px_1fr_auto] items-center gap-3 rounded-md border bg-card px-3 py-2.5 text-left transition',
          drillable && 'hover:bg-accent/40 focus:bg-accent/40 focus:outline-none focus:ring-1 focus:ring-foreground/20',
          !drillable && 'cursor-default opacity-80',
          g.tier >= 5 && 'border-chart-2/30',
          g.tier <= 2 && 'border-chart-5/30',
        )}
      >
        <span className={cn('num text-xl sm:text-2xl font-bold leading-none tracking-tight', g.tone)}>
          {g.letter}
        </span>
        <div className="min-w-0">
          <div className="truncate font-mono text-[12.5px] font-medium text-foreground">
            {p.project}
          </div>
          <div className="num mt-0.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0 text-[10.5px] text-muted-foreground">
            <span className="whitespace-nowrap">{formatPercent(p.reuse)} reuse</span>
            <span className="whitespace-nowrap">· {formatTokens(p.billable)}</span>
            <span className="whitespace-nowrap">· {formatCost(p.cost)}</span>
            <span className="whitespace-nowrap">· {p.sessions} sess</span>
          </div>
        </div>
        {drillable ? (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
        ) : null}
      </button>
    </li>
  );
}
