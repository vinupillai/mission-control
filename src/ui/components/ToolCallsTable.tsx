// src/ui/components/ToolCallsTable.tsx
import type { ToolCall } from '../types';

export function ToolCallsTable({ toolCalls }: { toolCalls: ToolCall[] }): JSX.Element {
  if (toolCalls.length === 0) return <div className="text-xs text-text-subtle">No tool calls.</div>;

  return (
    <table className="w-full text-sm">
      <thead className="text-xs text-text-subtle uppercase tracking-wider">
        <tr>
          <th className="text-left py-2 pr-3">Tool</th>
          <th className="text-left py-2 pr-3">Started</th>
          <th className="text-right py-2 pr-3">Duration</th>
          <th className="text-left py-2">Status</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-border-subtle">
        {toolCalls.map((t) => (
          <tr key={t.id}>
            <td className="py-2 pr-3 font-mono text-xs">
              {t.mcpServer ? `${t.mcpServer}/${t.mcpTool}` : t.toolName}
            </td>
            <td className="py-2 pr-3 text-text-muted text-xs">{shortTs(t.startedAt)}</td>
            <td className="py-2 pr-3 text-right text-xs">{t.durationMs ? `${t.durationMs} ms` : '—'}</td>
            <td className="py-2"><StatusPill status={t.status} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function StatusPill({ status }: { status: ToolCall['status'] }): JSX.Element {
  const colours: Record<ToolCall['status'], string> = {
    completed: 'text-emerald-300',
    errored: 'text-red-300',
    orphaned: 'text-amber-300',
  };
  return <span className={`text-xs ${colours[status]}`}>{status}</span>;
}

function shortTs(ts: string): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
