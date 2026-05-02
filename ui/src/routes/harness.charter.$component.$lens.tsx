import { createFileRoute } from '@tanstack/react-router';
import { CharterDeepRoute } from '@/components/widgets/charter/CharterDeepRoute';

function Component() {
  const { component, lens } = Route.useParams();
  return <CharterDeepRoute component={component} lens={lens} />;
}

export const Route = createFileRoute('/harness/charter/$component/$lens')({
  component: Component,
});
