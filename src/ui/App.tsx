// src/ui/App.tsx
import { useState } from 'react';
import { Activity } from 'lucide-react';
import { SessionsTable } from './components/SessionsTable';
import { SessionDetail } from './components/SessionDetail';

export function App(): JSX.Element {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  return (
    <div className="h-screen flex flex-col">
      <header className="border-b border-border px-6 py-3 flex items-center gap-3">
        <Activity className="text-accent" size={20} />
        <h1 className="text-lg font-semibold tracking-tight">Mission Control</h1>
        <span className="text-text-subtle text-xs ml-auto">phase 0 · claude code</span>
      </header>
      <main className="flex-1 grid grid-cols-[420px_1fr] overflow-hidden">
        <aside className="border-r border-border overflow-y-auto">
          <SessionsTable selectedId={selectedId} onSelect={setSelectedId} />
        </aside>
        <section className="overflow-y-auto p-6">
          {selectedId ? (
            <SessionDetail sessionId={selectedId} />
          ) : (
            <div className="text-text-muted text-sm">Select a session to inspect.</div>
          )}
        </section>
      </main>
    </div>
  );
}
