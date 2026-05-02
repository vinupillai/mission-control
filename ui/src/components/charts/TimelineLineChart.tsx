import { useMemo } from 'react';

export type TimelinePoint = { date: string; value: number };
export type TimelineMarker = { date: string; label: string };

/**
 * Single-series line + dashed install markers. Used by the Charter deep
 * route to plot 30d pain firing density with vertical dashes where a primitive
 * was installed. Chart-1 fills the area under the line; chart-5 dashes mark
 * the install events. Empty series shows an italic placeholder.
 */
export function TimelineLineChart({
  series,
  markers = [],
  height = 160,
}: {
  series: TimelinePoint[];
  markers?: TimelineMarker[];
  height?: number;
}) {
  const { path, areaPath, x, max, dates } = useMemo(() => {
    if (series.length === 0) {
      return { path: '', areaPath: '', x: () => 0, max: 0, dates: [] as string[] };
    }
    const max = Math.max(...series.map((s) => s.value), 1);
    const x = (i: number) => (i / Math.max(series.length - 1, 1)) * 100;
    const y = (v: number) => height - (v / max) * height;
    const path = series.map((s, i) => `${i === 0 ? 'M' : 'L'} ${x(i)} ${y(s.value)}`).join(' ');
    const areaPath = `${path} L 100 ${height} L 0 ${height} Z`;
    return { path, areaPath, x, max, dates: series.map((s) => s.date) };
  }, [series, height]);

  if (series.length === 0) {
    return (
      <div
        className="flex items-center justify-center text-[10px] italic text-muted-foreground"
        style={{ height }}
      >
        no pain in this cell
      </div>
    );
  }

  return (
    <svg viewBox={`0 0 100 ${height}`} className="w-full" preserveAspectRatio="none">
      <path d={areaPath} className="fill-chart-1/15" />
      <path
        d={path}
        className="fill-none stroke-chart-1"
        strokeWidth={1.5}
        vectorEffect="non-scaling-stroke"
      />
      {markers.map((m) => {
        const idx = dates.indexOf(m.date);
        if (idx < 0) return null;
        return (
          <line
            key={m.date}
            x1={x(idx)}
            y1={0}
            x2={x(idx)}
            y2={height}
            className="stroke-chart-5/60"
            strokeWidth={1}
            strokeDasharray="2,2"
            vectorEffect="non-scaling-stroke"
          />
        );
      })}
      <title>{`peak ${max} fires/day across ${series.length} days`}</title>
    </svg>
  );
}
