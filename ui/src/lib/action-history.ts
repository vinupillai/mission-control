/**
 * Tracks "actions the user already tried" per session, with a cooldown
 * window. Used by SmartAlert and GlobalAlertFlyin to filter out actions
 * the user has just clicked — so they don't get the same recommendation
 * (or the same alternative) two minutes after they tried it.
 *
 * Storage: localStorage so it survives page refresh and tab switches.
 * Keyed by sessionId+actionKind. Entries auto-expire on read past their
 * cooldown.
 *
 * Why this matters (the user's exact pain): they clicked "Inspect per-tool
 * latency" → went to /context/degradation. Came back. Same alert offered
 * "Inspect per-tool latency" again. The system should know they've already
 * tried that and either omit it or replace it with the next-best action.
 */

import type { AlertActionKind } from './cockpit-recommend';

const STORAGE_KEY = 'mc:action-history.v1';
const COOLDOWN_MS = 5 * 60_000;  // 5 minutes per action per session

type Entry = { sessionId: string; kind: AlertActionKind; takenAt: number };

function readAll(): Entry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

function writeAll(entries: Entry[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // localStorage may be disabled — silently degrade
  }
}

function now(): number { return Date.now(); }

export function recordActionTaken(sessionId: string, kind: AlertActionKind): void {
  if (!sessionId) return;
  const fresh = readAll().filter((e) => now() - e.takenAt < COOLDOWN_MS);
  fresh.push({ sessionId, kind, takenAt: now() });
  writeAll(fresh);
  // Notify listeners (the recently-taken hook below subscribes via storage events).
  window.dispatchEvent(new CustomEvent<void>('mc:action-history-changed'));
}

export function recentlyTaken(sessionId: string): Set<AlertActionKind> {
  const fresh = readAll().filter((e) => now() - e.takenAt < COOLDOWN_MS && e.sessionId === sessionId);
  return new Set(fresh.map((e) => e.kind));
}

export function clearRecentlyTaken(sessionId: string): void {
  const fresh = readAll().filter((e) => e.sessionId !== sessionId);
  writeAll(fresh);
  window.dispatchEvent(new CustomEvent<void>('mc:action-history-changed'));
}

/** Subscribe to changes. Returns unsubscribe fn. */
export function onActionHistoryChange(cb: () => void): () => void {
  const handler = () => cb();
  window.addEventListener('mc:action-history-changed', handler);
  // Cross-tab sync: storage event fires in OTHER tabs when localStorage changes.
  window.addEventListener('storage', handler);
  return () => {
    window.removeEventListener('mc:action-history-changed', handler);
    window.removeEventListener('storage', handler);
  };
}
