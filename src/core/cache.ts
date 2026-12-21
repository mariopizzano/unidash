interface Entry {
  value?: unknown;
  at: number;
  loading?: Promise<unknown>;
}

/**
 * TTL cache with single-flight: if a request arrives while a load is in
 * progress, it joins that promise instead of duplicating the API call.
 */
export class TtlCache {
  private readonly entries = new Map<string, Entry>();

  async get<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const cur = this.entries.get(key);

    if (cur && cur.value !== undefined && now - cur.at < ttlMs) {
      return cur.value as T;
    }
    if (cur?.loading) {
      return (await cur.loading) as T;
    }

    const entry: Entry = cur ?? { at: 0 };
    const promise = load().then(
      (value) => {
        entry.value = value;
        entry.at = Date.now();
        entry.loading = undefined;
        return value;
      },
      (err: unknown) => {
        entry.loading = undefined;
        // never cache failures: the next cycle retries
        throw err;
      },
    );
    entry.loading = promise;
    this.entries.set(key, entry);
    return (await promise) as T;
  }

  /** Value even if expired: used as fallback when the API is down. */
  stale<T>(key: string): T | undefined {
    return this.entries.get(key)?.value as T | undefined;
  }

  invalidate(key?: string): void {
    if (key) this.entries.delete(key);
    else this.entries.clear();
  }
}
