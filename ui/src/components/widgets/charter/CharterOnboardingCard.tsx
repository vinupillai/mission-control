import { useState } from 'react';
import { toast } from 'sonner';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Check, Copy, FileCode } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * First-action onboarding for an empty doctrine YAML. Replaces the four
 * 0-stat boxes (which conveyed nothing) with a path forward:
 *
 *   "Your doctrine map is empty. Pick one. Paste it into the YAML."
 *
 * Three starter primitives — each with a copy-to-clipboard YAML snippet
 * matching the project's existing schema (id, title, description, charter,
 * component, control_type, extension_tier, action.payload_template, …).
 *
 * Why clipboard-copy and not one-click apply? The actions API installs
 * hooks/skills/agents — it does NOT edit the YAML. The YAML is the doctrine
 * map; the user owns it. So the empty-state's first action is to put a real
 * primitive *into* that file, not to install a hook detached from it.
 */

type Starter = {
  id: string;
  title: string;
  oneLiner: string;
  yaml: string;
};

const STARTERS: Starter[] = [
  {
    id: 'token-budget-alarm',
    title: 'Token-budget alarm',
    oneLiner: 'Cap context use per turn — warn at 80%, block at 95%.',
    yaml: `  - id: token-budget-alarm
    title: "Token-budget alarm hook"
    description: "Hard cap per turn; warn at 80%, block at 95%"
    charter: { axiom: 4, component: 4, improvement: 7 }
    component: context
    control_type: sensor
    extension_tier: hook
    action:
      kind: add-hook
      payload_template:
        name: "token-budget-alarm"
        event: "PreSubmit"
        path: "~/.claude/hooks/token-budget-alarm.sh"
        script: |
          #!/usr/bin/env bash
          tokens="\${CLAUDE_TURN_TOKENS:-0}"
          if [ "$tokens" -gt 144000 ]; then echo "::budget::95"; exit 2; fi
          if [ "$tokens" -gt 121000 ]; then echo "::budget::80"; fi
    effort_minutes: 30
    priority_weight: 1.0
    patterns: [token-overflow]
    references:
      - source: source-openai-codex-harness-engineering
        anchor: "#context-is-scarce"
`,
  },
  {
    id: 'context-anxiety-detector',
    title: 'Context-anxiety detector',
    oneLiner: 'Catch premature wrap-ups before context fills.',
    yaml: `  - id: context-anxiety-detector
    title: "Context-anxiety detector hook"
    description: "Detect premature wrap-up patterns; alert before context fills"
    charter: { axiom: 4, component: 4, improvement: null }
    component: context
    control_type: sensor
    extension_tier: hook
    action:
      kind: add-hook
      payload_template:
        name: "context-anxiety-detector"
        event: "PreSubmit"
        path: "~/.claude/hooks/context-anxiety-detector.sh"
        script: |
          #!/usr/bin/env bash
          set -e
          if grep -qE "(I should stop here|let me wrap up|will continue later)" "\${CLAUDE_LAST_MESSAGE:-/dev/null}"; then
            echo "::context-anxiety::detected"
          fi
    effort_minutes: 30
    priority_weight: 1.0
    patterns: [premature-wrap, stuck-loop]
    references:
      - source: source-anthropic-harness-design
        anchor: "#context-management"
`,
  },
  {
    id: 'sprint-contract-skill',
    title: 'Sprint-contract skill',
    oneLiner: 'Negotiate testable definitions before each sprint.',
    yaml: `  - id: sprint-contract-skill
    title: "Sprint contract negotiator"
    description: "Force a testable definition-of-done before sprint kickoff"
    charter: { axiom: 2, component: 6, improvement: null }
    component: process
    control_type: guide
    extension_tier: skill
    action:
      kind: create-skill
      payload_template:
        name: "sprint-contract"
        body: |
          # Sprint contract negotiator
          For every new sprint, before any code, produce a testable
          definition-of-done with explicit pass/fail criteria. Reject sprint
          plans that lack measurable acceptance.
    effort_minutes: 45
    priority_weight: 0.85
    patterns: [scope-creep, undefined-done]
    references:
      - source: source-fowler-harness-engineering
        anchor: "#contracts"
`,
  },
];

export function CharterOnboardingCard() {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Your doctrine map is empty</CardTitle>
        <CardDescription className="text-xs">
          The default doctrine ships in <code className="rounded bg-muted px-1 py-0.5 text-[10px]">config/charter/harness-doctrine-map.yml</code>.
          To customise, copy it to <code className="rounded bg-muted px-1 py-0.5 text-[10px]">~/.mission-control/charter/harness-doctrine-map.yml</code> and edit there — your local file overrides the shipped default.
          Or copy a starter below to bootstrap a fresh map.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="grid items-stretch gap-3 md:grid-cols-3">
          {STARTERS.map((s) => (
            <StarterCard key={s.id} starter={s} />
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

function StarterCard({ starter }: { starter: Starter }) {
  const [copied, setCopied] = useState(false);

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(starter.yaml);
      setCopied(true);
      toast.success(`Copied ${starter.title} YAML — paste into harness-doctrine-map.yml`);
      setTimeout(() => setCopied(false), 2000);
    } catch (e) {
      toast.error(`Clipboard unavailable: ${(e as Error).message}`);
    }
  };

  return (
    <div className="flex h-full flex-col gap-2 rounded-md border bg-muted/20 p-3">
      <div className="flex items-baseline gap-1.5">
        <FileCode className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
        <p className="text-[10px] uppercase tracking-wider text-muted-foreground">{starter.id}</p>
      </div>
      <p className="text-[12px] font-medium text-foreground">{starter.title}</p>
      <p className="text-[11px] leading-snug text-muted-foreground">{starter.oneLiner}</p>
      <Button
        size="sm"
        variant="secondary"
        onClick={onCopy}
        className={cn(
          'mt-auto h-7 text-[11px] transition-colors',
          copied && 'bg-chart-2/20 text-chart-2 hover:bg-chart-2/25',
        )}
      >
        {copied ? (
          <>
            <Check className="mr-1.5 h-3 w-3" aria-hidden />
            Copied
          </>
        ) : (
          <>
            <Copy className="mr-1.5 h-3 w-3" aria-hidden />
            Copy YAML
          </>
        )}
      </Button>
    </div>
  );
}
