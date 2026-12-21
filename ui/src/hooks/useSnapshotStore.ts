import { useCallback, useEffect, useRef, useState } from 'react';
import type { HealthResponse, Snapshot } from '../types';

export type StreamMode = 'connecting' | 'sse' | 'polling' | 'offline';

const POLL_MS = 10_000;
const WATCHDOG_MS = 15_000;
const SILENCE_MS = 40_000;

export interface SnapshotStore {
  snapshot: Snapshot | null;
  health: HealthResponse | null;
  healthStatus: number | null;
  mode: StreamMode;
  error: string | null;
  loading: boolean;
  lastUpdate: number | null;
  refresh: () => Promise<boolean>;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function isSnapshot(value: unknown): value is Snapshot {
  if (typeof value !== 'object' || value === null) return false;
  const s = value as Partial<Snapshot>;
  return (
    typeof s.generatedAt === 'string' &&
    Array.isArray(s.resources) &&
    Array.isArray(s.tasks) &&
    Array.isArray(s.findings) &&
    typeof s.partial === 'boolean' &&
    typeof s.stats === 'object' &&
    s.stats !== null &&
    typeof s.schemaVersion === 'number'
  );
}

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) throw new Error(`HTTP ${res.status} with an empty body`);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`HTTP ${res.status}: response is not JSON`);
  }
}

/**
 * Primary data channel: GET /api/v1/snapshot for the first paint, then the SSE
 * stream /api/v1/events. If the stream cannot deliver, the hook polls the
 * snapshot every 10 s and says so in `mode`.
 */
export function useSnapshotStore(): SnapshotStore {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthStatus, setHealthStatus] = useState<number | null>(null);
  const [mode, setMode] = useState<StreamMode>('connecting');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [lastUpdate, setLastUpdate] = useState<number | null>(null);

  const inFlight = useRef(false);
  const lastEventAt = useRef(0);
  const pollTimer = useRef<number | null>(null);
  const sourceRef = useRef<EventSource | null>(null);
  const mounted = useRef(true);

  const apply = useCallback((raw: unknown) => {
    if (!isSnapshot(raw)) {
      setError('The API returned a payload that does not match schema v2');
      return false;
    }
    if (raw.schemaVersion !== 2) {
      setError(`Unsupported schemaVersion ${String(raw.schemaVersion)}; this dashboard implements v2`);
      return false;
    }
    setSnapshot(raw);
    setLastUpdate(Date.now());
    setError(null);
    setLoading(false);
    return true;
  }, []);

  const fetchSnapshot = useCallback(async (): Promise<boolean> => {
    if (inFlight.current) return true;
    inFlight.current = true;
    try {
      const res = await fetch('/api/v1/snapshot', {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
      const body = await readJson(res);
      if (!res.ok) {
        throw new Error(`GET /api/v1/snapshot → HTTP ${res.status}`);
      }
      return apply(body);
    } catch (e) {
      if (mounted.current) setError(errorMessage(e));
      return false;
    } finally {
      inFlight.current = false;
      if (mounted.current) setLoading(false);
    }
  }, [apply]);

  const fetchHealth = useCallback(async () => {
    try {
      const res = await fetch('/health', {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
      // 503 still carries a valid payload: one required source is down.
      const body = await readJson(res);
      if (typeof body === 'object' && body !== null) {
        if (mounted.current) {
          setHealth(body as HealthResponse);
          setHealthStatus(res.status);
        }
      }
    } catch {
      // /health is advisory; the snapshot stays usable without it. Drop the
      // stale status so a previous 503 does not outlive the connection.
      if (mounted.current) setHealthStatus(null);
    }
  }, []);

  const refresh = useCallback(async (): Promise<boolean> => {
    setLoading(true);
    const [snap] = await Promise.allSettled([fetchSnapshot(), fetchHealth()]);
    return snap.status === 'fulfilled' && snap.value === true;
  }, [fetchSnapshot, fetchHealth]);

  const stopPolling = useCallback(() => {
    if (pollTimer.current !== null) {
      window.clearInterval(pollTimer.current);
      pollTimer.current = null;
    }
  }, []);

  const startPolling = useCallback(
    (_reason: string) => {
      setMode('polling');
      if (pollTimer.current !== null) return;
      // The reason is surfaced by the polling banner, not as a refresh error.
      pollTimer.current = window.setInterval(() => {
        void fetchSnapshot();
        void fetchHealth();
      }, POLL_MS);
    },
    [fetchHealth, fetchSnapshot],
  );

  useEffect(() => {
    mounted.current = true;
    void refresh();

    let source: EventSource | null = null;
    if (typeof EventSource === 'undefined') {
      startPolling('EventSource is not available; polling /api/v1/snapshot');
    } else {
      try {
        source = new EventSource('/api/v1/events');
        sourceRef.current = source;

        source.addEventListener('snapshot', (event) => {
          const message = event as MessageEvent<string>;
          lastEventAt.current = Date.now();
          try {
            const parsed: unknown = JSON.parse(message.data);
            if (apply(parsed)) {
              setMode('sse');
              stopPolling();
            }
          } catch (e) {
            setError(`Invalid snapshot event: ${errorMessage(e)}`);
            startPolling('The event stream is malformed; falling back to polling');
          }
        });

        source.addEventListener('open', () => {
          // A reconnect can hide events: resync once from the plain endpoint.
          void fetchSnapshot();
          void fetchHealth();
        });

        source.addEventListener('error', () => {
          if (!mounted.current) return;
          startPolling('The event stream is unavailable; polling /api/v1/snapshot every 10 s');
          if (source && source.readyState === EventSource.CLOSED) {
            source.close();
          }
        });
      } catch (e) {
        setError(errorMessage(e));
        startPolling('The event stream failed to start; polling /api/v1/snapshot');
      }
    }

    const watchdog = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (Date.now() - lastEventAt.current > SILENCE_MS) {
        if (mode !== 'polling') startPolling('No snapshot event for 40 s; falling back to polling');
        void fetchHealth();
      }
    }, WATCHDOG_MS);

    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void fetchSnapshot();
        void fetchHealth();
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      mounted.current = false;
      clearInterval(watchdog);
      stopPolling();
      document.removeEventListener('visibilitychange', onVisible);
      if (sourceRef.current) {
        sourceRef.current.close();
        sourceRef.current = null;
      }
    };
    // The stream is opened once; refresh/fetch callbacks are stable enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { snapshot, health, healthStatus, mode, error, loading, lastUpdate, refresh };
}
