import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ActionService } from '../core/actions.js';
import { Aggregator } from '../core/aggregator.js';
import { AlertService } from '../core/alerts.js';
import { AuditLog } from '../core/audit.js';
import { Bus } from '../core/bus.js';
import { JobService } from '../core/jobs.js';
import type { Config } from '../core/config.js';
import { createLogger } from '../core/logger.js';
import type { OverlayResolver } from '../core/overlay.js';
import { PveAdapter } from '../providers/pve/adapter.js';
import { ProxmoxClient } from '../providers/proxmox/client.js';
import { startFakeServer } from '../test-utils/fake-server.js';
import { createServer } from './server.js';

const UPID = 'UPID:pve:1:2:3:4:vzdump:101:root@pam:';

function config(): Config {
  return {
    server: {
      host: '127.0.0.1',
      port: 0,
      pollMs: 10_000,
      dataDir: './data',
      logLevel: 'error',
      gzip: true,
    },
    providers: [],
    coverage: { maxAgeDays: 7, minFailureDomains: 2, links: [], failureDomains: {} },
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

function client(baseUrl: string, token: string): ProxmoxClient {
  return new ProxmoxClient({
    provider: 'pve-lab',
    providerType: 'pve',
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
            '/vms/101': { 'VM.PowerMgmt': 1 },
            '/storage/hdd2': { 'Datastore.AllocateSpace': 1 },
          },
        };
      case '/api2/json/nodes/pve/vzdump':
        return { body: UPID };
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

test('HTTP action flow end-to-end with a fake PVE', async () => {
  const fake = await fakePve();
  const dir = mkdtempSync(join(tmpdir(), 'unidash-actions-http-int-'));
  const cfg = config();
  const adapter = new PveAdapter(
    'pve-lab',
    true,
    client(fake.baseUrl, 'dashboard@pve!ro'),
    'pve',
    client(fake.baseUrl, 'dashboard@pve!rw'),
  );
  const aggregator = new Aggregator([adapter], overlay, cfg, createLogger('error'));
  await aggregator.refresh();

  const audit = new AuditLog(dir);
  const actions = new ActionService(
    [adapter],
    aggregator,
    audit,
    cfg,
    createLogger('error'),
    { now: () => 1_800_000_000_000 },
  );

  const jobs = new JobService(actions, aggregator, cfg, audit, createLogger('error'));
  const alerts = new AlertService(cfg, audit, createLogger('error'));
  const server = createServer({
    config: cfg,
    log: createLogger('error'),
    aggregator,
    actions,
    jobs,
    alerts,
    bus: new Bus(),
    audit,
    startedAt: Date.now(),
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const capsRes = await fetch(`${baseUrl}/api/v1/capabilities`);
    assert.equal(capsRes.status, 200);
    const caps = (await capsRes.json()) as {
      sources: { source: string; readOnlyToken: boolean; actions: { action: string; allowed: boolean }[] }[];
    };
    assert.equal(caps.sources[0]?.readOnlyToken, false);
    assert.equal(
      caps.sources[0]?.actions.find((a) => a.action === 'vzdump')?.allowed,
      true,
    );

    const createRes = await fetch(`${baseUrl}/api/v1/actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'vzdump',
        uid: 'pve:pve-lab/ct/101',
        params: { storage: 'hdd2' },
      }),
    });
    assert.equal(createRes.status, 201);
    const creation = (await createRes.json()) as {
      action: { id: string; state: string; dryRun: { summary: string } };
      confirmToken: string;
    };
    assert.equal(creation.action.state, 'pending');
    assert.match(creation.action.dryRun.summary, /vzdump ct101/);

    const confirmRes = await fetch(`${baseUrl}/api/v1/actions/${creation.action.id}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: creation.confirmToken }),
    });
    assert.equal(confirmRes.status, 200);
    const confirmed = (await confirmRes.json()) as {
      action: { state: string; upid: string };
    };
    assert.equal(confirmed.action.state, 'running');
    assert.equal(confirmed.action.upid, UPID);

    await actions.pollOnce();

    const getRes = await fetch(`${baseUrl}/api/v1/actions/${creation.action.id}`);
    assert.equal(getRes.status, 200);
    const final = (await getRes.json()) as { action: { state: string; result?: string } };
    assert.equal(final.action.state, 'succeeded');
    assert.equal(final.action.result, 'OK');

    const auditRes = await fetch(`${baseUrl}/api/v1/audit?limit=20`);
    const auditBody = (await auditRes.json()) as { events: { action: string; result: string }[] };
    assert.ok(auditBody.events.some((e) => e.action === 'action.request'));
    assert.ok(auditBody.events.some((e) => e.action === 'action.confirm'));
    assert.ok(auditBody.events.some((e) => e.action === 'action.result' && e.result === 'ok'));
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
