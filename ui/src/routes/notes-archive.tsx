import { createFileRoute } from '@tanstack/react-router';
import { RouteStub } from '@/components/shell/RouteStub';

export const Route = createFileRoute('/notes-archive')({
  component: () => (
    <RouteStub path="/notes-archive" label="Notes archive" blurb="47 entries — TOC for field-notes" />
  ),
});
