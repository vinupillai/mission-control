import { Outlet } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { AppSidebar } from './AppSidebar';
import { AppTopBar } from './AppTopBar';
import { CommandPalette } from '@/components/command/CommandPalette';
import { GlobalFixSheet } from '@/components/shell/GlobalFixSheet';
import { useFocusReturn } from '@/lib/use-focus-return';

/**
 * Shell composition:
 *   ThemeProvider (in main.tsx)
 *     SidebarProvider
 *       AppSidebar
 *       SidebarInset
 *         AppTopBar (sidebar trigger + breadcrumb + ⌘K)
 *         <Outlet />
 *     CommandPalette (mounted at shell scope so ⌘K works on every route)
 */
export function AppShell() {
  const [paletteOpen, setPaletteOpen] = useState(false);
  // Read `?focus=<key>` after every route resolution: scroll to the captured
  // y-position, find the anchor selector, scroll-into-view, pulse it. Mounted
  // once at AppShell scope so every detail page benefits without per-route
  // wiring.
  useFocusReturn();

  // ⌘K — sidebar uses ⌘B internally so the namespaces don't collide.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const cmdK = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k';
      if (cmdK) {
        e.preventDefault();
        setPaletteOpen((open) => !open);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <SidebarProvider>
      <AppSidebar />
      <SidebarInset className="min-w-0 overflow-x-hidden">
        <AppTopBar onOpenPalette={() => setPaletteOpen(true)} />
        <div className="min-w-0 flex-1 overflow-x-hidden px-4 py-6 md:px-6 lg:px-8">
          <div className="mx-auto w-full min-w-0 max-w-7xl space-y-6">
            <Outlet />
          </div>
        </div>
      </SidebarInset>
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
      <GlobalFixSheet />
    </SidebarProvider>
  );
}
