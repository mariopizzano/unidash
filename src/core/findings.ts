import type {
  BackupSource,
  Finding,
  Health,
  OrphanSnapshot,
  Resource,
  Severity,
  Task,
} from './types.js';
import { isGuest } from './types.js';
import type { RulesConfig } from './config.js';

export interface FindingsInput {
  resources: Resource[];
  tasks: Task[];
  health: Record<string, Health>;
  sources: BackupSource[];
  unlinked: BackupSource[];
  orphans: OrphanSnapshot[];
  rules: RulesConfig;
  now?: number;
}

const SEVERITY_ORDER: Record<Severity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

/**
 * Rule-based findings engine. Every rule works on normalized data, never on raw
 * provider shapes. Codes are stable; text is English by design.
 */
export function buildFindings(input: FindingsInput): Finding[] {
  const now = input.now ?? Date.now();
  const out: Finding[] = [];
  const guests = input.resources.filter((r) => isGuest(r) && !r.template);

  const missing = guests.filter((g) => g.backup?.state === 'missing');
  if (missing.length > 0) {
    const running = missing.filter((g) => g.status === 'running');
    out.push({
      id: 'backup.missing',
      code: 'backup.missing',
      severity: running.length > 0 ? 'high' : 'low',
      title: `${missing.length} guest(s) without any backup`,
      text: `${missing.map(guestLabel).join(', ')} do not appear in any linked backup source. Add them to a backup job and verify a restore.`,
      params: { count: missing.length, guests: missing.map((g) => g.uid) },
      refs: missing.map((g) => g.uid),
    });
  }

  const single = guests.filter((g) => g.backup?.state === 'single');
  if (single.length > 0) {
    out.push({
      id: 'backup.single',
      code: 'backup.single',
      severity: 'medium',
      title: `${single.length} guest(s) with a single failure domain`,
      text: `${single.map(guestLabel).join(', ')} have fresh copies in fewer than the configured minimum failure domains.`,
      params: { count: single.length, guests: single.map((g) => g.uid) },
      refs: single.map((g) => g.uid),
    });
  }

  const stale = guests.filter((g) => g.backup?.state === 'stale');
  if (stale.length > 0) {
    out.push({
      id: 'backup.stale',
      code: 'backup.stale',
      severity: 'medium',
      title: `${stale.length} guest(s) with only stale copies`,
      text: `${stale.map(guestLabel).join(', ')} have copies, but none within the configured freshness window.`,
      params: { count: stale.length, guests: stale.map((g) => g.uid) },
      refs: stale.map((g) => g.uid),
    });
  }

  const verifyFailed = guests.filter((g) =>
    g.backup?.sources.some((s) => s.verifyState === 'failed'),
  );
  if (verifyFailed.length > 0) {
    out.push({
      id: 'backup.verify',
      code: 'backup.verify',
      severity: 'medium',
      title: `${verifyFailed.length} guest(s) with failed backup verification`,
      text: `${verifyFailed.map(guestLabel).join(', ')} have a recent PBS snapshot whose verification failed.`,
      params: { count: verifyFailed.length, guests: verifyFailed.map((g) => g.uid) },
      refs: verifyFailed.map((g) => g.uid),
    });
  }

  for (const [source, health] of Object.entries(input.health)) {
    if (health.state === 'disabled') continue;
    if (health.state === 'down') {
      out.push({
        id: `source.down:${source}`,
        code: 'source.down',
        severity: health.required ? 'critical' : 'high',
        title: `${source} is unreachable`,
        text: health.detail,
        params: { source, required: health.required, stale: health.stale },
        refs: [],
      });
      continue;
    }
    if (health.state === 'degraded') {
      out.push({
        id: `source.partial:${source}`,
        code: 'source.partial',
        severity: 'medium',
        title: `${source} is degraded`,
        text: health.detail,
        params: { source, stale: health.stale },
        refs: [],
      });
    }
  }

  const since = now - input.rules.taskFailWindowHours * 3_600_000;
  const failed = input.tasks.filter((t) => t.status === 'error' && (t.endedAt ?? 0) >= since);
  if (failed.length > 0) {
    out.push({
      id: 'tasks.failed',
      code: 'tasks.failed',
      severity: 'high',
      title: `${failed.length} failed task(s) in the last ${input.rules.taskFailWindowHours}h`,
      text: failed
        .slice(0, 5)
        .map((t) => `${t.provider} ${t.type}${t.vmid ? ` ${t.vmid}` : ''}${t.summary ? `: ${t.summary}` : ''}`)
        .join(' · '),
      params: { count: failed.length, tasks: failed.slice(0, 5).map((t) => t.id) },
      refs: [],
    });
  }

  for (const store of input.resources.filter((r) => r.kind === 'datastore' && r.disk)) {
    const disk = store.disk;
    if (!disk || disk.max <= 0) continue;
    const pct = (disk.used / disk.max) * 100;
    if (pct < input.rules.storageWarnPct) continue;
    out.push({
      id: `storage.${store.source}.${store.name}`,
      code: 'storage.high',
      severity: pct >= input.rules.storageCritPct ? 'critical' : 'medium',
      title: `${store.name} at ${Math.round(pct)}%`,
      text: `${store.source} · ${fmt(disk.used)} of ${fmt(disk.max)} used.`,
      params: { source: store.source, store: store.name, pct: Math.round(pct) },
      refs: [store.uid],
    });
  }

  const stopped = guests.filter((g) => g.status === 'stopped');
  if (stopped.length > 0) {
    out.push({
      id: 'guests.stopped',
      code: 'guests.stopped',
      severity: 'info',
      title: `${stopped.length} stopped guest(s)`,
      text: stopped.map(guestLabel).join(', '),
      params: { count: stopped.length, guests: stopped.map((g) => g.uid) },
      refs: stopped.map((g) => g.uid),
    });
  }

  if (input.rules.requireOverlay) {
    const undocumented = guests.filter((g) => !g.overlay?.role);
    if (undocumented.length > 0) {
      out.push({
        id: 'overlay.missing',
        code: 'overlay.missing',
        severity: 'info',
        title: `${undocumented.length} guest(s) without overlay documentation`,
        text: `Add role and ports to the overlay file: ${undocumented.map((g) => g.vmid ?? g.name).join(', ')}.`,
        params: { count: undocumented.length, guests: undocumented.map((g) => g.uid) },
        refs: undocumented.map((g) => g.uid),
      });
    }
  }

  if (input.orphans.length > 0) {
    out.push({
      id: 'backup.orphan',
      code: 'backup.orphan',
      severity: 'low',
      title: `${input.orphans.length} orphan PBS snapshot(s)`,
      text: input.orphans
        .slice(0, 5)
        .map((o) => `${o.sourceKey} vmid ${o.vmid} (${o.copies} copies)`)
        .join(' · '),
      params: { count: input.orphans.length, orphans: input.orphans },
      refs: [],
    });
  }

  if (input.unlinked.length > 0) {
    out.push({
      id: 'coverage.unlinked',
      code: 'coverage.unlinked',
      severity: 'low',
      title: `${input.unlinked.length} backup source(s) not linked to a cluster`,
      text: `${input.unlinked.map((s) => s.key).join(', ')} cannot be attributed to a cluster. Add them to coverage.links.`,
      params: { sources: input.unlinked.map((s) => s.key) },
      refs: [],
    });
  }

  for (const source of input.sources) {
    if (!source.errors?.length) continue;
    out.push({
      id: `source.read:${source.key}`,
      code: 'source.read',
      severity: 'low',
      title: `${source.key} has unreadable backups`,
      text: source.errors.map((e) => `${e.target}: ${e.message}`).join(' · '),
      params: { source: source.key, errors: source.errors },
      refs: [],
    });
  }

  return out.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}

function guestLabel(g: Resource): string {
  return `${g.vmid ?? '?'} ${g.name}`;
}

function fmt(bytes: number): string {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
