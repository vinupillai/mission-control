import { useMemo, useState } from 'react';
import { cn } from '@/lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle,
} from '@/components/ui/sheet';
import { Separator } from '@/components/ui/separator';
import { Button } from '@/components/ui/button';
import { formatTokens, formatDuration } from '@/lib/format';
import { useManifest } from '@/lib/runtime';
import type { ReplayEvent } from '@/lib/api';

/**
 * Role-based composition strip for a session's context window.
 *
 * Originally lived inline in `ReplayPage`; lifted out so the `BucketDrillSheet`
 * (and any future surface that wants per-session token composition) can drop
 * it in without re-implementing the math, the colours, the per-category
 * copy, or the side panel.
 *
 * Inputs are the raw replay events + the `context_fill` samples (used to
 * back out the system-prompt size when the API doesn't stamp `length` on
 * system events). The component renders a stacked bar; hover shows
 * tooltips with category name / share / token count, click opens a
 * Sheet with the full category detail (definition, why-it-matters, growth
 * causes, recommendations, top contributing events).
 */

export type RoleCategory =
  | 'system'
  | 'user'
  | 'assistant'
  | 'thinking'
  | 'tool_use'
  | 'tool_result';

export const CATEGORY_ORDER: RoleCategory[] = [
  'system', 'user', 'tool_use', 'tool_result', 'thinking', 'assistant',
];

const CHARS_PER_TOKEN = 4;

export type CategoryMetaShape = Record<RoleCategory, {
  label: string;
  short: string;
  fill: string;
  text: string;
  border: string;
  badge: string;
  tagline: string;
  why: string;
  grows_when: string[];
  recommendations: string[];
}>;

/** Build the per-category metadata table. Pronoun + memory-file labels are
 *  pulled from the active runtime's manifest so every brand-name reference
 *  is sourced from the bible. Pure function over its inputs — referentially
 *  stable when the manifest doesn't change. */
export function buildCategoryMeta(agentPronoun: string, memoryFile: string): CategoryMetaShape {
  return {
    system: {
      label: 'System prompt',
      short: 'system',
      fill: 'bg-chart-1',
      text: 'text-chart-1',
      border: 'border-chart-1/40',
      badge: 'bg-chart-1/15 text-chart-1 border-chart-1/30',
      tagline: `Base instructions + tool definitions ${agentPronoun} receives at session start.`,
      why: 'A stable system prompt is the single biggest driver of cache hit rate. Mid-session edits to it bust the cache and force every subsequent token to be paid as fresh input.',
      grows_when: [
        'Long bespoke system prompt with project context inlined',
        'Many tool definitions (each tool\'s schema is part of the system prefix)',
        `Verbose ${memoryFile} content prepended at session start`,
      ],
      recommendations: [
        'Freeze the system prompt at session start; never rewrite it mid-session',
        'Move project context that updates frequently into user turns instead',
        'Trim unused tool definitions from the harness',
      ],
    },
    user: {
      label: 'User turns',
      short: 'user',
      fill: 'bg-chart-2',
      text: 'text-chart-2',
      border: 'border-chart-2/40',
      badge: 'bg-chart-2/15 text-chart-2 border-chart-2/30',
      tagline: 'Your prompts, file pastes, and follow-up instructions.',
      why: 'User content is fresh-input by definition — never cached. Concise prompts and small inline pastes keep this category small and the cache hit rate high.',
      grows_when: [
        `Pasting large files inline instead of letting ${agentPronoun} read them`,
        'Long multi-paragraph prompts',
        'Repeating context across turns instead of trusting prior conversation',
      ],
      recommendations: [
        `Reference files by path; let ${agentPronoun} \`Read\` instead of pasting`,
        `Keep prompts terse — ${agentPronoun} already has the prior turns`,
        'Use slash commands for repetitive prompt prefixes',
      ],
    },
    thinking: {
      label: 'Thinking',
      short: 'thinking',
      fill: 'bg-chart-1',
      text: 'text-chart-1',
      border: 'border-chart-1/40',
      badge: 'bg-chart-1/15 text-chart-1 border-chart-1/30',
      tagline: `Extended reasoning blocks ${agentPronoun} emits before the final answer.`,
      why: 'Thinking tokens count against your context window even though they\'re hidden from the user. They\'re billable as output tokens too.',
      grows_when: [
        'Complex reasoning tasks where extended thinking is enabled',
        'Sonnet/Opus models with deeper deliberation',
        `Tasks that ask ${agentPronoun} to plan before acting`,
      ],
      recommendations: [
        'Disable extended thinking for routine tool work',
        'Break complex tasks into smaller turns',
        'Keep thinking enabled only when reasoning quality is the bottleneck',
      ],
    },
    assistant: {
      label: 'Assistant text',
      short: 'assistant',
      fill: 'bg-chart-3',
      text: 'text-chart-3',
      border: 'border-chart-3/40',
      badge: 'bg-chart-3/15 text-chart-3 border-chart-3/30',
      tagline: `${agentPronoun}'s spoken response — the part you read in the transcript.`,
      why: 'Assistant text gets re-read on every subsequent turn (it lives in conversation history). Concise responses keep the context lean.',
      grows_when: [
        'Verbose explanations on every turn',
        'Restating the plan or summary repeatedly',
        'Quoting back tool results that the user already saw',
      ],
      recommendations: [
        'Configure response style for terseness',
        'Avoid "let me summarise what I just did" ritual',
        'Trim narrative when tool results already convey the work',
      ],
    },
    tool_use: {
      label: 'Tool calls',
      short: 'tool_use',
      fill: 'bg-chart-4',
      text: 'text-chart-4',
      border: 'border-chart-4/40',
      badge: 'bg-chart-4/15 text-chart-4 border-chart-4/30',
      tagline: `Tool invocations ${agentPronoun} emits — name + arguments.`,
      why: 'Each tool call adds the call schema and arguments to the context. Tools with verbose argument schemas (long file paths, embedded JSON) accumulate fast.',
      grows_when: [
        'Many sequential tool calls in one turn',
        'Tools that take long arguments (full code blocks, large filters)',
        'Repetitive Read/Edit cycles instead of MultiEdit',
      ],
      recommendations: [
        'Prefer MultiEdit over multiple Edits',
        'Use Glob/Grep results to scope file paths instead of inline',
        'Audit verbose tool schemas in MCP servers',
      ],
    },
    tool_result: {
      label: 'Tool results',
      short: 'tool_result',
      fill: 'bg-chart-5',
      text: 'text-chart-5',
      border: 'border-chart-5/40',
      badge: 'bg-chart-5/15 text-chart-5 border-chart-5/30',
      tagline: 'Output bytes returned by tools — file contents, stdout, MCP responses.',
      why: 'The biggest variable in context fill. A single bash command dumping logs or a large file Read can swallow 10K+ tokens. Often the highest-leverage place to compact.',
      grows_when: [
        'Reading large files in full instead of with offsets',
        'Bash commands that dump verbose output (logs, ls -R)',
        'MCP search tools returning context windows around each match',
      ],
      recommendations: [
        'Use Read with offset/limit for files > 2000 lines',
        'Pipe Bash output through `head`, `tail`, or `wc`',
        'Add a PostToolUse hook to cap MCP search results (e.g. tool-result-cap)',
      ],
    },
  };
}

/** Convenience hook: returns the meta table built against the active
 *  runtime's manifest. Memoised on agentPronoun + memoryFile so consumers
 *  can pass the result down without retriggering renders. */
export function useCategoryMeta(): CategoryMetaShape {
  const { manifest } = useManifest();
  const agentPronoun = manifest?.vocab.agent_pronoun ?? 'the agent';
  const memoryFile = manifest?.vocab.memory_file ?? 'project memory';
  return useMemo(() => buildCategoryMeta(agentPronoun, memoryFile), [agentPronoun, memoryFile]);
}

export type RoleBreakdownRow = {
  category: RoleCategory;
  tokens: number;
  eventCount: number;
};

export function mapEventToCategory(e: ReplayEvent): RoleCategory | null {
  switch (e.kind) {
    case 'system':       return 'system';
    case 'user':         return 'user';
    case 'thinking':     return 'thinking';
    case 'assistant':    return 'assistant';
    case 'tool_use':     return 'tool_use';
    case 'tool_result':  return 'tool_result';
    default:             return null;
  }
}

export function computeRoleBreakdown(
  events: ReplayEvent[],
  contextFill: { ts: string; tokens: number }[] = [],
): RoleBreakdownRow[] {
  const sums = new Map<RoleCategory, { tokens: number; count: number }>();
  for (const e of events) {
    const cat = mapEventToCategory(e);
    if (!cat) continue;
    const est = e.tokens_out != null
      ? e.tokens_out
      : e.length != null
        ? Math.ceil(e.length / CHARS_PER_TOKEN)
        : 0;
    if (cat === 'system' && est === 0) {
      const prev = sums.get('system') ?? { tokens: 0, count: 0 };
      sums.set('system', { tokens: prev.tokens, count: prev.count + 1 });
      continue;
    }
    if (est === 0) continue;
    const prev = sums.get(cat) ?? { tokens: 0, count: 0 };
    sums.set(cat, { tokens: prev.tokens + est, count: prev.count + 1 });
  }

  const sysCount = sums.get('system')?.count ?? 0;
  const sysTokensExisting = sums.get('system')?.tokens ?? 0;
  if (sysCount > 0 && sysTokensExisting === 0 && contextFill.length > 0) {
    const firstFill = contextFill.reduce((min, s) => s.tokens < min.tokens ? s : min, contextFill[0]);
    const firstTs = Date.parse(firstFill.ts);
    let nonSysBeforeFirst = 0;
    for (const e of events) {
      if (e.kind === 'system') continue;
      const ts = Date.parse(e.ts);
      if (Number.isNaN(ts) || ts > firstTs) continue;
      const est = e.tokens_out != null
        ? e.tokens_out
        : e.length != null
          ? Math.ceil(e.length / CHARS_PER_TOKEN)
          : 0;
      nonSysBeforeFirst += est;
    }
    const sysEstimate = Math.max(0, firstFill.tokens - nonSysBeforeFirst);
    if (sysEstimate > 0) {
      sums.set('system', { tokens: sysEstimate, count: sysCount });
    }
  }

  return CATEGORY_ORDER
    .filter((c) => sums.has(c) && (sums.get(c)!.tokens > 0))
    .map((c) => ({ category: c, tokens: sums.get(c)!.tokens, eventCount: sums.get(c)!.count }));
}

/** Stacked composition bar — segments tone-coloured per category. Hover
 *  surfaces tooltip; click sets the selected category, opening either an
 *  internal Sheet (when `inlineDetail` is set) or calling `onSelect`
 *  (when the parent owns the panel). The legend below the bar is optional
 *  via `compact` — drop it when embedding inside another card.
 */
export function RoleCompositionBar({
  events,
  contextFill,
  compact = false,
  className,
}: {
  events: ReplayEvent[];
  contextFill?: { ts: string; tokens: number }[];
  /** Compact mode — render only the bar + tooltips, no legend grid. */
  compact?: boolean;
  className?: string;
}) {
  const breakdown = useMemo(
    () => computeRoleBreakdown(events, contextFill ?? []),
    [events, contextFill],
  );
  const [selected, setSelected] = useState<RoleCategory | null>(null);
  const [hovered, setHovered] = useState<RoleCategory | null>(null);
  const CATEGORY_META = useCategoryMeta();

  const total = breakdown.reduce((s, b) => s + b.tokens, 0);
  if (total === 0) {
    return (
      <p className={cn('text-[11px] italic text-muted-foreground', className)}>
        No replay events composed yet.
      </p>
    );
  }

  return (
    <div className={cn('space-y-2', className)}>
      {/* Stacked bar — height differs slightly by mode so the embedded
          variant doesn't dominate its host card. */}
      <div
        className={cn(
          'relative flex w-full overflow-hidden rounded-md ring-1 ring-border',
          compact ? 'h-3.5' : 'h-6',
        )}
        role="list"
        aria-label="Context window composition by message role"
      >
        {breakdown.map((b) => {
          const meta = CATEGORY_META[b.category];
          const share = b.tokens / total;
          const isHovered = hovered === b.category;
          const isFaded = hovered != null && hovered !== b.category;
          return (
            <Tooltip key={b.category}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); setSelected(b.category); }}
                  onMouseEnter={() => setHovered(b.category)}
                  onMouseLeave={() => setHovered(null)}
                  onFocus={() => setHovered(b.category)}
                  onBlur={() => setHovered(null)}
                  style={{ width: `${share * 100}%` }}
                  className={cn(
                    'relative h-full transition-opacity focus:outline-none focus-visible:ring-2 focus-visible:ring-foreground/40',
                    meta.fill,
                    isFaded && 'opacity-50',
                    isHovered && 'opacity-100 ring-1 ring-inset ring-foreground/20',
                  )}
                  aria-label={`${meta.label}: ${formatTokens(b.tokens)} (${(share * 100).toFixed(1)}%)`}
                />
              </TooltipTrigger>
              <TooltipContent side="top" className="space-y-0.5 text-[11px]">
                <div className="font-medium">{meta.label}</div>
                <div className="num text-muted-foreground">
                  {formatTokens(b.tokens)} · {(share * 100).toFixed(1)}% · {b.eventCount} event{b.eventCount === 1 ? '' : 's'}
                </div>
                <div className="text-muted-foreground">{meta.tagline}</div>
                <div className="text-[10px] text-muted-foreground/70">click for detail →</div>
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>

      {/* Legend — only in non-compact mode. */}
      {!compact && (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {breakdown.map((b) => {
            const meta = CATEGORY_META[b.category];
            const share = b.tokens / total;
            return (
              <li key={b.category}>
                <button
                  type="button"
                  onClick={() => setSelected(b.category)}
                  onMouseEnter={() => setHovered(b.category)}
                  onMouseLeave={() => setHovered(null)}
                  className={cn(
                    'flex w-full flex-col items-start gap-0.5 rounded-md border bg-card px-2.5 py-1.5 text-left transition-colors hover:border-foreground/30',
                    hovered === b.category && 'border-foreground/40 bg-muted/20',
                  )}
                >
                  <span className="flex items-center gap-1.5">
                    <span aria-hidden className={cn('h-2 w-2 rounded-sm', meta.fill)} />
                    <span className="text-[11px] font-medium">{meta.label}</span>
                  </span>
                  <span className={cn('num text-[10px] tabular-nums', meta.text)}>
                    {(share * 100).toFixed(1)}% · {formatTokens(b.tokens)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {/* Compact-mode mini-legend — single row of name + share, dot bullets. */}
      {compact && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px]">
          {breakdown.map((b) => {
            const meta = CATEGORY_META[b.category];
            const share = b.tokens / total;
            return (
              <span key={b.category} className="num inline-flex items-center gap-1 tabular-nums">
                <span aria-hidden className={cn('h-2 w-2 rounded-sm', meta.fill)} />
                <span className="text-foreground/90">{meta.short}</span>
                <span className={cn(meta.text)}>{(share * 100).toFixed(0)}%</span>
              </span>
            );
          })}
          <span className="num ml-auto text-muted-foreground/70 tabular-nums">
            {formatTokens(total)} total
          </span>
        </div>
      )}

      <CategoryDetailSheet
        category={selected}
        breakdown={breakdown}
        events={events}
        total={total}
        onClose={() => setSelected(null)}
      />
    </div>
  );
}

/** Side-panel detail for a category — definition, growth causes,
 *  recommendations, and the top contributors in this session. */
function CategoryDetailSheet({
  category, breakdown, events, total, onClose,
}: {
  category: RoleCategory | null;
  breakdown: RoleBreakdownRow[];
  events: ReplayEvent[];
  total: number;
  onClose: () => void;
}) {
  const open = category !== null;
  const CATEGORY_META = useCategoryMeta();
  if (!category) {
    return (
      <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
        <SheetContent side="right" className="w-full sm:max-w-md" />
      </Sheet>
    );
  }
  const meta = CATEGORY_META[category];
  const row = breakdown.find((b) => b.category === category) ?? { tokens: 0, eventCount: 0, category };
  const share = total > 0 ? row.tokens / total : 0;
  const sampleEvents = events
    .filter((e) => mapEventToCategory(e) === category)
    .map((e) => ({ event: e, tokens: e.tokens_out ?? Math.ceil((e.length ?? 0) / CHARS_PER_TOKEN) }))
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, 6);

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 sm:max-w-lg">
        <SheetHeader className="space-y-1.5 pb-4">
          <SheetTitle className="flex items-center gap-2 text-base">
            <span aria-hidden className={cn('h-3 w-3 rounded-sm', meta.fill)} />
            {meta.label}
          </SheetTitle>
          <SheetDescription className="text-xs leading-relaxed">
            {meta.tagline}
          </SheetDescription>
        </SheetHeader>

        <Separator />

        <div className="flex-1 space-y-5 overflow-y-auto py-4">
          <section className={cn('flex items-baseline justify-between gap-2 rounded-md border px-4 py-3', meta.border)}>
            <div className="space-y-0.5">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">In this session</div>
              <div className="num text-[10px] text-muted-foreground">
                {row.eventCount} event{row.eventCount === 1 ? '' : 's'}
              </div>
            </div>
            <div className="text-right">
              <div className={cn('num text-xl sm:text-2xl font-semibold tracking-tight', meta.text)}>
                {formatTokens(row.tokens)}
              </div>
              <div className="num text-[11px] text-muted-foreground">
                {(share * 100).toFixed(1)}% of total context
              </div>
            </div>
          </section>

          <section>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Why this matters
            </div>
            <p className="text-[12px] leading-relaxed text-foreground/85">{meta.why}</p>
          </section>

          <section>
            <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Grows when
            </div>
            <ul className="space-y-1.5">
              {meta.grows_when.map((it, i) => (
                <li key={i} className="grid grid-cols-[10px_minmax(0,1fr)] items-start gap-2 text-[12px] leading-relaxed">
                  <span aria-hidden className="mt-1.5 h-1 w-1 rounded-full bg-muted-foreground/70" />
                  <span>{it}</span>
                </li>
              ))}
            </ul>
          </section>

          <section>
            <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              What to do about it
            </div>
            <ul className="space-y-1.5">
              {meta.recommendations.map((it, i) => (
                <li key={i} className="grid grid-cols-[10px_minmax(0,1fr)] items-start gap-2 text-[12px] leading-relaxed">
                  <span aria-hidden className="mt-1.5 h-1 w-1 rounded-full bg-chart-2" />
                  <span>{it}</span>
                </li>
              ))}
            </ul>
          </section>

          {sampleEvents.length > 0 && (
            <section>
              <div className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Top contributors in this session
              </div>
              <ul className="space-y-1">
                {sampleEvents.map(({ event, tokens }, i) => (
                  <li key={i} className="grid grid-cols-[36px_minmax(0,1fr)_auto] items-center gap-2 rounded-md border bg-muted/10 px-2.5 py-1.5">
                    <span className="num font-mono text-[10px] text-muted-foreground">
                      #{i + 1}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-[11px]">
                        {event.tool_name ?? event.kind}
                        {event.is_error && <span className="ml-1 text-destructive">· err</span>}
                      </span>
                      <span className="block truncate font-mono text-[10px] text-muted-foreground">
                        {event.ts.slice(0, 19).replace('T', ' ')}
                        {event.duration_ms != null && ` · ${formatDuration(event.duration_ms)}`}
                      </span>
                    </span>
                    <span className={cn('num text-right text-[11px] font-semibold tabular-nums', meta.text)}>
                      {formatTokens(tokens)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <Separator />

        <div className="flex shrink-0 items-center justify-between gap-2 pt-3">
          <span className="text-[10px] text-muted-foreground">
            Estimates use char-length ÷ {CHARS_PER_TOKEN} when token counts aren't stamped.
          </span>
          <Button variant="outline" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
