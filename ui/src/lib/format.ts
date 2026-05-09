/**
 * Formatting rules (project-wide DNA):
 *  - currencies (auto-tier):
 *      < $10K   → '$ 6,591.54'   (locale grouping, 2 decimals)
 *      < $1M    → '$ 171.38 K'   (compact, 2 decimals)
 *      < $1B    → '$ 2.09 M'
 *      else     → '$ 2.09 B'
 *    Auto-tiering avoids 7-digit values wrapping inside narrow stat
 *    boxes / hero columns. Use `formatCostExact` for audit/receipt
 *    surfaces where the user is reconciling line-items and needs the
 *    full figure with no compaction.
 *  - durations + relative time: 2 decimals + space + unit  →  '12.00 min'
 *  - tokens (multiplier suffix): 2 decimals + space + suffix  →  '3.79 B'
 *  - percent: 1 decimal + '%'  →  '97.4%' (kept compact)
 *  - counts: locale grouping, no decimals  →  '1,234'
 */

export function formatTokens(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)} B`;
  if (n >= 1_000_000)     return `${(n / 1_000_000).toFixed(2)} M`;
  if (n >= 1_000)         return `${(n / 1_000).toFixed(2)} k`;
  return n.toLocaleString();
}

/** Auto-tiering currency formatter. Compacts above $10K so 6+ digit
 *  values never wrap inside narrow stat boxes. Negative values are
 *  preserved with a leading '−' (minus, not hyphen). */
export function formatCost(usd: number): string {
  if (!Number.isFinite(usd)) return '$ —';
  const sign = usd < 0 ? '−' : '';
  const abs = Math.abs(usd);
  if (abs >= 1_000_000_000) return `${sign}$ ${(abs / 1_000_000_000).toFixed(2)} B`;
  if (abs >= 1_000_000)     return `${sign}$ ${(abs / 1_000_000).toFixed(2)} M`;
  if (abs >= 10_000)        return `${sign}$ ${(abs / 1_000).toFixed(2)} K`;
  return `${sign}$ ${abs.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Full-precision currency — for audit logs, receipts, ledger rows
 *  where the user is reconciling exact figures. Use `formatCost` for
 *  every KPI / hero / stat-box; this only for cost-of-record surfaces. */
export function formatCostExact(usd: number): string {
  if (!Number.isFinite(usd)) return '$ —';
  const sign = usd < 0 ? '−' : '';
  const abs = Math.abs(usd);
  return `${sign}$ ${abs.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Fraction (0..1) → '97.4%'. */
export function formatPercent(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

/** Already-a-percent number (0..N) → '158.1%'. */
export function formatPercentRaw(pct: number): string {
  return `${pct.toFixed(1)}%`;
}

export function formatCount(n: number): string {
  return n.toLocaleString();
}

/** Count with plural-aware unit suffix — "5,276 calls" / "1 call". Use this
 *  whenever a bare number would lose meaning (most StatBox values, KPI tiles). */
export function formatCountUnit(n: number, singular: string, plural?: string): string {
  return `${formatCount(n)} ${n === 1 ? singular : (plural ?? singular + 's')}`;
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms == null) return '—';
  if (ms < 1000) return `${ms.toFixed(2)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(2)} s`;
  const m = s / 60;
  if (m < 60) return `${m.toFixed(2)} min`;
  const h = m / 60;
  return `${h.toFixed(2)} hr`;
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '—';
  const sec = (Date.now() - t) / 1000;
  if (sec < 60) return `${sec.toFixed(2)} s ago`;
  if (sec < 3600) return `${(sec / 60).toFixed(2)} min ago`;
  if (sec < 86400) return `${(sec / 3600).toFixed(2)} hr ago`;
  return `${(sec / 86400).toFixed(2)} d ago`;
}

export function shortCwd(cwd: string | null | undefined): string {
  if (!cwd) return '—';
  return cwd.replace(/^\/Users\/[^/]+/, '~');
}
