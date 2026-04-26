// src/ui/components/Timeline.tsx
import type { SessionEvent } from '../types';

export function Timeline({ events }: { events: SessionEvent[] }): JSX.Element {
  return (
    <ul className="divide-y divide-border-subtle">
      {events.map((e, idx) => (
        <li key={idx} className="py-2 flex gap-3 text-sm">
          <span className="font-mono text-xs text-text-subtle w-20 shrink-0">{shortTs(e.ts)}</span>
          <span className="text-xs uppercase tracking-wider text-accent w-28 shrink-0">{e.kind}</span>
          <span className="flex-1 text-text-muted truncate">{summarise(e)}</span>
        </li>
      ))}
    </ul>
  );
}

function shortTs(ts: string): string {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function summarise(e: SessionEvent): string {
  if (e.text) return e.text.slice(0, 200);
  if (e.tokens) {
    const parts: string[] = [];
    if (e.tokens.input) parts.push(`in ${e.tokens.input}`);
    if (e.tokens.output) parts.push(`out ${e.tokens.output}`);
    if (e.tokens.cached) parts.push(`cached ${e.tokens.cached}`);
    return parts.join(' · ');
  }
  return '';
}
