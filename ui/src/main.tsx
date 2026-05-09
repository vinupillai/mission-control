import React from 'react';
import ReactDOM from 'react-dom/client';
import { RouterProvider, createRouter } from '@tanstack/react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@/lib/theme-provider';
import { Toaster } from '@/components/ui/sonner';
import { EventStreamGateway } from '@/hooks/useEventStream';
import { routeTree } from './routeTree.gen';
import './globals.css';

const router = createRouter({ routeTree, defaultPreload: 'intent' });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Data is considered stale after 30s — controls whether navigation
      // back to a surface triggers a fresh fetch. Kept tight so re-entries
      // get up-to-date numbers.
      staleTime: 30_000,
      // Background polling cadence — quadrupled from 30s to 120s. The
      // 30s default caused observed scroll-jump-while-idle as data-shape
      // changes on every tick caused content height to shift under the
      // user's viewport. Per-hook overrides (e.g. live cockpit's tighter
      // cadence) still take precedence; this only affects hooks without
      // explicit refetchInterval.
      refetchInterval: 120_000,
      refetchOnWindowFocus: false,
    },
  },
});

const root = document.getElementById('root');
if (!root) throw new Error('Root element missing — index.html#root');

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <ThemeProvider defaultTheme="dark" storageKey="mc:theme">
      <QueryClientProvider client={queryClient}>
        {/* SSE gateway — opens a single connection to the server's
            event stream and patches the React Query cache as payloads
            arrive. Replaces polling for live-driven surfaces. */}
        <EventStreamGateway />
        <RouterProvider router={router} />
        <Toaster richColors closeButton />
      </QueryClientProvider>
    </ThemeProvider>
  </React.StrictMode>,
);
