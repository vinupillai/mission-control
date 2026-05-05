import { MessageCircleQuestion, Clock, ArrowUpRight } from 'lucide-react';
import { SmartBack } from '@/components/shell/SmartBack';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useDrillNav } from '@/lib/use-drill-nav';
import { useDecisionDetail } from '@/hooks/useApi';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { StatBox } from './StatBox';
import { formatCount, formatCost, formatRelativeTime, formatTokens, shortCwd } from '@/lib/format';

export function DecisionDetailPage({ decisionId }: { decisionId: number }) {
  const navigate = useNavigate();
  const router = useRouter();
  const drillNav = useDrillNav();
  const { data, isLoading, isError } = useDecisionDetail(decisionId);

  const goBack = () => {
    if (window.history.length > 1) router.history.back();
    else navigate({ to: '/live', search: { tab: 'decisions' } as never });
  };

  if (isError) {
    return (
      <div className="space-y-4">
        <SmartBack fallback={goBack} />
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Decision not found</CardTitle>
            <CardDescription>
              No HITL decision with id <code className="num">{decisionId}</code>.
              Decisions are created by the dispatcher when it sees a
              <code className="num"> DECISION:</code> marker in the session output.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }
  if (isLoading || !data) {
    return (
      <div className="space-y-4">
        <SmartBack fallback={goBack} />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  const { decision: d, session: s } = data;
  return (
    <div className="space-y-6">
      <SmartBack fallback={goBack} />

      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <MessageCircleQuestion className="h-4 w-4 text-chart-5" />
          <Badge variant="outline" className="text-[10px] uppercase tracking-wider">
            HITL decision
          </Badge>
          <Badge
            className="text-[10px]"
            variant={d.status === 'pending' ? 'default' : 'secondary'}
          >
            {d.status}
          </Badge>
        </div>
        <h1 className="text-xl font-semibold tracking-tight">Decision #{d.id}</h1>
        <p className="num text-xs text-muted-foreground">
          opened {formatRelativeTime(d.created_at)}
        </p>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-sm">
            <MessageCircleQuestion className="h-3.5 w-3.5 text-chart-5" />
            Prompt
          </CardTitle>
          <CardDescription className="text-xs">
            What the agent is waiting for input on
          </CardDescription>
        </CardHeader>
        <CardContent>
          <pre className="num m-0 max-h-[40vh] overflow-auto whitespace-pre-wrap rounded-md border bg-muted/15 p-4 text-sm leading-relaxed">
            {d.prompt}
          </pre>
        </CardContent>
      </Card>

      {s ? (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <StatBox kicker="Project" value={s.project ?? '—'} sub={s.cwd ? shortCwd(s.cwd) : undefined} />
            <StatBox kicker="Model" value={s.model ? s.model.replace('claude-', '') : '—'} sub="active model" />
            <StatBox kicker="Tokens" value={formatTokens(s.total_tokens)} sub={formatCost(s.cost_usd)} tone="primary" />
            <StatBox
              kicker="Tool calls"
              value={formatCount(s.tool_count)}
              sub={s.error_count > 0 ? `${s.error_count} errors` : 'no errors'}
              tone={s.error_count > 0 ? 'destructive' : 'default'}
            />
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              data-anchor-id="decision-open-session"
              onClick={() => drillNav(`/session/${s.session_id}`, `Session · ${s.session_id.slice(0, 6)}`)}
            >
              Open originating session
              <ArrowUpRight className="ml-1.5 h-3 w-3" />
            </Button>
            <Button
              variant="outline"
              size="sm"
              data-anchor-id="decision-watch-replay"
              onClick={() => drillNav(`/replay/${s.session_id}`, `Replay · ${s.session_id.slice(0, 6)}`)}
            >
              Watch replay
              <ArrowUpRight className="ml-1.5 h-3 w-3" />
            </Button>
          </div>
        </>
      ) : (
        <Card>
          <CardContent className="py-6 text-xs text-muted-foreground">
            <span className="num">{d.session_id}</span> — session metadata not yet synced.
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Clock className="h-3.5 w-3.5 text-muted-foreground" />
            Respond
          </CardTitle>
          <CardDescription className="text-xs">
            Decision responses are sent through the dispatcher. The harness writes the answer
            back as a message into the session — paste your reply via the live message endpoint
            on the originating session, or open the session above and use the inline composer.
          </CardDescription>
        </CardHeader>
      </Card>
    </div>
  );
}


