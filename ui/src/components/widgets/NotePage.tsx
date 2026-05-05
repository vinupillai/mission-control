import { ArrowUpRight, FileText, Wrench } from 'lucide-react';
import { SmartBack } from '@/components/shell/SmartBack';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useDrillNav } from '@/lib/use-drill-nav';
import { useLibraryNotes } from '@/hooks/useApi';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { formatCount, formatRelativeTime } from '@/lib/format';

export function NotePage({ noteId }: { noteId: string }) {
  const navigate = useNavigate();
  const router = useRouter();
  const drillNav = useDrillNav();
  const { data, isLoading } = useLibraryNotes();

  const goBack = () => {
    if (window.history.length > 1) router.history.back();
    else navigate({ to: '/library', search: { tab: 'notes' } as never });
  };

  const note = data?.items.find((n) => n.id === noteId);

  if (isLoading) {
    return (
      <div className="space-y-4">
        <SmartBack fallback={goBack} />
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-72 w-full" />
      </div>
    );
  }
  if (!note) {
    return (
      <div className="space-y-4">
        <SmartBack fallback={goBack} />
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Note not found</CardTitle>
            <CardDescription>
              No note with id <code className="num">{noteId}</code>.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <SmartBack fallback={goBack} />

      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <FileText className="h-4 w-4 text-chart-2" />
          <Badge variant="outline" className="text-[10px] uppercase tracking-wider">
            Field note
          </Badge>
          {note.tags.map((t) => (
            <Badge key={t} variant="secondary" className="text-[10px]">{t}</Badge>
          ))}
        </div>
        <h1 className="text-xl font-semibold tracking-tight">{note.title}</h1>
        <p className="num text-xs text-muted-foreground">
          published {note.published_at ? formatRelativeTime(note.published_at) : '—'}
          {note.edited_at && note.edited_at !== note.published_at && (
            <> · edited {formatRelativeTime(note.edited_at)}</>
          )}
          {' · '}anchored to {note.anchor_tool}
          {' · '}{formatCount(note.anchor_calls)} calls observed
        </p>
      </div>

      <Card>
        <CardContent className="prose prose-invert prose-sm max-w-none pt-6">
          <NoteBody body={note.body_md} />
        </CardContent>
      </Card>

      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          data-anchor-id="note-open-tool"
          onClick={() => drillNav(`/tool-detail/${encodeURIComponent(note.anchor_tool)}`, `Tool · ${note.anchor_tool}`)}
        >
          <Wrench className="mr-1.5 h-3 w-3" />
          Open {note.anchor_tool} detail
          <ArrowUpRight className="ml-1.5 h-3 w-3" />
        </Button>
        {note.related_session_id && (
          <Button
            variant="outline"
            size="sm"
            data-anchor-id="note-open-session"
            onClick={() => drillNav(`/session/${note.related_session_id}`, `Session · ${note.related_session_id!.slice(0, 6)}`)}
          >
            Open recent session
            <ArrowUpRight className="ml-1.5 h-3 w-3" />
          </Button>
        )}
      </div>
    </div>
  );
}

type NoteSection = {
  /** Heading lifted from the leading `**Label**` of the first line. */
  label?: string;
  /** Body paragraphs. Lists become a single string block we render inline. */
  paragraphs: string[];
  /** Optional bullet list following the paragraphs, rendered after them. */
  bullets?: string[];
};

/** Lightweight markdown renderer for field notes.
 *
 *  Notes are author-curated and use a stable shape:
 *    `**Felt** — Every time I asked …`
 *    `**Why this happens** — The MCP search tool …`
 *    `**Fix applied** — \`tool-result-cap@0.3.1\`: …`
 *
 *  We treat the leading `**Label** — ` of each opener line as a section
 *  heading (rendered as a small uppercase kicker) and lay sections out
 *  with proper vertical rhythm. Continuation paragraphs without an
 *  opener are appended to the active section. Bulleted lists nest cleanly
 *  inside their section. */
function NoteBody({ body }: { body: string }) {
  const sections: NoteSection[] = [];
  const lines = body.split('\n');

  const startSection = (label: string | undefined, firstParagraph: string) => {
    sections.push({ label, paragraphs: firstParagraph ? [firstParagraph] : [] });
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const ln = raw.trimEnd();
    if (ln.trim() === '') continue;

    // Section opener: `**Label** — body`
    const opener = ln.match(/^\*\*([^*]+)\*\*\s*[—–-]\s*(.*)$/);
    if (opener) {
      startSection(opener[1].trim(), opener[2]);
      continue;
    }

    // Bullet list — collect contiguous bullets into the active section.
    if (ln.startsWith('- ')) {
      const bullets: string[] = [];
      while (i < lines.length && lines[i].trimEnd().startsWith('- ')) {
        bullets.push(lines[i].trimEnd().slice(2));
        i++;
      }
      i--; // for-loop will increment
      if (sections.length === 0) startSection(undefined, '');
      sections[sections.length - 1].bullets = [
        ...(sections[sections.length - 1].bullets ?? []), ...bullets,
      ];
      continue;
    }

    // Continuation paragraph (no opener, no bullet) — attach to active.
    if (sections.length === 0) startSection(undefined, ln);
    else sections[sections.length - 1].paragraphs.push(ln);
  }

  return (
    <div className="space-y-5">
      {sections.map((s, idx) => (
        <section key={idx} className="space-y-1.5">
          {s.label && (
            <h4 className="text-[10px] font-semibold uppercase tracking-wider text-chart-1">
              {s.label}
            </h4>
          )}
          {s.paragraphs.map((p, j) => (
            <p key={j} className="text-sm leading-relaxed text-foreground/90">
              {renderInline(p)}
            </p>
          ))}
          {s.bullets && (
            <ul className="list-disc space-y-1 pl-5 text-sm text-foreground/90">
              {s.bullets.map((it, j) => (
                <li key={j}>{renderInline(it)}</li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}

function renderInline(s: string): React.ReactNode {
  const parts: React.ReactNode[] = [];
  let i = 0;
  while (i < s.length) {
    if (s.startsWith('**', i)) {
      const end = s.indexOf('**', i + 2);
      if (end > i) {
        parts.push(<strong key={i}>{s.slice(i + 2, end)}</strong>);
        i = end + 2;
        continue;
      }
    }
    if (s[i] === '`') {
      const end = s.indexOf('`', i + 1);
      if (end > i) {
        parts.push(
          <code key={i} className="rounded bg-muted/40 px-1 py-0.5 text-[0.85em]">
            {s.slice(i + 1, end)}
          </code>,
        );
        i = end + 1;
        continue;
      }
    }
    const next = s.indexOf('**', i);
    const nextCode = s.indexOf('`', i);
    const stop = [next, nextCode].filter((n) => n > i);
    const j = stop.length ? Math.min(...stop) : s.length;
    parts.push(s.slice(i, j));
    i = j;
  }
  return parts;
}


