import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { devEnabledDocks } from '../dev-docks';
import { draftKeeper } from './draft-keeper';
import { fetchEnabledDocks } from '../lib/clinic-api';
import {
  ConsultApiError,
  fetchConsultQueue,
  fetchConsultWorkspace,
  type ConsultQueueItemDto,
  type ConsultWorkspaceDto,
} from '../lib/consult-api';

export type ConsultLoad =
  | { state: 'loading' }
  | { state: 'failed'; message: string }
  /** null: nobody is with the doctor. */
  | { state: 'ready'; workspace: ConsultWorkspaceDto | null };

const LOADING: ConsultLoad = { state: 'loading' };

/** The visit in the address, or the active one. Loading a visit never waits for the queue. */
export function useConsultLoad(
  encounterId: string | null,
  initial: ConsultWorkspaceDto | null | undefined,
) {
  const preloaded = initial !== undefined;
  const [load, setLoad] = useState<ConsultLoad>(
    preloaded ? { state: 'ready', workspace: initial } : LOADING,
  );
  const [shownFor, setShownFor] = useState(encounterId);
  const [attempt, setAttempt] = useState(0);
  // Another visit was opened: take the old patient off the screen in the same render.
  if (shownFor !== encounterId) {
    setShownFor(encounterId);
    if (!preloaded) setLoad(LOADING);
  }

  useEffect(() => {
    if (preloaded) return;
    let current = true;
    setLoad(LOADING);
    // A draft still being saved must be in the answer.
    const loaded = draftKeeper.settled(encounterId).then(() => fetchConsultWorkspace(encounterId));
    loaded.then(
      (workspace) => {
        if (current) setLoad({ state: 'ready', workspace });
      },
      (err: unknown) => {
        const message =
          err instanceof ConsultApiError ? err.message : 'Check the internet and try again.';
        if (current) setLoad({ state: 'failed', message });
      },
    );
    return () => {
      current = false;
    };
  }, [encounterId, preloaded, attempt]);

  return { load, retry: useCallback(() => setAttempt((n) => n + 1), []) };
}

/** Today's queue for the whole clinic, so it stays on the page between patients. */
export function useConsultQueue(
  encounterId: string | null,
  initial: ConsultQueueItemDto[] | undefined,
  preloaded: boolean,
) {
  const [items, setItems] = useState<ConsultQueueItemDto[]>(initial ?? []);
  const refresh = useCallback(() => {
    // The list is a help, not the visit: keep the last one if it can't be refreshed.
    void fetchConsultQueue()
      .then(setItems)
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!preloaded) refresh();
  }, [preloaded, refresh, encounterId]);
  return { items, refresh };
}

/** While no patient is open, the page hears of each token given, so that "who is next" is true. */
export function useQueueNews(listen: boolean, onNews: () => void) {
  useEffect(() => {
    if (!listen || typeof EventSource === 'undefined') return;
    const source = new EventSource('/api/realtime/stream');
    source.addEventListener('queue.updated', onNews);
    source.addEventListener('realtime.resync', onNews);
    return () => source.close();
  }, [listen, onNews]);
}

/** The clinic's docks, from the caller, the dev switch or the server. */
export function useConsultDocks(given: readonly string[] | undefined, preloaded: boolean) {
  const [loaded, setLoaded] = useState<readonly string[]>(devEnabledDocks);
  const mustAsk = given === undefined && !preloaded && loaded.length === 0;
  useEffect(() => {
    if (!mustAsk) return;
    let current = true;
    void fetchEnabledDocks()
      .then((docks) => {
        if (current) setLoaded(docks);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [mustAsk]);
  return given ?? loaded;
}

function subscribeOnline(onChange: () => void): () => void {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

/** Another patient's prescription could not be saved yet, and waits in this page. */
export function useOthersUnsaved(encounterId: string | null): boolean {
  return useSyncExternalStore(
    draftKeeper.subscribe,
    () => draftKeeper.othersFailed(encounterId),
    () => false,
  );
}

export function useOffline(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => !navigator.onLine,
    () => false,
  );
}
