import { createFileRoute } from '@tanstack/react-router';
import { RouteStub } from '@/components/shell/RouteStub';

export const Route = createFileRoute('/scan')({
  component: () => (
    <RouteStub path="/scan" label="Scan" blurb="Intelligence scan — 4-category gem queue" />
  ),
});
