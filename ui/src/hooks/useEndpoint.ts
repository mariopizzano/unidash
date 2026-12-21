import { useEffect, useRef, useState } from 'react';

export interface EndpointState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
}

/**
 * Fetches a dedicated endpoint only while its view is active (and again on
 * manual refresh). Consumers compare `generatedAt` with the snapshot and fall
 * back to snapshot data when the endpoint is older.
 */
export function useEndpoint<T>(
  path: string,
  active: boolean,
  refreshNonce: number,
): EndpointState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    setLoading(true);

    void (async () => {
      try {
        const res = await fetch(path, {
          headers: { Accept: 'application/json' },
          cache: 'no-store',
          signal: controller.signal,
        });
        const text = await res.text();
        if (!res.ok) throw new Error(`GET ${path} → HTTP ${res.status}`);
        if (!text) throw new Error(`GET ${path} → empty body`);
        const body = JSON.parse(text) as T;
        if (mounted.current && !controller.signal.aborted) {
          setData(body);
          setError(null);
        }
      } catch (e) {
        if (controller.signal.aborted) return;
        if (mounted.current) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (mounted.current && !controller.signal.aborted) setLoading(false);
      }
    })();

    return () => controller.abort();
  }, [path, active, refreshNonce]);

  return { data, error, loading };
}
