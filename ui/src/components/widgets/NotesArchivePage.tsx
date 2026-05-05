import { useMemo, useState } from 'react';
import { FileText, Search } from 'lucide-react';
import { SmartBack } from '@/components/shell/SmartBack';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useDrillNav } from '@/lib/use-drill-nav';
import { useLibraryNotes } from '@/hooks/useApi';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { formatCount, formatRelativeTime } from '@/lib/format';

export function NotesArchivePage() {
  const navigate = useNavigate();
  const router = useRouter();
  const drillNav = useDrillNav();
  const { data, isLoading } = useLibraryNotes();
  const [query, setQuery] = useState('');

  const goBack = () => {
    if (window.history.length > 1) router.history.back();
    else navigate({ to: '/library', search: { tab: 'notes' } as never });
  };

  const filtered = useMemo(() => {
    const items = data?.items ?? [];
    if (!query.trim()) return items;
    const q = query.toLowerCase();
    return items.filter(
      (n) => n.title.toLowerCase().includes(q)
        || n.body_md.toLowerCase().includes(q)
        || n.tags.some((t) => t.toLowerCase().includes(q)),
    );
  }, [data, query]);

  return (
    <div className="space-y-6">
      <SmartBack fallback={goBack} />

      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <FileText className="h-4 w-4 text-chart-2" />
          <Badge variant="outline" className="text-[10px] uppercase tracking-wider">
            Archive
          </Badge>
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">Notes archive</h1>
        <p className="text-xs text-muted-foreground">
          Every field note ever published · {formatCount(data?.count ?? 0)} total
        </p>
      </div>

      <div className="relative">
        <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          placeholder="Search title, body, tags…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="pl-9"
        />
      </div>

      {isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : filtered.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">
            {query ? 'No notes match your search.' : 'No notes yet.'}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {filtered.map((n) => {
            const preview = n.body_md.replace(/\*\*/g, '').replace(/`/g, '').slice(0, 240);
            return (
              <button
                key={n.id}
                type="button"
                data-anchor-id={`note-${n.id}`}
                onClick={() => drillNav(`/notes/${n.id}`, `Note · ${n.title}`)}
                className="block w-full rounded-md border bg-card/40 p-4 text-left transition-colors hover:border-foreground/30 hover:bg-accent/20"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium">{n.title}</span>
                      {n.tags.map((t) => (
                        <Badge key={t} variant="secondary" className="text-[10px]">{t}</Badge>
                      ))}
                    </div>
                    <p className="text-xs text-muted-foreground line-clamp-2">{preview}…</p>
                    <p className="num text-[10px] text-muted-foreground/70">
                      {n.published_at ? formatRelativeTime(n.published_at) : '—'} · anchored to {n.anchor_tool} · {formatCount(n.anchor_calls)} calls
                    </p>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}


