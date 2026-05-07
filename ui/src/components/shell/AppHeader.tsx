import { Link } from '@tanstack/react-router';
import { Search, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

type Props = {
  onOpenPalette?: () => void;
};

export function AppHeader({ onOpenPalette }: Props) {
  return (
    <header className="sticky top-0 z-40 border-b border-border bg-bg/85 backdrop-blur-md">
      <div className="shell flex items-center justify-between gap-s-4 py-s-4">
        <Link
          to="/today"
          className="group flex items-center gap-s-3"
          aria-label="Mission Control — back to Today"
        >
          <Brand />
          <div className="hidden sm:flex flex-col leading-none">
            <span className="kicker text-text-2 group-hover:text-text-2/90">Mission Control</span>
            <span className="text-[13px] text-text-3 mt-1">Practice diary</span>
          </div>
        </Link>

        <div className="flex items-center gap-s-3">
          <button
            type="button"
            onClick={onOpenPalette}
            className={cn(
              'group inline-flex items-center gap-s-3 rounded-md border border-border bg-surface',
              'px-s-3 py-s-2 text-sm text-text-3 transition',
              'hover:border-border-2 hover:text-text-2 focus-visible:border-brass-2/60',
            )}
          >
            <Search className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden md:inline">Jump to anything</span>
            <kbd
              className={cn(
                'ml-s-2 hidden md:inline-flex items-center gap-0.5 rounded border border-border-2/80',
                'bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-text-3',
              )}
            >
              <span aria-hidden>⌘</span>K
            </kbd>
          </button>

          <AccountChip />
        </div>
      </div>
    </header>
  );
}

function Brand() {
  return (
    <span
      aria-hidden
      className="relative inline-flex h-8 w-8 items-center justify-center rounded-md border border-border-2 bg-surface"
    >
      <span className="absolute inset-1 rounded-sm border border-brass-2/45" />
      <span className="relative h-1.5 w-1.5 rounded-full bg-brass-2" />
    </span>
  );
}

function AccountChip() {
  return (
    <button
      type="button"
      className={cn(
        'inline-flex items-center gap-s-2 rounded-md border border-border bg-surface',
        'px-s-3 py-s-2 text-sm text-text-2 transition',
        'hover:border-border-2 hover:text-text focus-visible:border-brass-2/60',
      )}
    >
      <span className="h-5 w-5 rounded-full bg-surface-2 ring-1 ring-border-2/80" aria-hidden />
      <span className="hidden md:inline text-[13px]">vinu</span>
      <ChevronDown className="h-3 w-3 text-text-3" aria-hidden />
    </button>
  );
}
