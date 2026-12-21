import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ActionError, ActionService } from './actions.js';
import { Aggregator } from './aggregator.js';
import { AuditLog } from './audit.js';
import type { Config } from './config.js';
import { createLogger } from './logger.js';
import type { OverlayResolver } from './overlay.js';
import { PveAdapter } from '../providers/pve/adapter.js';
import { ProxmoxClient } from '../providers/proxmox/client.js';
import { startFakeServer } from '../test-utils/fake-server.js';

const UPID = 'UPID:pve:1:2:3:4:vzdump:101:root@pam:';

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

async function setup() {
  const server = await startFakeServer((req) => {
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
            {
              type: 'lxc',
              vmid: 101,
              node: 'pve',
              name: 'ct101',
              status: 'running',
              template: 0,
            },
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

  return { server };
}

test('PVE adapter + aggregator + action service: dry-run, confirm, UPID, audit', async () => {
  const { server } = await setup();
  const dir = mkdtempSync(join(tmpdir(), 'unidash-actions-integration-'));
  try {
    const adapter = new PveAdapter(
      'pve-lab',
      true,
      client(server.baseUrl, 'dashboard@pve!ro'),
      'pve',
      client(server.baseUrl, 'dashboard@pve!rw'),
    );
    const cfg = config();
    const aggregator = new Aggregator([adapter], overlay, cfg, createLogger('error'));
    const snapshot = await aggregator.refresh();

    assert.equal(snapshot.resources.find((r) => r.vmid === 101)?.kind, 'ct');
    assert.equal(
      snapshot.resources.find((r) => r.kind === 'datastore' && r.name === 'hdd2')?.content?.[0],
      'backup',
    );

    const audit = new AuditLog(dir);
    const actions = new ActionService(
      [adapter],
      aggregator,
      audit,
      cfg,
      createLogger('error'),
      { now: () => 1_800_000_000_000, pollIntervalMs: 1000 },
    );

    const caps = await actions.capabilities();
    assert.equal(caps[0]?.readOnlyToken, false);
    assert.equal(caps[0]?.actions.find((a) => a.action === 'vzdump')?.allowed, true);

    const created = await actions.create({
      type: 'vzdump',
      uid: 'pve:pve-lab/ct/101',
      params: { storage: 'hdd2' },
    });
    assert.equal(created.action.state, 'pending');
    assert.match(created.action.dryRun.summary, /vzdump ct101/);

    const confirmed = await actions.confirm(created.action.id, created.confirmToken);
    assert.equal(confirmed.state, 'running');
    assert.equal(confirmed.upid, UPID);

    await actions.pollOnce();
    const done = actions.get(created.action.id);
    assert.equal(done?.state, 'succeeded');
    assert.equal(done?.result, 'OK');

    const events = await audit.tail(20);
    assert.ok(events.some((e) => e.action === 'action.request'));
    assert.ok(events.some((e) => e.action === 'action.confirm'));
    assert.ok(events.some((e) => e.action === 'action.result' && e.result === 'ok'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await server.close();
  }
});

test('without an rw token the action is denied end-to-end', async () => {
  const { server } = await setup();
  const dir = mkdtempSync(join(tmpdir(), 'unidash-actions-integration-'));
  try {
    const adapter = new PveAdapter(
      'pve-lab',
      true,
      client(server.baseUrl, 'dashboard@pve!ro'),
      'pve',
    );
    const cfg = config();
    const aggregator = new Aggregator([adapter], overlay, cfg, createLogger('error'));
    await aggregator.refresh();

    const actions = new ActionService(
      [adapter],
      aggregator,
      new AuditLog(dir),
      cfg,
      createLogger('error'),
    );

    await assert.rejects(
      () =>
        actions.create({
          type: 'vzdump',
          uid: 'pve:pve-lab/ct/101',
          params: { storage: 'hdd2' },
        }),
      (e: unknown) => e instanceof ActionError && e.status === 403,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await server.close();
  }
});
