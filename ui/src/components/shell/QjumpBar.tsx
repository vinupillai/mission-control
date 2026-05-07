import { Link, useLocation } from '@tanstack/react-router';
import { motion } from 'framer-motion';
import { primaryNav } from '@/lib/routes';
import { cn } from '@/lib/utils';

/**
 * Primary nav strip — exactly 10 links per BUILD_PLAN §3.
 * Active link gets a brass-2 underline; inactive labels stay text-2.
 */
export function QjumpBar() {
  const { pathname } = useLocation();

  return (
    <nav
      aria-label="Primary"
      className="sticky top-[57px] z-30 border-b border-border bg-bg/85 backdrop-blur-md"
    >
      <div className="shell">
        <ul className="-mx-s-2 flex items-stretch overflow-x-auto">
          {primaryNav.map((entry) => {
            const active = pathname === entry.path;
            return (
              <li key={entry.path} className="shrink-0">
                <Link
                  to={entry.path}
                  className={cn(
                    'relative inline-flex items-center px-s-3 py-s-3 text-[13px] transition',
                    active ? 'text-text' : 'text-text-2 hover:text-text',
                  )}
                  aria-current={active ? 'page' : undefined}
                >
                  {entry.label}
                  {active && (
                    <motion.span
                      layoutId="qjump-underline"
                      className="absolute inset-x-s-3 -bottom-px h-px bg-brass-2"
                      transition={{ duration: 0.18, ease: 'easeOut' }}
                    />
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </nav>
  );
}
