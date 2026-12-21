import type {
  BackupSource,
  Health,
  Resource,
  Snapshot,
  SnapshotStats,
  SourceSummary,
  Task,
} from './types.js';
import { isGuest } from './types.js';
import type { Config } from './config.js';
import type { Provider } from '../providers/provider.js';
import type { OverlayResolver } from './overlay.js';
import { computeCoverage } from './coverage.js';
import { findOrphans } from './orphans.js';
import { buildFindings } from './findings.js';
import type { Logger } from './logger.js';
import { errorMessage } from './errors.js';

interface GoodData {
  resources: Resource[];
  tasks: Task[];
  sources: BackupSource[];
  /** last time all three calls succeeded */
  at: number;
}

interface LoadedProvider {
  resources: Resource[];
  tasks: Task[];
  sources: BackupSource[];
  stale: boolean;
}

const DAY = 86_400_000;

/**
 * Merges every configured provider into one snapshot.
 *
 * Rules:
 * - a failing provider never breaks the dashboard;
 * - last-known-good data is kept per provider and marked stale;
 * - coverage is computed over sources and failure domains, not provider types.
 */
export class Aggregator {
  private latest: Snapshot | null = null;
  private refreshing: Promise<Snapshot> | null = null;
  private readonly lastGood = new Map<string, GoodData>();

  constructor(
    private readonly providers: Provider[],
    private readonly overlay: OverlayResolver,
    private readonly config: Config,
    private readonly log: Logger,
  ) {}

  get current(): Snapshot | null {
    return this.latest;
  }

  /** Single-flight: concurrent callers share the same refresh. */
  refresh(): Promise<Snapshot> {
    if (this.refreshing) return this.refreshing;

    const p = this.build()
      .then((snapshot) => {
        this.latest = snapshot;
        return snapshot;
      })
      .finally(() => {
        if (this.refreshing === p) this.refreshing = null;
      });

    this.refreshing = p;
    return p;
  }

  private async build(): Promise<Snapshot> {
    const now = Date.now();
    const healths = await Promise.all(this.providers.map((p) => this.providerHealth(p)));
    const loaded = await Promise.all(
      this.providers.map((p, i) => this.loadProvider(p, healths[i] as Health, now)),
    );

    const health: Record<string, Health> = {};
    this.providers.forEach((p, i) => {
      health[p.id] = healths[i] as Health;
    });

    const resources = loaded.flatMap((l) => l.resources);
    const sources = loaded.flatMap((l) => l.sources);
    const tasks = loaded.flatMap((l) => l.tasks);

    for (const source of sources) {
      source.failureDomain = this.config.coverage.failureDomains[source.key] ?? source.failureDomain;
    }

    const guests = resources.filter((r) => isGuest(r) && !r.template);
    const coverage = computeCoverage({
      guests,
      sources,
      config: this.config.coverage,
      now,
    });

    for (const resource of resources) {
      if (isGuest(resource) && !resource.template) {
        resource.backup = coverage.states.get(resource.uid);
        const overlay = this.overlay.resolve(resource);
        if (overlay) resource.overlay = overlay;
      }
    }

    const orphans = findOrphans(sources, resources, this.config.coverage.links);
    const allTasks = tasks.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
    const findings = buildFindings({
      resources,
      tasks: allTasks,
      health,
      sources,
      unlinked: coverage.unlinked,
      orphans,
      rules: this.config.rules,
      now,
    });

    return {
      schemaVersion: 2,
      generatedAt: new Date(now).toISOString(),
      partial:
        loaded.some((l) => l.stale) || sources.some((s) => (s.errors?.length ?? 0) > 0),
      health,
      sources: this.providers.map((p): SourceSummary => {
        const h = health[p.id];
        return {
          id: p.id,
          type: p.type,
          state: h?.state ?? 'down',
          required: p.required,
        };
      }),
      resources: sortResources(resources),
      tasks: allTasks.slice(0, 50),
      findings,
      orphans,
      stats: computeStats(resources, allTasks, coverage.counts),
    };
  }

  private async providerHealth(provider: Provider): Promise<Health> {
    const checkedAt = new Date().toISOString();
    try {
      return await provider.health();
    } catch (e) {
      return {
        source: provider.id,
        type: provider.type,
        state: 'down',
        configured: true,
        required: provider.required,
        detail: errorMessage(e),
        checkedAt,
        stale: false,
      };
    }
  }

  private async loadProvider(provider: Provider, health: Health, now: number): Promise<LoadedProvider> {
    const previous = this.lastGood.get(provider.id);
    const [inv, tsk, src] = await Promise.allSettled([
      provider.inventory(),
      provider.tasks(25),
      provider.backupSources ? provider.backupSources() : Promise.resolve([]),
    ]);

    const resources = inv.status === 'fulfilled' ? inv.value : previous?.resources ?? [];
    const tasks = tsk.status === 'fulfilled' ? tsk.value : previous?.tasks ?? [];
    const sources = src.status === 'fulfilled' ? src.value : previous?.sources ?? [];
    const allOk = inv.status === 'fulfilled' && tsk.status === 'fulfilled' && src.status === 'fulfilled';

    if (!allOk) {
      for (const [label, result] of [
        ['inventory', inv],
        ['tasks', tsk],
        ['backupSources', src],
      ] as const) {
        if (result.status === 'rejected') {
          this.log.warn('provider call failed', {
            provider: provider.id,
            call: label,
            error: errorMessage(result.reason),
          });
        }
      }
      if (health.state === 'ok') {
        health.state = 'degraded';
        health.detail = `${health.detail} (stale data)`;
      }
    }

    const good: GoodData = {
      resources: inv.status === 'fulfilled' ? inv.value : previous?.resources ?? [],
      tasks: tsk.status === 'fulfilled' ? tsk.value : previous?.tasks ?? [],
      sources: src.status === 'fulfilled' ? src.value : previous?.sources ?? [],
      at: allOk ? now : previous?.at ?? now,
    };
    this.lastGood.set(provider.id, good);

    if (!allOk) {
      health.stale = previous !== undefined;
      if (previous) {
        health.lastOkAt = new Date(previous.at).toISOString();
        health.ageSeconds = Math.max(0, Math.round((now - previous.at) / 1000));
      }
    } else {
      health.stale = false;
      health.lastOkAt = health.checkedAt;
    }

    const stale = !allOk;
    return {
      resources: stale ? resources.map((r) => ({ ...r, stale: true })) : resources,
      tasks,
      sources,
      stale,
    };
  }
}

function computeStats(
  resources: Resource[],
  tasks: Task[],
  coverage: SnapshotStats['coverage'],
): SnapshotStats {
  const guests = resources.filter((r) => isGuest(r) && !r.template);
  const since = Date.now() - DAY;

  const backupUsage = resources
    .filter(
      (r) =>
        r.kind === 'datastore' &&
        r.disk !== undefined &&
        r.disk.max > 0 &&
        (r.sourceType === 'pbs' || (r.content ?? []).includes('backup')),
    )
    .map((r) => ({
      source: r.source,
      label: r.name,
      used: r.disk?.used ?? 0,
      total: r.disk?.max ?? 0,
      pct: Math.round(((r.disk?.used ?? 0) / (r.disk?.max ?? 1)) * 100),
    }));

  return {
    guests: guests.length,
    ct: guests.filter((g) => g.kind === 'ct').length,
    vm: guests.filter((g) => g.kind === 'vm').length,
    running: guests.filter((g) => g.status === 'running').length,
    stopped: guests.filter((g) => g.status === 'stopped').length,
    coverage,
    tasksFailed24h: tasks.filter((t) => t.status === 'error' && (t.endedAt ?? 0) >= since).length,
    backupUsage,
  };
}

const kindOrder: Record<Resource['kind'], number> = {
  node: 0,
  host: 1,
  datastore: 2,
  ct: 3,
  vm: 4,
  container: 5,
};

function sortResources(resources: Resource[]): Resource[] {
  return resources.slice().sort((a, b) => {
    const k = kindOrder[a.kind] - kindOrder[b.kind];
    if (k !== 0) return k;
    const source = a.source.localeCompare(b.source);
    if (source !== 0) return source;
    if (a.vmid !== undefined && b.vmid !== undefined) return a.vmid - b.vmid;
    return a.name.localeCompare(b.name);
  });
}
