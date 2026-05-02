import { Moon, Sun, Laptop } from 'lucide-react';
import { toast } from 'sonner';
import { useTheme } from '@/lib/theme-provider';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

export function ModeToggle() {
  const { theme, setTheme } = useTheme();

  function pick(next: 'light' | 'dark' | 'system') {
    setTheme(next);
    toast.success(`Theme set to ${next === 'system' ? 'system' : next}`, {
      description: next === 'system' ? 'Following OS preference' : undefined,
      duration: 2200,
    });
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="icon" className="h-8 w-8" aria-label="Toggle theme">
          <Sun className="h-[1.1rem] w-[1.1rem] scale-100 rotate-0 transition-all dark:scale-0 dark:-rotate-90" />
          <Moon className="absolute h-[1.1rem] w-[1.1rem] scale-0 rotate-90 transition-all dark:scale-100 dark:rotate-0" />
          <span className="sr-only">Toggle theme</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => pick('light')}>
          <Sun /> Light {theme === 'light' && <span className="ml-auto text-xs text-muted-foreground">·</span>}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => pick('dark')}>
          <Moon /> Dark {theme === 'dark' && <span className="ml-auto text-xs text-muted-foreground">·</span>}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => pick('system')}>
          <Laptop /> System {theme === 'system' && <span className="ml-auto text-xs text-muted-foreground">·</span>}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
