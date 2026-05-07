import { useState } from 'react';
import {
  Quote, Sparkles, Lightbulb, Target, AlertTriangle, ArrowRight, Compass,
  CheckCircle2, ChevronDown, GitBranch, Hash, BookOpenText, FlaskConical,
  Eye, Rocket,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type { RichReport, IdeaMaturity } from './preview-data';

/**
 * RichReportView — magazine-style rendering of the rich 360° schema.
 *
 * Eleven visual paradigms in vertical scroll. Each section deliberately
 * looks unlike the others so the page reads as a layout, not a dashboard:
 *
 *   1. Cover panel        — oversized typography over gradient
 *   2. Editor's letter    — italic narrow column, drop cap, like a magazine front
 *   3. Chapters           — body + pull-quote sidebar layout per chapter
 *   4. Idea atlas         — cards grouped by maturity tier
 *   5. Connections        — paired session cards with linker between
 *   6. Strengths/Gaps     — paired columns, different tones
 *   7. Innovation seeds   — deck of cards with first-step CTAs
 *   8. Future agenda      — numbered hand-written-style list
 *   9. Pull quotes        — scrolling quote carousel
 *  10. Closing            — italic centered sign-off
 *  11. Footer meta        — tiny line with archive path
 */

const MATURITY_TONE: Record<IdeaMaturity, { label: string; tone: string; bg: string; border: string }> = {
  spark:    { label: 'spark',    tone: 'text-chart-5',           bg: 'bg-chart-5/[0.08]',           border: 'border-chart-5/40' },
  sketch:   { label: 'sketch',   tone: 'text-chart-1',           bg: 'bg-chart-1/[0.08]',           border: 'border-chart-1/40' },
  building: { label: 'building', tone: 'text-chart-2',           bg: 'bg-chart-2/[0.08]',           border: 'border-chart-2/40' },
  shipped:  { label: 'shipped',  tone: 'text-amber-500',         bg: 'bg-amber-500/[0.08]',         border: 'border-amber-500/40' },
};

export function RichReportView({ report, periodLabel, periodStart, periodEnd }: {
  report: RichReport;
  periodLabel: string;
  periodStart: string;
  periodEnd: string;
}) {
  return (
    <article className="mx-auto max-w-4xl space-y-12 pb-16">
      <Cover title={report.title} subtitle={report.subtitle} periodLabel={periodLabel} periodStart={periodStart} periodEnd={periodEnd} />
      <EditorsLetter text={report.editors_letter} />
      <Chapters chapters={report.chapters} />
      <IdeaAtlas ideas={report.idea_atlas} />
      <Connections connections={report.connections} />
      <StrengthsAndGaps strengths={report.strengths} gaps={report.gaps} />
      {/* Hidden signals — patterns the engineer expresses without naming.
          Sits between gaps and seeds in the scroll, mirroring DiaryView's
          page order. Render-only-when-populated; missing on legacy reports. */}
      {report.hidden_signals && report.hidden_signals.length > 0 ? (
        <HiddenSignals signals={report.hidden_signals} />
      ) : null}
      <InnovationSeeds seeds={report.innovation_seeds} />
      {/* Startup ideas — ventures distinct from innovation_seeds. Optional. */}
      {report.startup_ideas && report.startup_ideas.length > 0 ? (
        <StartupIdeas ideas={report.startup_ideas} />
      ) : null}
      <FutureAgenda agenda={report.future_agenda} />
      <PullQuotes quotes={report.pull_quotes} />
      <Closing text={report.closing} />
      <ArchiveFooter periodStart={periodStart} periodEnd={periodEnd} />
    </article>
  );
}

// ─── 1 · Cover ─────────────────────────────────────────────────────────────

function Cover({ title, subtitle, periodLabel, periodStart, periodEnd }: {
  title: string;
  subtitle: string;
  periodLabel: string;
  periodStart: string;
  periodEnd: string;
}) {
  return (
    <header className="relative overflow-hidden rounded-3xl border bg-gradient-to-br from-chart-1/[0.12] via-chart-2/[0.06] to-transparent px-8 py-16 md:px-16 md:py-24">
      <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-chart-1/40 to-transparent" aria-hidden />
      <div className="relative">
        <div className="mb-3 flex items-center gap-2 text-[10px] uppercase tracking-[0.3em] text-muted-foreground">
          <Compass className="h-3 w-3 text-chart-1" />
          360° Memory · {periodLabel}
        </div>
        <h1 className="text-4xl font-semibold leading-tight tracking-tight text-foreground md:text-6xl">
          {title}
        </h1>
        <p className="mt-5 max-w-3xl text-base text-muted-foreground md:text-lg md:leading-relaxed">
          {subtitle}
        </p>
        <div className="num mt-10 flex items-center gap-3 text-[11px] text-muted-foreground">
          <span>{periodStart.slice(0, 10)}</span>
          <span className="h-px w-12 bg-muted-foreground/30" />
          <span>{periodEnd.slice(0, 10)}</span>
        </div>
      </div>
    </header>
  );
}

// ─── 2 · Editor's Letter ───────────────────────────────────────────────────

function EditorsLetter({ text }: { text: string }) {
  return (
    <section>
      <div className="mb-4 flex items-center gap-2 text-[10px] uppercase tracking-[0.3em] text-muted-foreground">
        <BookOpenText className="h-3 w-3 text-chart-2" />
        the letter
      </div>
      <p className="text-xl italic leading-relaxed text-foreground first-letter:float-left first-letter:mr-3 first-letter:mt-1 first-letter:text-[56px] first-letter:font-semibold first-letter:not-italic first-letter:leading-[0.85] first-letter:text-chart-1">
        {text}
      </p>
    </section>
  );
}

// ─── 3 · Chapters ──────────────────────────────────────────────────────────

function Chapters({ chapters }: { chapters: RichReport['chapters'] }) {
  return (
    <section className="space-y-12">
      <SectionHeader kicker="chapters" title="The arc, told slowly" />
      {chapters.map((c, i) => <ChapterBlock key={i} chapter={c} />)}
    </section>
  );
}

function ChapterBlock({ chapter }: { chapter: RichReport['chapters'][number] }) {
  return (
    <article className="grid grid-cols-1 gap-6 rounded-2xl border bg-card p-6 md:grid-cols-[3fr,2fr] md:p-8">
      <div className="space-y-3">
        <div className="text-[11px] font-semibold uppercase tracking-[0.25em] text-chart-1">{chapter.kicker}</div>
        <h3 className="text-2xl font-semibold leading-tight text-foreground md:text-3xl">{chapter.title}</h3>
        <p className="text-[14px] leading-relaxed text-foreground/90">{chapter.body}</p>
        <EvidenceDisclosure evidence={chapter.evidence} />
      </div>
      <aside className="flex items-center justify-center rounded-xl bg-muted/30 p-6">
        <blockquote className="text-2xl italic leading-tight text-foreground/80 md:text-3xl">
          <Quote className="mb-2 h-5 w-5 text-chart-1" aria-hidden />
          {chapter.pull_quote}
        </blockquote>
      </aside>
    </article>
  );
}

function EvidenceDisclosure({ evidence }: { evidence: RichReport['chapters'][number]['evidence'] }) {
  const [open, setOpen] = useState(false);
  if (!evidence?.length) return null;
  return (
    <div className="pt-2">
      <button
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground transition hover:text-foreground"
      >
        <ChevronDown className={cn('h-3 w-3 transition', open && 'rotate-180')} />
        {evidence.length} verbatim quote{evidence.length === 1 ? '' : 's'}
      </button>
      {open && (
        <div className="mt-3 flex flex-col gap-2">
          {evidence.map((e, i) => (
            <div key={i} className="rounded-md border bg-muted/30 p-3">
              <div className="num flex items-baseline justify-between text-[10px] text-muted-foreground">
                <span>session {e.session_id.slice(0, 8)}</span>
                <span>turn {e.turn_idx}</span>
              </div>
              <blockquote className="mt-1 border-l-2 border-chart-1/40 pl-2.5 text-[12.5px] italic leading-snug text-foreground">
                "{e.quote}"
              </blockquote>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── 4 · Idea Atlas ────────────────────────────────────────────────────────

function IdeaAtlas({ ideas }: { ideas: RichReport['idea_atlas'] }) {
  // Group ideas by maturity tier so the visual hierarchy = the maturity ladder
  const tiers: IdeaMaturity[] = ['spark', 'sketch', 'building', 'shipped'];
  const grouped = tiers
    .map((t) => ({ tier: t, items: ideas.filter((i) => i.maturity === t) }))
    .filter((g) => g.items.length > 0);

  return (
    <section>
      <SectionHeader kicker="idea atlas" title="What you were thinking — across sessions" />
      <div className="space-y-5">
        {grouped.map(({ tier, items }) => {
          const tone = MATURITY_TONE[tier];
          return (
            <div key={tier}>
              <div className="mb-3 flex items-center gap-2">
                <span className={cn('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider', tone.tone, tone.border, tone.bg)}>
                  <Lightbulb className="h-3 w-3" />
                  {tone.label}
                </span>
                <span className="num text-[10px] text-muted-foreground">
                  {items.length} idea{items.length === 1 ? '' : 's'}
                </span>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {items.map((idea) => <IdeaCard key={idea.id} idea={idea} />)}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function IdeaCard({ idea }: { idea: RichReport['idea_atlas'][number] }) {
  const tone = MATURITY_TONE[idea.maturity];
  const [open, setOpen] = useState(false);
  return (
    <div className={cn('flex flex-col gap-3 rounded-xl border-l-[3px] bg-card p-4 transition hover:bg-muted/20', tone.border)}>
      <h4 className="text-[15px] font-semibold leading-snug text-foreground">{idea.label}</h4>
      <p className="text-[12px] leading-relaxed text-muted-foreground">{idea.note}</p>
      <div className="rounded-md bg-muted/30 p-2.5">
        <div className="num flex items-baseline justify-between text-[10px] text-muted-foreground">
          <span>first appeared · session {idea.first_appeared.session_id.slice(0, 8)}</span>
          <span>turn {idea.first_appeared.turn_idx}</span>
        </div>
        <blockquote className="mt-1 text-[11.5px] italic leading-snug text-foreground/80">
          "{idea.first_appeared.quote}"
        </blockquote>
      </div>
      <button
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1 text-[10px] text-muted-foreground transition hover:text-foreground"
      >
        <ChevronDown className={cn('h-3 w-3 transition', open && 'rotate-180')} />
        echoed in {idea.echoed_in.length} other session{idea.echoed_in.length === 1 ? '' : 's'}
      </button>
      {open && (
        <div className="flex flex-col gap-1.5">
          {idea.echoed_in.map((e, i) => (
            <div key={i} className="rounded-md bg-muted/30 p-2.5">
              <div className="num flex items-baseline justify-between text-[10px] text-muted-foreground">
                <span>session {e.session_id.slice(0, 8)}</span>
                <span>turn {e.turn_idx}</span>
              </div>
              <blockquote className="mt-1 text-[11.5px] italic leading-snug text-foreground/80">
                "{e.quote}"
              </blockquote>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── 5 · Connections ───────────────────────────────────────────────────────

function Connections({ connections }: { connections: RichReport['connections'] }) {
  return (
    <section>
      <SectionHeader kicker="cross-pollination" title="Through-lines you didn't draw" />
      <div className="flex flex-col gap-5">
        {connections.map((c, i) => <ConnectionBlock key={i} connection={c} />)}
      </div>
    </section>
  );
}

function ConnectionBlock({ connection }: { connection: RichReport['connections'][number] }) {
  return (
    <div className="rounded-xl border bg-card p-5">
      <div className="mb-4 flex items-center gap-2">
        <GitBranch className="h-4 w-4 text-chart-2" />
        <h4 className="text-[14px] font-semibold leading-snug">{connection.title}</h4>
      </div>
      <div className="grid grid-cols-1 items-stretch gap-3 md:grid-cols-[1fr,auto,1fr]">
        <SessionCard ref_={connection.session_a} side="a" />
        <div className="hidden items-center justify-center md:flex">
          <ArrowRight className="h-5 w-5 text-muted-foreground" />
        </div>
        <SessionCard ref_={connection.session_b} side="b" />
      </div>
      <p className="mt-4 text-[12.5px] italic leading-relaxed text-muted-foreground">{connection.note}</p>
    </div>
  );
}

function SessionCard({ ref_, side }: { ref_: { session_id: string; project: string; quote: string }; side: 'a' | 'b' }) {
  return (
    <div className="flex flex-col gap-1.5 rounded-md border bg-muted/30 p-3">
      <div className="num flex items-baseline justify-between text-[10px] text-muted-foreground">
        <span>{ref_.project}</span>
        <span>{side === 'a' ? 'first' : 'then'} · {ref_.session_id.slice(0, 8)}</span>
      </div>
      <blockquote className="border-l-2 border-chart-1/40 pl-2.5 text-[12px] italic leading-snug text-foreground/80">
        "{ref_.quote}"
      </blockquote>
    </div>
  );
}

// ─── 6 · Strengths / Gaps ──────────────────────────────────────────────────

function StrengthsAndGaps({
  strengths, gaps,
}: {
  strengths: RichReport['strengths'];
  gaps: RichReport['gaps'];
}) {
  return (
    <section>
      <SectionHeader kicker="self-portrait" title="Where you led, where you slipped" />
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.2em] text-chart-2">
            <CheckCircle2 className="h-3.5 w-3.5" />
            strengths
          </div>
          {strengths.map((s, i) => (
            <div key={i} className="rounded-xl border-l-[3px] border-chart-2/60 bg-chart-2/[0.04] p-4">
              <h4 className="text-[14px] font-semibold leading-snug text-foreground">{s.name}</h4>
              <blockquote className="mt-2 border-l-2 border-chart-2/40 pl-2.5 text-[12px] italic leading-snug text-muted-foreground">
                "{s.evidence_quote}"
              </blockquote>
              <p className="mt-2 text-[12px] leading-relaxed text-foreground/85">{s.note}</p>
            </div>
          ))}
        </div>
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.2em] text-chart-1">
            <AlertTriangle className="h-3.5 w-3.5" />
            gaps
          </div>
          {gaps.map((g, i) => (
            <div key={i} className="rounded-xl border-l-[3px] border-chart-1/60 bg-chart-1/[0.04] p-4">
              <h4 className="text-[14px] font-semibold leading-snug text-foreground">{g.name}</h4>
              <blockquote className="mt-2 border-l-2 border-chart-1/40 pl-2.5 text-[12px] italic leading-snug text-muted-foreground">
                "{g.evidence_quote}"
              </blockquote>
              <div className="mt-3 rounded-md border border-chart-1/30 bg-chart-1/[0.06] p-2.5">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-chart-1">remedy</div>
                <p className="mt-0.5 text-[12px] leading-snug text-foreground">{g.remedy}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

// ─── 6.5 · Hidden signals — patterns named without being named ─────────────

function HiddenSignals({ signals }: { signals: NonNullable<RichReport['hidden_signals']> }) {
  return (
    <section>
      <SectionHeader kicker="hidden signals" title="Patterns you express without naming" />
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
        {signals.map((sig, i) => (
          <div key={i} className="rounded-xl border border-purple-500/40 bg-purple-500/[0.04] p-5">
            <div className="flex items-center gap-2">
              <Eye className="h-4 w-4 text-purple-500" />
              <h4 className="text-[15px] font-semibold leading-snug">{sig.name}</h4>
            </div>
            <p className="mt-2 text-[12.5px] leading-relaxed text-muted-foreground">
              {sig.interpretation}
            </p>
            {sig.evidence.length > 0 ? (
              <div className="mt-3 space-y-1.5 border-l-2 border-purple-500/30 pl-3">
                {sig.evidence.map((e, j) => (
                  <blockquote key={j} className="text-[11.5px] italic leading-snug text-foreground/80">
                    "{e.quote}"
                    <div className="num mt-0.5 text-[9.5px] not-italic text-muted-foreground">
                      session {e.session_id.slice(0, 8)} · turn {e.turn_idx}
                    </div>
                  </blockquote>
                ))}
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </section>
  );
}

// ─── 7 · Innovation Seeds ──────────────────────────────────────────────────

function InnovationSeeds({ seeds }: { seeds: RichReport['innovation_seeds'] }) {
  return (
    <section>
      <SectionHeader kicker="seeds" title="Innovations following from what you wrote" />
      <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
        {seeds.map((s, i) => <SeedCard key={i} seed={s} index={i + 1} />)}
      </div>
    </section>
  );
}

function SeedCard({ seed, index }: { seed: RichReport['innovation_seeds'][number]; index: number }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-3 rounded-xl border bg-card p-5">
      <div className="flex items-center gap-2">
        <span className="num inline-flex h-6 w-6 items-center justify-center rounded-full bg-chart-5/[0.15] text-[11px] font-semibold text-chart-5">
          {index}
        </span>
        <FlaskConical className="h-4 w-4 text-chart-5" />
      </div>
      <h4 className="text-[15px] font-semibold leading-snug">{seed.title}</h4>
      <p className="text-[12.5px] leading-relaxed text-muted-foreground">{seed.rationale}</p>
      <div className="mt-auto rounded-md border border-chart-5/40 bg-chart-5/[0.07] p-3">
        <div className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-chart-5">
          <Sparkles className="h-3 w-3" />
          first step
        </div>
        <p className="mt-1 text-[12px] leading-snug text-foreground">{seed.first_step}</p>
      </div>
      {seed.evidence?.length > 0 && (
        <>
          <button
            onClick={() => setOpen((o) => !o)}
            className="inline-flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground"
          >
            <ChevronDown className={cn('h-3 w-3 transition', open && 'rotate-180')} />
            evidence
          </button>
          {open && (
            <div className="flex flex-col gap-1.5">
              {seed.evidence.map((e, i) => (
                <blockquote key={i} className="rounded-md bg-muted/30 p-2 text-[11px] italic leading-snug text-foreground/80">
                  "{e.quote}"
                  <div className="num mt-1 text-[9px] not-italic text-muted-foreground">
                    session {e.session_id.slice(0, 8)} · turn {e.turn_idx}
                  </div>
                </blockquote>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ─── 7.5 · Startup ideas — ventures distinct from innovation_seeds ────────

function StartupIdeas({ ideas }: { ideas: NonNullable<RichReport['startup_ideas']> }) {
  return (
    <section>
      <SectionHeader kicker="startup ideas" title="Ventures you could build" />
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
        {ideas.map((idea, i) => (
          <div key={i} className="flex flex-col gap-3 rounded-xl border border-rose-500/40 bg-rose-500/[0.04] p-5">
            <div className="flex items-center gap-2">
              <span className="num inline-flex h-6 w-6 items-center justify-center rounded-full bg-rose-500/20 text-[11px] font-semibold text-rose-500">
                {i + 1}
              </span>
              <Rocket className="h-4 w-4 text-rose-500" />
            </div>
            <h4 className="text-[15px] font-semibold leading-snug">{idea.title}</h4>
            <p className="text-[12.5px] italic leading-relaxed text-muted-foreground">{idea.pitch}</p>
            <dl className="grid grid-cols-1 gap-2 text-[11.5px] leading-snug">
              <div>
                <dt className="font-semibold uppercase tracking-wider text-rose-600 dark:text-rose-400">pain</dt>
                <dd className="mt-0.5 text-foreground/85">{idea.pain}</dd>
              </div>
              <div>
                <dt className="font-semibold uppercase tracking-wider text-rose-600 dark:text-rose-400">wedge</dt>
                <dd className="mt-0.5 text-foreground/85">{idea.wedge}</dd>
              </div>
              <div>
                <dt className="font-semibold uppercase tracking-wider text-rose-600 dark:text-rose-400">first users</dt>
                <dd className="mt-0.5 text-foreground/85">{idea.first_users}</dd>
              </div>
            </dl>
          </div>
        ))}
      </div>
    </section>
  );
}

// ─── 8 · Future Agenda ─────────────────────────────────────────────────────

function FutureAgenda({ agenda }: { agenda: RichReport['future_agenda'] }) {
  return (
    <section>
      <SectionHeader kicker="next month" title="Three moves, in order" />
      <ol className="space-y-4">
        {agenda.map((a, i) => (
          <li key={i} className="flex gap-5 rounded-xl border bg-card p-5">
            <div className="shrink-0">
              <span className="num flex h-12 w-12 items-center justify-center rounded-full bg-gradient-to-br from-chart-1 to-chart-2 text-2xl font-semibold text-background">
                {i + 1}
              </span>
            </div>
            <div className="flex-1 space-y-2">
              <h4 className="text-[16px] font-semibold leading-snug">{a.title}</h4>
              <p className="text-[12.5px] italic leading-relaxed text-muted-foreground">{a.why_now}</p>
              <div className="rounded-md border border-dashed border-foreground/30 bg-muted/30 p-3 font-mono text-[12px] leading-snug text-foreground">
                <div className="mb-1 flex items-center gap-1 font-sans text-[10px] not-italic uppercase tracking-wider text-muted-foreground">
                  <Target className="h-3 w-3 text-chart-1" />
                  first action
                </div>
                {a.first_action}
              </div>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

// ─── 9 · Pull Quotes ───────────────────────────────────────────────────────

function PullQuotes({ quotes }: { quotes: RichReport['pull_quotes'] }) {
  return (
    <section>
      <SectionHeader kicker="quoted" title="Lines that defined the period" />
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
        {quotes.map((q, i) => (
          <div key={i} className="flex flex-col items-start gap-2 rounded-xl border bg-card p-5">
            <Quote className="h-5 w-5 text-chart-1" />
            <blockquote className="text-lg italic leading-tight text-foreground">
              "{q.quote}"
            </blockquote>
            <div className="num mt-auto text-[10px] text-muted-foreground">
              — session {q.session_id.slice(0, 8)}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

// ─── 10 · Closing ──────────────────────────────────────────────────────────

function Closing({ text }: { text: string }) {
  return (
    <section className="rounded-2xl border bg-gradient-to-br from-chart-2/[0.06] to-transparent p-8 text-center md:p-12">
      <Hash className="mx-auto h-4 w-4 text-chart-2" />
      <p className="mt-4 text-lg italic leading-relaxed text-foreground md:text-xl">
        {text}
      </p>
    </section>
  );
}

// ─── 11 · Footer ───────────────────────────────────────────────────────────

function ArchiveFooter({ periodStart, periodEnd }: { periodStart: string; periodEnd: string }) {
  return (
    <footer className="text-center text-[10.5px] text-muted-foreground">
      <span className="font-mono">
        archived → ~/dna/360-history/{periodStart.slice(0, 10)}_to_{periodEnd.slice(0, 10)}.md
      </span>
    </footer>
  );
}

// ─── Section header (reusable) ─────────────────────────────────────────────

function SectionHeader({ kicker, title }: { kicker: string; title: string }) {
  return (
    <div className="mb-6 border-b pb-2">
      <div className="text-[10px] font-semibold uppercase tracking-[0.3em] text-chart-1">{kicker}</div>
      <h2 className="mt-1 text-2xl font-semibold tracking-tight md:text-3xl">{title}</h2>
    </div>
  );
}
