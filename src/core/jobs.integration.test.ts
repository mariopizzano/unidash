import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ActionService } from './actions.js';
import { Aggregator } from './aggregator.js';
import { AuditLog } from './audit.js';
import type { Config } from './config.js';
import { JobService } from './jobs.js';
import { createLogger } from './logger.js';
import type { OverlayResolver } from './overlay.js';
import { PbsAdapter } from '../providers/pbs/adapter.js';
import { PveAdapter } from '../providers/pve/adapter.js';
import { ProxmoxClient } from '../providers/proxmox/client.js';
import { startFakeServer } from '../test-utils/fake-server.js';

const PVE_UPID = 'UPID:pve:1:2:3:4:vzdump:101:root@pam:';
const PBS_UPID = 'UPID:localhost:1:2:3:4:verify:101:root@pam:';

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

const overlay: OverlayResolver = { resolve: () => undefined };

function client(baseUrl: string, provider: 'pve' | 'pbs', token: string): ProxmoxClient {
  return new ProxmoxClient({
    provider: provider === 'pve' ? 'pve-a' : 'pbs-a',
    providerType: provider,
    baseUrl,
    tokenId: token,
    secret: 'secret',
    insecureTls: false,
  });
}

async function fakePve() {
  return startFakeServer((req) => {
    const path = decodeURIComponent(req.path);
    switch (path) {
      case '/api2/json/version':
        return { body: { version: '9.2.0' } };
      case '/api2/json/nodes':
        return { body: [{ node: 'pve', status: 'online' }] };
      case '/api2/json/cluster/resources':
        return {
          body: [
            { type: 'node', node: 'pve', status: 'online', cpu: 0.1, maxcpu: 4, mem: 1, maxmem: 4 },
            { type: 'lxc', vmid: 101, node: 'pve', name: 'ct101', status: 'running', template: 0 },
            {
              type: 'storage',
              storage: 'hdd2',
              node: 'pve',
              status: 'available',
              disk: 10,
              maxdisk: 100,
              content: 'backup',
            },
          ],
        };
      case '/api2/json/nodes/pve/tasks':
        return { body: [] };
      case '/api2/json/storage':
        return { body: [{ storage: 'hdd2', type: 'dir', content: 'backup' }] };
      case '/api2/json/nodes/pve/storage/hdd2/content':
        return { body: [] };
      case '/api2/json/access/permissions':
        return {
          body: {
            '/vms': { 'VM.Backup': 1 },
            '/storage/hdd2': { 'Datastore.AllocateSpace': 1 },
          },
        };
      case '/api2/json/nodes/pve/vzdump':
        return { body: PVE_UPID };
      default:
        if (path.endsWith('/status') && path.includes('/tasks/')) {
          return { body: { status: 'stopped', exitstatus: 'OK' } };
        }
        if (path.endsWith('/log') && path.includes('/tasks/')) {
          return { body: [{ n: 1, t: 'vzdump finished' }] };
        }
        return undefined;
    }
  });
}

async function fakePbs() {
  return startFakeServer((req) => {
    const path = decodeURIComponent(req.path);
    switch (path) {
      case '/api2/json/version':
        return { body: { version: '4.2.15' } };
      case '/api2/json/status/datastore-usage':
        return { body: [{ store: 'local', total: 100, used: 50 }] };
      case '/api2/json/admin/datastore/local/namespace':
        return { body: [] };
      case '/api2/json/admin/datastore/local/snapshots':
        return { body: [] };
      case '/api2/json/nodes/localhost/tasks':
        return { body: [] };
      case '/api2/json/access/permissions':
        return { body: { '/datastore/local': { 'Datastore.Verify': 1 } } };
      case '/api2/json/admin/datastore/local/verify':
        return { body: PBS_UPID };
      default:
        if (path.endsWith('/status') && path.includes('/tasks/')) {
          return { body: { status: 'stopped', exitstatus: 'OK' } };
        }
        if (path.endsWith('/log') && path.includes('/tasks/')) {
          return { body: [{ n: 1, t: 'verify finished' }] };
        }
        return undefined;
    }
  });
}

test('backup-missing job runs vzdump then PBS verify end-to-end', async () => {
  const pve = await fakePve();
  const pbs = await fakePbs();
  const dir = mkdtempSync(join(tmpdir(), 'unidash-jobs-integration-'));
  const cfg = config();

  try {
    const pveAdapter = new PveAdapter(
      'pve-a',
      true,
      client(pve.baseUrl, 'pve', 'dashboard@pve!ro'),
      'pve',
      client(pve.baseUrl, 'pve', 'dashboard@pve!rw'),
    );
    const pbsAdapter = new PbsAdapter(
      'pbs-a',
      false,
      client(pbs.baseUrl, 'pbs', 'dashboard@pbs!ro'),
      'localhost',
      ['local'],
      client(pbs.baseUrl, 'pbs', 'dashboard@pbs!rw'),
    );

    const aggregator = new Aggregator(
      [pveAdapter, pbsAdapter],
      overlay,
      cfg,
      createLogger('error'),
    );
    const snapshot = await aggregator.refresh();
    assert.equal(snapshot.resources.find((r) => r.vmid === 101)?.backup?.state, 'missing');
    assert.ok(
      snapshot.resources.some(
        (r) => r.kind === 'datastore' && r.name === 'hdd2' && r.sourceType === 'pve',
      ),
    );
    assert.ok(
      snapshot.resources.some(
        (r) => r.kind === 'datastore' && r.name === 'local' && r.sourceType === 'pbs',
      ),
    );

    const audit = new AuditLog(dir);
    const actions = new ActionService(
      [pveAdapter, pbsAdapter],
      aggregator,
      audit,
      cfg,
      createLogger('error'),
      { now: () => 1_800_000_000_000 },
    );
    const jobs = new JobService(
      actions,
      aggregator,
      cfg,
      audit,
      createLogger('error'),
      { now: () => 1_800_000_000_000 },
    );

    const created = await jobs.create({
      type: 'backup-missing',
      pve: 'pve-a',
      pbs: 'pbs-a',
      storage: 'hdd2',
      verify: true,
    });
    assert.deepEqual(created.job.targets.map((t) => t.vmid), [101]);

    await jobs.confirm(created.job.id, created.confirmToken);
    // vzdump action is now running
    let job = jobs.get(created.job.id);
    assert.equal(job?.targets[0]?.status, 'backing-up');

    await actions.pollOnce();
    await jobs.pollOnce();
    job = jobs.get(created.job.id);
    assert.equal(job?.targets[0]?.status, 'verifying');

    await actions.pollOnce();
    await jobs.pollOnce();
    job = jobs.get(created.job.id);
    assert.equal(job?.state, 'succeeded');
    assert.deepEqual(job?.result, { backedUp: 0, verified: 1, failed: 0, skipped: 0 });

    assert.ok(
      pve.requests.some(
        (r) => r.path === '/api2/json/nodes/pve/vzdump' && r.method === 'POST',
      ),
    );
    assert.ok(
      pbs.requests.some(
        (r) => r.path === '/api2/json/admin/datastore/local/verify' && r.method === 'POST',
      ),
    );

    const events = await audit.tail(30);
    assert.ok(events.some((e) => e.action === 'job.request'));
    assert.ok(events.some((e) => e.action === 'job.confirm'));
    assert.ok(events.some((e) => e.action === 'job.verify'));
    assert.ok(events.some((e) => e.action === 'job.result' && e.result === 'ok'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await pve.close();
    await pbs.close();
  }
});
