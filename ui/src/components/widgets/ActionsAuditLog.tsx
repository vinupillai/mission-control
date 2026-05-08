import { useMemo, useState } from 'react';
import { AlertCircle, Check, FileText, History, X } from 'lucide-react';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useActionsLog } from '@/hooks/useApi';
import { StatBox } from '@/components/widgets/StatBox';
import { DiffView } from '@/components/widgets/ActionConfirmSheet';
import { LoadingRow } from '@/components/widgets/charter/loading-states';
import type { ActionKind, ActionLogRow, ActionStatus } from '@/lib/api';
import { formatCountUnit, formatRelativeTime, shortCwd } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * Append-only audit feed for every action the substrate has previewed,
 * applied, or failed to apply. Filterable by kind. Each row opens a
 * side-sheet showing the full unified diff that was committed.
 *
 * The log NEVER shows a delete affordance — append-only is the contract.
 */

type FilterKind = ActionKind | 'all';

const KIND_OPTIONS: { value: FilterKind; label: string }[] = [
  { value: 'all',       label: 'All kinds' },
  { value: 'skill',     label: 'Skills' },
  { value: 'hook',      label: 'Hooks' },
  { value: 'agent',     label: 'Agents' },
  { value: 'memory',    label: 'Memory' },
  { value: 'claude_md', label: 'CLAUDE.md' },
  { value: 'command',   label: 'Commands' },
];

const KIND_LABEL: Record<ActionKind, string> = {
  skill:     'Skill',
  hook:      'Hook',
  agent:     'Agent',
  memory:    'Memory',
  claude_md: 'CLAUDE.md',
  command:   'Command',
};

export function ActionsAuditLog() {
  const { data, isLoading } = useActionsLog();
  const [kind, setKind] = useState<FilterKind>('all');
  const [active, setActive] = useState<ActionLogRow | null>(null);

  const items = useMemo(() => {
    const all = data?.items ?? [];
    return kind === 'all' ? all : all.filter((r) => r.kind === kind);
  }, [data, kind]);

  return (
    <div className="space-y-6">
      <div className="flex items-baseline justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-wider text-muted-foreground">System</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">Actions</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Closing-loop audit — every preview, apply, and failure against
            <span className="font-mono"> ~/.claude/</span>
          </p>
        </div>
      </div>

      {/* Headline counters */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <StatBox
          kicker="Applied today"
          value={formatCountUnit(data?.summary.applied_today ?? 0, 'mutation')}
          tone="positive"
        />
        <StatBox
          kicker="Applied this week"
          value={formatCountUnit(data?.summary.applied_week ?? 0, 'mutation')}
        />
        <StatBox
          kicker="Total log rows"
          value={formatCountUnit(data?.summary.total_rows ?? 0, 'row')}
          sub="Append-only"
          tone="muted"
        />
      </div>

      {/* Filter */}
      <Card>
        <CardHeader className="flex flex-row items-baseline justify-between gap-2 pb-3">
          <div>
            <CardTitle className="text-sm">Audit feed</CardTitle>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Most recent first · click any row for the full diff
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Select value={kind} onValueChange={(v) => setKind(v as FilterKind)}>
              <SelectTrigger className="h-8 w-[150px] text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {KIND_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value} className="text-xs">
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardHeader>
        <CardContent className="px-0">
          {isLoading ? (
            <div className="space-y-2 px-6">
              {Array.from({ length: 6 }).map((_, i) => (
                <LoadingRow key={i} />
              ))}
            </div>
          ) : items.length === 0 ? (
            <div className="px-6 py-12 text-center text-sm text-muted-foreground">
              {kind === 'all' ? (
                <>
                  <History className="mx-auto mb-2 h-5 w-5 opacity-50" />
                  No actions yet. Wave-2 detectors will surface them here.
                </>
              ) : (
                <>No <span className="font-mono">{kind}</span> actions in the log.</>
              )}
            </div>
          ) : (
            <div className="divide-y">
              {items.map((row) => (
                <Tooltip key={row.id}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => setActive(row)}
                      className="grid w-full grid-cols-[120px_90px_1fr_90px_70px] items-center gap-3 px-6 py-2.5 text-left transition-colors hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none"
                    >
                      <span className="num text-xs text-muted-foreground">
                        {formatRelativeTime(row.created_at)}
                      </span>
                      <Badge variant="outline" className="w-fit font-mono text-[10px]">
                        {KIND_LABEL[row.kind]}
                      </Badge>
                      <span className="truncate font-mono text-xs">
                        {shortCwd(row.target_path)}
                      </span>
                      <StatusPill status={row.status} />
                      <span className="num text-right text-[10px] text-muted-foreground">
                        {row.pattern_id ? `pat ${row.pattern_id.slice(0, 8)}` : '—'}
                      </span>
                    </button>
                  </TooltipTrigger>
                  {/* side="top" + align="start" — anchored above the row's
                      left edge. The previous side="left" launched the
                      tooltip off the row's left side, which Radix's collision
                      detection would relocate halfway across the screen. */}
                  <TooltipContent
                    side="top"
                    align="start"
                    sideOffset={4}
                    className="max-w-md space-y-1 px-3 py-2 text-[11px]"
                  >
                    <div className="font-medium">
                      {KIND_LABEL[row.kind]} · {row.status}
                    </div>
                    {row.error ? (
                      <div className="font-mono text-destructive">{truncate(row.error, 240)}</div>
                    ) : row.diff_text ? (
                      <pre className="max-h-44 overflow-hidden whitespace-pre-wrap font-mono text-[10px] text-muted-foreground">
                        {previewDiff(row.diff_text)}
                      </pre>
                    ) : (
                      <div className="text-muted-foreground">No diff captured.</div>
                    )}
                    <div className="border-t border-border/40 pt-1 text-[10px] text-muted-foreground">
                      Click for full diff · log is append-only (no revert)
                    </div>
                  </TooltipContent>
                </Tooltip>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <RowSheet row={active} onOpenChange={(o) => !o && setActive(null)} />
    </div>
  );
}

function truncate(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`;
}

// Preview the first ~12 lines of the diff so the hover stays scannable.
function previewDiff(diff: string): string {
  const lines = diff.split('\n');
  const head = lines.slice(0, 12).join('\n');
  return lines.length > 12 ? `${head}\n…(+${lines.length - 12} more lines)` : head;
}

// ────────────────────────────────────────────────────────────────────────────

function StatusPill({ status }: { status: ActionStatus }) {
  const cls =
    status === 'applied'  ? 'bg-chart-2/15 text-chart-2 border-chart-2/40' :
    status === 'preview'  ? 'bg-muted text-muted-foreground border-muted-foreground/30' :
    status === 'failed'   ? 'bg-destructive/15 text-destructive border-destructive/40' :
                            'bg-chart-1/15 text-chart-1 border-chart-1/40';
  const Icon =
    status === 'applied' ? Check :
    status === 'failed'  ? X :
    status === 'reverted'? AlertCircle :
                           FileText;
  return (
    <span className={cn(
      'inline-flex w-fit items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] uppercase tracking-wider',
      cls,
    )}>
      <Icon className="h-3 w-3" />
      {status}
    </span>
  );
}

function RowSheet({
  row, onOpenChange,
}: {
  row: ActionLogRow | null;
  onOpenChange: (open: boolean) => void;
}) {
  const open = row != null;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      {/* The combination of `w-full sm:max-w-2xl` + `overflow-hidden` +
          `min-w-0` on every flex child keeps long diff lines contained.
          Replacing Radix's <ScrollArea> with a plain `overflow-y-auto`
          div was necessary — ScrollArea's viewport doesn't propagate
          width constraints, so a single un-wrappable diff line would
          balloon the whole sheet column past the viewport. */}
      <SheetContent
        side="right"
        className="flex w-full min-w-0 flex-col gap-0 overflow-hidden sm:max-w-2xl"
      >
        <SheetHeader className="shrink-0 space-y-1.5 pb-4">
          <SheetTitle className="flex flex-wrap items-center gap-2 text-base">
            Audit row #{row?.id ?? ''}
            {row && (
              <>
                <Badge variant="outline" className="font-mono text-[10px]">
                  {KIND_LABEL[row.kind]}
                </Badge>
                <StatusPill status={row.status} />
              </>
            )}
          </SheetTitle>
          <SheetDescription className="break-all font-mono text-[11px]">
            {row?.target_path ?? '—'}
          </SheetDescription>
        </SheetHeader>

        <Separator />

        <div className="min-w-0 flex-1 overflow-y-auto py-4">
          {row && (
            <div className="min-w-0 space-y-4">
              <div className="grid min-w-0 grid-cols-2 gap-3">
                <StatBox
                  kicker="Created"
                  value={formatRelativeTime(row.created_at)}
                  className="min-w-0"
                />
                <StatBox
                  kicker={row.applied_at ? 'Applied' : 'Not applied'}
                  value={row.applied_at ? formatRelativeTime(row.applied_at) : '—'}
                  tone={row.applied_at ? 'positive' : 'muted'}
                  className="min-w-0"
                />
                {row.pattern_id && (
                  <StatBox
                    kicker="Pattern"
                    value={row.pattern_id}
                    className="col-span-2 min-w-0 break-all"
                  />
                )}
              </div>

              {row.error && (
                <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                  <div className="font-medium">Error</div>
                  <div className="mt-1 break-all font-mono text-[11px]">{row.error}</div>
                </div>
              )}

              <div className="min-w-0">
                <h3 className="mb-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Diff
                </h3>
                {/* Width-constrain the DiffView so its pre wraps inside the
                    sheet instead of overflowing. DiffView's pre uses
                    `whitespace-pre-wrap break-all` so long lines wrap
                    naturally and unbroken tokens still break mid-string. */}
                <div className="w-full max-w-full">
                  <DiffView diff={row.diff_text ?? ''} />
                </div>
              </div>
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
