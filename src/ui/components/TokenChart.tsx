// src/ui/components/TokenChart.tsx
import type { SessionEvent } from '../types';

export function TokenChart({ events }: { events: SessionEvent[] }): JSX.Element {
  const samples = events
    .map((e, idx) => ({ idx, tokens: e.tokens }))
    .filter((s): s is { idx: number; tokens: NonNullable<SessionEvent['tokens']> } => !!s.tokens);

  if (samples.length === 0) {
    return <div className="text-xs text-text-subtle">No token usage events recorded.</div>;
  }

  const max = Math.max(...samples.map((s) => Math.max(s.tokens.input ?? 0, s.tokens.output ?? 0, s.tokens.cached ?? 0)));
  const W = 600, H = 120, pad = 24;
  const xStep = samples.length === 1 ? 0 : (W - pad * 2) / (samples.length - 1);
  const yScale = (v: number): number => H - pad - (max === 0 ? 0 : (v / max) * (H - pad * 2));

  function path(getter: (s: typeof samples[number]) => number): string {
    return samples.map((s, i) => `${i === 0 ? 'M' : 'L'} ${pad + i * xStep} ${yScale(getter(s))}`).join(' ');
  }

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-32 border border-border-subtle rounded">
      <path d={path((s) => s.tokens.input ?? 0)} stroke="#8b5cf6" fill="none" strokeWidth={1.5} />
      <path d={path((s) => s.tokens.output ?? 0)} stroke="#34d399" fill="none" strokeWidth={1.5} />
      <path d={path((s) => s.tokens.cached ?? 0)} stroke="#f59e0b" fill="none" strokeWidth={1.5} strokeDasharray="3 2" />
      <text x={pad} y={H - 6} fill="#71717a" fontSize="10">events</text>
      <g fontSize="10" fill="#a1a1aa">
        <text x={W - 130} y={14}><tspan fill="#8b5cf6">●</tspan> input</text>
        <text x={W - 80} y={14}><tspan fill="#34d399">●</tspan> output</text>
        <text x={W - 30} y={14}><tspan fill="#f59e0b">●</tspan> cached</text>
      </g>
    </svg>
  );
}
