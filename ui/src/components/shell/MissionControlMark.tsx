import { useId } from 'react';
import { cn } from '@/lib/utils';

/**
 * The Mission Control mark — a cool gradient orbit with a warm focal core
 * and a pink rim accent. Geometry mirrors `public/favicon.svg` byte-for-byte
 * so the browser tab and the sidebar always show the same identity.
 *
 * Symbolism:
 *   • Outer orbit ring (blue→teal gradient) = the harness substrate.
 *   • Warm amber core with a dark centre   = the active context window
 *                                              (concentric → depth).
 *   • Pink rim point                       = the agent's current focus /
 *                                              target on the orbit.
 *
 * Each instance gets a unique gradient id (via `useId`) so multiple marks
 * on the same page never collide. */
export function MissionControlMark({
  size = 32,
  className,
  background = true,
}: {
  size?: number;
  className?: string;
  /** Whether to render the rounded-square background. Off when the surface
   *  already provides one (rare — the mark is designed to ride on its own). */
  background?: boolean;
}) {
  const reactId = useId().replace(/:/g, '');
  const ringId = `mc-ring-${reactId}`;
  const coreId = `mc-core-${reactId}`;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      role="img"
      aria-label="Mission Control"
      className={cn('shrink-0', className)}
    >
      <defs>
        <linearGradient id={ringId} x1="2" y1="2" x2="30" y2="30" gradientUnits="userSpaceOnUse">
          <stop offset="0%"   stopColor="#5EA8FF" />
          <stop offset="100%" stopColor="#5EEAD4" />
        </linearGradient>
        <radialGradient id={coreId} cx="50%" cy="50%" r="50%">
          <stop offset="0%"   stopColor="#FFCB6B" />
          <stop offset="100%" stopColor="#FFA53E" />
        </radialGradient>
      </defs>
      {background && (
        <rect
          width="32"
          height="32"
          rx="7"
          className="fill-[#EEF2FF] dark:fill-[#0B0B12]"
        />
      )}
      <circle
        cx="16"
        cy="16"
        r="11"
        fill="none"
        stroke={`url(#${ringId})`}
        strokeWidth={2.6}
        strokeLinecap="round"
      />
      <circle cx="16" cy="16" r="4.2" fill={`url(#${coreId})`} />
      {/* Punch-out core dot uses the same colour as the surrounding bg so it
          reads as a hole in the amber disc in either theme. */}
      <circle
        cx="16"
        cy="16"
        r="1.5"
        className="fill-[#EEF2FF] dark:fill-[#0B0B12]"
      />
      <circle
        cx="24.5"
        cy="7.5"
        r="2.4"
        fill="#FF6B9D"
        className="stroke-[#EEF2FF] dark:stroke-[#0B0B12]"
        strokeWidth={0.7}
      />
    </svg>
  );
}
