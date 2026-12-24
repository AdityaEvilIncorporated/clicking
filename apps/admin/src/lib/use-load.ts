import { useCallback, useEffect, useRef, useState } from 'react';

/** Loads once per change of `load` (keep it stable). An older answer never replaces a newer one. */
export function useLoad<T>(load: () => Promise<T>, initial?: T) {
  const [data, setData] = useState<T | null>(initial ?? null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(initial === undefined);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++latest.current;
    setLoading(true);
    setFailed(false);
    try {
      const result = await load();
      if (mine === latest.current) setData(result);
    } catch {
      if (mine === latest.current) setFailed(true);
    } finally {
      if (mine === latest.current) setLoading(false);
    }
  }, [load]);

  const skipFirst = useRef(initial !== undefined);
  useEffect(() => {
    if (skipFirst.current) {
      skipFirst.current = false;
      return;
    }
    void reload();
  }, [reload]);

  return { data, failed, loading, reload };
}

export function useOffline(): boolean {
  const [offline, setOffline] = useState(
    typeof navigator !== 'undefined' && navigator.onLine === false,
  );
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return offline;
}
