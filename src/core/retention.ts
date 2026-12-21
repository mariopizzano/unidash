import type { BackupUsage, Resource, Snapshot, VerifyState } from './types.js';
import { isGuest } from './types.js';
import type { CoverageConfig } from './config.js';

const DAY = 86_400_000;

export interface RetentionGuestSource {
  key: string;
  label: string;
  failureDomain: string;
  copies: number;
  lastAt: number | null;
  fresh: boolean;
  verifyState?: VerifyState;
}

export interface RetentionGuest {
  uid: string;
  source: string;
  vmid: number | null;
  name: string;
  kind: string;
  status: string;
  state: string;
  newestAt: number | null;
  ageDays: number | null;
  copies: { total: number; fresh: number };
  sources: RetentionGuestSource[];
  verifyState?: VerifyState;
}

export interface RetentionSource {
  key: string;
  label: string;
  failureDomain: string;
  guests: number;
  copies: number;
  lastAt: number | null;
}

export interface RetentionReport {
  generatedAt: string;
  policy: { maxAgeDays: number; minFailureDomains: number };
  summary: {
    guests: number;
    redundant: number;
    single: number;
    stale: number;
    missing: number;
    oldestAgeDays: number | null;
    newestAgeDays: number | null;
    orphans: number;
  };
  guests: RetentionGuest[];
  sources: RetentionSource[];
  datastores: BackupUsage[];
}

/** Pure retention report built from the current snapshot. */
export function buildRetentionReport(
  snapshot: Snapshot,
  coverage: CoverageConfig,
  now: number = Date.now(),
): RetentionReport {
  const guests = snapshot.resources.filter((r) => isGuest(r) && !r.template);
  const sourceMap = new Map<string, { guests: Set<string>; copies: number; lastAt: number | null }>();

  const rows: RetentionGuest[] = guests.map((resource) => {
    const backup = resource.backup;
    const sources: RetentionGuestSource[] = (backup?.sources ?? []).map((source) => ({
      key: source.key,
      label: source.label,
      failureDomain: source.failureDomain,
      copies: source.copies,
      lastAt: source.lastAt,
      fresh: source.fresh,
      ...(source.verifyState ? { verifyState: source.verifyState } : {}),
    }));

    let total = 0;
    let fresh = 0;
    const verified = sources.find((s) => s.fresh && s.verifyState);
    for (const source of sources) {
      total += source.copies;
      if (source.fresh) fresh += source.copies;

      const aggregate = sourceMap.get(source.key) ?? {
        guests: new Set<string>(),
        copies: 0,
        lastAt: null,
      };
      aggregate.guests.add(resource.uid);
      aggregate.copies += source.copies;
      if (source.lastAt !== null) {
        aggregate.lastAt =
          aggregate.lastAt === null ? source.lastAt : Math.max(aggregate.lastAt, source.lastAt);
      }
      sourceMap.set(source.key, aggregate);
    }

    const newestAt = backup?.newestAt ?? null;
    return {
      uid: resource.uid,
      source: resource.source,
      vmid: resource.vmid ?? null,
      name: resource.name,
      kind: resource.kind,
      status: resource.status,
      state: backup?.state ?? 'missing',
      newestAt,
      ageDays: newestAt === null ? null : Math.max(0, Math.round((now - newestAt) / DAY)),
      copies: { total, fresh },
      sources,
      ...(verified?.verifyState ? { verifyState: verified.verifyState } : {}),
    };
  });

  const ages = rows.map((r) => r.ageDays).filter((v): v is number => v !== null);

  const sources: RetentionSource[] = Array.from(sourceMap.entries())
    .map(([key, value]) => {
      const first = rows
        .flatMap((r) => r.sources)
        .find((s) => s.key === key);
      return {
        key,
        label: first?.label ?? key,
        failureDomain: first?.failureDomain ?? key,
        guests: value.guests.size,
        copies: value.copies,
        lastAt: value.lastAt,
      };
    })
    .sort((a, b) => a.key.localeCompare(b.key));

  return {
    generatedAt: snapshot.generatedAt,
    policy: {
      maxAgeDays: coverage.maxAgeDays,
      minFailureDomains: coverage.minFailureDomains,
    },
    summary: {
      guests: rows.length,
      ...snapshot.stats.coverage,
      oldestAgeDays: ages.length > 0 ? Math.max(...ages) : null,
      newestAgeDays: ages.length > 0 ? Math.min(...ages) : null,
      orphans: snapshot.orphans.length,
    },
    guests: rows.sort(
      (a, b) => (a.vmid ?? Number.MAX_SAFE_INTEGER) - (b.vmid ?? Number.MAX_SAFE_INTEGER),
    ),
    sources,
    datastores: snapshot.stats.backupUsage,
  };
}

/** Convenience for the API: a guest resource is relevant when it is a guest. */
export function isRetentionGuest(resource: Resource): boolean {
  return isGuest(resource) && !resource.template;
}
