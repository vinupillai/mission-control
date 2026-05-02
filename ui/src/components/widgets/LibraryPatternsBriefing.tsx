// Thin re-export — the implementation lives in ./PatternsBriefing/, split
// into per-section files (CaseRow, CacheBustView, StuckLoopView,
// SkillEmergenceView, AuditPulse, ConfidencePill, ImpactPill). Detail surface
// lives in widgets/PatternDetailPage.tsx (route: /patterns/$id). The contract
// `import { LibraryPatternsBriefing } from '@/components/widgets/LibraryPatternsBriefing'`
// is preserved so RouteStub.tsx and any future consumers don't have to move.
export { PatternsBriefing as LibraryPatternsBriefing } from './PatternsBriefing';
