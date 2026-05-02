import { createFileRoute } from '@tanstack/react-router';
import { ProjectPage } from '@/components/widgets/ProjectPage';

function Component() {
  const { slug } = Route.useParams();
  return <ProjectPage slug={slug} />;
}

export const Route = createFileRoute('/project/$slug')({
  component: Component,
});
