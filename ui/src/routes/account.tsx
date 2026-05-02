import { createFileRoute } from '@tanstack/react-router';
import { RouteStub } from '@/components/shell/RouteStub';

export const Route = createFileRoute('/account')({
  component: () => (
    <RouteStub path="/account" hub="system" label="Account" blurb="Profile, version, workspace paths, danger zone" />
  ),
});
