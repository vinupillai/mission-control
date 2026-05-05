import { useEffect, useState } from 'react';
import { Sparkles, ListChecks, ArrowUpRight } from 'lucide-react';
import { SmartBack } from '@/components/shell/SmartBack';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useDrillNav } from '@/lib/use-drill-nav';
import { useTasks } from '@/hooks/useApi';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useManifest, useHasCapability } from '@/lib/runtime';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { StatBox } from './StatBox';
import { formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';

export function ComposePage() {
  const navigate = useNavigate();
  const router = useRouter();
  const drillNav = useDrillNav();
  const tasks = useTasks();
  const qc = useQueryClient();
  const { manifest } = useManifest();
  const dispatcherCli = manifest?.vocab.dispatcher_cli ?? 'agent';
  const agentPronoun = manifest?.vocab.agent_pronoun ?? 'the agent';
  const modelPlaceholder = manifest?.models[0]?.name ?? '';

  // Capability gate at the route-component layer — sidebar / palette /
  // empty-state buttons all already hide the entry, but a deep link or a
  // stale URL could still land the user here. The dispatcher heartbeat
  // only spawns sessions for runtimes that publish `task_dispatcher`;
  // submitting a task on a runtime without it would fail server-side.
  // Redirect to /today before the form can render.
  const canDispatch = useHasCapability('task_dispatcher');
  useEffect(() => {
    if (manifest && !canDispatch) {
      navigate({ to: '/today', replace: true } as never);
    }
  }, [manifest, canDispatch, navigate]);
  if (manifest && !canDispatch) return null;

  const goBack = () => {
    if (window.history.length > 1) router.history.back();
    else navigate({ to: '/live', search: { tab: 'decisions' } as never });
  };

  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState<'stream' | 'classic'>('stream');
  const [cwd, setCwd] = useState('');
  const [model, setModel] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!prompt.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.createTask({
        prompt: prompt.trim(),
        mode,
        cwd: cwd.trim() || undefined,
        model: model.trim() || undefined,
      });
      setPrompt('');
      qc.invalidateQueries({ queryKey: ['tasks'] });
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to enqueue.');
    } finally {
      setSubmitting(false);
    }
  };

  const items = tasks.data?.items ?? [];
  const pending = items.filter((t) => t.status === 'pending').length;
  const running = items.filter((t) => t.status === 'running').length;
  const failed  = items.filter((t) => t.status === 'failed').length;
  const done    = items.filter((t) => t.status === 'done').length;

  return (
    <div className="space-y-6">
      <SmartBack fallback={goBack} />

      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-chart-2" />
          <Badge variant="outline" className="text-[10px] uppercase tracking-wider">
            Compose
          </Badge>
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">Queue a task</h1>
        <p className="text-xs text-muted-foreground">
          Tasks are claimed atomically by the dispatcher (heartbeat). Stream mode pauses
          on <code className="num">DECISION:</code> markers and surfaces them under{' '}
          <button onClick={() => navigate({ to: '/live', search: { tab: 'decisions' } as never })}
            className="underline-offset-2 hover:underline">Live · decisions</button>.
        </p>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">New task</CardTitle>
          <CardDescription className="text-xs">
            The prompt is what gets passed to <code className="num">{dispatcherCli} -p</code>. Cwd and
            model are optional overrides.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <FormField label="Prompt" htmlFor="prompt">
            <textarea
              id="prompt"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={`What do you want ${agentPronoun} to do?`}
              rows={6}
              className="num flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
          </FormField>

          <div className="grid gap-3 sm:grid-cols-2">
            <FormField label="Mode">
              <div className="flex gap-2">
                <ModeButton active={mode === 'stream'} onClick={() => setMode('stream')}
                  title="Interactive" sub="Reply mid-run from the dashboard" />
                <ModeButton active={mode === 'classic'} onClick={() => setMode('classic')}
                  title="One-shot" sub="Fire and forget — no back-and-forth" />
              </div>
            </FormField>
            <FormField label="Working directory (optional)" htmlFor="cwd">
              <Input id="cwd" value={cwd} onChange={(e) => setCwd(e.target.value)}
                placeholder="/Users/you/projects/something" className="num text-xs" />
            </FormField>
          </div>

          <FormField label="Model override (optional)" htmlFor="model">
            <Input id="model" value={model} onChange={(e) => setModel(e.target.value)}
              placeholder={modelPlaceholder} className="num text-xs" />
          </FormField>

          {error && (
            <p className="text-xs text-destructive">{error}</p>
          )}

          <div className="flex items-center justify-end gap-2">
            <Button
              size="sm"
              onClick={submit}
              disabled={submitting || !prompt.trim()}
            >
              {submitting ? 'Enqueueing…' : 'Enqueue task'}
            </Button>
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatBox kicker="Pending"  value={String(pending)} sub="awaiting dispatcher" tone="primary" />
        <StatBox kicker="Running"  value={String(running)} sub="claimed" tone="positive" />
        <StatBox kicker="Done"     value={String(done)} sub="completed" />
        <StatBox kicker="Failed"   value={String(failed)} sub={failed > 0 ? 'see error' : 'none'} tone={failed > 0 ? 'destructive' : 'default'} />
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-sm">
            <ListChecks className="h-3.5 w-3.5 text-chart-2" />
            Recent tasks
          </CardTitle>
          <CardDescription className="text-xs">
            Last {items.length} tasks · auto-refreshes
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 pb-4">
          {tasks.isLoading ? (
            <Skeleton className="h-24 w-full" />
          ) : items.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              No tasks queued yet. Use the form above to add one.
            </p>
          ) : items.map((t) => (
            <div key={t.id} className="rounded-md border bg-muted/15 p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <Badge className={cn('text-[10px]', statusTone(t.status))}>{t.status}</Badge>
                    <Badge variant="outline" className="text-[10px]">{t.mode}</Badge>
                    <span className="num text-[10px] text-muted-foreground">
                      {formatRelativeTime(t.created_at)}
                    </span>
                  </div>
                  <p className="num mt-1 text-xs line-clamp-2">{t.prompt}</p>
                  {t.error && <p className="mt-1 text-[11px] text-destructive">{t.error}</p>}
                </div>
                {t.session_id && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 text-[11px]"
                    data-anchor-id={`compose-session-${t.session_id}`}
                    onClick={() => drillNav(`/session/${t.session_id}`, `Session · ${t.session_id!.slice(0, 6)}`)}
                  >
                    open <ArrowUpRight className="ml-1 h-3 w-3" />
                  </Button>
                )}
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

function FormField({
  label, htmlFor, children,
}: { label: string; htmlFor?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-xs text-muted-foreground">
        {label}
      </label>
      {children}
    </div>
  );
}

function ModeButton({
  active, onClick, title, sub,
}: { active: boolean; onClick: () => void; title: string; sub: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex flex-1 flex-col gap-0.5 rounded-md border bg-muted/15 px-3 py-2 text-left transition-colors',
        active ? 'border-chart-2 bg-chart-2/10' : 'hover:bg-muted/30',
      )}
    >
      <span className="text-xs font-medium">{title}</span>
      <span className="text-[10px] text-muted-foreground">{sub}</span>
    </button>
  );
}

function statusTone(status: string): string {
  switch (status) {
    case 'pending':  return 'bg-chart-1/15 text-chart-1';
    case 'running':  return 'bg-chart-2/15 text-chart-2';
    case 'done':     return 'bg-muted/40 text-muted-foreground';
    case 'failed':   return 'bg-destructive/15 text-destructive';
    default:         return 'bg-muted/40 text-muted-foreground';
  }
}


