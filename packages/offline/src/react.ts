import { useEffect, useRef, useSyncExternalStore } from 'react';
import { shownAsOf, subscribeAsOf } from './answers';
import { isOffline, onBackOnline, subscribeConnection } from './connection';

/** True while our server can't be reached. The only place a screen asks this. */
export const useOffline = (): boolean =>
  useSyncExternalStore(subscribeConnection, isOffline, () => false);

/** When what is on screen was last true, while it comes from this computer. */
export function useAsOf(): number | null {
  return useSyncExternalStore(subscribeAsOf, shownAsOf, () => null);
}

/** Runs `back` when the server can be reached again, for a page to load what changed. */
export function useBackOnline(back: () => void): void {
  const latest = useRef(back);
  latest.current = back;
  useEffect(() => onBackOnline(() => latest.current()), []);
}
