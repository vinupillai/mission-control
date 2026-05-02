import { useNavigate } from '@tanstack/react-router';
import {
  CalendarDays,
  Radio,
  Boxes,
  Network,
  Library as LibraryIcon,
  Cog,
  History,
  UserCircle,
  ArrowRight,
  Layers,
} from 'lucide-react';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command';
import {
  hubRoutes,
  systemRoutes,
  detailRoutes,
  tabsByHub,
  type RouteEntry,
} from '@/lib/routes';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

const hubIcons: Record<string, typeof CalendarDays> = {
  '/today':    CalendarDays,
  '/live':     Radio,
  '/context':  Boxes,
  '/harness':  Network,
  '/library':  LibraryIcon,
  '/actions':  History,
  '/settings': Cog,
  '/account':  UserCircle,
};

/**
 * Phase-1 palette — cmdk-driven, hub-grouped.
 * Drill-in routes substitute their `paramSample` so palette nav doesn't 404.
 */
export function CommandPalette({ open, onOpenChange }: Props) {
  const navigate = useNavigate();

  function go(entry: RouteEntry) {
    onOpenChange(false);
    let dest = entry.path;
    if (entry.paramSample) {
      for (const [k, v] of Object.entries(entry.paramSample)) {
        dest = dest.replace(`$${k}`, v);
      }
    }
    navigate({ to: dest });
  }

  function goTab(hubKey: keyof typeof tabsByHub, tabValue: string) {
    onOpenChange(false);
    navigate({ to: `/${hubKey}`, search: { tab: tabValue } as never });
  }

  // Hub label lookup — drives `Live · Now` etc. in the Tabs group.
  const hubLabel: Record<keyof typeof tabsByHub, string> = {
    live: 'Live', context: 'Context', harness: 'Harness', library: 'Library',
  };
  const tabEntries = (Object.keys(tabsByHub) as (keyof typeof tabsByHub)[])
    .flatMap((hubKey) =>
      tabsByHub[hubKey].map((t) => ({
        hubKey,
        tabValue: t.value,
        label: `${hubLabel[hubKey]} · ${t.label}`,
        blurb: t.blurb,
      })),
    );

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <CommandInput placeholder="Jump to anything…" />
      <CommandList>
        <CommandEmpty>No surfaces match.</CommandEmpty>

        <CommandGroup heading="Hubs">
          {hubRoutes.map((entry) => {
            const Icon = hubIcons[entry.path] ?? ArrowRight;
            return (
              <CommandItem
                key={entry.path}
                value={`${entry.label} ${entry.path} ${entry.blurb ?? ''}`}
                onSelect={() => go(entry)}
              >
                <Icon />
                <span>{entry.label}</span>
                {entry.blurb && (
                  <span className="ml-2 truncate text-xs text-muted-foreground">
                    {entry.blurb}
                  </span>
                )}
              </CommandItem>
            );
          })}
        </CommandGroup>

        <CommandSeparator />

        <CommandGroup heading="System">
          {systemRoutes.map((entry) => {
            const Icon = hubIcons[entry.path] ?? Cog;
            return (
              <CommandItem
                key={entry.path}
                value={`${entry.label} ${entry.path} ${entry.blurb ?? ''}`}
                onSelect={() => go(entry)}
              >
                <Icon />
                <span>{entry.label}</span>
                {entry.blurb && (
                  <span className="ml-2 truncate text-xs text-muted-foreground">
                    {entry.blurb}
                  </span>
                )}
              </CommandItem>
            );
          })}
        </CommandGroup>

        <CommandSeparator />

        <CommandGroup heading="Tabs">
          {tabEntries.map((t) => (
            <CommandItem
              key={`${t.hubKey}:${t.tabValue}`}
              value={`${t.label} ${t.hubKey} ${t.tabValue} ${t.blurb}`}
              onSelect={() => goTab(t.hubKey, t.tabValue)}
            >
              <Layers />
              <span>{t.label}</span>
              <span className="ml-2 truncate text-xs text-muted-foreground">
                {t.blurb}
              </span>
            </CommandItem>
          ))}
        </CommandGroup>

        <CommandSeparator />

        <CommandGroup heading="Drill-ins">
          {detailRoutes.map((entry) => (
            <CommandItem
              key={entry.path}
              value={`${entry.label} ${entry.path} ${entry.blurb ?? ''}`}
              onSelect={() => go(entry)}
            >
              <ArrowRight />
              <span>{entry.label}</span>
              <span className="ml-2 truncate text-xs text-muted-foreground">
                {entry.blurb}
              </span>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
