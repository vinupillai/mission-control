// src/server/sync/scheduler.ts

/**
 * Run `worker` immediately and then every `intervalMs` ms. Single-flight: if a
 * run is still in progress when the next tick fires, the new tick is skipped.
 * Errors are logged to stderr and swallowed; the loop continues.
 *
 * @returns A stop function that cancels future ticks.
 */
export function startSyncLoop(
  worker: () => Promise<void>,
  intervalMs: number
): () => void {
  let stopped = false;
  let inFlight = false;

  async function tick(): Promise<void> {
    if (stopped || inFlight) return;
    inFlight = true;
    try {
      await worker();
    } catch (err) {
      console.error('[sync] worker error:', err);
    } finally {
      inFlight = false;
    }
  }

  // First run immediately (microtask) so callers see effects without waiting.
  void tick();

  const handle = setInterval(() => { void tick(); }, intervalMs);

  return () => {
    stopped = true;
    clearInterval(handle);
  };
}
