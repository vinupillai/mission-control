import { Link, useLocation } from '@tanstack/react-router';
import {
  Activity,
  Boxes,
  CalendarDays,
  Cog,
  History,
  Library,
  Network,
  Radio,
  UserCircle,
} from 'lucide-react';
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
} from '@/components/ui/sidebar';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { ModeToggle } from './ModeToggle';

type IconType = typeof Activity;
const hubIcons: Record<string, IconType> = {
  '/today':   CalendarDays,
  '/live':    Radio,
  '/context': Boxes,
  '/harness': Network,
  '/library': Library,
};

const systemIcons: Record<string, IconType> = {
  '/actions':  History,
  '/settings': Cog,
  '/account':  UserCircle,
};

const hubItems = [
  { path: '/today',   label: 'Today',   blurb: 'Daily landing' },
  { path: '/live',    label: 'Live',    blurb: 'Right-now mode' },
  { path: '/context', label: 'Context', blurb: 'Pillar — context mgmt' },
  { path: '/harness', label: 'Harness', blurb: 'Pillar — engineering' },
  { path: '/library', label: 'Library', blurb: 'Knowledge record' },
];

const systemItems = [
  { path: '/actions',  label: 'Actions' },
  { path: '/settings', label: 'Settings' },
  { path: '/account',  label: 'Account' },
];

export function AppSidebar() {
  const { pathname } = useLocation();

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <Link to="/today">
                <div
                  aria-hidden
                  className="relative flex aspect-square size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground"
                >
                  <span className="text-[13px] font-semibold tracking-tight">MC</span>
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
        <SidebarGroup>
          <SidebarGroupLabel>Hubs</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {hubItems.map((item) => {
                const Icon = hubIcons[item.path] ?? Activity;
                const active = pathname === item.path;
                return (
                  <SidebarMenuItem key={item.path}>
                    <SidebarMenuButton asChild isActive={active} tooltip={item.label}>
                      <Link to={item.path}>
                        <Icon />
                        <span>{item.label}</span>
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
                return (
                  <SidebarMenuItem key={item.path}>
                    <SidebarMenuButton asChild isActive={active} tooltip={item.label}>
                      <Link to={item.path}>
                        <Icon />
                        <span>{item.label}</span>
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
            <div className="flex items-center gap-2 px-2 py-1.5">
              <Avatar>
                <AvatarFallback>VP</AvatarFallback>
              </Avatar>
              <div className="grid flex-1 text-left text-sm leading-tight group-data-[collapsible=icon]:hidden">
                <span className="truncate font-medium">vinu</span>
                <span className="truncate text-xs text-muted-foreground">Local laptop</span>
              </div>
              <div className="group-data-[collapsible=icon]:hidden">
                <ModeToggle />
              </div>
            </div>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  );
}
