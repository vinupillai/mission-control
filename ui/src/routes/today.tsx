import { createFileRoute } from '@tanstack/react-router';
import { RouteStub } from '@/components/shell/RouteStub';

export const Route = createFileRoute('/today')({
  component: () => (
    <RouteStub path="/today" hub="today" label="Today" blurb="Daily landing — what changed, what to do" />
  ),
});
