import { Link, useLocation } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { MissionControlMark } from './MissionControlMark';
import {
  Activity,
  Bell,
  Boxes,
  CalendarDays,
  Cog,
  Compass,
  History,
  Library,
  Network,
  Radio,
  Sparkles,
  Tag,
  UserCircle,
} from 'lucide-react';
import { useGlobalCockpitAlert } from '@/hooks/useGlobalCockpitAlert';
import {
  useCacheInsightsInFlight,
  useEngineer360Status,
  useHealth,
  useLiveSessions,
  useRuntimes,
  useSummary,
} from '@/hooks/useApi';
import { cn } from '@/lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

// Bell-sticky behaviour: when an alert is firing on a non-Live screen, the
// bell must persist until the user actually opens Live. Once they're on
// Live, give them ~60 seconds of dwell before the badge fades — long enough
// to see the alert, short enough that a forgotten Live tab doesn't keep the
// badge forever. If the alert RE-fires while they're dwelling, the timer
// resets.
const LIVE_DWELL_BEFORE_FADE_MS = 60_000;
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarSeparator,
  useSidebar,
} from '@/components/ui/sidebar';
import { ModeToggle } from './ModeToggle';
import { RuntimeSwitcher } from './RuntimeSwitcher';

type IconType = typeof Activity;
const hubIcons: Record<string, IconType> = {
  '/today':       CalendarDays,
  '/live':        Radio,
  '/context':     Boxes,
  '/harness':     Network,
  '/library':     Library,
  '/engineer-360': Compass,
};

const systemIcons: Record<string, IconType> = {
  '/onboarding': Sparkles,
  '/actions':    History,
  '/rates':      Tag,
  '/settings':   Cog,
  '/account':    UserCircle,
};

const hubItems = [
  { path: '/today',        label: 'Today',       blurb: 'Daily landing' },
  { path: '/live',         label: 'Live',        blurb: 'Right-now mode' },
  { path: '/context',      label: 'Context',     blurb: 'Pillar — context mgmt' },
  { path: '/harness',      label: 'Harness',     blurb: 'Pillar — engineering' },
  { path: '/library',      label: 'Library',     blurb: 'Knowledge record' },
  { path: '/engineer-360', label: 'Engineer 360',blurb: 'Behavioural signatures' },
];

// Settings + Account live in the footer pulse-block dropdown — they're
// personal/prefs, not work surfaces. Keeping them in both places creates
// two paths to the same screen, which makes users wonder if they differ.
// Rates is a work surface (audit-style — "where do these numbers come
// from?"), so it stays in the nav alongside Discovery + Actions.
const systemItems = [
  { path: '/onboarding', label: 'Discovery' },
  { path: '/actions',    label: 'Actions' },
  { path: '/rates',      label: 'Rates' },
];

export function AppSidebar() {
  const { pathname } = useLocation();
  // Brand-mark scaling: the collapsed sidebar narrows to --sidebar-width-icon
  // (3rem / 48px) and the inner menu button shrinks to size-8. A 40px mark
  // overflows that slot and clips on the right edge — render at 28px
  // when collapsed so it sits comfortably inside the rounded button.
  const { state: sidebarState } = useSidebar();
  const sidebarCollapsed = sidebarState === 'collapsed';
  // Cockpit alert visibility — drives the bell + count badge on the Live
  // nav item so the user notices alerts even when on another page.
  const { alerts } = useGlobalCockpitAlert();
  // Bell count: only warn + critical. Info-level alerts ("this is noise,
  // don't act") shouldn't ring the bell — that would itself be noise.
  const activeCount = alerts.filter((a) => a.alert.severity !== 'info').length;
  const elevatedTop = alerts.find((a) => a.alert.severity !== 'info')?.alert ?? null;
  const onLive = pathname.startsWith('/live');

  // Sticky-on-other-pages, fade-after-dwell-on-Live. We track when the user
  // ARRIVED on /live and only fade the bell if they've stayed there for
  // LIVE_DWELL_BEFORE_FADE_MS. If a new alert fires while dwelling, reset.
  const [liveArrivedAt, setLiveArrivedAt] = useState<number | null>(null);
  const [dwellExpired, setDwellExpired] = useState(false);
  const lastSeenSig = `${activeCount}-${elevatedTop?.title ?? ''}`;
  const [lastSig, setLastSig] = useState(lastSeenSig);

  useEffect(() => {
    if (!onLive) {
      setLiveArrivedAt(null);
      setDwellExpired(false);
      return;
    }
    setLiveArrivedAt(Date.now());
    setDwellExpired(false);
    const timer = setTimeout(() => setDwellExpired(true), LIVE_DWELL_BEFORE_FADE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onLive]);

  // If the alert content changes while dwelling on Live, reset the timer —
  // a NEW alert deserves a fresh look.
  useEffect(() => {
    if (lastSig === lastSeenSig) return;
    setLastSig(lastSeenSig);
    if (onLive) {
      setLiveArrivedAt(Date.now());
      setDwellExpired(false);
    }
  }, [lastSeenSig, lastSig, onLive]);

  // Bell hides ONLY when: on Live AND dwell expired. On any other page (or
  // freshly arriving on Live), the bell sticks while the alert is active.
  const bellSuppressed = onLive && dwellExpired;

  // Discovery dot — count of runtimes that are detected on disk but the
  // user hasn't opted into yet. Drives an unobtrusive count pill on the
  // /onboarding nav item so a freshly-installed Codex CLI surfaces without
  // the user having to navigate there to check.
  const { data: runtimesData } = useRuntimes();
  const discoveryDot = (runtimesData?.items ?? []).filter(
    (r) => r.lifecycle_status === 'discovered' && r.present,
  ).length;

  // Engineer 360 — show pending generations + unviewed-ready dots so the
  // user knows when a report finishes while they're elsewhere.
  const { data: e360Status } = useEngineer360Status();
  const e360Pending = e360Status?.pending ?? 0;
  const e360Unviewed = e360Status?.unviewed_ready ?? 0;

  // Cache Insights — same pattern, scoped to /context. Pulses when a
  // synthesis is running so the user knows to come back when they're
  // navigating elsewhere.
  const { data: cacheInsightsInFlight } = useCacheInsightsInFlight();
  const cacheInsightsPending = cacheInsightsInFlight?.count ?? 0;

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <Link to="/today">
                <div
                  aria-hidden
                  className={cn(
                    'relative flex aspect-square items-center justify-center',
                    sidebarCollapsed ? 'size-7' : 'size-10',
                  )}
                >
                  <MissionControlMark size={sidebarCollapsed ? 28 : 40} background />
                </div>
                <div className="grid flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-semibold">Mission Control</span>
                  <span className="truncate text-xs text-muted-foreground">
                    Practice diary
                  </span>
                </div>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarSeparator />

      <SidebarContent>
        {/* Runtime — workspace lens. Sits above Hubs because the active
            runtime drives every screen below. Static label today (one
            runtime registered); auto-promotes to a dropdown the moment a
            second adapter detects. */}
        <SidebarGroup>
          <SidebarGroupLabel>Runtime</SidebarGroupLabel>
          <SidebarGroupContent>
            <RuntimeSwitcher />
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarGroup>
          <SidebarGroupLabel>Hubs</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {hubItems.map((item) => {
                const Icon = hubIcons[item.path] ?? Activity;
                const active = pathname === item.path;
                // Live nav gets the cockpit bell when alerts are firing.
                // Tone (warn vs critical) drives the badge colour so a glance
                // at the sidebar tells the user the *severity*, not just
                // that something is up.
                const showBell = item.path === '/live' && activeCount > 0 && !bellSuppressed;
                void liveArrivedAt;  // referenced via timer effect
                const bellTone =
                  elevatedTop?.severity === 'critical' ? 'bg-destructive text-destructive-foreground'
                  : elevatedTop?.severity === 'warn'   ? 'bg-chart-1 text-foreground'
                  : 'bg-muted text-muted-foreground';
                const showE360Badge = item.path === '/engineer-360' && (e360Pending > 0 || e360Unviewed > 0);
                // Cache Insights pulses on /context while a generation
                // runs. Same visual pattern as Engineer 360's pending dot.
                const showCacheInsightsBadge = item.path === '/context' && cacheInsightsPending > 0;
                return (
                  <SidebarMenuItem key={item.path}>
                    <SidebarMenuButton asChild isActive={active} tooltip={item.label}>
                      <Link to={item.path}>
                        <Icon />
                        <span>{item.label}</span>
                        {showE360Badge && (
                          <span className="ml-auto inline-flex items-center gap-1 group-data-[collapsible=icon]:hidden">
                            {e360Pending > 0 ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-chart-1/40 bg-chart-1/[0.1] px-1.5 py-[1px] text-[10px] font-medium text-chart-1">
                                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-chart-1" />
                                <span className="num">{e360Pending}</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full border border-chart-2/40 bg-chart-2/[0.1] px-1.5 py-[1px] text-[10px] font-medium text-chart-2">
                                <span className="h-1.5 w-1.5 rounded-full bg-chart-2" />
                                <span className="num">{e360Unviewed}</span>
                              </span>
                            )}
                          </span>
                        )}
                        {showCacheInsightsBadge && (
                          <span
                            className="ml-auto inline-flex items-center gap-1 group-data-[collapsible=icon]:hidden"
                            title={`${cacheInsightsPending} cache insight${cacheInsightsPending === 1 ? '' : 's'} generating`}
                          >
                            <span className="inline-flex items-center gap-1 rounded-full border border-chart-1/40 bg-chart-1/[0.1] px-1.5 py-[1px] text-[10px] font-medium text-chart-1">
                              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-chart-1" />
                              <span className="num">{cacheInsightsPending}</span>
                            </span>
                          </span>
                        )}
                        {showBell && (
                          <span className="ml-auto inline-flex items-center gap-1 group-data-[collapsible=icon]:hidden">
                            <Bell className={cn(
                              'h-3.5 w-3.5',
                              elevatedTop?.severity === 'critical' ? 'text-destructive animate-pulse'
                              : elevatedTop?.severity === 'warn'   ? 'text-chart-1'
                              : 'text-muted-foreground',
                            )} />
                            <span className={cn(
                              'num inline-flex h-4 min-w-[16px] items-center justify-center rounded-full px-1 text-[10px] font-semibold',
                              bellTone,
                            )}>
                              {activeCount}
                            </span>
                          </span>
                        )}
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarGroup>
          <SidebarGroupLabel>System</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {systemItems.map((item) => {
                const Icon = systemIcons[item.path] ?? Cog;
                const active = pathname === item.path;
                const showDot = item.path === '/onboarding' && discoveryDot > 0;
                return (
                  <SidebarMenuItem key={item.path}>
                    <SidebarMenuButton asChild isActive={active} tooltip={item.label}>
                      <Link to={item.path}>
                        <Icon />
                        <span>{item.label}</span>
                        {showDot && (
                          <span className="num ml-auto inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-chart-2/20 px-1 text-[10px] font-semibold text-chart-2 group-data-[collapsible=icon]:hidden">
                            {discoveryDot}
                          </span>
                        )}
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <IdentityBlock />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  );
}

/**
 * Footer pulse block — replaces the old hardcoded "vinu / Local laptop"
 * avatar with a live status feed.
 *
 * Layout (expanded):
 *   [● dot]  N live · synced 30s          [moon]
 *            $ 1,851 today · cache 97%
 *
 * The dot is the system-health rollup (green / yellow / red) — same checks
 * as `mc doctor` but compressed: red if the server is unreachable; yellow
 * if no runtimes are detected or the last sync is > 5 min stale; green
 * otherwise. Tooltip carries the human-readable reason.
 *
 * Top line answers "is anything happening, and is the data I'm looking at
 * fresh." Bottom line answers "how big is today, and is my context
 * discipline holding." Both are signals the harness-engineering user
 * cares about; the cost+cache pair is the dashboard's signature numbers.
 *
 * Click anywhere on the trigger → dropdown with Account + Settings (the
 * routes that used to live behind a static avatar). Theme toggle stays
 * outside the trigger so toggling it doesn't open the menu.
 *
 * Collapsed sidebar: only the status dot is visible. Tooltip carries the
 * full pulse so a quick hover answers "anything wrong?" without expanding.
 */
function IdentityBlock() {
  const { data: health } = useHealth();
  const { data: runtimes } = useRuntimes();
  const { data: summary } = useSummary('today');
  const { data: live } = useLiveSessions();

  // Sync freshness, in seconds.
  const lastSyncAt = health?.last_sync?.at ?? null;
  const syncAgeS = lastSyncAt
    ? Math.max(0, (Date.now() - new Date(lastSyncAt).getTime()) / 1000)
    : null;
  const syncStr =
    syncAgeS === null
      ? '—'
      : syncAgeS < 60
        ? `${Math.round(syncAgeS)}s`
        : syncAgeS < 3600
          ? `${Math.round(syncAgeS / 60)}m`
          : `${(syncAgeS / 3600).toFixed(1)}h`;

  const liveCount = live?.items?.length ?? 0;
  const presentRuntimes = (runtimes?.items ?? []).filter((r) => r.present).length;

  const ok = health?.ok ?? false;
  const fresh = syncAgeS !== null && syncAgeS < 300;

  let dotClass = 'bg-chart-2';
  let dotTitle = 'Healthy';
  if (!ok) {
    dotClass = 'bg-destructive';
    dotTitle = 'Server unreachable';
  } else if (presentRuntimes === 0) {
    dotClass = 'bg-chart-4';
    dotTitle = 'No runtimes detected';
  } else if (!fresh) {
    dotClass = 'bg-chart-4';
    dotTitle = `Sync stale (${syncStr} ago)`;
  } else {
    dotTitle = `Healthy · ${presentRuntimes} runtime${presentRuntimes === 1 ? '' : 's'} · synced ${syncStr} ago`;
  }

  const liveStr = liveCount > 0 ? `${liveCount} live` : 'idle';
  const topLine = `${liveStr} · synced ${syncStr}`;

  // Sidebar is ~256px wide with ~140px text budget after the dot, gap, and
  // theme toggle, so the project-wide currency / percent formatters
  // (`$ 1,855.13` / `97.6%`) overflow. Drop both decimals here — the
  // sidebar pulse is a glance widget; the precise numbers live on /today
  // and /context where the row is wide enough to carry them.
  const cost = summary?.cost_usd;
  const hitRate = summary?.cache_hit_rate;
  const costStr = cost !== undefined ? `$ ${Math.round(cost).toLocaleString()}` : null;
  const cacheStr = hitRate !== undefined ? `${Math.round(hitRate * 100)}%` : null;
  const bottomLine = costStr && cacheStr ? `${costStr} · cache ${cacheStr}` : null;

  return (
    <div className="flex items-center gap-2 px-2 py-1.5">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            title={dotTitle}
            className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-1 text-left outline-none transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-1 focus-visible:ring-ring"
          >
            <span
              aria-hidden
              className={cn('inline-block h-2.5 w-2.5 shrink-0 rounded-full', dotClass)}
            />
            <div className="grid min-w-0 flex-1 leading-tight group-data-[collapsible=icon]:hidden">
              <span className="num truncate text-xs font-medium">{topLine}</span>
              {bottomLine && (
                <span className="num truncate text-[11px] text-muted-foreground">{bottomLine}</span>
              )}
            </div>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" className="w-48">
          <DropdownMenuItem asChild>
            <Link to="/account" className="flex items-center gap-2">
              <UserCircle className="h-4 w-4" />
              Account
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link to="/settings" className="flex items-center gap-2">
              <Cog className="h-4 w-4" />
              Settings
            </Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="group-data-[collapsible=icon]:hidden">
        <ModeToggle />
      </div>
    </div>
  );
}
