import { createFileRoute } from '@tanstack/react-router';
import { RouteStub } from '@/components/shell/RouteStub';

export const Route = createFileRoute('/decision/$id')({
  component: () => (
    <RouteStub path="/decision/$id" label="Decision" blurb="HITL response — live waiting timer + why-now" />
  ),
});
