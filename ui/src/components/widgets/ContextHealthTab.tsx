// Thin re-export — the implementation lives in ./ContextHealth/, split into
// per-section files (LeakHero, CompositionStream, AmortizationCard,
// ProjectGradesCard, SessionBubblePlot, ResetEventTimeline, Recommendations)
// to keep each module under the single-responsibility ceiling. The contract
// `import { ContextHealthTab } from '@/components/widgets/ContextHealthTab'`
// is preserved so RouteStub.tsx and any future consumers don't have to move.
export { ContextHealthTab } from './ContextHealth';
