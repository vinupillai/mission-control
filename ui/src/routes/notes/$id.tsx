import { createFileRoute } from '@tanstack/react-router';
import { RouteStub } from '@/components/shell/RouteStub';

export const Route = createFileRoute('/notes/$id')({
  component: () => (
    <RouteStub path="/notes/$id" label="Note permalink" blurb="Single field-note permalink" />
  ),
});
