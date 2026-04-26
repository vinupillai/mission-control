// src/ui/components/SessionDetail.tsx
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { Timeline } from './Timeline';
import { ToolCallsTable } from './ToolCallsTable';
import { TokenChart } from './TokenChart';

export function SessionDetail({ sessionId }: { sessionId: string }): JSX.Element {
  const q = useQuery({
    queryKey: ['session', sessionId],
    queryFn: () => api.getSession(sessionId),
  });

  if (q.isLoading) return <div className="text-text-muted text-sm">Loading…</div>;
  if (q.error) return <div className="text-red-400 text-sm">Failed to load session.</div>;
  if (!q.data) return <div />;

  const { session, events, toolCalls } = q.data;

  return (
    <div className="space-y-6">
      <header>
        <h2 className="font-mono text-sm text-text-muted">{session.sessionId}</h2>
        <div className="text-xs text-text-subtle mt-1">
          {session.cwd} · {session.model ?? 'unknown model'} · {events.length} events
        </div>
      </header>
      <section>
        <h3 className="text-xs uppercase tracking-wider text-text-subtle mb-2">Token usage</h3>
        <TokenChart events={events} />
      </section>
      <section>
        <h3 className="text-xs uppercase tracking-wider text-text-subtle mb-2">Tool calls ({toolCalls.length})</h3>
        <ToolCallsTable toolCalls={toolCalls} />
      </section>
      <section>
        <h3 className="text-xs uppercase tracking-wider text-text-subtle mb-2">Timeline</h3>
        <Timeline events={events} />
      </section>
    </div>
  );
}
