import { ArrowUpRight, Lightbulb, Wrench } from 'lucide-react';
import { SmartBack } from '@/components/shell/SmartBack';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useDrillNav } from '@/lib/use-drill-nav';
import { useLibraryCatalogue, useLibraryLearnings } from '@/hooks/useApi';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { StatBox } from './StatBox';
import { formatCount, formatPercentRaw, formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';

export function TechniqueDetailPage({ slug }: { slug: string }) {
  const navigate = useNavigate();
  const router = useRouter();
  const drillNav = useDrillNav();
  const cat = useLibraryCatalogue();
  const learn = useLibraryLearnings();

  const goBack = () => {
    if (window.history.length > 1) router.history.back();
    else navigate({ to: '/library', search: { tab: 'catalogue' } as never });
  };

  // The slug param can refer to either a catalogue technique (slug) or a
  // learning/proposal (id) — Library's "open" buttons drill to the same URL
  // shape regardless. Probe both lists.
  const technique = cat.data?.items.find((t) => t.slug === slug);
  const learning  = learn.data?.items.find((l) => l.id === slug);

  if (cat.isLoading || learn.isLoading) {
    return (
      <div className="space-y-4">
        <SmartBack fallback={goBack} />
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  if (!technique && !learning) {
    return (
      <div className="space-y-4">
        <SmartBack fallback={goBack} />
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Technique not found</CardTitle>
            <CardDescription>
              No catalogued technique or learning matched <code className="num">{slug}</code>.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  if (technique) return <CataloguedView technique={technique} drillNav={drillNav} onBack={goBack} />;
  return <LearningView learning={learning!} drillNav={drillNav} onBack={goBack} />;
}

type Catalogued = NonNullable<ReturnType<typeof useLibraryCatalogue>['data']>['items'][number];
type Learning   = NonNullable<ReturnType<typeof useLibraryLearnings>['data']>['items'][number];

function CataloguedView({
  technique, drillNav, onBack,
}: {
  technique: Catalogued;
  drillNav: ReturnType<typeof useDrillNav>;
  onBack: () => void;
}) {
  const gateTone = gateColor(technique.gate);
  return (
    <div className="space-y-6">
      <SmartBack fallback={onBack} />

      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <Lightbulb className="h-4 w-4 text-chart-1" />
          <Badge variant="outline" className="text-[10px] uppercase tracking-wider">
            {technique.kind}
          </Badge>
          <Badge className={cn('text-[10px]', gateTone)}>
            {technique.gate}
          </Badge>
          {technique.version && (
            <span className="num text-[10px] text-muted-foreground">v{technique.version}</span>
          )}
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">{technique.name}</h1>
        {technique.description && (
          <p className="max-w-prose text-sm text-muted-foreground">{technique.description}</p>
        )}
        <p className="num text-xs text-muted-foreground">
          first seen {technique.first_seen ? formatRelativeTime(technique.first_seen) : '—'} ·
          last used {technique.last_used ? formatRelativeTime(technique.last_used) : '—'}
          {technique.sealed_at && <> · sealed {formatRelativeTime(technique.sealed_at)}</>}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatBox kicker="Sessions" value={formatCount(technique.evidence_sessions)} sub="evidence so far" tone="primary" />
        <StatBox kicker="Calls" value={formatCount(technique.evidence_calls)} sub="across those sessions" />
        <StatBox
          kicker="Errors"
          value={formatCount(technique.errors)}
          sub={technique.evidence_calls > 0
            ? `${formatPercentRaw((technique.errors / technique.evidence_calls) * 100)} rate`
            : undefined}
          tone={technique.errors > 0 ? 'destructive' : 'default'}
        />
        <StatBox
          kicker="Adoption"
          value={formatPercentRaw(technique.usage_share * 100)}
          sub="share of fleet calls"
          tone="positive"
        />
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">POP gate trajectory</CardTitle>
          <CardDescription className="text-xs">
            POP score {formatPercentRaw(technique.pop * 100)} · gate {technique.gate} · trajectory {technique.trajectory}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <PopBar pop={technique.pop} />
        </CardContent>
      </Card>

      {technique.anchor_tool && (
        <Button
          variant="outline"
          size="sm"
          data-anchor-id="technique-open-anchor-tool"
          onClick={() => drillNav(
            `/tool-detail/${encodeURIComponent(technique.anchor_tool!)}`,
            `Tool · ${technique.anchor_tool}`,
          )}
        >
          <Wrench className="mr-1.5 h-3 w-3" />
          Open anchor tool: {technique.anchor_tool}
          <ArrowUpRight className="ml-1.5 h-3 w-3" />
        </Button>
      )}
    </div>
  );
}

function LearningView({
  learning, drillNav, onBack,
}: {
  learning: Learning;
  drillNav: ReturnType<typeof useDrillNav>;
  onBack: () => void;
}) {
  const ids = learning.related_session_ids ?? [];
  return (
    <div className="space-y-6">
      <SmartBack fallback={onBack} />

      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <Lightbulb className="h-4 w-4 text-chart-5" />
          <Badge variant="outline" className="text-[10px] uppercase tracking-wider">
            {learning.kind}
          </Badge>
          <Badge variant="secondary" className="text-[10px]">{learning.tier}</Badge>
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">{learning.title}</h1>
        <p className="num text-xs text-muted-foreground">
          first seen {learning.first_seen ? formatRelativeTime(learning.first_seen) : '—'} ·
          last seen {learning.last_seen ? formatRelativeTime(learning.last_seen) : '—'} ·
          confidence {formatPercentRaw(learning.confidence * 100)}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <StatBox kicker="Evidence" value={formatCount(learning.evidence_count)} sub="observations" tone="primary" />
        <StatBox kicker="Source" value={learning.source} sub="origin signal" />
        <StatBox
          kicker="Anchor"
          value={learning.anchor_tool ?? '—'}
          sub="tool that triggered this"
        />
      </div>

      {ids.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Sessions where this showed up</CardTitle>
            <CardDescription className="text-xs">
              {formatCount(ids.length)} session{ids.length === 1 ? '' : 's'} · click any to open
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-1.5">
            {ids.map((sid) => (
              <Button
                key={sid}
                variant="outline"
                size="sm"
                className="num h-7 text-[11px]"
                data-anchor-id={`technique-session-${sid}`}
                onClick={() => drillNav(`/session/${sid}`, `Session · ${sid.slice(0, 6)}`)}
              >
                {sid.slice(0, 8)}
              </Button>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function PopBar({ pop }: { pop: number }) {
  const ranges = [
    { label: 'proposed', from: 0,    to: 0.45, tone: 'bg-muted-foreground/40' },
    { label: 'dev',      from: 0.45, to: 0.65, tone: 'bg-chart-5' },
    { label: 'flight',   from: 0.65, to: 0.85, tone: 'bg-chart-1' },
    { label: 'sealed',   from: 0.85, to: 1.0,  tone: 'bg-chart-2' },
  ];
  return (
    <div className="space-y-2">
      <div className="relative flex h-2 overflow-hidden rounded-sm">
        {ranges.map((r) => (
          <div
            key={r.label}
            className={cn('h-full', r.tone)}
            style={{ width: `${(r.to - r.from) * 100}%` }}
          />
        ))}
        <div
          aria-hidden
          className="absolute top-1/2 h-3 w-0.5 -translate-y-1/2 bg-foreground"
          style={{ left: `calc(${pop * 100}% - 1px)` }}
        />
      </div>
      <div className="flex justify-between text-[10px] uppercase tracking-wider text-muted-foreground">
        {ranges.map((r) => <span key={r.label}>{r.label}</span>)}
      </div>
    </div>
  );
}

function gateColor(gate: string): string {
  switch (gate) {
    case 'sealed':   return 'bg-chart-2/15 text-chart-2 border-chart-2/30';
    case 'flight':   return 'bg-chart-1/15 text-chart-1 border-chart-1/30';
    case 'dev':      return 'bg-chart-5/15 text-chart-5 border-chart-5/30';
    case 'proposed': return 'bg-muted/40 text-muted-foreground';
    default:         return 'bg-muted/40 text-muted-foreground';
  }
}


