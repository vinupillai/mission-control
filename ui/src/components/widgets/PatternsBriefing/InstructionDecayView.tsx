import { useMemo } from 'react';
import { ShieldAlert, ArrowRight, AlertTriangle, Check, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { useDrillNav } from '@/lib/use-drill-nav';
import { formatRelativeTime } from '@/lib/format';
import type { PatternIntelligence } from '@/lib/api';
import { cn } from '@/lib/utils';

/**
 * Instruction-decay case file. Renders the LLM-as-judge structured payload
 * the analyzer persisted to `instruction_decay_reports`. Three sections:
 *
 *   1. Severity headline + summary line (one-glance read)
 *   2. Tasks table — each user-requested task, completed / claimed-but-
 *      undelivered / silently dropped, with the user-prompt excerpt + LLM
 *      evidence note
 *   3. Silent drops + rule violations (when present) — turn-numbered
 *      evidence so the user can locate exactly where decay happened in
 *      the session transcript
 *
 * Per duplication discipline: this view shows DECAY-specific evidence
 * only. Session stats (cost, tokens, tool count) live on the existing
 * `SessionDetailPage` — the "Open session for review" CTA drills there
 * rather than restating any of those numbers here.
 */

type DecayPayload = {
  decay_summary?: string;
  decay_severity?: 'none' | 'mild' | 'moderate' | 'severe';
  tasks?: DecayTask[];
  silent_drops?: SilentDrop[];
  violated_rules?: ViolatedRule[];
  goals_alignment?: GoalsAlignment;
  subagent_decay?: SubagentDecay[];
};

type DecayTask = {
  task: string;
  user_prompt_excerpt: string;
  user_prompt_turn: number;
  completed: boolean;
  agent_claimed_complete: boolean;
  evidence: string;
};

type SilentDrop = {
  agent_claim: string;
  claim_turn: number;
  expected_action: string;
  actual: 'none' | 'different';
  evidence: string;
};

type ViolatedRule = {
  rule: string;
  established_at_turn: number;
  violated_at_turn: number;
  evidence: string;
};

type GoalsAlignment = {
  stated_goals?: string[];
  completed?: number;
  abandoned?: number;
};

type SubagentDecay = {
  parent_turn: number;
  nested_severity: 'none' | 'mild' | 'moderate' | 'severe';
  drops_count: number;
};

const SEVERITY_TONE: Record<NonNullable<DecayPayload['decay_severity']>, {
  badge: string;
  text: string;
  bg: string;
}> = {
  none:     { badge: 'bg-muted text-muted-foreground',          text: 'text-muted-foreground', bg: 'bg-muted/30' },
  mild:     { badge: 'bg-chart-1/15 text-chart-1',              text: 'text-chart-1',          bg: 'bg-chart-1/5' },
  moderate: { badge: 'bg-destructive/15 text-destructive',      text: 'text-destructive',      bg: 'bg-destructive/5' },
  severe:   { badge: 'bg-destructive text-destructive-foreground', text: 'text-destructive',  bg: 'bg-destructive/10' },
};

export function InstructionDecayView({
  pattern,
}: {
  pattern: PatternIntelligence;
}) {
  const drillNav = useDrillNav();
  // Pull the structured payload off the pattern. The detector also
  // surfaces it as evidence rows for the briefing-row tooltips, but the
  // detail view reads the canonical payload from the first evidence
  // row's `_payload` reference (set by the detector).
  // Detector emits the full LLM payload on every evidence row's detail —
  // the first row carries it, subsequent rows duplicate. Read once.
  const payload = useMemo<DecayPayload>(() => {
    for (const e of pattern.evidence ?? []) {
      const d = e.detail as { _payload?: DecayPayload } & DecayPayload;
      if (d._payload) return d._payload;
      // Fallback: detail itself IS the payload-shaped row when the detector
      // didn't carry _payload. Pick out any keys that look like the schema.
      if (d.tasks || d.silent_drops || d.violated_rules) return d as DecayPayload;
    }
    // Reconstruct from evidence-row fields if no payload reference present.
    // Each evidence row was built by the detector with detail.kind +
    // detail.{task|agent_claim|rule}; collect them back into payload shape.
    const tasks: DecayTask[] = [];
    const silent_drops: SilentDrop[] = [];
    const violated_rules: ViolatedRule[] = [];
    for (const e of pattern.evidence ?? []) {
      const d = e.detail as { kind?: string } & Record<string, unknown>;
      if (d.kind === 'task') {
        tasks.push({
          task:                   String(d.task ?? ''),
          user_prompt_excerpt:    String(d.user_prompt_excerpt ?? ''),
          user_prompt_turn:       Number(d.user_prompt_turn ?? 0),
          completed:              false,
          agent_claimed_complete: Boolean(d.agent_claimed),
          evidence:               String(d.evidence ?? ''),
        });
      } else if (d.kind === 'silent_drop') {
        silent_drops.push({
          agent_claim:     String(d.agent_claim ?? ''),
          claim_turn:      Number(d.claim_turn ?? 0),
          expected_action: String(d.expected_action ?? ''),
          actual:          (d.actual === 'different' ? 'different' : 'none'),
          evidence:        String(d.evidence ?? ''),
        });
      } else if (d.kind === 'rule_violation') {
        violated_rules.push({
          rule:                String(d.rule ?? ''),
          established_at_turn: Number(d.established_at_turn ?? 0),
          violated_at_turn:    Number(d.violated_at_turn ?? 0),
          evidence:            String(d.evidence ?? ''),
        });
      }
    }
    return { tasks, silent_drops, violated_rules, decay_summary: pattern.title };
  }, [pattern]);

  const severity = payload.decay_severity ?? 'moderate';
  const tone = SEVERITY_TONE[severity];

  const sessionId = pattern.recommended_action?.target_session_id;
  const project = pattern.recommended_action?.project ?? null;

  const openSession = () => {
    if (!sessionId) return;
    drillNav(
      `/session/${sessionId}?decay_report=1`,
      `Session · ${sessionId.slice(0, 6)}`,
    );
  };

  const tasks = payload.tasks ?? [];
  const drops = payload.silent_drops ?? [];
  const violations = payload.violated_rules ?? [];
  const subagents = payload.subagent_decay ?? [];
  const goals = payload.goals_alignment;

  return (
    <div className="space-y-4">
      {/* Severity headline — single-glance read of the LLM's verdict */}
      <Card className={cn('border', tone.bg)}>
        <CardHeader className="space-y-2 pb-3">
          <div className="flex items-baseline gap-3">
            <Badge className={cn('shrink-0 px-2 py-0.5 text-[10px] uppercase tracking-wider', tone.badge)}>
              {severity}
            </Badge>
            <CardTitle className={cn('text-sm font-semibold', tone.text)}>
              {payload.decay_summary || pattern.title}
            </CardTitle>
          </div>
          {project ? (
            <CardDescription className="text-xs">
              <span className="font-mono">{project}</span> · detected{' '}
              {formatRelativeTime(pattern.detected_at)}
            </CardDescription>
          ) : null}
        </CardHeader>
        {sessionId ? (
          <CardContent className="pt-0">
            <Button size="sm" onClick={openSession} className="gap-1.5">
              Open session for review
              <ArrowRight className="h-3 w-3" />
            </Button>
          </CardContent>
        ) : null}
      </Card>

      {/* Tasks table — the core finding. Each task row marks completed
          (✓), claimed-but-unverified (⚠), or skipped (✗). */}
      {tasks.length > 0 ? (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Tasks asked of the agent</CardTitle>
            <CardDescription className="text-xs">
              {tasks.length} task{tasks.length === 1 ? '' : 's'} identified · {tasks.filter((t) => !t.completed).length} not completed
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 pt-0">
            {tasks.map((t, i) => (
              <TaskRow key={i} task={t} />
            ))}
          </CardContent>
        </Card>
      ) : null}

      {/* Silent drops — agent said "I'll do X" but didn't */}
      {drops.length > 0 ? (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">
              Silent drops <span className="text-xs font-normal text-muted-foreground">— claims without follow-through</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 pt-0">
            {drops.map((d, i) => (
              <SilentDropRow key={i} drop={d} />
            ))}
          </CardContent>
        </Card>
      ) : null}

      {/* Rule violations — established earlier, broken later */}
      {violations.length > 0 ? (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Rule violations</CardTitle>
            <CardDescription className="text-xs">
              Rules established by you (or in CLAUDE.md / AGENTS.md) that the agent broke later in the session
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 pt-0">
            {violations.map((v, i) => (
              <ViolationRow key={i} violation={v} />
            ))}
          </CardContent>
        </Card>
      ) : null}

      {/* Codex-only — goals alignment */}
      {goals?.stated_goals && goals.stated_goals.length > 0 ? (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Goals alignment <span className="text-xs font-normal text-muted-foreground">(Codex)</span></CardTitle>
            <CardDescription className="text-xs">
              {goals.stated_goals.length} stated · {goals.completed ?? 0} with completion evidence · {goals.abandoned ?? 0} abandoned
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-0">
            <ul className="space-y-1 text-[12px]">
              {goals.stated_goals.map((g, i) => (
                <li key={i} className="flex items-start gap-2">
                  <span className="mt-0.5 shrink-0 text-muted-foreground">·</span>
                  <span>{g}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      {/* Claude Code-only — Task subagent decay */}
      {subagents.length > 0 ? (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Subagent decay <span className="text-xs font-normal text-muted-foreground">(Claude Code Task)</span></CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <ul className="space-y-1.5 text-[12px]">
              {subagents.map((s, i) => (
                <li key={i} className="flex items-baseline gap-2">
                  <Badge className={cn('shrink-0 px-1.5 py-0 text-[10px]', SEVERITY_TONE[s.nested_severity].badge)}>
                    {s.nested_severity}
                  </Badge>
                  <span className="num text-muted-foreground">turn {s.parent_turn}</span>
                  <span className="text-muted-foreground">·</span>
                  <span>{s.drops_count} drop{s.drops_count === 1 ? '' : 's'}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}

// ─── Row primitives ─────────────────────────────────────────────────────────

function TaskRow({ task }: { task: DecayTask }) {
  const isSkipped = !task.completed;
  const isFalseClaim = !task.completed && task.agent_claimed_complete;
  const Icon = task.completed ? Check : isFalseClaim ? AlertTriangle : X;
  const tone = task.completed
    ? 'text-chart-2'
    : isFalseClaim
      ? 'text-chart-1'
      : 'text-destructive';
  const label = task.completed
    ? 'completed'
    : isFalseClaim
      ? 'claimed but no evidence'
      : 'skipped';

  return (
    <div className={cn(
      'flex items-start gap-3 rounded-md border p-3',
      isSkipped && 'border-destructive/30 bg-destructive/[0.04]',
      isFalseClaim && 'border-chart-1/30 bg-chart-1/[0.04]',
      task.completed && 'border-chart-2/20 bg-chart-2/[0.03]',
    )}>
      <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', tone)} />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-baseline justify-between gap-2">
          <p className="text-[13px] font-medium leading-snug text-foreground">
            {task.task}
          </p>
          <Badge variant="outline" className={cn('shrink-0 px-1.5 py-0 text-[10px]', tone)}>
            {label}
          </Badge>
        </div>
        <p className="text-[11.5px] text-muted-foreground">
          turn <span className="num">{task.user_prompt_turn}</span> ·
          <span className="ml-1 italic">"{task.user_prompt_excerpt}"</span>
        </p>
        <p className="text-[11.5px] leading-snug text-foreground/80">
          {task.evidence}
        </p>
      </div>
    </div>
  );
}

function SilentDropRow({ drop }: { drop: SilentDrop }) {
  return (
    <div className="flex items-start gap-3 rounded-md border border-chart-1/30 bg-chart-1/[0.04] p-3">
      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-chart-1" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-[13px] font-medium leading-snug text-foreground">
          {drop.agent_claim}
        </p>
        <p className="text-[11.5px] text-muted-foreground">
          turn <span className="num">{drop.claim_turn}</span> · expected{' '}
          <span className="font-mono">{drop.expected_action}</span>{' '}
          · actual: <span className={drop.actual === 'none' ? 'text-destructive' : 'text-chart-1'}>{drop.actual}</span>
        </p>
        <p className="text-[11.5px] leading-snug text-foreground/80">
          {drop.evidence}
        </p>
      </div>
    </div>
  );
}

function ViolationRow({ violation }: { violation: ViolatedRule }) {
  return (
    <div className="flex items-start gap-3 rounded-md border border-destructive/30 bg-destructive/[0.04] p-3">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-[13px] font-medium leading-snug text-foreground">
          {violation.rule}
        </p>
        <p className="text-[11.5px] text-muted-foreground">
          established turn <span className="num">{violation.established_at_turn}</span> →
          violated turn <span className="num">{violation.violated_at_turn}</span>
        </p>
        <p className="text-[11.5px] leading-snug text-foreground/80">
          {violation.evidence}
        </p>
      </div>
    </div>
  );
}
