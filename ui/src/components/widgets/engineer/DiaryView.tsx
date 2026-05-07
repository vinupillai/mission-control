import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, type PanInfo } from 'framer-motion';
import {
  ChevronLeft, ChevronRight, Quote, Lightbulb,
  Compass, GitBranch, CheckCircle2, AlertTriangle, Target, FlaskConical,
  Hash, Eye, Rocket,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type { RichReport, IdeaMaturity } from './preview-data';

/**
 * DiaryView — paged "personal diary / magazine" treatment.
 *
 * Design rules:
 *   * One concept per page (no vertical scroll inside any page)
 *   * Horizontal-only navigation: page-turn between pages
 *   * Swipe + click-edge + keyboard + buttons all turn pages
 *   * Single-page or two-page spread layout
 *   * Cream / parchment background, serif typography, page numbers
 */

export type DiaryLayout = 'single' | 'spread';

// ─── Page builder — each conceptual item gets its own page ────────────────

type HiddenSignals = NonNullable<RichReport['hidden_signals']>;
type StartupIdeas  = NonNullable<RichReport['startup_ideas']>;

type Page =
  | { kind: 'cover'; title: string; subtitle: string }
  | { kind: 'letter'; text: string }
  | { kind: 'chapter'; chapter: RichReport['chapters'][number]; index: number; total: number }
  | { kind: 'atlas'; ideas: RichReport['idea_atlas']; pageNum?: number; pageTotal?: number }
  | { kind: 'connections'; connections: RichReport['connections']; pageNum?: number; pageTotal?: number }
  | { kind: 'strengths'; strengths: RichReport['strengths']; pageNum?: number; pageTotal?: number }
  | { kind: 'gaps'; gaps: RichReport['gaps']; pageNum?: number; pageTotal?: number }
  | { kind: 'hidden_signals'; signals: HiddenSignals; pageNum?: number; pageTotal?: number }
  | { kind: 'seeds'; seeds: RichReport['innovation_seeds']; pageNum?: number; pageTotal?: number }
  | { kind: 'startup_ideas'; ideas: StartupIdeas; pageNum?: number; pageTotal?: number }
  | { kind: 'agenda'; agenda: RichReport['future_agenda'] }
  | { kind: 'quotes'; quotes: RichReport['pull_quotes']; pageNum?: number; pageTotal?: number }
  | { kind: 'closing'; text: string };

// Items-per-page caps. Spread mode pages are ~half-width of single, so
// descriptions wrap to roughly twice as many lines and the cards get
// taller — we chunk smaller in spread to avoid bleeding past the page
// boundary. Tuned against the densest real reports (long descriptions,
// 100+ session counts) so a card never gets clipped at the bottom.
const ITEMS_PER_PAGE = {
  single: {
    atlas:          4,
    connections:    3,
    strengths:      4,
    gaps:           4,
    hidden_signals: 3,  // each has interpretation + 1-4 evidence quotes — taller than gaps
    seeds:          3,
    startup_ideas:  2,  // 5 fields each (pitch / pain / wedge / first_users / evidence) → tallest cards
    quotes:         6,
  },
  spread: {
    atlas:          3,
    connections:    2,
    strengths:      3,
    gaps:           3,
    hidden_signals: 2,
    seeds:          2,
    startup_ideas:  1,
    quotes:         4,
  },
} as const;

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function buildPages(report: RichReport, layout: DiaryLayout): Page[] {
  const caps = layout === 'spread' ? ITEMS_PER_PAGE.spread : ITEMS_PER_PAGE.single;
  const pages: Page[] = [];
  pages.push({ kind: 'cover', title: report.title, subtitle: report.subtitle });
  pages.push({ kind: 'letter', text: report.editors_letter });
  // Chapters: one substantial page each.
  report.chapters.forEach((c, i) =>
    pages.push({ kind: 'chapter', chapter: c, index: i, total: report.chapters.length }),
  );

  // Idea atlas — sort by maturity, paginate.
  const tierOrder: IdeaMaturity[] = ['spark', 'sketch', 'building', 'shipped'];
  const orderedIdeas = [...report.idea_atlas].sort(
    (a, b) => tierOrder.indexOf(a.maturity) - tierOrder.indexOf(b.maturity),
  );
  if (orderedIdeas.length) {
    const groups = chunk(orderedIdeas, caps.atlas);
    groups.forEach((g, i) => pages.push({
      kind: 'atlas', ideas: g, pageNum: i + 1, pageTotal: groups.length,
    }));
  }

  // Connections — paginate when many through-lines surface.
  if (report.connections.length) {
    const groups = chunk(report.connections, caps.connections);
    groups.forEach((g, i) => pages.push({
      kind: 'connections', connections: g, pageNum: i + 1, pageTotal: groups.length,
    }));
  }

  // Strengths / Gaps / Seeds — same pattern.
  if (report.strengths.length) {
    const groups = chunk(report.strengths, caps.strengths);
    groups.forEach((g, i) => pages.push({
      kind: 'strengths', strengths: g, pageNum: i + 1, pageTotal: groups.length,
    }));
  }
  if (report.gaps.length) {
    const groups = chunk(report.gaps, caps.gaps);
    groups.forEach((g, i) => pages.push({
      kind: 'gaps', gaps: g, pageNum: i + 1, pageTotal: groups.length,
    }));
  }
  // Hidden signals — patterns the engineer expresses without naming.
  // Sits between gaps and seeds: gaps = "what's missing", hidden_signals
  // = "what you do without realising", seeds = "what to build next".
  // Optional + may be empty; render only when populated.
  const hiddenSignals = report.hidden_signals ?? [];
  if (hiddenSignals.length) {
    const groups = chunk(hiddenSignals, caps.hidden_signals);
    groups.forEach((g, i) => pages.push({
      kind: 'hidden_signals', signals: g, pageNum: i + 1, pageTotal: groups.length,
    }));
  }
  if (report.innovation_seeds.length) {
    const groups = chunk(report.innovation_seeds, caps.seeds);
    groups.forEach((g, i) => pages.push({
      kind: 'seeds', seeds: g, pageNum: i + 1, pageTotal: groups.length,
    }));
  }
  // Startup ideas — adjacent to innovation_seeds but distinct: ventures
  // the engineer could BUILD, not extensions of current work. Sits
  // after seeds because it's the more ambitious / further-from-current
  // category. Optional + may be empty.
  const startupIdeas = report.startup_ideas ?? [];
  if (startupIdeas.length) {
    const groups = chunk(startupIdeas, caps.startup_ideas);
    groups.forEach((g, i) => pages.push({
      kind: 'startup_ideas', ideas: g, pageNum: i + 1, pageTotal: groups.length,
    }));
  }

  if (report.future_agenda.length) {
    pages.push({ kind: 'agenda', agenda: report.future_agenda });
  }

  // Pull quotes — first page uses the hero+satellites layout, subsequent
  // pages just stack the satellites (no hero).
  if (report.pull_quotes.length) {
    const groups = chunk(report.pull_quotes, caps.quotes);
    groups.forEach((g, i) => pages.push({
      kind: 'quotes', quotes: g, pageNum: i + 1, pageTotal: groups.length,
    }));
  }

  pages.push({ kind: 'closing', text: report.closing });
  return pages;
}

// ─── Top-level component ───────────────────────────────────────────────────

export function DiaryView({
  report, layout,
}: {
  report: RichReport;
  layout: DiaryLayout;
}) {
  const pages = useMemo(() => buildPages(report, layout), [report, layout]);
  const [cursor, setCursor] = useState(0);
  const [direction, setDirection] = useState(1);

  const step = layout === 'spread' ? 2 : 1;
  const total = pages.length;

  const goNext = useCallback(() => {
    setDirection(1);
    setCursor((c) => Math.min(c + step, total - 1));
  }, [step, total]);
  const goPrev = useCallback(() => {
    setDirection(-1);
    setCursor((c) => Math.max(c - step, 0));
  }, [step]);
  const goFirst = useCallback(() => { setDirection(-1); setCursor(0); }, []);
  const goLast = useCallback(() => { setDirection(1); setCursor(total - 1); }, [total]);

  // Keyboard navigation
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'ArrowRight') { e.preventDefault(); goNext(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); goPrev(); }
      else if (e.key === 'Home') { e.preventDefault(); goFirst(); }
      else if (e.key === 'End') { e.preventDefault(); goLast(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goNext, goPrev, goFirst, goLast]);

  // Portal the page index strip into the parent toolbar slot
  // (#diary-nav-slot) so the user has both nav controls in one place at
  // the top, freeing the stage to use the full vertical area below.
  const [navSlot, setNavSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setNavSlot(document.getElementById('diary-nav-slot'));
  }, []);

  // Page geometry comes from the ACTUAL rendered stage width (via
  // ResizeObserver) so we never overflow regardless of sidebar state,
  // browser zoom, or container padding. The page height is clamped to
  // the available viewport.
  const stageRef = useRef<HTMLDivElement>(null);
  const [{ pageWidth, pageHeight }, setDims] = useState({ pageWidth: 540, pageHeight: 600 });
  useEffect(() => {
    const node = stageRef.current;
    if (!node) return;
    const recompute = (stageW: number) => {
      const isSpread = layout === 'spread';
      // Two pages share width in spread mode (small inner gap reserved).
      // Single mode uses the full width up to a generous max.
      const pw = isSpread
        ? Math.max(320, (stageW - 24) / 2)
        : Math.max(420, Math.min(960, stageW - 24));
      // Now that the page strip lives in the parent toolbar (no row
      // below) and the hint text is gone, we reclaim ~80px of vertical
      // space — pages get taller.
      const ph = Math.max(440, Math.min(960, window.innerHeight - 160));
      setDims({ pageWidth: pw, pageHeight: ph });
    };
    const ro = new ResizeObserver(([entry]) => recompute(entry.contentRect.width));
    ro.observe(node);
    recompute(node.getBoundingClientRect().width);
    const onResize = () => recompute(node.getBoundingClientRect().width);
    window.addEventListener('resize', onResize);
    return () => { ro.disconnect(); window.removeEventListener('resize', onResize); };
  }, [layout]);

  const onJump = (idx: number) => {
    setDirection(idx > cursor ? 1 : -1);
    setCursor(idx);
  };

  return (
    <div className="flex flex-col items-center">
      {/* Page index strip — rendered into the parent toolbar slot above
          via a portal so the diary stage can use the full vertical room. */}
      {navSlot && createPortal(
        <PageIndexStrip pages={pages} cursor={cursor} step={step} onJump={onJump} />,
        navSlot,
      )}

      {/* Stage — minimal padding so pages get the full available canvas */}
      <div
        ref={stageRef}
        className={cn(
        'relative w-full overflow-hidden rounded-2xl border bg-gradient-to-b from-amber-50/40 via-amber-50/20 to-stone-100/20 p-3 dark:from-stone-900/30 dark:via-stone-900/15 dark:to-stone-950/30',
        'shadow-inner',
      )}>
        {/* Floating prev/next — circular buttons centered vertically over
            the stage edges. Visible affordance + same hit area as before. */}
        <button
          onClick={goPrev}
          disabled={cursor === 0}
          aria-label="Previous page"
          className={cn(
            'absolute left-3 top-1/2 z-10 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border bg-card/85 text-foreground shadow-md backdrop-blur transition',
            'hover:scale-105 hover:bg-card hover:shadow-lg',
            'disabled:pointer-events-none disabled:opacity-0',
          )}
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
        <button
          onClick={goNext}
          disabled={cursor >= total - 1}
          aria-label="Next page"
          className={cn(
            'absolute right-3 top-1/2 z-10 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border bg-card/85 text-foreground shadow-md backdrop-blur transition',
            'hover:scale-105 hover:bg-card hover:shadow-lg',
            'disabled:pointer-events-none disabled:opacity-0',
          )}
        >
          <ChevronRight className="h-5 w-5" />
        </button>

        <div className="relative mx-auto" style={{ perspective: '2400px' }}>
          {layout === 'single' ? (
            <SinglePageView
              pages={pages}
              cursor={cursor}
              direction={direction}
              onSwipeNext={goNext}
              onSwipePrev={goPrev}
              canNext={cursor < total - 1}
              canPrev={cursor > 0}
              pageWidth={pageWidth}
              pageHeight={pageHeight}
            />
          ) : (
            <SpreadView
              pages={pages}
              cursor={cursor}
              direction={direction}
              onSwipeNext={goNext}
              onSwipePrev={goPrev}
              canNext={cursor < total - 1}
              canPrev={cursor > 0}
              pageWidth={pageWidth}
              pageHeight={pageHeight}
            />
          )}
        </div>
      </div>

    </div>
  );
}

// ─── Page index strip (jump directly) ──────────────────────────────────────

function PageIndexStrip({
  pages, cursor, step, onJump,
}: {
  pages: Page[]; cursor: number; step: number; onJump: (idx: number) => void;
}) {
  // Thin strip — small clickable hit areas with tiny visible ticks so the
  // strip uses minimal vertical space and gives the diary more room.
  return (
    <div className="flex flex-1 items-center justify-center gap-0.5 overflow-x-auto">
      {pages.map((p, i) => {
        const active = step === 2
          ? (i === cursor || i === cursor + 1)
          : i === cursor;
        const label = pageLabel(p, i);
        return (
          <button
            key={i}
            onClick={() => onJump(i)}
            title={`${i + 1}. ${label}`}
            aria-label={`Go to page ${i + 1}: ${label}`}
            className="group relative flex h-4 w-2 shrink-0 items-center justify-center"
          >
            <span className={cn(
              'rounded-sm transition-all',
              active
                ? 'h-2.5 w-1 bg-foreground'
                : 'h-1.5 w-px bg-muted-foreground/40 group-hover:h-2 group-hover:w-0.5 group-hover:bg-muted-foreground/80',
            )} />
            <span className="pointer-events-none absolute bottom-full z-10 mb-1 hidden whitespace-nowrap rounded-md border bg-popover px-2 py-1 text-[10px] text-popover-foreground shadow-md group-hover:block">
              {i + 1}. {label}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function pageLabel(p: Page, idx: number): string {
  switch (p.kind) {
    case 'cover':       return 'Cover';
    case 'letter':      return 'The letter';
    case 'chapter':     return `${p.chapter.kicker} · ${p.chapter.title}`;
    case 'atlas':       return 'Idea atlas';
    case 'connections': return 'Through-lines';
    case 'strengths':   return 'Strengths';
    case 'gaps':        return 'Gaps';
    case 'hidden_signals': return 'Hidden signals';
    case 'seeds':       return 'Innovation seeds';
    case 'startup_ideas':  return 'Startup ideas';
    case 'agenda':      return 'Next month';
    case 'quotes':      return 'Pull quotes';
    case 'closing':     return 'Closing';
    default:            return `Page ${idx + 1}`;
  }
}

// ─── Drag handler (swipe to turn) ──────────────────────────────────────────

const SWIPE_THRESHOLD = 90;

function makeDragEnd(args: { canNext: boolean; canPrev: boolean; onNext: () => void; onPrev: () => void }) {
  return (_: unknown, info: PanInfo) => {
    if (info.offset.x < -SWIPE_THRESHOLD && args.canNext) args.onNext();
    else if (info.offset.x > SWIPE_THRESHOLD && args.canPrev) args.onPrev();
  };
}

// ─── Single-page view ──────────────────────────────────────────────────────

function SinglePageView({
  pages, cursor, direction, onSwipeNext, onSwipePrev, canNext, canPrev, pageWidth, pageHeight,
}: {
  pages: Page[]; cursor: number; direction: number;
  onSwipeNext: () => void; onSwipePrev: () => void;
  canNext: boolean; canPrev: boolean;
  pageWidth: number; pageHeight: number;
}) {
  const page = pages[cursor];
  return (
    <div className="relative mx-auto" style={{ width: pageWidth, height: pageHeight }}>
      <AnimatePresence mode="wait" custom={direction}>
        <motion.div
          key={cursor}
          custom={direction}
          drag="x"
          dragConstraints={{ left: 0, right: 0 }}
          dragElastic={0.18}
          dragMomentum={false}
          onDragEnd={makeDragEnd({ canNext, canPrev, onNext: onSwipeNext, onPrev: onSwipePrev })}
          initial={{ rotateY: direction > 0 ? -85 : 85, opacity: 0 }}
          animate={{ rotateY: 0, opacity: 1, x: 0 }}
          exit={{ rotateY: direction > 0 ? 85 : -85, opacity: 0 }}
          transition={{ duration: 0.45, ease: [0.4, 0.0, 0.2, 1.0] }}
          style={{ transformStyle: 'preserve-3d', transformOrigin: direction > 0 ? 'left center' : 'right center' }}
          whileTap={{ cursor: 'grabbing' }}
          className="absolute inset-0 cursor-grab"
        >
          <PageShell pageNum={cursor + 1} total={pages.length} side="single">
            <PageContent page={page} />
          </PageShell>
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

// ─── Spread view ───────────────────────────────────────────────────────────

function SpreadView({
  pages, cursor, direction, onSwipeNext, onSwipePrev, canNext, canPrev, pageWidth, pageHeight,
}: {
  pages: Page[]; cursor: number; direction: number;
  onSwipeNext: () => void; onSwipePrev: () => void;
  canNext: boolean; canPrev: boolean;
  pageWidth: number; pageHeight: number;
}) {
  const isCoverSpread = cursor === 0;
  const leftPage  = isCoverSpread ? null : pages[cursor];
  const rightPage = isCoverSpread ? pages[0] : pages[cursor + 1] ?? null;
  const animKey = `${cursor}-${cursor + 1}`;

  // Spread total width = 2 pages, no gap (binding sits on top via absolute)
  const spreadWidth = pageWidth * 2;

  return (
    <div className="relative mx-auto" style={{ width: spreadWidth, height: pageHeight }}>
      <AnimatePresence mode="wait" custom={direction}>
        <motion.div
          key={animKey}
          custom={direction}
          drag="x"
          dragConstraints={{ left: 0, right: 0 }}
          dragElastic={0.15}
          dragMomentum={false}
          onDragEnd={makeDragEnd({ canNext, canPrev, onNext: onSwipeNext, onPrev: onSwipePrev })}
          initial={{ rotateY: direction > 0 ? -45 : 45, opacity: 0 }}
          animate={{ rotateY: 0, opacity: 1, x: 0 }}
          exit={{ rotateY: direction > 0 ? 45 : -45, opacity: 0 }}
          transition={{ duration: 0.5, ease: [0.4, 0.0, 0.2, 1.0] }}
          style={{ transformStyle: 'preserve-3d' }}
          whileTap={{ cursor: 'grabbing' }}
          className="absolute inset-0 flex cursor-grab"
        >
          <div className="relative" style={{ width: pageWidth, height: pageHeight }}>
            {leftPage ? (
              <PageShell pageNum={cursor} total={pages.length} side="left">
                <PageContent page={leftPage} />
              </PageShell>
            ) : (
              <BlankPage side="left" />
            )}
          </div>
          <div className="pointer-events-none absolute left-1/2 top-0 z-10 h-full w-2 -translate-x-1/2 bg-gradient-to-r from-stone-400/30 via-stone-700/40 to-stone-400/30 dark:from-stone-700/40 dark:via-stone-900/60 dark:to-stone-700/40" />
          <div className="relative" style={{ width: pageWidth, height: pageHeight }}>
            {rightPage ? (
              <PageShell pageNum={cursor + (isCoverSpread ? 1 : 2)} total={pages.length} side="right">
                <PageContent page={rightPage} />
              </PageShell>
            ) : (
              <BlankPage side="right" />
            )}
          </div>
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

// ─── Page shell ────────────────────────────────────────────────────────────

function PageShell({
  children, pageNum, total, side,
}: {
  children: React.ReactNode;
  pageNum: number;
  total: number;
  side: 'single' | 'left' | 'right';
}) {
  return (
    <div
      className={cn(
        'relative h-full overflow-hidden bg-[#fbf7ed] text-stone-900 shadow-2xl dark:bg-stone-950 dark:text-stone-100 select-none',
        side === 'left' ? 'rounded-l-lg' : side === 'right' ? 'rounded-r-lg' : 'rounded-lg',
      )}
      style={{
        backgroundImage:
          'radial-gradient(circle at 50% 0%, rgba(0,0,0,0.04), transparent 60%), radial-gradient(circle at 50% 100%, rgba(0,0,0,0.04), transparent 60%)',
      }}
    >
      {/* Inner-binding shadow on the appropriate edge for spread mode */}
      {side === 'left' && (
        <div className="pointer-events-none absolute inset-y-0 right-0 w-6 bg-gradient-to-l from-stone-900/15 to-transparent" />
      )}
      {side === 'right' && (
        <div className="pointer-events-none absolute inset-y-0 left-0 w-6 bg-gradient-to-r from-stone-900/15 to-transparent" />
      )}
      {/* Outer-edge subtle shadow (the side facing away from the spine) */}
      {side === 'left' && (
        <div className="pointer-events-none absolute inset-y-0 left-0 w-3 bg-gradient-to-r from-stone-900/10 to-transparent" />
      )}
      {side === 'right' && (
        <div className="pointer-events-none absolute inset-y-0 right-0 w-3 bg-gradient-to-l from-stone-900/10 to-transparent" />
      )}

      {/* Content area — tighter padding so content has more room. The
          pb-14 reserve still keeps content clear of the footer band.
          overflow-y-auto so long-form text (chapters, letter, idea
          notes) wraps and remains scrollable within the page rather
          than truncating with `…`. */}
      <div className="relative flex h-full flex-col overflow-y-auto overflow-x-hidden px-10 pt-10 pb-14">
        {children}
      </div>

      {/* Footer band: page number + decorative ornament — its own zone
          (bottom-0 absolute, h-10) so content above doesn't run into it. */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex h-10 items-center justify-center gap-3 px-10">
        <span className="h-px w-10 shrink bg-stone-300/60 dark:bg-stone-700/60" />
        <span className="num shrink-0 whitespace-nowrap text-[10.5px] tabular-nums text-stone-500 dark:text-stone-500">
          {pageNum} <span className="mx-0.5 opacity-40">/</span> {total}
        </span>
        <span className="h-px w-10 shrink bg-stone-300/60 dark:bg-stone-700/60" />
      </div>
    </div>
  );
}

function BlankPage({ side }: { side: 'left' | 'right' }) {
  return (
    <div
      className={cn(
        'relative h-full bg-[#f5efe0] dark:bg-stone-900',
        side === 'left' ? 'rounded-l-lg' : 'rounded-r-lg',
      )}
    >
      <div className={cn('absolute inset-0 flex flex-col items-center justify-center gap-2 text-stone-400 dark:text-stone-700')}>
        <Compass className="h-8 w-8 opacity-30" />
        <span className="text-[12px] italic opacity-50">Mission Control · 360°</span>
      </div>
    </div>
  );
}

// ─── Page content router ───────────────────────────────────────────────────

function PageContent({ page }: { page: Page }) {
  switch (page.kind) {
    case 'cover':       return <CoverPage title={page.title} subtitle={page.subtitle} />;
    case 'letter':      return <LetterPage text={page.text} />;
    case 'chapter':     return <ChapterPage {...page} />;
    case 'atlas':       return <AtlasPage ideas={page.ideas} pageNum={page.pageNum} pageTotal={page.pageTotal} />;
    case 'connections': return <ConnectionsPage connections={page.connections} pageNum={page.pageNum} pageTotal={page.pageTotal} />;
    case 'strengths':   return <StrengthsPage strengths={page.strengths} pageNum={page.pageNum} pageTotal={page.pageTotal} />;
    case 'gaps':        return <GapsPage gaps={page.gaps} pageNum={page.pageNum} pageTotal={page.pageTotal} />;
    case 'hidden_signals': return <HiddenSignalsPage signals={page.signals} pageNum={page.pageNum} pageTotal={page.pageTotal} />;
    case 'seeds':       return <SeedsPage seeds={page.seeds} pageNum={page.pageNum} pageTotal={page.pageTotal} />;
    case 'startup_ideas':  return <StartupIdeasPage ideas={page.ideas} pageNum={page.pageNum} pageTotal={page.pageTotal} />;
    case 'agenda':      return <AgendaPage agenda={page.agenda} />;
    case 'quotes':      return <QuotesPage quotes={page.quotes} pageNum={page.pageNum} pageTotal={page.pageTotal} />;
    case 'closing':     return <ClosingPage text={page.text} />;
  }
}

// ─── Page templates — all sized to fit a single page, no scroll ───────────

function CoverPage({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="flex h-full flex-col justify-center">
      <div className="mb-3 flex items-center gap-2 text-[10px] uppercase tracking-[0.3em] text-stone-500">
        <Compass className="h-3 w-3" />
        360° Memory
      </div>
      <h1 className="text-[28px] font-semibold leading-[1.05] tracking-tight">
        {title}
      </h1>
      <p className="mt-5 max-w-prose text-[14px] italic leading-relaxed text-stone-600 dark:text-stone-400">
        {subtitle}
      </p>
      <div className="mt-10 h-px w-24 bg-stone-300 dark:bg-stone-700" />
      <p className="mt-5 text-[11px] italic text-stone-500">
        a personal letter from the work you did
      </p>
    </div>
  );
}

function LetterPage({ text }: { text: string }) {
  return (
    <div className="flex h-full flex-col">
      <PageKicker>The letter</PageKicker>
      <div className="flex flex-1 items-center">
        <p className="text-[15px] italic leading-[1.7] text-stone-800 first-letter:float-left first-letter:mr-2 first-letter:mt-1 first-letter:text-[40px] first-letter:font-semibold first-letter:not-italic first-letter:leading-[0.85] first-letter:text-stone-700 dark:text-stone-200 dark:first-letter:text-stone-300">
          {text}
        </p>
      </div>
    </div>
  );
}

function ChapterPage({ chapter, index, total }: { chapter: RichReport['chapters'][number]; index: number; total: number }) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-baseline justify-between">
        <PageKicker>{chapter.kicker}</PageKicker>
        <span className="num text-[10px] text-stone-500">chapter {index + 1} / {total}</span>
      </div>
      <h2 className="mt-3 text-[22px] font-semibold leading-tight">{chapter.title}</h2>
      <p className="mt-4 text-[12.5px] leading-[1.65] text-stone-700 dark:text-stone-300">
        {chapter.body}
      </p>
      <div className="mt-4">
        <blockquote className="border-l-2 border-stone-400 pl-3 text-[18px] italic leading-tight text-stone-600 dark:text-stone-400">
          <Quote className="mb-1 inline-block h-4 w-4 text-stone-400" />
          <span className="ml-1">{chapter.pull_quote}</span>
        </blockquote>
      </div>
    </div>
  );
}

const TIER_DOT: Record<IdeaMaturity, string> = {
  spark: 'bg-stone-400',
  sketch: 'bg-stone-500',
  building: 'bg-emerald-600',
  shipped: 'bg-amber-500',
};

// ─── Atlas (paginated dense list) ──────────────────────────────────────────

function AtlasPage({ ideas, pageNum, pageTotal }: {
  ideas: RichReport['idea_atlas'];
  pageNum?: number;
  pageTotal?: number;
}) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-baseline justify-between">
        <PageKicker icon={Lightbulb}>idea atlas — what you were thinking</PageKicker>
        {pageTotal && pageTotal > 1 ? (
          <span className="num text-[10px] text-stone-500">{pageNum} of {pageTotal}</span>
        ) : null}
      </div>
      <div className="mt-3 flex flex-1 flex-col gap-2 overflow-hidden">
        {ideas.map((idea) => (
          <div
            key={idea.id}
            className="flex flex-col gap-1 border-l-[3px] border-stone-400 bg-stone-50/40 px-3 py-2 dark:border-stone-600 dark:bg-stone-900/40"
          >
            {/* Header row — maturity tag + session count, both inline so
                the label below gets the FULL card width. */}
            <div className="flex items-center justify-between gap-2 text-[9px] uppercase tracking-[0.15em] text-stone-500">
              <span className="inline-flex items-center gap-1.5">
                <span className={cn('h-1.5 w-1.5 rounded-full', TIER_DOT[idea.maturity])} />
                {idea.maturity}
              </span>
              <span className="num normal-case tracking-normal">
                in {idea.echoed_in.length + 1} session{idea.echoed_in.length + 1 === 1 ? '' : 's'}
              </span>
            </div>
            <h3 className="text-[12.5px] font-semibold leading-snug">{idea.label}</h3>
            <p className="text-[10.5px] leading-snug text-stone-600 dark:text-stone-400">{idea.note}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Connections (all in one page, vertical stack) ─────────────────────────

function ConnectionsPage({ connections, pageNum, pageTotal }: {
  connections: RichReport['connections'];
  pageNum?: number; pageTotal?: number;
}) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-baseline justify-between">
        <PageKicker icon={GitBranch}>through-lines you didn't draw</PageKicker>
        {pageTotal && pageTotal > 1 ? (
          <span className="num text-[10px] text-stone-500">{pageNum} of {pageTotal}</span>
        ) : null}
      </div>
      <div className="mt-3 flex flex-1 flex-col gap-3 overflow-hidden">
        {connections.map((c, i) => (
          <div key={i} className="border-t border-stone-200 pt-3 first:border-t-0 first:pt-0 dark:border-stone-800">
            <h3 className="text-[12.5px] font-semibold leading-snug">{c.title}</h3>
            {/* Stacked vertically always — page width is too narrow in
                spread mode to fit two session cards side-by-side. */}
            <div className="mt-2 space-y-1.5">
              <DiarySessionCard ref_={c.session_a} label="first" />
              <DiarySessionCard ref_={c.session_b} label="then" />
            </div>
            <p className="mt-2 text-[11px] italic leading-snug text-stone-600 dark:text-stone-400">
              {c.note}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}

function DiarySessionCard({ ref_, label }: { ref_: { session_id: string; project: string; quote: string }; label: string }) {
  return (
    <div className="rounded-md border border-stone-300 bg-stone-50 px-2.5 py-1.5 dark:border-stone-800 dark:bg-stone-900">
      <div className="num flex items-baseline justify-between text-[9px] text-stone-500">
        <span className="">{ref_.project}</span>
        <span className="shrink-0 ml-2">{label}</span>
      </div>
      <blockquote className="mt-0.5 border-l border-stone-400 pl-2 text-[10.5px] italic leading-snug text-stone-700 dark:text-stone-300">
        "{ref_.quote}"
      </blockquote>
    </div>
  );
}

// ─── Strengths (all in one dense column) ───────────────────────────────────

function StrengthsPage({ strengths, pageNum, pageTotal }: {
  strengths: RichReport['strengths'];
  pageNum?: number; pageTotal?: number;
}) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-baseline justify-between">
        <PageKicker icon={CheckCircle2}>where you led</PageKicker>
        {pageTotal && pageTotal > 1 ? (
          <span className="num text-[10px] text-stone-500">{pageNum} of {pageTotal}</span>
        ) : null}
      </div>
      <div className="mt-4 flex flex-1 flex-col justify-around gap-3">
        {strengths.map((s, i) => (
          <div key={i} className="border-l-[3px] border-emerald-600/60 bg-emerald-600/[0.04] p-3">
            <h3 className="text-[14px] font-semibold leading-snug">{s.name}</h3>
            <blockquote className="mt-1.5 border-l border-stone-400 pl-2.5 text-[11px] italic leading-snug text-stone-600 dark:text-stone-400">
              "{s.evidence_quote}"
            </blockquote>
            <p className="mt-2 text-[11.5px] leading-snug text-stone-700 dark:text-stone-300">
              {s.note}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Gaps (all in one dense column) ────────────────────────────────────────

function GapsPage({ gaps, pageNum, pageTotal }: {
  gaps: RichReport['gaps'];
  pageNum?: number; pageTotal?: number;
}) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-baseline justify-between">
        <PageKicker icon={AlertTriangle}>where you slipped</PageKicker>
        {pageTotal && pageTotal > 1 ? (
          <span className="num text-[10px] text-stone-500">{pageNum} of {pageTotal}</span>
        ) : null}
      </div>
      <div className="mt-4 flex flex-1 flex-col justify-around gap-3">
        {gaps.map((g, i) => (
          <div key={i} className="border-l-[3px] border-amber-500/70 bg-amber-500/[0.05] p-3">
            <h3 className="text-[14px] font-semibold leading-snug">{g.name}</h3>
            <blockquote className="mt-1.5 border-l border-stone-400 pl-2.5 text-[11px] italic leading-snug text-stone-600 dark:text-stone-400">
              "{g.evidence_quote}"
            </blockquote>
            <div className="mt-2 rounded-md border border-stone-300 bg-stone-50 p-2 dark:border-stone-800 dark:bg-stone-900">
              <span className="text-[9.5px] font-semibold uppercase tracking-wider text-stone-500">remedy · </span>
              <span className="text-[11.5px] leading-snug text-stone-800 dark:text-stone-200">{g.remedy}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Innovation seeds (all in one page as a deck) ──────────────────────────

function SeedsPage({ seeds, pageNum, pageTotal }: {
  seeds: RichReport['innovation_seeds'];
  pageNum?: number; pageTotal?: number;
}) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-baseline justify-between">
        <PageKicker icon={FlaskConical}>innovation seeds — what follows logically</PageKicker>
        {pageTotal && pageTotal > 1 ? (
          <span className="num text-[10px] text-stone-500">{pageNum} of {pageTotal}</span>
        ) : null}
      </div>
      <div className="mt-3 flex flex-1 flex-col gap-2.5 overflow-hidden">
        {seeds.map((s, i) => (
          <div key={i} className="rounded-md border border-stone-300 bg-stone-50/60 px-2.5 py-2 dark:border-stone-700 dark:bg-stone-900/60">
            <div className="flex items-center gap-2">
              <span className="num flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-stone-700 text-[10px] font-semibold text-stone-50 dark:bg-stone-200 dark:text-stone-900">
                {i + 1}
              </span>
              <h3 className="flex-1 text-[12.5px] font-semibold leading-snug">{s.title}</h3>
            </div>
            <p className="mt-1 text-[10.5px] leading-snug text-stone-600 dark:text-stone-400">{s.rationale}</p>
            <p className="mt-1.5 rounded border border-dashed border-stone-400 bg-stone-100/50 px-1.5 py-1 text-[10.5px] leading-snug text-stone-800 dark:border-stone-700 dark:bg-stone-950/50 dark:text-stone-200">
              <span className="font-semibold uppercase tracking-wider text-stone-500">first step · </span>
              {s.first_step}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Hidden signals (patterns the engineer expresses without naming) ──────

function HiddenSignalsPage({ signals, pageNum, pageTotal }: {
  signals: HiddenSignals;
  pageNum?: number; pageTotal?: number;
}) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-baseline justify-between">
        <PageKicker icon={Eye}>hidden signals — what you do without naming</PageKicker>
        {pageTotal && pageTotal > 1 ? (
          <span className="num text-[10px] text-stone-500">{pageNum} of {pageTotal}</span>
        ) : null}
      </div>
      <div className="mt-3 flex flex-1 flex-col gap-2.5 overflow-hidden">
        {signals.map((sig, i) => (
          <div key={i} className="rounded-md border border-purple-500/40 bg-purple-500/[0.05] px-3 py-2.5">
            <h3 className="text-[12.5px] font-semibold leading-snug">{sig.name}</h3>
            <p className="mt-1 text-[11px] leading-snug text-stone-700 dark:text-stone-300">
              {sig.interpretation}
            </p>
            {sig.evidence.length > 0 ? (
              <div className="mt-1.5 space-y-1 border-l border-purple-500/40 pl-2">
                {sig.evidence.map((e, j) => (
                  <blockquote key={j} className="text-[10.5px] italic leading-snug text-stone-600 dark:text-stone-400">
                    "{e.quote}"
                  </blockquote>
                ))}
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Startup ideas (ventures, distinct from innovation_seeds) ─────────────
//
// Each card is denser than an innovation_seed: pitch + pain + wedge +
// first_users + evidence. Items-per-page caps reflect that: 2 in single,
// 1 in spread.

function StartupIdeasPage({ ideas, pageNum, pageTotal }: {
  ideas: StartupIdeas;
  pageNum?: number; pageTotal?: number;
}) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-baseline justify-between">
        <PageKicker icon={Rocket}>startup ideas — what you could build</PageKicker>
        {pageTotal && pageTotal > 1 ? (
          <span className="num text-[10px] text-stone-500">{pageNum} of {pageTotal}</span>
        ) : null}
      </div>
      <div className="mt-3 flex flex-1 flex-col gap-3 overflow-hidden">
        {ideas.map((idea, i) => (
          <div key={i} className="rounded-md border border-rose-500/40 bg-rose-500/[0.04] p-3">
            <div className="flex items-baseline gap-2">
              <span className="num flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-rose-600 text-[10px] font-semibold text-rose-50">
                {i + 1}
              </span>
              <h3 className="flex-1 text-[13px] font-semibold leading-snug">{idea.title}</h3>
            </div>
            <p className="mt-1.5 text-[11.5px] italic leading-snug text-stone-700 dark:text-stone-300">
              {idea.pitch}
            </p>
            <dl className="mt-2 grid grid-cols-1 gap-1.5 text-[10.5px] leading-snug">
              <div>
                <dt className="font-semibold uppercase tracking-wider text-rose-700 dark:text-rose-300">pain</dt>
                <dd className="text-stone-700 dark:text-stone-300">{idea.pain}</dd>
              </div>
              <div>
                <dt className="font-semibold uppercase tracking-wider text-rose-700 dark:text-rose-300">wedge</dt>
                <dd className="text-stone-700 dark:text-stone-300">{idea.wedge}</dd>
              </div>
              <div>
                <dt className="font-semibold uppercase tracking-wider text-rose-700 dark:text-rose-300">first users</dt>
                <dd className="text-stone-700 dark:text-stone-300">{idea.first_users}</dd>
              </div>
            </dl>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Future agenda (3 numbered moves) ──────────────────────────────────────

function AgendaPage({ agenda }: { agenda: RichReport['future_agenda'] }) {
  return (
    <div className="flex h-full flex-col">
      <PageKicker icon={Target}>next month — three moves, in order</PageKicker>
      <ol className="mt-4 flex flex-1 flex-col justify-around gap-3">
        {agenda.map((a, i) => (
          <li key={i} className="flex gap-3 rounded-md border border-stone-300 bg-stone-50/60 p-3 dark:border-stone-700 dark:bg-stone-900/60">
            <span className="num flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-stone-700 text-lg font-semibold text-stone-50 dark:bg-stone-200 dark:text-stone-900">
              {i + 1}
            </span>
            <div className="flex flex-1 flex-col gap-1">
              <h3 className="text-[13.5px] font-semibold leading-snug">{a.title}</h3>
              <p className="text-[11px] italic leading-snug text-stone-600 dark:text-stone-400">{a.why_now}</p>
              <p className="rounded border border-dashed border-stone-400 bg-stone-100/50 p-1.5 font-mono text-[10.5px] leading-snug text-stone-800 dark:border-stone-700 dark:bg-stone-950/50 dark:text-stone-200">
                {a.first_action}
              </p>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

// ─── Pull quotes (mosaic — 1 large + N small) ──────────────────────────────

function QuotesPage({ quotes, pageNum, pageTotal }: {
  quotes: RichReport['pull_quotes'];
  pageNum?: number; pageTotal?: number;
}) {
  if (quotes.length === 0) return null;
  const isFirst = (pageNum ?? 1) === 1;
  // First page does hero + satellites; later pages just stack quotes.
  const [hero, ...rest] = isFirst ? quotes : [null, ...quotes];
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-baseline justify-between">
        <PageKicker icon={Quote}>lines that defined the period</PageKicker>
        {pageTotal && pageTotal > 1 ? (
          <span className="num text-[10px] text-stone-500">{pageNum} of {pageTotal}</span>
        ) : null}
      </div>
      <div className="mt-3 flex flex-1 flex-col gap-2">
        {hero ? (
          <div className="flex flex-col gap-2 rounded-md bg-stone-100/80 p-4 dark:bg-stone-900/60">
            <Quote className="h-5 w-5 text-stone-400" />
            <blockquote className="text-[20px] italic leading-tight text-stone-900 dark:text-stone-100">
              "{hero.quote}"
            </blockquote>
            <div className="num text-[9.5px] uppercase tracking-[0.2em] text-stone-500">
              session {hero.session_id.slice(0, 8)}
            </div>
          </div>
        ) : null}
        <div className="flex flex-1 flex-col gap-1.5 overflow-hidden">
          {rest.map((q, i) => q ? (
            <div key={i} className="flex flex-col gap-0.5 rounded-md border border-stone-200 bg-stone-50/40 px-2.5 py-1.5 dark:border-stone-800 dark:bg-stone-900/40">
              <blockquote className="text-[12px] italic leading-snug text-stone-700 dark:text-stone-300">
                "{q.quote}"
              </blockquote>
              <div className="num text-[9px] uppercase tracking-[0.2em] text-stone-400">
                {q.session_id.slice(0, 8)}
              </div>
            </div>
          ) : null)}
        </div>
      </div>
    </div>
  );
}

function ClosingPage({ text }: { text: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center text-center">
      <Hash className="h-5 w-5 text-stone-400" />
      <p className="mt-5 max-w-prose text-[15.5px] italic leading-relaxed text-stone-700 dark:text-stone-300">
        {text}
      </p>
      <div className="mt-7 h-px w-16 bg-stone-300 dark:bg-stone-700" />
      <p className="mt-3 text-[11px] italic text-stone-500">end of memory</p>
    </div>
  );
}

function PageKicker({
  icon: Icon = Compass,
  children,
}: {
  icon?: React.ComponentType<{ className?: string }>;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.25em] text-stone-500">
      <Icon className="h-3 w-3" />
      {children}
    </div>
  );
}
