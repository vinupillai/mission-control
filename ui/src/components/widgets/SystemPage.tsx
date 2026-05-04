import { Cog, UserCircle, Database, RefreshCw, Server, AlertTriangle, ArrowRight, Box } from 'lucide-react';
import { SmartBack } from '@/components/shell/SmartBack';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useHealth } from '@/hooks/useApi';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { StatBox } from './StatBox';
import { formatCount, formatRelativeTime } from '@/lib/format';

type Variant = 'settings' | 'account';

export function SystemPage({ variant }: { variant: Variant }) {
  const navigate = useNavigate();
  const router = useRouter();
  const { data, isLoading } = useHealth();

  const goBack = () => {
    if (window.history.length > 1) router.history.back();
    else navigate({ to: '/today' });
  };

  const isSettings = variant === 'settings';
  return (
    <div className="space-y-6">
      <SmartBack fallback={goBack} />

      <div className="space-y-1">
        <div className="flex items-center gap-2">
          {isSettings ? <Cog className="h-4 w-4 text-chart-1" /> : <UserCircle className="h-4 w-4 text-chart-1" />}
          <Badge variant="outline" className="text-[10px] uppercase tracking-wider">
            {isSettings ? 'Settings' : 'Account'}
          </Badge>
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">
          {isSettings ? 'System settings' : 'Account & workspace'}
        </h1>
        <p className="text-xs text-muted-foreground">
          {isSettings
            ? 'Local-only dashboard — no cloud, no auth. State is managed via JSONL + SQLite on this machine.'
            : 'Your local profile, dashboard runtime status, and the directories Mission Control reads from.'}
        </p>
      </div>

      {isLoading || !data ? (
        <div className="space-y-4">
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <StatBox
              kicker="Server status"
              value={data.ok ? 'OK' : 'DOWN'}
              sub={data.ok ? 'API responding' : 'API not reachable'}
              tone={data.ok ? 'positive' : 'destructive'}
            />
            <StatBox
              kicker="Uptime"
              value={formatUptime(data.uptime_s)}
              sub="since last restart"
            />
            <StatBox
              kicker="Sessions indexed"
              value={formatCount(data.sessions_indexed)}
              sub={`${formatCount(data.tool_calls_indexed)} tool calls`}
              tone="primary"
            />
            <StatBox
              kicker="Days of data"
              value={formatCount(data.usage_days_indexed)}
              sub="distinct active days"
            />
          </div>

          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-baseline justify-between gap-3">
                <div>
                  <CardTitle className="flex items-center gap-2 text-sm">
                    <Box className="h-3.5 w-3.5 text-chart-2" />
                    Runtimes
                  </CardTitle>
                  <CardDescription className="text-xs">
                    Mission Control supports multiple AI coding runtimes (Claude Code, Codex, …)
                    side-by-side. The workspace switcher in the sidebar pivots every screen on
                    the active runtime. Open the onboarding panel to discover newly-installed
                    runtimes or trigger a full re-ingest.
                  </CardDescription>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => navigate({ to: '/onboarding' })}
                  className="gap-1.5"
                >
                  Open discovery
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </CardHeader>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-sm">
                <RefreshCw className="h-3.5 w-3.5 text-chart-2" />
                Last ingest pass
              </CardTitle>
              <CardDescription className="text-xs">
                The lifespan loop runs every registered runtime adapter every 120s. Each adapter
                walks its own session log (Claude Code: <code className="num">~/.claude/projects/</code>;
                Codex: <code className="num">~/.codex/sessions/</code>) and writes runtime-tagged
                rows into the shared SQLite store.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 num text-xs text-muted-foreground">
              <Row k="ran"               v={data.last_sync.at ? formatRelativeTime(data.last_sync.at) : '—'} />
              <Row k="duration"          v={data.last_sync.duration_ms != null ? `${data.last_sync.duration_ms} ms` : '—'} />
              <Row k="files scanned"     v={countOf(data.last_sync.counts, 'files_total')} />
              <Row k="files changed"     v={countOf(data.last_sync.counts, 'files_changed')} />
              <Row k="lines parsed"      v={countOf(data.last_sync.counts, 'lines_parsed')} />
              <Row k="sessions updated"  v={countOf(data.last_sync.counts, 'sessions_updated')} />
              <Row
                k="errors"
                v={countOf(data.last_sync.counts, 'errors')}
                tone={(data.last_sync.counts?.errors ?? 0) > 0 ? 'destructive' : undefined}
              />
              {data.last_sync.error && (
                <Row k="last error" v={data.last_sync.error} tone="destructive" />
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-sm">
                <Database className="h-3.5 w-3.5 text-chart-2" />
                Data sources
              </CardTitle>
              <CardDescription className="text-xs">
                Local-only. None of this leaves your machine.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 num text-xs text-muted-foreground">
              <Row k="Claude Code sessions" v="~/.claude/projects/<hash>/<sid>.jsonl" />
              <Row k="Codex sessions"       v="~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl" />
              <Row k="SQLite store"         v="~/.mission-control/mission-control.db" />
              <Row k="OTLP ingest"          v="POST /v1/logs · POST /v1/metrics (loopback only)" />
              <Row k="Bind address"         v="127.0.0.1:8765" />
            </CardContent>
          </Card>

          {!isSettings && (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <Server className="h-3.5 w-3.5 text-chart-2" />
                  Profile
                </CardTitle>
                <CardDescription className="text-xs">
                  Mission Control runs as your local user. There is no auth layer because the
                  server only binds to <code className="num">127.0.0.1</code>.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 num text-xs text-muted-foreground">
                <Row k="run mode" v="local-only · single user" />
                <Row k="auth"     v="none (loopback bind)" />
              </CardContent>
            </Card>
          )}

          <Card className="border-destructive/30 bg-destructive/5">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-sm text-destructive">
                <AlertTriangle className="h-3.5 w-3.5" />
                Danger zone
              </CardTitle>
              <CardDescription className="text-xs">
                These actions are not reversible from inside the dashboard. Stop the daemon
                from your shell, then act on the files directly.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-xs text-muted-foreground">
              <p>
                <code className="num">launchctl bootout gui/$UID com.missioncontrol.dispatcher</code>
                {' '}— stop the heartbeat.
              </p>
              <p>
                <code className="num">rm ~/.mission-control/mission-control.db</code>
                {' '}— wipe the SQLite store. Next sync will rebuild from JSONL.
              </p>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

function Row({ k, v, tone }: { k: string; v: string; tone?: 'destructive' }) {
  return (
    <div className="flex items-baseline justify-between gap-2 border-b border-border/30 pb-1.5 last:border-0 last:pb-0">
      <span>{k}</span>
      <span className={tone === 'destructive' ? 'text-destructive' : 'text-foreground/90 truncate'}>{v}</span>
    </div>
  );
}

function countOf(counts: Record<string, number> | null, key: string): string {
  if (!counts) return '—';
  return String(counts[key] ?? 0);
}

function formatUptime(s: number): string {
  if (s < 60) return `${Math.floor(s)} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${(s / 3600).toFixed(1)} h`;
  return `${(s / 86400).toFixed(1)} d`;
}


