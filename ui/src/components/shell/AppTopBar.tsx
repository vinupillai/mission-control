import { useLocation } from '@tanstack/react-router';
import { Search } from 'lucide-react';
import { allRoutes, hubs, tabsByHub } from '@/lib/routes';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { SidebarTrigger } from '@/components/ui/sidebar';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { ConnectionBadge } from './ConnectionBadge';

type Props = {
  onOpenPalette: () => void;
};

export function AppTopBar({ onOpenPalette }: Props) {
  const { pathname, search } = useLocation();
  const crumbs = breadcrumbsFor(pathname, search);

  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b bg-background px-4">
      <SidebarTrigger className="-ml-1" />
      <Separator orientation="vertical" className="mx-2 h-4" />

      <Breadcrumb className="hidden md:flex">
        <BreadcrumbList>
          {crumbs.map((c, i) => {
            const last = i === crumbs.length - 1;
            return (
              <BreadcrumbItemFragment
                key={c.label + i}
                label={c.label}
                href={c.href}
                last={last}
                showSeparator={i > 0}
              />
            );
          })}
        </BreadcrumbList>
      </Breadcrumb>

      <div className="ml-auto flex items-center gap-2">
        <ConnectionBadge />
        <Button
          variant="outline"
          size="sm"
          className="gap-2 text-muted-foreground"
          onClick={onOpenPalette}
          aria-label="Open command palette"
        >
          <Search className="h-3.5 w-3.5" />
          <span className="hidden md:inline text-xs">Jump to anything</span>
          <kbd className="ml-1 hidden md:inline-flex h-5 items-center gap-0.5 rounded border bg-muted px-1.5 font-mono text-[10px]">
            <span aria-hidden>⌘</span>K
          </kbd>
        </Button>
      </div>
    </header>
  );
}

type Crumb = { label: string; href?: string };

function breadcrumbsFor(pathname: string, search: Record<string, unknown>): Crumb[] {
  // Hub root → ["Mission Control", "Today"] etc.
  const hubPath = '/' + (pathname.split('/')[1] ?? '');
  const route = allRoutes.find((r) => r.path === pathname || r.path === hubPath);
  const hubLabel = hubLabelFor(hubPath);
  const crumbs: Crumb[] = [{ label: 'Mission Control', href: '/today' }];

  if (hubLabel) crumbs.push({ label: hubLabel, href: hubPath });

  // Tab segment, when search.tab is set on a tabbed hub
  const hubKey = hubPath.replace('/', '') as keyof typeof tabsByHub;
  const tab = (search?.tab as string | undefined) ?? undefined;
  if (tab && tabsByHub[hubKey]) {
    const t = tabsByHub[hubKey].find((x) => x.value === tab);
    if (t) crumbs.push({ label: t.label });
  } else if (route && route.path !== hubPath) {
    // Drill-in path — append the entry's label
    crumbs.push({ label: route.label });
  }

  return crumbs;
}

function hubLabelFor(hubPath: string): string | null {
  const hubs2 = ['/today', '/live', '/context', '/harness', '/library', '/settings', '/account'];
  if (!hubs2.includes(hubPath)) return null;
  const map: Record<string, string> = {
    '/today':    hubs.find((h) => h.id === 'today')?.label ?? 'Today',
    '/live':     hubs.find((h) => h.id === 'live')?.label ?? 'Live',
    '/context':  hubs.find((h) => h.id === 'context')?.label ?? 'Context',
    '/harness':  hubs.find((h) => h.id === 'harness')?.label ?? 'Harness',
    '/library':  hubs.find((h) => h.id === 'library')?.label ?? 'Library',
    '/settings': 'Settings',
    '/account':  'Account',
  };
  return map[hubPath] ?? null;
}

function BreadcrumbItemFragment({
  label,
  href,
  last,
  showSeparator,
}: {
  label: string;
  href?: string;
  last: boolean;
  showSeparator: boolean;
}) {
  return (
    <>
      {showSeparator && <BreadcrumbSeparator />}
      <BreadcrumbItem>
        {last || !href ? (
          <BreadcrumbPage>{label}</BreadcrumbPage>
        ) : (
          <BreadcrumbLink href={href}>{label}</BreadcrumbLink>
        )}
      </BreadcrumbItem>
    </>
  );
}
