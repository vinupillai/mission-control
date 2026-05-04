/**
 * Workspace-style switcher for the active AI coding runtime.
 *
 * Sits at the top of the sidebar above Hubs because the runtime is the
 * dominant lens — every screen below renders against the active runtime's
 * data. Pattern matches Linear / Slack / Figma's workspace switchers; the
 * runtime is the *workspace*, hubs are the *navigation inside it*.
 *
 * When exactly one runtime is registered (today's case), the component
 * renders as a static label with the version + freshness dot — no
 * interactivity, no menu noise. It becomes a real dropdown the moment a
 * second adapter (Codex, Gemini CLI) lands and detects.
 */
import { useEffect } from 'react';
import { Box, Check, ChevronsUpDown, Circle, Loader2, Pause } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar';
import { useRuntimes } from '@/hooks/useApi';
import { useActiveRuntime } from '@/lib/runtime';
import type { RuntimeInfo, RuntimeId } from '@/lib/api';
import { cn } from '@/lib/utils';

export function RuntimeSwitcher() {
  const { data, isLoading } = useRuntimes();
  const { id: activeId, setId, metadata } = useActiveRuntime();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // The switcher only lists runtimes the user has opted into — `active` and
  // `inactive`. `discovered` and `not_detected` are not in the workspace
  // because they have no data lane; they live exclusively on the Discovery
  // page where they can be Added.
  //
  // Older servers won't return `lifecycle_status`. Treat that case as legacy
  // semantics — every present runtime appears in the switcher. The grace
  // period applies only until the backend is restarted with the new code.
  const items = (data?.items ?? []).filter((r) => {
    if (r.lifecycle_status == null) return r.present;
    return r.lifecycle_status === 'active' || r.lifecycle_status === 'inactive';
  });

  // Auto-pivot when the currently-active runtime gets removed elsewhere
  // (Discovery → Remove drops the row from runtime_lifecycle, which makes
  // the runtime disappear from `items` above on the next /api/runtimes
  // poll). Without this effect the switcher would render with `activeId`
  // pointing at a runtime that no longer exists, breaking every screen.
  // Pivot rule: prefer the most-recent activity among remaining active
  // runtimes; fall back to the first inactive; fall back to /onboarding.
  useEffect(() => {
    if (items.length === 0) return;
    if (items.some((r) => r.id === activeId)) return;
    const activeFirst = [...items].sort((a, b) => {
      const aw = a.lifecycle_status === 'active' ? 0 : 1;
      const bw = b.lifecycle_status === 'active' ? 0 : 1;
      if (aw !== bw) return aw - bw;
      const at = a.last_activity ?? '';
      const bt = b.last_activity ?? '';
      return bt.localeCompare(at);
    });
    const next = activeFirst[0];
    if (next) {
      setId(next.id);
      queryClient.removeQueries();
      void queryClient.invalidateQueries();
      navigate({ to: '/today' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items.map((r) => r.id).join(','), activeId]);

  // Switching runtime is a workspace pivot — every cached query was scoped
  // to the previous runtime via the auto-injected `runtime` query param.
  // Three-step pivot:
  //   1. `setId(next)` writes `runtime.active` to localStorage BEFORE
  //      touching the cache so the very first refetch's `withRuntime()`
  //      URL injection picks up the new runtime — no race window where the
  //      cache is empty AND the fetch is still using the old id.
  //   2. `removeQueries()` evicts every entry from React Query's cache so
  //      no stale cross-runtime data is ever shown, and
  //      `invalidateQueries()` triggers immediate refetch of currently-
  //      mounted queries under the new runtime.
  //   3. `navigate({ to: '/today' })` lands the user back on the home
  //      surface — capability-gated tabs (e.g. Subagents on Codex) may
  //      have just disappeared underneath them, and detail pages
  //      (`/session/:id`, `/patterns/:id`) reference IDs that don't exist
  //      under the new runtime. Redirecting to Today is the only safe
  //      pivot destination that's guaranteed to render for every runtime.
  const switchRuntime = (next: RuntimeId) => {
    if (next === activeId) return;
    setId(next);
    queryClient.removeQueries();
    void queryClient.invalidateQueries();
    navigate({ to: '/today' });
  };

  if (isLoading) {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton size="lg" disabled tooltip="loading runtimes">
            <Box />
            <span className="truncate">…</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    );
  }

  // Empty workspace — every runtime has been removed or never added.
  // The label routes the user to /onboarding so they can opt one in.
  if (items.length === 0) {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton size="lg" asChild tooltip="no runtimes added — open Discovery">
            <button onClick={() => navigate({ to: '/onboarding' })} className="gap-2">
              <Box className="text-muted-foreground" />
              <div className="grid flex-1 text-left text-xs leading-tight">
                <span className="truncate font-medium">No runtime</span>
                <span className="truncate text-[10px] text-muted-foreground">Open Discovery</span>
              </div>
            </button>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    );
  }

  // Single registered runtime — static label, no menu. The trigger affordance
  // (chevron) only appears when more than one runtime is available so the UI
  // doesn't promise interactivity it can't deliver.
  const onlyOne = items.length === 1;
  const active = metadata ?? items.find((r) => r.id === activeId) ?? items[0];

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              size="lg"
              tooltip={onlyOne ? active.label : 'switch runtime'}
              className={cn(
                'gap-2',
                onlyOne && 'pointer-events-none [&_svg.chev]:hidden',
              )}
            >
              <RuntimeBadge runtime={active} />
              <div className="grid flex-1 text-left text-xs leading-tight">
                <span className="flex items-center gap-1.5 truncate font-medium">
                  {active.label}
                  {active.ingesting && (
                    <Loader2 className="h-3 w-3 animate-spin text-chart-1" aria-label="ingesting" />
                  )}
                  {!active.ingesting && active.lifecycle_status === 'inactive' && (
                    <Pause className="h-3 w-3 text-amber-500" aria-label="tracking paused" />
                  )}
                </span>
                <span className={cn(
                  'truncate text-[10px] num',
                  active.ingesting ? 'text-chart-1' : 'text-muted-foreground',
                )}>
                  {active.ingesting
                    ? 'ingesting…'
                    : active.lifecycle_status === 'inactive'
                      ? 'paused'
                      : active.version ? `v${active.version}` : 'version unknown'}
                </span>
              </div>
              {!onlyOne && <ChevronsUpDown className="chev ml-auto h-3.5 w-3.5 text-muted-foreground" />}
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          {!onlyOne && (
            <DropdownMenuContent
              align="start"
              side="right"
              sideOffset={8}
              className="w-56"
            >
              {items.map((r) => (
                <DropdownMenuItem
                  key={r.id}
                  onSelect={() => switchRuntime(r.id)}
                  className="gap-2"
                >
                  <RuntimeBadge runtime={r} />
                  <div className="grid flex-1 text-left">
                    <span className="flex items-center gap-1.5 text-xs font-medium">
                      {r.label}
                      {r.ingesting && (
                        <Loader2 className="h-3 w-3 animate-spin text-chart-1" aria-label="ingesting" />
                      )}
                      {!r.ingesting && r.lifecycle_status === 'inactive' && (
                        <Pause className="h-3 w-3 text-amber-500" aria-label="paused" />
                      )}
                    </span>
                    <span className={cn(
                      'num text-[10px]',
                      r.ingesting ? 'text-chart-1' : 'text-muted-foreground',
                    )}>
                      {r.ingesting
                        ? 'ingesting…'
                        : r.lifecycle_status === 'active'
                          ? r.version ? `v${r.version} · tracking` : 'tracking'
                          : 'paused — historical only'}
                    </span>
                  </div>
                  {r.id === activeId && <Check className="h-3.5 w-3.5 text-chart-2" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          )}
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

// Small status dot — colour-coded by lifecycle status, plus an ingesting
// overlay. Active = green (tracking), ingesting = chart-1 with pulse,
// inactive = amber (paused). Detection (`present`) is no longer the
// gating signal — only opted-in runtimes appear in the switcher, so the
// relevant status is whether tracking is on right now AND whether an
// ingest pass is currently writing data.
function RuntimeBadge({ runtime }: { runtime: RuntimeInfo }) {
  const dot = runtime.ingesting
    ? 'fill-chart-1 text-chart-1 animate-pulse'
    : runtime.lifecycle_status === 'active'
      ? 'fill-chart-2 text-chart-2'
      : runtime.lifecycle_status === 'inactive'
        ? 'fill-amber-500 text-amber-500'
        : 'fill-muted-foreground text-muted-foreground';
  return (
    <div className="relative flex aspect-square size-7 items-center justify-center rounded-md border bg-muted/40">
      <Box className="h-3.5 w-3.5 text-foreground/70" />
      <Circle
        aria-hidden
        className={cn('absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full ring-2 ring-sidebar', dot)}
      />
    </div>
  );
}
