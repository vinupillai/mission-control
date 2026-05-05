import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Clock, Tag } from 'lucide-react';
import { useDrillNav } from '@/lib/use-drill-nav';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Separator } from '@/components/ui/separator';
import { Badge } from '@/components/ui/badge';
import { useLibraryNotes } from '@/hooks/useApi';
import { formatRelativeTime, formatCountUnit } from '@/lib/format';
import type { FieldNote } from '@/lib/api';
import { Takeaway } from '@/components/widgets/charter/Takeaway';
import { cn } from '@/lib/utils';

export function LibraryNotesTab() {
  const { data, isLoading } = useLibraryNotes();
  const items = data?.items ?? [];
  const drillNav = useDrillNav();

  const [activeId, setActiveId] = useState<string | null>(null);
  const refs = useRef<Record<string, HTMLElement | null>>({});

  // IntersectionObserver tracks which dispatch is currently in view so the
  // timeline rail can highlight it. Threshold tuned to feel natural at scroll.
  // First-paint default: pick the topmost element whose top is already in
  // viewport, falling back to items[0]. Without this, the rail dot stays
  // empty until the first scroll event fires.
  useEffect(() => {
    if (items.length === 0) return;
    const obs = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        if (visible[0]) setActiveId((visible[0].target as HTMLElement).dataset.noteId ?? null);
      },
      { rootMargin: '-20% 0px -50% 0px', threshold: [0, 0.25, 0.6, 1] },
    );
    Object.values(refs.current).forEach((el) => { if (el) obs.observe(el); });

    // Seed activeId before the observer has fired — pick the first ref whose
    // top edge is at or above the viewport top (the one the user is reading).
    const entries = Object.entries(refs.current);
    const visibleFirst = entries.find(([, el]) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.top <= window.innerHeight && r.bottom >= 0;
    });
    setActiveId(visibleFirst ? visibleFirst[0] : items[0].id);

    return () => obs.disconnect();
  }, [items]);

  if (isLoading) return <NotesSkeleton />;
  if (items.length === 0) {
    return (
      <Card><CardContent className="py-12 text-center text-sm text-muted-foreground">
        No dispatches yet.
      </CardContent></Card>
    );
  }

  // Most recent dispatch — names a specific note for the Takeaway. The grid
  // already sorts by published_at desc on the server.
  const newest = items[0];

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_220px]">
      <article>
        <header className="mb-8">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <p className="text-xs uppercase tracking-wider text-muted-foreground">
              Field notes · {formatCountUnit(items.length, 'dispatch', 'dispatches')}
            </p>
            <button
              type="button"
              data-anchor-id="notes-open-archive"
              onClick={() => drillNav('/notes-archive', 'Notes archive')}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-foreground transition-colors hover:text-chart-1"
            >
              Open archive
              <ArrowUpRight className="h-3 w-3" />
            </button>
          </div>
          <h2 className="mt-1 text-xl font-semibold tracking-tight">
            Defects you've personally hit and the research that closed them.
          </h2>
        </header>

        <div className="space-y-12">
          {items.map((note, i) => (
            <NoteEntry
              key={note.id}
              note={note}
              ordinal={i + 1}
              showSeparator={i < items.length - 1}
              registerRef={(el) => { refs.current[note.id] = el; }}
            />
          ))}
        </div>

        {newest && (
          <Takeaway>
            Latest dispatch:{' '}
            <button
              type="button"
              data-anchor-id={`notes-latest-${newest.id}`}
              onClick={() => drillNav(`/notes/${newest.id}`, `Note · ${newest.title}`)}
              className="font-semibold not-italic text-foreground underline-offset-2 hover:underline"
            >
              {newest.title}
            </button>{' '}
            · {formatRelativeTime(newest.published_at)}. Click any entry above for the
            permalink, or open the archive for the full reverse-chronological feed.
          </Takeaway>
        )}
      </article>

      <aside className="hidden lg:block">
        <div className="sticky top-6 space-y-3">
          <p className="px-1 text-[10px] uppercase tracking-wider text-muted-foreground">
            Recent dispatches
          </p>
          <TimelineRail items={items} activeId={activeId} />
        </div>
      </aside>
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────

function NoteEntry({
  note, ordinal, showSeparator, registerRef,
}: {
  note: FieldNote;
  ordinal: number;
  showSeparator: boolean;
  registerRef: (el: HTMLElement | null) => void;
}) {
  const drillNav = useDrillNav();
  return (
    <section
      id={`note-${note.id}`}
      data-note-id={note.id}
      ref={registerRef}
      className="scroll-mt-6"
    >
      <div className="mb-3 flex items-baseline gap-3 text-[11px] text-muted-foreground">
        <span className="num font-mono uppercase tracking-wider text-foreground/60">
          {String(ordinal).padStart(2, '0')}
        </span>
        <span className="num inline-flex items-center gap-1">
          <Clock className="h-3 w-3" /> {formatRelativeTime(note.published_at)}
        </span>
        <span className="hidden gap-1 sm:inline-flex">
          <Tag className="h-3 w-3" />
          {note.tags.map((t, i) => (
            <span key={t} className="text-muted-foreground">
              {t}{i < note.tags.length - 1 ? ',' : ''}
            </span>
          ))}
        </span>
      </div>
      <h3 className="mb-4 text-lg font-semibold leading-snug tracking-tight">
        {note.title}
      </h3>
      <ProseBody body={note.body_md} />

      <div className="mt-5 flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
        <Badge variant="outline" className="font-mono text-[10px]">
          anchor: {note.anchor_tool}
        </Badge>
        <span className="num">
          {formatCountUnit(note.anchor_calls, 'call')} on record
        </span>
        {note.related_session_id && (
          <button
            type="button"
            data-anchor-id={`note-session-${note.related_session_id}`}
            onClick={() =>
              drillNav(
                `/session/${note.related_session_id}`,
                `Session · ${note.related_session_id!.slice(0, 6)}`,
              )
            }
            className="ml-auto inline-flex items-center gap-1 font-medium text-foreground hover:text-chart-1"
          >
            open latest session
            <ArrowUpRight className="h-3 w-3" />
          </button>
        )}
        <button
          type="button"
          data-anchor-id={`note-${note.id}`}
          onClick={() => drillNav(`/notes/${note.id}`, `Note · ${note.title}`)}
          className={cn(
            'inline-flex items-center gap-1 font-medium text-foreground hover:text-chart-1',
            note.related_session_id ? '' : 'ml-auto',
          )}
        >
          permalink
          <ArrowUpRight className="h-3 w-3" />
        </button>
      </div>
      {showSeparator && <Separator className="mt-12 opacity-60" />}
    </section>
  );
}

/** Markdown-lite renderer. Body uses **bold** prefixes for section labels;
 *  we promote those to small caps headings and render the rest as paragraphs.
 *  Inline `code` spans stay monospaced. No external markdown lib needed. */
function ProseBody({ body }: { body: string }) {
  const blocks = useMemo(() => parseBody(body), [body]);
  return (
    <div className="space-y-4 text-sm leading-relaxed text-foreground/85">
      {blocks.map((b, i) => (
        <p key={i}>
          {b.label && (
            <span className="mr-2 inline-block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              {b.label}
            </span>
          )}
          <RenderInline text={b.body} />
        </p>
      ))}
    </div>
  );
}

function parseBody(body: string): { label: string | null; body: string }[] {
  return body.split('\n\n').map((para) => {
    const m = para.match(/^\*\*([^*]+)\*\*\s*[—-]\s*([\s\S]*)$/);
    if (m) return { label: m[1].trim(), body: m[2].trim() };
    return { label: null, body: para.trim() };
  });
}

function RenderInline({ text }: { text: string }) {
  // Split on backticks; alternating segments are code.
  const parts = text.split('`');
  return (
    <>
      {parts.map((seg, i) =>
        i % 2 === 1
          ? <code key={i} className="rounded bg-muted/50 px-1.5 py-0.5 font-mono text-[12px]">{seg}</code>
          : <span key={i}>{seg}</span>,
      )}
    </>
  );
}

// ─── Timeline rail ──────────────────────────────────────────────────────────

function TimelineRail({
  items, activeId,
}: { items: FieldNote[]; activeId: string | null }) {
  return (
    <ol className="relative space-y-3 border-l border-border pl-4">
      {items.map((n, i) => {
        const isActive = n.id === activeId;
        return (
          <li key={n.id} className="relative">
            <span
              aria-hidden
              className={cn(
                'absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full border-2 transition-colors',
                isActive
                  ? 'border-chart-1 bg-chart-1'
                  : 'border-border bg-background',
              )}
            />
            <a
              href={`#note-${n.id}`}
              onClick={(e) => {
                e.preventDefault();
                document.getElementById(`note-${n.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }}
              className={cn(
                'block text-xs leading-snug transition-colors',
                isActive ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <span className="num font-mono text-[10px] text-muted-foreground/70">
                {String(i + 1).padStart(2, '0')}
              </span>
              <span className="ml-2 line-clamp-2">{n.title}</span>
              <span className="num mt-0.5 block text-[10px] text-muted-foreground">
                {formatRelativeTime(n.published_at)}
              </span>
            </a>
          </li>
        );
      })}
    </ol>
  );
}

// ─── Loading ────────────────────────────────────────────────────────────────

function NotesSkeleton() {
  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_220px]">
      <div className="space-y-12">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="space-y-3">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-6 w-3/4" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-3 w-40" />
          </div>
        ))}
      </div>
      <div className="hidden lg:block">
        <Skeleton className="h-48 w-full" />
      </div>
    </div>
  );
}
