import { createFileRoute } from '@tanstack/react-router';
import { RouteStub } from '@/components/shell/RouteStub';

export const Route = createFileRoute('/cost-detail')({
  component: () => (
    <RouteStub path="/cost-detail" label="Cost detail" blurb="Tokenizer-aware view, stop-token efficiency" />
  ),
});
