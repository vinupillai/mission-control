import { Activity, Radio } from 'lucide-react';

/**
 * Footer — status + uptime + live session ribbon (BUILD_PLAN §5).
 * Phase 1: static placeholders. Phase 2 wires real `/api/system/health`.
 */
export function AppFooter() {
  return (
    <footer className="mt-s-8 border-t border-border bg-bg/70">
      <div className="shell flex flex-wrap items-center justify-between gap-s-3 py-s-4 text-[12px] text-text-3">
        <div className="flex items-center gap-s-4">
          <span className="inline-flex items-center gap-s-2">
            <span aria-hidden className="relative inline-flex h-1.5 w-1.5">
              <span className="absolute inset-0 rounded-full bg-ok/80" />
              <span className="absolute inset-0 rounded-full bg-ok animate-ping opacity-30" />
            </span>
            <span>Connected</span>
          </span>
          <span className="hidden sm:inline-flex items-center gap-s-2">
            <Activity className="h-3 w-3" aria-hidden />
            <span className="num">uptime —</span>
          </span>
          <span className="hidden md:inline-flex items-center gap-s-2 text-text-3">
            <Radio className="h-3 w-3" aria-hidden />
            <span>0 live sessions</span>
          </span>
        </div>

        <div className="flex items-center gap-s-4">
          <span className="kicker">v0.2.0 · Phase 1</span>
        </div>
      </div>
    </footer>
  );
}
