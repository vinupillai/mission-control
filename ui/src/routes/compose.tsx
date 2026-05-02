import { createFileRoute } from '@tanstack/react-router';
import { RouteStub } from '@/components/shell/RouteStub';

export const Route = createFileRoute('/compose')({
  component: () => (
    <RouteStub path="/compose" label="Compose" blurb="Task queue composer" />
  ),
});
