import type { BackupSource, OrphanSnapshot, Resource } from './types.js';
import type { CoverageLink } from './config.js';
import { sourceOwner } from './coverage.js';

/**
 * Finds PBS snapshots whose backup-id no longer matches a guest on the linked
 * PVE cluster. Read-only: it produces a proposal, never a deletion.
 */
export function findOrphans(
  sources: BackupSource[],
  resources: Resource[],
  links: CoverageLink[],
): OrphanSnapshot[] {
  const out: OrphanSnapshot[] = [];

  for (const source of sources) {
    if (source.ownerType !== 'pbs') continue;
    const pbs = sourceOwner(source.key);
    const slash = source.key.indexOf('/');
    const datastore = slash >= 0 ? source.key.slice(slash + 1) : source.key;
    const link = links.find(
      (l) =>
        l.pbs === pbs &&
        (!l.datastores || l.datastores.length === 0 || l.datastores.includes(datastore)),
    );
    if (!link) continue;

    const known = new Set<number>();
    for (const resource of resources) {
      if (resource.source === link.pve && resource.vmid !== undefined) known.add(resource.vmid);
    }

    for (const [key, entry] of source.entries) {
      const match = /^vmid:(\d+)$/.exec(key);
      if (!match?.[1]) continue;
      const vmid = Number(match[1]);
      if (known.has(vmid)) continue;
      out.push({
        source: pbs,
        sourceKey: source.key,
        datastore,
        vmid,
        copies: entry.copies,
        lastAt: entry.lastAt,
      });
    }
  }

  return out.sort(
    (a, b) => a.sourceKey.localeCompare(b.sourceKey) || a.vmid - b.vmid,
  );
}
