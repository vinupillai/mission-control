import { createFileRoute } from '@tanstack/react-router';
import { RouteStub } from '@/components/shell/RouteStub';

export const Route = createFileRoute('/author')({
  component: () => (
    <RouteStub path="/author" label="Authoring" blurb="Technique authoring with SQL editor" />
  ),
});
