import { createFileRoute, Outlet } from '@tanstack/react-router';

// Layout-only parent. The hub UI lives in engineer-360.index.tsx; the
// detail page lives in engineer-360.$id.tsx. The Outlet picks whichever
// child route matches the current URL — without it, children silently
// don't render.
export const Route = createFileRoute('/engineer-360')({
  component: () => <Outlet />,
});
