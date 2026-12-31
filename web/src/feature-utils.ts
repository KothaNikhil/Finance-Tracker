import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

/** Matches the `max-width: 719px` phone breakpoint in styles.css. */
export const PHONE_MEDIA = '(max-width: 719px)';
/** Below the 1200px desktop breakpoint the detail panel overlays the page instead of docking. */
export const PANEL_OVERLAY_MEDIA = '(max-width: 1199px)';

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback((notify: () => void) => {
    const list = window.matchMedia(query);
    list.addEventListener('change', notify);
    return () => list.removeEventListener('change', notify);
  }, [query]);
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => false);
}

/** Resolves on a new task, so the browser can paint and handle input between steps of long work. */
export function yieldToBrowser(): Promise<void> {
  // scheduler.yield() resumes ahead of other queued work and isn't slowed like timers in hidden tabs.
  const { scheduler } = globalThis as { scheduler?: { yield?: () => Promise<void> } };
  if (scheduler?.yield) return scheduler.yield();
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function useDatabaseRevision(): number {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const onChange = () => setRevision((value) => value + 1);
    window.addEventListener('finance-db-change', onChange);
    return () => window.removeEventListener('finance-db-change', onChange);
  }, []);
  return revision;
}

export function moveItem<T extends { id: number }>(items: T[], id: number, offset: -1 | 1): T[] {
  const from = items.findIndex((item) => item.id === id);
  const to = from + offset;
  if (from < 0 || to < 0 || to >= items.length) return items;
  const next = [...items];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

export const fmtCount = (value: number) => value.toLocaleString('en-IN');

export function inr(paise: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(paise / 100);
}
