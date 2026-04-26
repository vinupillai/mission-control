// src/ui/components/SessionsTable.tsx
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import type { Session } from '../types';

type Props = { selectedId: string | null; onSelect: (id: string) => void };

export function SessionsTable({ selectedId, onSelect }: Props): JSX.Element {
  const q = useQuery({
    queryKey: ['sessions'],
    queryFn: api.listSessions,
  });

  if (q.isLoading) return <SkeletonRows />;
  if (q.error) return <div className="p-6 text-red-400 text-sm">Failed to load sessions.</div>;

  const sessions = q.data?.sessions ?? [];
  if (sessions.length === 0) {
    return <div className="p-6 text-text-muted text-sm">No sessions yet — start a Claude Code session and check back in 2 min.</div>;
  }

  return (
    <ul className="divide-y divide-border">
      {sessions.map((s) => (
        <li
          key={s.sessionId}
          onClick={() => onSelect(s.sessionId)}
          className={`px-4 py-3 cursor-pointer hover:bg-bg-subtle ${selectedId === s.sessionId ? 'bg-bg-muted' : ''}`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-xs text-text-muted truncate">{shortId(s.sessionId)}</span>
            <StatusBadge status={s.status} />
          </div>
          <div className="text-sm truncate mt-1">{prettifyCwd(s.cwd)}</div>
          <div className="text-xs text-text-subtle mt-1 flex gap-3">
            <span>{formatTime(s.startedAt)}</span>
            <span>{s.totalInputTokens + s.totalOutputTokens} tok</span>
            {s.model && <span className="truncate">{s.model}</span>}
          </div>
        </li>
      ))}
    </ul>
  );
}

function SkeletonRows(): JSX.Element {
  return (
    <ul className="divide-y divide-border">
      {Array.from({ length: 6 }).map((_, i) => (
        <li key={i} className="px-4 py-3">
          <div className="h-3 w-32 bg-bg-muted rounded mb-2 animate-pulse" />
          <div className="h-4 w-48 bg-bg-muted rounded animate-pulse" />
        </li>
      ))}
    </ul>
  );
}

function StatusBadge({ status }: { status: Session['status'] }): JSX.Element {
  const colours: Record<Session['status'], string> = {
    running: 'bg-emerald-900/40 text-emerald-300',
    completed: 'bg-bg-muted text-text-muted',
    errored: 'bg-red-900/40 text-red-300',
    orphaned: 'bg-amber-900/40 text-amber-300',
  };
  return <span className={`text-[10px] px-2 py-0.5 rounded ${colours[status]}`}>{status}</span>;
}

function shortId(id: string): string {
  return id.length > 12 ? id.slice(0, 8) + '…' + id.slice(-4) : id;
}

function prettifyCwd(cwd: string): string {
  return cwd.replace(/^\/Users\/[^/]+/, '~');
}

function formatTime(ts: string): string {
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
