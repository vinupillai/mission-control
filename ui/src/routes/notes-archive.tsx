import { createFileRoute } from '@tanstack/react-router';
import { NotesArchivePage } from '@/components/widgets/NotesArchivePage';

export const Route = createFileRoute('/notes-archive')({
  component: NotesArchivePage,
});
