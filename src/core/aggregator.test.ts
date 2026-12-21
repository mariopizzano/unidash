import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BackupSource, Health, ProviderType, Resource, Task } from './types.js';
import type { Provider } from '../providers/provider.js';
import type { Config } from './config.js';
import { Aggregator } from './aggregator.js';
import type { OverlayResolver } from './overlay.js';
import { createLogger } from './logger.js';

class FakeProvider implements Provider {
  fail = false;
  healthState: Health['state'] = 'ok';

  constructor(
    readonly id: string,
    readonly type: ProviderType,
    readonly required: boolean,
    private readonly resources: Resource[],
    private readonly taskList: Task[] = [],
    private readonly sourceList: BackupSource[] = [],
  ) {}

  async health(): Promise<Health> {
    return {
      source: this.id,
      type: this.type,
      state: this.healthState,
      configured: true,
      required: this.required,
      detail: this.healthState === 'ok' ? 'ok' : 'simulated failure',
      checkedAt: new Date().toISOString(),
      stale: false,
    };
  }

  async inventory(): Promise<Resource[]> {
    if (this.fail) throw new Error('inventory failed');
    return this.resources;
  }

  async tasks(): Promise<Task[]> {
    if (this.fail) throw new Error('tasks failed');
    return this.taskList;
  }

  async backupSources(): Promise<BackupSource[]> {
    if (this.fail) throw new Error('sources failed');
    return this.sourceList;
  }
}

function config(): Config {
  return {
    server: {
      host: '127.0.0.1',
      port: 8787,
      pollMs: 10_000,
      dataDir: './data',
      logLevel: 'error',
      gzip: true,
    },
    providers: [],
    coverage: {
      maxAgeDays: 7,
      minFailureDomains: 2,
      links: [{ pve: 'pve-a', pbs: 'pbs-a', datastores: ['local'] }],
      failureDomains: {},
    },
    rules: {
      storageWarnPct: 85,
      storageCritPct: 95,
      taskFailWindowHours: 24,
      requireOverlay: false,
    },
    actions: { confirmTtlSeconds: 60, dryRunTtlSeconds: 300 },
    overlayFile: './config/overlay.json',
  };
}

function guest(): Resource {
  return {
    uid: 'pve:pve-a/ct/101',
    source: 'pve-a',
    sourceType: 'pve',
    kind: 'ct',
    name: 'ct101',
    status: 'running',
    vmid: 101,
    tags: [],
  };
}

function entries(copies: number, lastAt: number): Map<string, { copies: number; lastAt: number }> {
  return new Map([['vmid:101', { copies, lastAt }]]);
}

function backupSource(key: string, ownerType: 'pve' | 'pbs', copies: number, lastAt: number): BackupSource {
  return {
    key,
    ownerType,
    label: key,
    failureDomain: key,
    entries: entries(copies, lastAt),
  };
}

const overlay: OverlayResolver = {
  resolve: () => ({ role: 'test-role' }),
};

test('aggregator merges a PVE guest with a linked PBS source', async () => {
  const pve = new FakeProvider(
    'pve-a',
    'pve',
    true,
    [guest()],
    [
      {
        id: 'UPID:1',
        provider: 'pve-a',
        sourceType: 'pve',
        type: 'vzdump',
        status: 'ok',
        startedAt: 1000,
        endedAt: 2000,
      },
    ],
    [backupSource('pve-a/hdd2', 'pve', 2, Date.now() - 3_600_000)],
  );
  const pbs = new FakeProvider(
    'pbs-a',
    'pbs',
    false,
    [],
    [],
    [backupSource('pbs-a/local', 'pbs', 5, Date.now() - 7_200_000)],
  );

  const aggregator = new Aggregator([pve, pbs], overlay, config(), createLogger('error'));
  const snapshot = await aggregator.refresh();

  assert.equal(snapshot.schemaVersion, 2);
  assert.equal(snapshot.partial, false);
  assert.equal(snapshot.resources.length, 1);
  assert.equal(snapshot.resources[0]?.backup?.state, 'redundant');
  assert.deepEqual(snapshot.resources[0]?.backup?.domains, ['pbs-a/local', 'pve-a/hdd2']);
  assert.equal(snapshot.resources[0]?.overlay?.role, 'test-role');
  assert.deepEqual(snapshot.stats.coverage, { redundant: 1, single: 0, stale: 0, missing: 0 });
  assert.equal(snapshot.stats.guests, 1);
  assert.equal(snapshot.sources.length, 2);
  assert.equal(snapshot.health['pve-a']?.state, 'ok');
  assert.equal(snapshot.findings.find((f) => f.code === 'backup.missing'), undefined);
});

test('last-known-good data survives a provider failure and is marked stale', async () => {
  const pve = new FakeProvider(
    'pve-a',
    'pve',
    true,
    [guest()],
    [],
    [backupSource('pve-a/hdd2', 'pve', 1, Date.now())],
  );

  const aggregator = new Aggregator([pve], overlay, config(), createLogger('error'));
  const first = await aggregator.refresh();
  assert.equal(first.partial, false);
  assert.equal(first.health['pve-a']?.state, 'ok');

  pve.fail = true;
  const second = await aggregator.refresh();

  assert.equal(second.partial, true);
  assert.equal(second.resources.length, 1, 'inventory is kept from last-known-good');
  assert.equal(second.resources[0]?.stale, true);
  assert.equal(second.health['pve-a']?.state, 'degraded');
  assert.equal(second.health['pve-a']?.stale, true);
  assert.ok((second.health['pve-a']?.ageSeconds ?? -1) >= 0);
});

test('a required provider down on the first refresh yields an empty, partial snapshot', async () => {
  const pve = new FakeProvider('pve-a', 'pve', true, [guest()]);
  pve.fail = true;
  pve.healthState = 'down';

  const aggregator = new Aggregator([pve], overlay, config(), createLogger('error'));
  const snapshot = await aggregator.refresh();

  assert.equal(snapshot.resources.length, 0);
  assert.equal(snapshot.partial, true);
  assert.equal(snapshot.health['pve-a']?.state, 'down');
  assert.equal(snapshot.findings.find((f) => f.code === 'source.down')?.severity, 'critical');
});
