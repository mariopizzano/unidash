import type {
  BackupEntry,
  BackupSource,
  BackupState,
  BackupStateSource,
  CoverageCounts,
  CoverageState,
  Resource,
} from './types.js';
import { backupEntryKey, isGuest } from './types.js';
import type { CoverageConfig, CoverageLink } from './config.js';

const DAY = 86_400_000;

export interface CoverageInput {
  guests: Resource[];
  sources: BackupSource[];
  config: CoverageConfig;
  now?: number;
}

export interface CoverageResult {
  states: Map<string, BackupState>;
  counts: CoverageCounts;
  /** PBS sources not referenced by any link: their copies cannot be attributed */
  unlinked: BackupSource[];
}

/** Extracts the instance id from a source key ("pbs-lab/local" -> "pbs-lab"). */
export function sourceOwner(key: string): string {
  const i = key.indexOf('/');
  return i >= 0 ? key.slice(0, i) : key;
}

function sourceStore(key: string): string {
  const i = key.indexOf('/');
  return i >= 0 ? key.slice(i + 1) : '';
}

function appliesTo(source: BackupSource, guest: Resource, links: CoverageLink[]): boolean {
  if (source.ownerType === 'pve') {
    return source.key.startsWith(`${guest.source}/`);
  }
  const owner = sourceOwner(source.key);
  const store = sourceStore(source.key);
  return links.some(
    (l) =>
      l.pve === guest.source &&
      l.pbs === owner &&
      (!l.datastores || l.datastores.length === 0 || l.datastores.includes(store)),
  );
}

function computeState(
  guest: Resource,
  sources: BackupSource[],
  config: CoverageConfig,
  now: number,
): BackupState {
  const key = backupEntryKey(guest.vmid ?? 0);
  const entries: BackupStateSource[] = [];
  const domains = new Set<string>();
  let newestAt: number | null = null;

  if (guest.vmid !== undefined) {
    for (const source of sources) {
      const entry = source.entries.get(key);
      if (!entry) continue;

      const fresh =
        config.maxAgeDays === 0 ||
        (entry.lastAt !== null && now - entry.lastAt <= config.maxAgeDays * DAY);
      const domain = config.failureDomains[source.key] ?? source.failureDomain;
      if (fresh) domains.add(domain);

      if (entry.lastAt !== null) {
        newestAt = newestAt === null ? entry.lastAt : Math.max(newestAt, entry.lastAt);
      }

      entries.push({
        key: source.key,
        label: source.label,
        failureDomain: domain,
        copies: entry.copies,
        lastAt: entry.lastAt,
        fresh,
        ...(entry.verifyState ? { verifyState: entry.verifyState } : {}),
      });
    }
  }

  let state: CoverageState;
  if (entries.length === 0) state = 'missing';
  else if (domains.size === 0) state = 'stale';
  else if (domains.size < config.minFailureDomains) state = 'single';
  else state = 'redundant';

  return {
    state,
    domains: Array.from(domains).sort(),
    sources: entries,
    newestAt,
  };
}

/**
 * Computes backup coverage for every guest. A guest is linked to:
 * - its own PVE local sources;
 * - PBS sources explicitly linked to its cluster (and datastore).
 *
 * Redundancy is measured in distinct failure domains, not in "pbs vs local".
 */
export function computeCoverage(input: CoverageInput): CoverageResult {
  const now = input.now ?? Date.now();
  const states = new Map<string, BackupState>();
  const counts: CoverageCounts = { redundant: 0, single: 0, stale: 0, missing: 0 };
  const linkedPbs = new Set(input.config.links.map((l) => l.pbs));

  for (const guest of input.guests) {
    if (!isGuest(guest) || guest.template) continue;
    const applicable = input.sources.filter((s) => appliesTo(s, guest, input.config.links));
    const state = computeState(guest, applicable, input.config, now);
    states.set(guest.uid, state);
    counts[state.state] += 1;
  }

  const unlinked = input.sources.filter(
    (s) => s.ownerType === 'pbs' && !linkedPbs.has(sourceOwner(s.key)),
  );

  return { states, counts, unlinked };
}

/** Business rule: two distinct failure domains is the minimum for redundancy. */
export function isRedundant(state: CoverageState): boolean {
  return state === 'redundant';
}

export function addBackupEntry(entries: Map<string, BackupEntry>, vmid: number, at: number): void {
  const key = backupEntryKey(vmid);
  const current = entries.get(key);
  if (current) {
    current.copies += 1;
    current.lastAt = current.lastAt === null ? at : Math.max(current.lastAt, at);
    return;
  }
  entries.set(key, { copies: 1, lastAt: at });
}

/** Reads the vmid from a vzdump volume name ("vzdump-lxc-105-..."). */
export function parseVmidFromVolid(volid: string): number | null {
  const m = /vzdump-(?:lxc|qemu)-(\d+)-/.exec(volid);
  if (!m?.[1]) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}
