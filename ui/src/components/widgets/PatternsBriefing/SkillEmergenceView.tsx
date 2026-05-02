import { useMemo } from 'react';
import { ArrowRight } from 'lucide-react';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { formatCount, formatRelativeTime } from '@/lib/format';
import type {
  PatternIntelligence,
  PatternRange,
  SkillEmergenceDetail,
  SkillEmergenceFiring,
} from '@/lib/api';

/**
 * Skill-emergence view — user-centric, not data-structure-centric.
 *
 * The user reads this once and walks away knowing:
 *   1. WHAT the pattern is, in plain English (count + sessions + the skill
 *      name that would be created).
 *   2. THAT IT'S REAL, because the three example firings are pulled from
 *      their own session JSONLs — they recognise their own commands.
 *   3. WHAT WOULD HAPPEN if they Apply — a read-only preview of the
 *      markdown that would land at `~/.claude/skills/{name}.md`.
 *
 * The earlier abstract chain pill + arg-shape inspector ("Bash 2 → Edit 1
 * → Edit 3" with a slot-popover of "BASH ARG SHAPES: Bash:sleep,
 * Bash:curl") was engineering jargon — the user said "I am not sure what
 * to take away from this." This view answers that.
 *
 * `range` is intentionally unused now (kept for prop-stability with the
 * detail-page dispatcher); the temporal-density chart already lives on the
 * detail page's "Why this matters" card via `firing_timestamps`.
 */

const RANGE_DAYS: Record<PatternRange, number> = {
  '7d':  7,
  '30d': 30,
  'all': 90,
};

export function SkillEmergenceView({
  pattern,
  range,
}: {
  pattern: PatternIntelligence;
  range: PatternRange;
}) {
  const evidence = pattern.evidence;

  const ngram = useMemo<string[]>(() => {
    for (const e of evidence) {
      const d = e.detail as SkillEmergenceDetail;
      if (Array.isArray(d.ngram) && d.ngram.length > 0) return d.ngram;
    }
    return [];
  }, [evidence]);

  const examples = useMemo<SkillEmergenceFiring[]>(() => {
    for (const e of evidence) {
      const d = e.detail as SkillEmergenceDetail;
      if (Array.isArray(d.example_firings) && d.example_firings.length > 0) {
        return d.example_firings;
      }
    }
    return [];
  }, [evidence]);

  // Authoritative occurrence count — pulled from the title's "(×N)" suffix
  // (the detector writes it there), with a defensive fallback to the
  // firing_timestamps array length.
  const occurrences = useMemo(() => {
    const m = pattern.title.match(/\(×(\d+)\)/);
    if (m) return parseInt(m[1], 10);
    for (const e of evidence) {
      const d = e.detail as SkillEmergenceDetail;
      if (Array.isArray(d.firing_timestamps)) return d.firing_timestamps.length;
    }
    return evidence.length;
  }, [pattern.title, evidence]);

  // "Sessions where this fires" — stored as a confidence factor by the
  // detector, falls back to distinct session_ids in the (8-row) sample.
  const sessionsTouched = useMemo(() => {
    for (const f of pattern.confidence_factors) {
      const m = f.match(/(\d+)\s+sessions?\s+show/i);
      if (m) return parseInt(m[1], 10);
    }
    return new Set(evidence.map((e) => e.session_id)).size;
  }, [pattern.confidence_factors, evidence]);

  const skillName = useMemo(
    () => ngram.map((t) => t.toLowerCase()).join('-') || 'unnamed-skill',
    [ngram],
  );
  const rangeDays = RANGE_DAYS[range];
  const skillMarkdown = useMemo(
    () => buildSkillMarkdown(skillName, ngram, examples, occurrences, sessionsTouched),
    [skillName, ngram, examples, occurrences, sessionsTouched],
  );

  return (
    <TooltipProvider delayDuration={80}>
      <Card className="min-w-0">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">{pattern.title}</CardTitle>
          <CardDescription className="text-xs leading-relaxed">
            You ran <ChainInline tools={ngram} /> {formatCount(occurrences)} times
            across {formatCount(sessionsTouched)} session
            {sessionsTouched === 1 ? '' : 's'} in the last {rangeDays} days.
            Saving this as a skill creates a{' '}
            <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">
              /{skillName}
            </code>{' '}
            command you can fire in one keystroke instead of hand-rolling
            the {ngram.length}-step sequence each time.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-5 pt-1">
          {/* Section 2 — Real examples from the user's sessions. */}
          <ExamplesSection examples={examples} />

          {/* Section 3 — Read-only skill markdown preview. */}
          <SkillPreview markdown={skillMarkdown} skillName={skillName} />

          {/* Footer — meta line. */}
          <div className="num flex items-center justify-between border-t border-border/60 pt-3 text-[11px] tabular-nums text-muted-foreground">
            <span>
              {formatCount(occurrences)} occurrences ·{' '}
              {formatCount(sessionsTouched)} session
              {sessionsTouched === 1 ? '' : 's'} · saves ~30 s per use
            </span>
            <span>{ngram.length}-step sequence</span>
          </div>
        </CardContent>
      </Card>
    </TooltipProvider>
  );
}

// ────────────────────────────────────────────────────────────────────────────

function ChainInline({ tools }: { tools: string[] }) {
  if (tools.length === 0) return null;
  return (
    <span className="inline-flex items-center gap-1 align-baseline">
      {tools.map((t, i) => (
        <span key={i} className="inline-flex items-center gap-1">
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground">
            {t}
          </code>
          {i < tools.length - 1 && (
            <ArrowRight className="h-3 w-3 text-muted-foreground/70" aria-hidden />
          )}
        </span>
      ))}
    </span>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Section 2 — the user's own commands.

function ExamplesSection({ examples }: { examples: SkillEmergenceFiring[] }) {
  return (
    <section className="space-y-2.5">
      <header className="space-y-0.5">
        <h3 className="text-xs font-semibold text-foreground">
          Real examples from your sessions
        </h3>
        <p className="text-[11px] leading-snug text-muted-foreground">
          Three actual firings pulled from session JSONLs — recognise these?
        </p>
      </header>
      {examples.length === 0 ? (
        <div className="rounded-md border border-dashed border-border/60 px-3 py-6 text-center text-[11px] text-muted-foreground">
          No example firings captured. Try a wider range.
        </div>
      ) : (
        <ul className="space-y-2">
          {examples.map((ex, i) => (
            <li key={`${ex.session_id}-${i}`}>
              <ExampleCard firing={ex} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ExampleCard({ firing }: { firing: SkillEmergenceFiring }) {
  const sidShort = firing.session_id.slice(0, 8);
  const relTs = firing.ts ? formatRelativeTime(firing.ts) : '—';
  const onOpen = () => {
    if (typeof window === 'undefined') return;
    window.open(`/sessions/${encodeURIComponent(firing.session_id)}`, '_blank');
  };
  return (
    <Card className="min-w-0 border-border/70">
      <CardContent className="space-y-2 p-3">
        <div className="num flex items-center justify-between gap-2 font-mono text-[10px] tabular-nums text-muted-foreground">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={onOpen}
                className="rounded px-1 py-0.5 transition-colors hover:bg-muted hover:text-foreground"
                aria-label={`Open session ${firing.session_id}`}
              >
                {sidShort}
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">
              <span className="num font-mono text-[10px] tabular-nums">
                Open session {firing.session_id}
              </span>
            </TooltipContent>
          </Tooltip>
          <span>{relTs}</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {firing.calls.map((call, i) => (
            <span key={i} className="flex items-center gap-1.5">
              <CallPill toolName={call.tool_name} argsPreview={call.args_preview} />
              {i < firing.calls.length - 1 && (
                <ArrowRight
                  className="h-3 w-3 shrink-0 text-muted-foreground/70"
                  aria-hidden
                />
              )}
            </span>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

function CallPill({
  toolName,
  argsPreview,
}: {
  toolName: string;
  argsPreview: string;
}) {
  const args = truncate(argsPreview, 50);
  const shown = (
    <Badge
      variant="outline"
      className="num gap-1.5 border-chart-2/40 bg-chart-2/5 px-2 py-0.5 font-mono text-[11px] font-normal tabular-nums"
    >
      <span className="text-chart-2">{toolName}</span>
      {args && (
        <>
          <span className="text-muted-foreground/60">·</span>
          <span className="max-w-[260px] truncate text-foreground/85">
            {args}
          </span>
        </>
      )}
    </Badge>
  );
  if (!argsPreview || argsPreview === args) return shown;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{shown}</TooltipTrigger>
      <TooltipContent side="top" className="max-w-[420px]">
        <span className="num font-mono text-[11px] tabular-nums">
          {argsPreview}
        </span>
      </TooltipContent>
    </Tooltip>
  );
}

function truncate(s: string, n: number): string {
  if (!s) return '';
  if (s.length <= n) return s;
  return s.slice(0, n - 1) + '…';
}

// ────────────────────────────────────────────────────────────────────────────
// Section 3 — read-only skill markdown preview.
// Rendered as plain monospaced text inside a bordered card with a muted
// background so it reads like the file the user would commit. We do NOT
// parse the markdown into HTML — the whole point is to show what's about to
// be written to disk byte-for-byte.

function SkillPreview({
  markdown,
  skillName,
}: {
  markdown: string;
  skillName: string;
}) {
  return (
    <section className="space-y-2.5">
      <header className="space-y-0.5">
        <h3 className="text-xs font-semibold text-foreground">
          What this skill would look like
        </h3>
        <p className="text-[11px] leading-snug text-muted-foreground">
          Click <span className="font-medium text-foreground">Apply</span> to
          save this file at{' '}
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">
            ~/.claude/skills/{skillName}.md
          </code>
          .
        </p>
      </header>
      <Card className="min-w-0 border-border/70 bg-muted/30">
        <CardContent className="p-3">
          <pre className="num m-0 max-h-[360px] overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed tabular-nums text-foreground/90">
            {markdown}
          </pre>
        </CardContent>
      </Card>
      <p className="text-[10px] leading-snug text-muted-foreground/80">
        You can edit this after applying — the file lives at{' '}
        <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px]">
          ~/.claude/skills/{skillName}.md
        </code>
        .
      </p>
    </section>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Skill markdown synthesis.
//
// Mirrors the schema the backend writes via `recommended_action.payload.content`,
// but folds in the actual example firings we just rendered. The preview is
// therefore grounded in the user's real work — the same three commands they
// recognised in Section 2 reappear as bullet points in the Examples section
// of the markdown.

function buildSkillMarkdown(
  skillName: string,
  ngram: string[],
  examples: SkillEmergenceFiring[],
  occurrences: number,
  sessions: number,
): string {
  if (ngram.length === 0) return '';
  const tools = Array.from(new Set(ngram));
  const headline = ngram.join(' → ');
  const description = describeSkill(ngram);
  const whenToUse = describeWhenToUse(ngram);

  const stepLines = ngram.map((tool, i) => {
    const action = describeStep(tool, i, ngram);
    return `${i + 1}. ${action}`;
  });

  const exampleLines = examples
    .map((ex) => formatExampleLine(ex))
    .filter((s) => s.length > 0);

  const lines: string[] = [
    '---',
    `name: ${skillName}`,
    `description: ${description}`,
    `when_to_use: ${whenToUse}`,
    `tools: [${tools.join(', ')}]`,
    '---',
    '',
    `# ${headline}`,
    '',
    `This skill chains ${ngram.length} tool calls (${headline}), mirroring a workflow Claude has run ${formatCount(occurrences)} times across ${formatCount(sessions)} session${sessions === 1 ? '' : 's'}.`,
    '',
    '## Steps',
    ...stepLines,
    '',
  ];

  if (exampleLines.length > 0) {
    lines.push('## Examples');
    lines.push(...exampleLines.map((l) => `- ${l}`));
    lines.push('');
  }

  return lines.join('\n');
}

function describeSkill(ngram: string[]): string {
  if (ngram.length === 0) return 'Auto-extracted skill from session history';
  const verbs: Record<string, string> = {
    Bash: 'run a Bash command',
    Edit: 'edit a file',
    Write: 'write a file',
    Read: 'read a file',
    Grep: 'search the codebase',
    Glob: 'list files by pattern',
    MultiEdit: 'apply multi-edits',
    Task: 'dispatch a sub-agent',
    WebFetch: 'fetch a URL',
  };
  return ngram
    .map((t, i) => (i === 0 ? capitalize(verbs[t] ?? `use ${t}`) : verbs[t] ?? `use ${t}`))
    .join(', then ');
}

function describeWhenToUse(ngram: string[]): string {
  // Lightweight templated guidance based on the tool mix — better than a
  // bare placeholder, low risk of being wrong because the user reviews the
  // file before saving and edits it after.
  const head = ngram[0];
  const tail = ngram[ngram.length - 1];
  if (head === 'Bash' && tail === 'Edit') {
    return 'After running tests/builds and iterating on the source';
  }
  if (head === 'Edit' && tail === 'Bash') {
    return 'When editing files and verifying with a Bash check after';
  }
  if (head === 'Read' && tail === 'Edit') {
    return 'When inspecting context before making edits';
  }
  if (ngram.includes('Grep')) {
    return 'When searching the codebase before making targeted edits';
  }
  return `When the workflow starts with ${head} and ends with ${tail}`;
}

function describeStep(tool: string, idx: number, ngram: string[]): string {
  const isRepeat = idx > 0 && ngram[idx - 1] === tool;
  switch (tool) {
    case 'Bash':
      return isRepeat
        ? `Run a follow-up **Bash** command (often the verify step)`
        : `Run a **Bash** command (test, build, install, or curl)`;
    case 'Edit':
      return isRepeat
        ? `Edit a related file — often the test for the source under edit`
        : `**Edit** the primary file based on the prior step`;
    case 'Write':
      return `**Write** a new file with the planned content`;
    case 'Read':
      return isRepeat
        ? `**Read** an adjacent file to confirm context`
        : `**Read** the file to gather context first`;
    case 'Grep':
      return `**Grep** the codebase for the relevant symbol or pattern`;
    case 'Glob':
      return `**Glob** for files matching the workflow's path pattern`;
    case 'MultiEdit':
      return `Apply a **MultiEdit** with the queued changes`;
    case 'Task':
      return `Dispatch a sub-agent via **Task** to do the heavy lifting`;
    case 'TaskUpdate':
      return `Update task state via **TaskUpdate**`;
    case 'WebFetch':
      return `**WebFetch** the reference URL`;
    default:
      return `Invoke **${tool}**`;
  }
}

function formatExampleLine(ex: SkillEmergenceFiring): string {
  const parts = ex.calls
    .map((c) => {
      const args = (c.args_preview ?? '').trim();
      return args ? `${c.tool_name}(${args})` : c.tool_name;
    });
  return parts.join(' → ');
}

function capitalize(s: string): string {
  return s.length === 0 ? s : s[0].toUpperCase() + s.slice(1);
}
