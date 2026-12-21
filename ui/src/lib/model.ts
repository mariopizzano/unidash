import type {
  Address,
  BackupStateSource,
  BackupUsage,
  CoverageCounts,
  CoverageGuest,
  CoverageState,
  Health,
  ProviderState,
  ProviderType,
  Resource,
  ResourceStatus,
  Snapshot,
  SourceRow,
  Task,
  Usage,
} from '../types';
import { fmtBytes, usagePct } from './format';

export type DotTone = 'ok' | 'warn' | 'danger' | 'idle';

export const DOT_CLASS: Record<DotTone, string> = {
  ok: 'dot-ok',
  warn: 'dot-warn',
  danger: 'dot-danger',
  idle: 'dot-idle',
};

export const COVERAGE_ORDER: CoverageState[] = ['redundant', 'single', 'stale', 'missing'];

export const COVERAGE: Record<
  CoverageState,
  { label: string; cls: string; dot: DotTone; bg: string; hint: string }
> = {
  redundant: {
    label: 'Redundant',
    cls: 'cov-redundant',
    dot: 'ok',
    bg: 'bg-redundant',
    hint: 'Fresh copies in at least 2 failure domains',
  },
  single: {
    label: 'Single',
    cls: 'cov-single',
    dot: 'warn',
    bg: 'bg-single',
    hint: 'Fresh copies in a single failure domain',
  },
  stale: {
    label: 'Stale',
    cls: 'cov-stale',
    dot: 'warn',
    bg: 'bg-stale',
    hint: 'Copies exist, none inside the freshness window',
  },
  missing: {
    label: 'No copy',
    cls: 'cov-missing',
    dot: 'danger',
    bg: 'bg-missing',
    hint: 'No copy in any linked source',
  },
};

export function statusMeta(status: ResourceStatus): { label: string; tone: DotTone } {
  switch (status) {
    case 'running':
      return { label: 'running', tone: 'ok' };
    case 'stopped':
      return { label: 'stopped', tone: 'idle' };
    case 'paused':
      return { label: 'paused', tone: 'warn' };
    case 'error':
      return { label: 'error', tone: 'danger' };
    default:
      return { label: 'unknown', tone: 'idle' };
  }
}

export function providerTone(state: ProviderState): { label: string; tone: DotTone } {
  switch (state) {
    case 'ok':
      return { label: 'ok', tone: 'ok' };
    case 'degraded':
      return { label: 'degraded', tone: 'warn' };
    case 'down':
      return { label: 'down', tone: 'danger' };
    default:
      return { label: 'disabled', tone: 'idle' };
  }
}

export function providerLabel(type: ProviderType): string {
  switch (type) {
    case 'pve':
      return 'Proxmox VE';
    case 'pbs':
      return 'Proxmox Backup Server';
    default:
      return 'Linux host';
  }
}

export interface GuestView {
  uid: string;
  source: string;
  vmid?: number;
  name: string;
  kind: 'ct' | 'vm';
  status: ResourceStatus;
  stale: boolean;
  coverage: CoverageState;
  domains: number;
  newestAt: number | null;
  backupSources: BackupStateSource[];
  role?: string;
  ports: string[];
  notes?: string;
  addresses: Address[];
  node?: string;
  cpu?: Usage;
  mem?: Usage;
  disk?: Usage;
  uptime?: number;
  guestUid?: string;
  tags: string[];
}

const EMPTY_BACKUP = { state: 'missing' as CoverageState, domains: [], sources: [], newestAt: null };

export function guestList(snapshot: Snapshot | null): GuestView[] {
  if (!snapshot) return [];
  return snapshot.resources
    .filter((r): r is Resource & { kind: 'ct' | 'vm' } => (r.kind === 'ct' || r.kind === 'vm') && !r.template)
    .map((r) => {
      const backup = r.backup ?? EMPTY_BACKUP;
      return {
        uid: r.uid,
        source: r.source,
        vmid: r.vmid,
        name: r.name,
        kind: r.kind,
        status: r.status,
        stale: Boolean(r.stale),
        coverage: backup.state,
        domains: backup.domains?.length ?? 0,
        newestAt: backup.newestAt,
        backupSources: backup.sources ?? [],
        role: r.overlay?.role,
        ports: r.overlay?.ports ?? [],
        notes: r.overlay?.notes,
        addresses: r.overlay?.addresses ?? [],
        node: r.node,
        cpu: r.cpu,
        mem: r.mem,
        disk: r.disk,
        uptime: r.uptime,
        guestUid: r.guestUid,
        tags: r.tags ?? [],
      };
    });
}

export function findGuest(snapshot: Snapshot | null, uid: string | null): GuestView | null {
  if (!snapshot || !uid) return null;
  return guestList(snapshot).find((g) => g.uid === uid) ?? null;
}

export function coverageCounts(snapshot: Snapshot | null): CoverageCounts {
  return snapshot?.stats?.coverage ?? { redundant: 0, single: 0, stale: 0, missing: 0 };
}

export interface CoverageModel {
  generatedAt: string;
  total: number;
  counts: CoverageCounts;
  guests: CoverageGuest[];
}

/** Coverage endpoint when it is at least as fresh as the snapshot, snapshot otherwise. */
export function coverageModel(
  snapshot: Snapshot | null,
  endpoint: { generatedAt: string; total: number; redundant: number; single: number; stale: number; missing: number; guests: CoverageGuest[] } | null,
): CoverageModel {
  if (!snapshot) {
    return {
      generatedAt: '',
      total: 0,
      counts: { redundant: 0, single: 0, stale: 0, missing: 0 },
      guests: [],
    };
  }
  if (endpoint && endpoint.generatedAt >= snapshot.generatedAt) {
    return {
      generatedAt: endpoint.generatedAt,
      total: endpoint.total,
      counts: {
        redundant: endpoint.redundant,
        single: endpoint.single,
        stale: endpoint.stale,
        missing: endpoint.missing,
      },
      guests: endpoint.guests,
    };
  }
  const guests = guestList(snapshot);
  return {
    generatedAt: snapshot.generatedAt,
    total: snapshot.stats.guests,
    counts: snapshot.stats.coverage,
    guests: guests.map((g) => ({
      uid: g.uid,
      source: g.source,
      vmid: g.vmid,
      name: g.name,
      kind: g.kind,
      status: g.status,
      backup: {
        state: g.coverage,
        domains: Array.from({ length: g.domains }, (_, i) => `domain-${i + 1}`),
        sources: g.backupSources,
        newestAt: g.newestAt,
      },
      role: g.role,
    })),
  };
}

/** Source rows: the dedicated endpoint when fresh, snapshot.health otherwise. */
export function sourceRows(
  snapshot: Snapshot | null,
  endpoint: { generatedAt: string; sources: SourceRow[] } | null,
): SourceRow[] {
  if (endpoint && snapshot && endpoint.generatedAt >= snapshot.generatedAt) return endpoint.sources;
  if (endpoint && !snapshot) return endpoint.sources;
  if (!snapshot) return [];
  const rows = Object.values(snapshot.health).map<SourceRow>((h) => ({
    id: h.source,
    type: h.type,
    state: h.state,
    configured: h.configured,
    required: h.required,
    detail: h.detail,
    version: h.version,
    latencyMs: h.latencyMs,
    checkedAt: h.checkedAt,
    lastOkAt: h.lastOkAt,
    stale: h.stale,
    ageSeconds: h.ageSeconds,
  }));
  return rows.sort(bySource);
}

function bySource(a: SourceRow, b: SourceRow): number {
  const order: Record<ProviderType, number> = { pve: 0, pbs: 1, 'ssh-host': 2 };
  return order[a.type] - order[b.type] || a.id.localeCompare(b.id);
}

export function healthSorted(health: Record<string, Health> | undefined): Health[] {
  if (!health) return [];
  const order: Record<ProviderType, number> = { pve: 0, pbs: 1, 'ssh-host': 2 };
  return Object.values(health).sort(
    (a, b) => order[a.type] - order[b.type] || a.source.localeCompare(b.source),
  );
}

export interface HostCard {
  key: string;
  source: string;
  type: ProviderType;
  eyebrow: string;
  name: string;
  version?: string;
  state: ProviderState;
  stale: boolean;
  ageSeconds?: number;
  latencyMs?: number;
  detail: string;
  specs: { label: string; value: string }[];
  footTone: DotTone;
}

/** One card per PVE node / SSH host resource, plus a card per PBS source. */
export function hostCards(snapshot: Snapshot | null): HostCard[] {
  if (!snapshot) return [];
  const datastores = snapshot.resources.filter((r) => r.kind === 'datastore');
  const containers = snapshot.resources.filter((r) => r.kind === 'container');
  const cards: HostCard[] = [];

  for (const r of snapshot.resources.filter((r) => r.kind === 'node' || r.kind === 'host')) {
    const h = snapshot.health[r.source];
    const ownStores = datastores.filter((d) => d.source === r.source);
    const ownContainers = containers.filter((c) => c.source === r.source);
    const specs: { label: string; value: string }[] = [];

    if (r.kind === 'node') {
      specs.push({ label: 'CPU', value: r.cpu ? `${r.cpu.max} cores` : '—' });
      specs.push({ label: 'RAM', value: r.mem ? fmtBytes(r.mem.max) : '—' });
      specs.push({ label: 'Uptime', value: r.uptime ? `${Math.floor(r.uptime / 86_400)} d` : '—' });
      specs.push({ label: 'Storage', value: `${ownStores.length} pool${ownStores.length === 1 ? '' : 's'}` });
    } else {
      specs.push({ label: 'RAM', value: r.mem ? fmtBytes(r.mem.max) : '—' });
      specs.push({ label: 'Disk', value: r.disk ? fmtBytes(r.disk.max) : '—' });
      specs.push({ label: 'Uptime', value: r.uptime ? `${Math.floor(r.uptime / 86_400)} d` : '—' });
      specs.push({ label: 'Containers', value: String(ownContainers.length) });
    }

    cards.push({
      key: r.uid,
      source: r.source,
      type: r.sourceType,
      eyebrow: r.kind === 'node' ? 'Hypervisor' : 'Linux host',
      name: r.name,
      version: h?.version,
      state: h?.state ?? (r.status === 'running' ? 'ok' : 'degraded'),
      stale: Boolean(h?.stale || r.stale),
      ageSeconds: h?.ageSeconds,
      latencyMs: h?.latencyMs,
      detail: h?.detail ?? '',
      specs,
      footTone: h ? providerTone(h.state).tone : 'idle',
    });
  }

  for (const h of healthSorted(snapshot.health)) {
    const hasResource = snapshot.resources.some(
      (r) => r.source === h.source && (r.kind === 'node' || r.kind === 'host'),
    );
    if (hasResource) continue;
    const ownStores = datastores.filter((d) => d.source === h.source);
    const usage = snapshot.stats.backupUsage.filter((u) => u.source === h.source);
    const used = usage.reduce((sum, u) => sum + u.used, 0);
    const total = usage.reduce((sum, u) => sum + u.total, 0);
    cards.push({
      key: h.source,
      source: h.source,
      type: h.type,
      eyebrow: providerLabel(h.type),
      name: h.source,
      version: h.version,
      state: h.state,
      stale: h.stale,
      ageSeconds: h.ageSeconds,
      latencyMs: h.latencyMs,
      detail: h.detail,
      specs: [
        { label: 'Datastores', value: String(ownStores.length) },
        { label: 'Used', value: total > 0 ? fmtBytes(used) : '—' },
        { label: 'Capacity', value: total > 0 ? fmtBytes(total) : '—' },
        {
          label: 'Usage',
          value: total > 0 ? `${Math.round((used / total) * 100)}%` : '—',
        },
      ],
      footTone: providerTone(h.state).tone,
    });
  }

  const order: Record<ProviderType, number> = { pve: 0, pbs: 1, 'ssh-host': 2 };
  return cards.sort((a, b) => order[a.type] - order[b.type] || a.source.localeCompare(b.source) || a.name.localeCompare(b.name));
}

export function datastoreList(snapshot: Snapshot | null): Resource[] {
  if (!snapshot) return [];
  const order: Record<ProviderType, number> = { pve: 0, pbs: 1, 'ssh-host': 2 };
  return snapshot.resources
    .filter((r) => r.kind === 'datastore')
    .sort(
      (a, b) =>
        order[a.sourceType] - order[b.sourceType] ||
        a.source.localeCompare(b.source) ||
        a.name.localeCompare(b.name),
    );
}

export function containerList(snapshot: Snapshot | null): Resource[] {
  if (!snapshot) return [];
  return snapshot.resources
    .filter((r) => r.kind === 'container')
    .sort((a, b) => a.source.localeCompare(b.source) || a.name.localeCompare(b.name));
}

export function backupUsageList(snapshot: Snapshot | null): BackupUsage[] {
  return snapshot ? [...snapshot.stats.backupUsage].sort((a, b) => b.pct - a.pct) : [];
}

export function taskTarget(task: Task, guests: GuestView[]): string {
  if (task.summary) return task.summary;
  if (task.vmid !== undefined) {
    const guest = guests.find((g) => g.source === task.provider && g.vmid === task.vmid);
    return guest ? `#${task.vmid} ${guest.name}` : `#${task.vmid}`;
  }
  return task.node ?? task.provider;
}

export function findingRefLabel(ref: string, guests: GuestView[]): string {
  const guest = guests.find((g) => g.uid === ref);
  if (guest?.vmid !== undefined) return `#${guest.vmid}`;
  return ref;
}

export function guestUsageSummary(guest: GuestView): string {
  if (!guest.cpu && !guest.mem) return 'No usage reported';
  const cpu = guest.cpu ? `${guest.cpu.used.toFixed(1)} / ${guest.cpu.max} cores` : '— CPU';
  const mem = guest.mem ? `${fmtBytes(guest.mem.used)} / ${fmtBytes(guest.mem.max)} RAM` : '— RAM';
  return `${cpu} · ${mem}`;
}

export function diskPct(guest: GuestView): number {
  return usagePct(guest.disk);
}
