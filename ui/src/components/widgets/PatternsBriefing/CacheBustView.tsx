import { useMemo } from 'react';
import { ArrowDown } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { ChartLegend, type LegendItem } from '@/components/charts/ChartLegend';
import { formatTokens } from '@/lib/format';
import type { PatternIntelligence } from '@/lib/api';
import { cn } from '@/lib/utils';

/**
 * Cache-bust visualisation — forensic diff for the currently-selected instance.
 *
 * Instance switching is owned by the parent route's tab strip
 * (PatternDetailPage). This view simply renders the diff for whichever
 * `instance` prop it receives — a composite `session_id::ts` value, since a
 * single session can contain multiple recorded instances.
 *
 * The diff card carries `min-h-[320px]` so swapping instances doesn't jolt
 * page layout when text-length varies between sessions.
 */
const LEGEND: LegendItem[] = [
  { kind: 'peak',   label: 'noise pattern' },
  { kind: 'series', label: 'preceding prefix (was cached)' },
];

export function CacheBustView({
  pattern,
  instance,
}: {
  pattern: PatternIntelligence;
  instance?: string;
}) {
  const evidence = pattern.evidence;
  const active = useMemo(() => {
    if (instance) {
      // Prefer exact match on the composite tab value (`session_id::ts`).
      // Fall back to a session_id-only match for legacy bookmarks.
      const exact = evidence.find((e) => `${e.session_id}::${e.ts}` === instance);
      if (exact) return exact;
      const legacy = evidence.find((e) => e.session_id === instance);
      if (legacy) return legacy;
    }
    return evidence[0];
  }, [evidence, instance]);

  const detail = (active?.detail ?? {}) as {
    before_text?: string;
    delta_text?: string;
    examples?: string[];
    probe?: string;
    tokens?: number;
    project?: string;
  };

  return (
    <div className="min-w-0 space-y-4">
      <Card className="min-h-[320px] min-w-0 overflow-hidden">
        <CardContent className="min-w-0 p-0">
          <div className="flex min-w-0 items-center justify-between gap-2 bg-muted/40 px-3 py-1.5">
            <span className="shrink-0 text-[10px] uppercase tracking-wider text-muted-foreground">
              Forensic diff
            </span>
            <span className="num min-w-0 truncate text-[10px] text-muted-foreground tabular-nums">
              {detail.tokens ? `${formatTokens(detail.tokens)} cache-create` : ''}
              {detail.project && <span className="ml-2 font-mono">{detail.project}</span>}
            </span>
          </div>
          <Separator />
          <DiffPanel
            label="Preceding prefix (was cached)"
            text={detail.before_text || '(no prior turn)'}
            examples={[]}
            tone="muted"
          />
          <Separator />
          <div className="flex items-center justify-center bg-muted/20 py-1">
            <ArrowDown className="h-3 w-3 text-muted-foreground" />
          </div>
          <Separator />
          <DiffPanel
            label="New bytes (broke cache)"
            text={detail.delta_text || '(empty)'}
            examples={detail.examples ?? []}
            tone="peak"
          />
        </CardContent>
      </Card>

      <ChartLegend items={LEGEND} className="justify-end" />
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────

function DiffPanel({
  label, text, examples, tone,
}: {
  label: string;
  text: string;
  examples: string[];
  tone: 'peak' | 'muted';
}) {
  const highlighted = useMemo(() => {
    if (!examples || examples.length === 0) return [{ text, hit: false }];
    const escaped = examples.map((e) => e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const re = new RegExp(`(${escaped.join('|')})`, 'g');
    const parts: { text: string; hit: boolean }[] = [];
    let lastIdx = 0;
    let match;
    while ((match = re.exec(text)) !== null) {
      if (match.index > lastIdx) {
        parts.push({ text: text.slice(lastIdx, match.index), hit: false });
      }
      parts.push({ text: match[0], hit: true });
      lastIdx = match.index + match[0].length;
    }
    if (lastIdx < text.length) {
      parts.push({ text: text.slice(lastIdx), hit: false });
    }
    return parts;
  }, [text, examples]);

  return (
    <div className="min-w-0 px-3 py-2">
      <div
        className={cn(
          'mb-1 text-[10px] uppercase tracking-wider',
          tone === 'peak' ? 'text-chart-5' : 'text-muted-foreground',
        )}
      >
        {label}
      </div>
      <pre className="max-h-40 min-w-0 overflow-auto whitespace-pre-wrap break-all font-mono text-[10px] leading-relaxed text-foreground/85">
        {highlighted.map((p, i) => (
          <span
            key={i}
            className={cn(
              p.hit && 'rounded-sm bg-chart-5/30 px-0.5 font-semibold text-chart-5',
            )}
          >
            {p.text}
          </span>
        ))}
      </pre>
    </div>
  );
}
