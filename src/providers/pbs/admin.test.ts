import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PbsAdapter } from './adapter.js';
import { ProxmoxClient } from '../proxmox/client.js';
import { startFakeServer } from '../../test-utils/fake-server.js';
import type { ActionExecutionRequest, ActionTarget } from '../../core/action-types.js';
import type { Snapshot } from '../../core/types.js';
import type { Config } from '../../core/config.js';
import { ActionService } from '../../core/actions.js';
import { AuditLog } from '../../core/audit.js';
import { createLogger } from '../../core/logger.js';
import { createServer } from '../../http/server.js';
import { Bus } from '../../core/bus.js';
import type { AddressInfo } from 'node:net';

function client(baseUrl: string, token: string): ProxmoxClient {
  return new ProxmoxClient({
    provider: 'pbs-lab',
    providerType: 'pbs',
    baseUrl,
    tokenId: token,
    secret: 'secret',
    insecureTls: false,
  });
}

const UPID = 'UPID:localhost:1:2:3:4:gc:local:root@pam:';

function target(store = 'local'): ActionTarget {
  return {
    uid: `pbs:pbs-lab/datastore/${store}`,
    source: 'pbs-lab',
    sourceType: 'pbs',
    kind: 'datastore',
    name: store,
    node: 'localhost',
  };
}

function request(overrides: Partial<ActionExecutionRequest> = {}): ActionExecutionRequest {
  return {
    id: 'action-1',
    type: 'pbs-gc',
    source: 'pbs-lab',
    target: target(),
    params: {},
    ...overrides,
  };
}

function formOf(body: string): URLSearchParams {
  return new URLSearchParams(body);
}

test('PBS overview maps node metrics, dedup/GC stats and S3 backend config', async () => {
  const server = await startFakeServer((req) => {
    switch (decodeURIComponent(req.path)) {
      case '/api2/json/version':
        return { body: { version: '4.2.15' } };
      case '/api2/json/status/datastore-usage':
        return {
          body: [
            { store: 'local', total: 1000, used: 400, avail: 600, 'mount-status': 'mounted' },
            { store: 's3store', total: 2000, used: 500, 'mount-status': 'mounted' },
          ],
        };
      case '/api2/json/config/datastore':
        return {
          body: [
            {
              name: 'local',
              path: '/mnt/datastore/local',
              comment: 'primary store',
              'gc-schedule': 'daily',
              'verify-new': true,
              'notification-mode': 'notification-system',
              'notify-user': 'root@pam',
              tuning: 'sync-level=filesystem',
              'maintenance-mode': 'read-only',
            },
            {
              name: 's3store',
              path: '/mnt/datastore/s3-cache',
              backend: 'type=s3,client=garage,bucket=pbs-backups',
            },
          ],
        };
      case '/api2/json/admin/datastore/local/gc':
        return {
          body: {
            store: 'local',
            'index-data-bytes': 10_000,
            'disk-bytes': 2_500,
            'disk-chunks': 12,
            'last-run-endtime': 1_700_000_000,
            'last-run-state': 'OK',
            duration: 10,
          },
        };
      case '/api2/json/admin/datastore/s3store/gc':
        return { status: 403, body: null };
      case '/api2/json/nodes/localhost/status':
        return {
          body: {
            cpu: 0.25,
            cpuinfo: { cpus: 4 },
            memory: { used: 100, total: 400 },
            root: { used: 50, total: 100 },
            uptime: 3600,
          },
        };
      default:
        return undefined;
    }
  });
  try {
    const adapter = new PbsAdapter('pbs-lab', true, client(server.baseUrl, 'root@pam!unidash'), 'localhost');
    const overview = await adapter.pbsOverview();
    assert.equal(overview.source, 'pbs-lab');
    assert.equal(overview.node.available, true);
    assert.equal(overview.node.version, '4.2.15');
    assert.deepEqual(overview.node.cpu, { used: 1, max: 4 });
    assert.deepEqual(overview.node.mem, { used: 100, max: 400 });
    assert.equal(overview.node.root?.max, 100);
    assert.equal(overview.node.uptime, 3600);

    const local = overview.stores.find((s) => s.store === 'local');
    assert.ok(local);
    assert.deepEqual(local.usage, { used: 400, max: 1000 });
    assert.deepEqual(local.backend, { type: 'local' });
    assert.equal(local.comment, 'primary store');
    assert.equal(local.gcSchedule, 'daily');
    assert.equal(local.verifyNew, true);
    assert.equal(local.notificationMode, 'notification-system');
    assert.equal(local.notifyUser, 'root@pam');
    assert.equal(local.tuning, 'sync-level=filesystem');
    assert.equal(local.maintenanceMode, 'read-only');
    assert.equal(local.dedup?.indexDataBytes, 10_000);
    assert.equal(local.dedup?.diskBytes, 2_500);
    assert.equal(local.dedup?.gcAt, 1_700_000_000_000);
    assert.equal(local.dedup?.gcState, 'OK');
    assert.equal(local.dedup?.gcDurationMs, 10_000);

    const s3 = overview.stores.find((s) => s.store === 's3store');
    assert.ok(s3);
    assert.deepEqual(s3.backend, { type: 's3', endpoint: 'garage', bucket: 'pbs-backups' });
    assert.equal(s3.dedup, null);
    assert.ok((overview.errors ?? []).some((e) => e.includes('gc s3store')));
  } finally {
    await server.close();
  }
});

test('PBS overview degrades cleanly when node status is not readable', async () => {
  const server = await startFakeServer((req) => {
    switch (decodeURIComponent(req.path)) {
      case '/api2/json/version':
        return { body: { version: '4.2.15' } };
      case '/api2/json/status/datastore-usage':
        return { body: [{ store: 'local', total: 1000, used: 100 }] };
      case '/api2/json/config/datastore':
        return { body: [{ name: 'local' }] };
      case '/api2/json/admin/datastore/local/gc':
        return { body: { 'index-data-bytes': 0, 'disk-bytes': 0 } };
      case '/api2/json/nodes/localhost/status':
        return { status: 403, body: null };
      default:
        return undefined;
    }
  });
  try {
    const adapter = new PbsAdapter('pbs-lab', false, client(server.baseUrl, 'root@pam!ro'), 'localhost');
    const overview = await adapter.pbsOverview();
    assert.equal(overview.node.available, false);
    assert.match(overview.node.reason ?? '', /403/);
    assert.equal(overview.stores.length, 1);
    assert.equal(overview.stores[0]?.dedup?.diskBytes, 0);
  } finally {
    await server.close();
  }
});

test('PBS S3 endpoint CRUD never returns secrets and capabilities expose permissions', async () => {
  let stored: Record<string, unknown> = {
    id: 'garage',
    endpoint: 'garage.local:3900',
    'access-key': 'AK',
    region: 'auto',
    'path-style': true,
  };
  const bodies: Record<string, string> = {};
  const server = await startFakeServer((req) => {
    const path = decodeURIComponent(req.path);
    if (path === '/api2/json/access/permissions') {
      return {
        body: {
          '/': {
            'Sys.Modify': 1,
            'Sys.Audit': 1,
            'Datastore.Allocate': 1,
            'Datastore.Modify': 1,
            'Datastore.Prune': 1,
            'Datastore.Verify': 1,
          },
        },
      };
    }
    if (path === '/api2/json/config/s3' && req.method === 'GET') return { body: [stored] };
    if (path === '/api2/json/config/s3' && req.method === 'POST') {
      const form = formOf(req.body);
      bodies.create = req.body;
      stored = {
        id: form.get('id'),
        endpoint: form.get('endpoint'),
        'access-key': form.get('access-key'),
        'path-style': form.get('path-style') === 'true',
      };
      return { body: null };
    }
    if (path === '/api2/json/config/s3/garage' && req.method === 'GET') {
      return { body: { ...stored, 'secret-key': 'SHOULD-NOT-LEAK' } };
    }
    if (path === '/api2/json/config/s3/garage' && req.method === 'PUT') {
      bodies.update = req.body;
      stored = { ...stored, endpoint: formOf(req.body).get('endpoint') ?? stored.endpoint };
      return { body: null };
    }
    if (path === '/api2/json/config/s3/garage' && req.method === 'DELETE') {
      return { body: null };
    }
    if (path === '/api2/json/config/s3/garage/list-buckets' && req.method === 'GET') {
      return { body: [{ name: 'pbs-backups' }, { name: 'other' }] };
    }
    return undefined;
  });
  try {
    const adapter = new PbsAdapter(
      'pbs-lab',
      false,
      client(server.baseUrl, 'root@pam!unidash'),
      'localhost',
      undefined,
      client(server.baseUrl, 'root@pam!unidash-rw'),
    );
    const caps = await adapter.capabilities();
    assert.equal(caps.s3Manage?.allowed, true);
    for (const action of ['pbs-gc', 'pbs-prune-store', 'pbs-store-create', 'pbs-store-update', 'pbs-store-delete'] as const) {
      assert.equal(caps.actions.find((a) => a.action === action)?.allowed, true, action);
    }

    const list = await adapter.listS3Endpoints();
    assert.equal(list.length, 1);
    assert.equal('secretKey' in (list[0] ?? {}), false);

    const created = await adapter.createS3Endpoint({
      id: 'garage',
      endpoint: 'garage.local:3900',
      accessKey: 'AK',
      secretKey: 'SUPER-SECRET',
      region: 'auto',
      pathStyle: true,
    });
    assert.equal(created.id, 'garage');
    assert.equal('secretKey' in created, false);
    assert.equal('secret' in created, false);
    const createForm = formOf(bodies.create ?? '');
    assert.equal(createForm.get('id'), 'garage');
    assert.equal(createForm.get('secret-key'), 'SUPER-SECRET');
    assert.equal(createForm.get('path-style'), 'true');
    assert.equal(createForm.get('region'), 'auto');

    const updated = await adapter.updateS3Endpoint('garage', { endpoint: 'new.local:3900' });
    assert.equal(updated.endpoint, 'new.local:3900');
    assert.equal(formOf(bodies.update ?? '').get('secret-key'), null);
    assert.equal(formOf(bodies.update ?? '').get('endpoint'), 'new.local:3900');

    assert.deepEqual(await adapter.listS3Buckets('garage'), ['pbs-backups', 'other']);
    await adapter.deleteS3Endpoint('garage');
  } finally {
    await server.close();
  }
});

test('PBS admin action previews and executions cover GC, prune store, store CRUD', async () => {
  const calls: Array<{ method: string; path: string; body: string; query: string }> = [];
  const server = await startFakeServer((req) => {
    const path = decodeURIComponent(req.path);
    calls.push({ method: req.method, path, body: req.body, query: req.query.toString() });
    if (path === '/api2/json/access/permissions') {
      return {
        body: {
          '/': {
            'Sys.Modify': 1,
            'Datastore.Allocate': 1,
            'Datastore.Modify': 1,
            'Datastore.Prune': 1,
            'Datastore.Verify': 1,
          },
        },
      };
    }
    if (path === '/api2/json/admin/datastore/local/gc' && req.method === 'POST') {
      return { body: UPID };
    }
    if (path === '/api2/json/admin/datastore/local/prune-datastore' && req.method === 'POST') {
      return { body: UPID };
    }
    if (path === '/api2/json/config/datastore' && req.method === 'POST') {
      return { body: UPID };
    }
    if (path === '/api2/json/config/datastore/local' && req.method === 'PUT') {
      return { body: null };
    }
    if (path === '/api2/json/config/datastore/local' && req.method === 'DELETE') {
      return { body: UPID };
    }
    return undefined;
  });
  try {
    const adapter = new PbsAdapter(
      'pbs-lab',
      false,
      client(server.baseUrl, 'root@pam!unidash'),
      'localhost',
      undefined,
      client(server.baseUrl, 'root@pam!unidash-rw'),
    );

    const gcPreview = await adapter.previewAction(request({ type: 'pbs-gc' }));
    assert.equal(gcPreview.allowed, true);
    assert.match(gcPreview.summary, /garbage collection/i);
    const gc = await adapter.executeAction(request({ type: 'pbs-gc' }));
    assert.equal(gc.upid, UPID);

    const pruneReq = request({
      type: 'pbs-prune-store',
      params: { keepLast: 3, keepDaily: 7, maxDepth: 2, namespace: 'team-a' },
    });
    const prunePreview = await adapter.previewAction(pruneReq);
    assert.equal(prunePreview.allowed, true);
    assert.match(prunePreview.summary, /keep-last=3/);
    const noPolicy = await adapter.previewAction(request({ type: 'pbs-prune-store', params: {} }));
    assert.equal(noPolicy.allowed, false);
    const prune = await adapter.executeAction(pruneReq);
    assert.equal(prune.upid, UPID);
    const pruneCall = calls.find((c) => c.path === '/api2/json/admin/datastore/local/prune-datastore');
    assert.ok(pruneCall);
    const pruneForm = formOf(pruneCall.body);
    assert.equal(pruneForm.get('keep-last'), '3');
    assert.equal(pruneForm.get('keep-daily'), '7');
    assert.equal(pruneForm.get('max-depth'), '2');
    assert.equal(pruneForm.get('ns'), 'team-a');

    const updateReq = request({
      type: 'pbs-store-update',
      params: { comment: 'updated', gcSchedule: 'Tue 04:27', verifyNew: true, clear: ['tuning'] },
    });
    const updatePreview = await adapter.previewAction(updateReq);
    assert.equal(updatePreview.allowed, true);
    const update = await adapter.executeAction(updateReq);
    assert.match(update.upid, /^local:pbs-store-update:/);
    assert.equal((await adapter.actionStatus(update.upid)).state, 'ok');
    const updateCall = calls.find(
      (c) => c.path === '/api2/json/config/datastore/local' && c.method === 'PUT',
    );
    assert.ok(updateCall);
    const updateForm = formOf(updateCall.body);
    assert.equal(updateForm.get('comment'), 'updated');
    assert.equal(updateForm.get('gc-schedule'), 'Tue 04:27');
    assert.equal(updateForm.get('verify-new'), 'true');
    assert.equal(updateForm.get('delete'), 'tuning');

    const createReq = request({
      type: 'pbs-store-create',
      target: target('newstore'),
      params: {
        name: 'newstore',
        path: '/mnt/datastore/newstore',
        backendType: 's3',
        s3Endpoint: 'garage',
        s3Bucket: 'pbs-backups',
        gcSchedule: 'daily',
      },
    });
    const createPreview = await adapter.previewAction(createReq);
    assert.equal(createPreview.allowed, true);
    assert.match(createPreview.summary, /s3/i);
    const create = await adapter.executeAction(createReq);
    assert.equal(create.upid, UPID);
    const createCall = calls.find(
      (c) => c.path === '/api2/json/config/datastore' && c.method === 'POST',
    );
    assert.ok(createCall);
    const createForm = formOf(createCall.body);
    assert.equal(createForm.get('name'), 'newstore');
    assert.equal(createForm.get('backend'), 'type=s3,client=garage,bucket=pbs-backups');
    assert.equal(createForm.get('gc-schedule'), 'daily');

    const deleteReq = request({
      type: 'pbs-store-delete',
      params: { destroyData: true, keepJobConfigs: true },
    });
    const deletePreview = await adapter.previewAction(deleteReq);
    assert.equal(deletePreview.allowed, true);
    assert.ok(deletePreview.warnings.some((w) => w.includes('DESTRUCTIVE')));
    const del = await adapter.executeAction(deleteReq);
    assert.equal(del.upid, UPID);
    const deleteCall = calls.find(
      (c) => c.path === '/api2/json/config/datastore/local' && c.method === 'DELETE',
    );
    assert.ok(deleteCall);
    assert.equal(formOf(deleteCall.query).get('destroy-data'), '1');
    assert.equal(formOf(deleteCall.query).get('keep-job-configs'), '1');

    const denied = await adapter.previewAction(
      request({ type: 'pbs-store-create', params: { name: 'bad/name', path: '/x' } }),
    );
    assert.equal(denied.allowed, false);
  } finally {
    await server.close();
  }
});

test('PBS HTTP endpoints expose overview and gate S3 writes with pbsAdmin', async () => {
  let s3Writes = 0;
  const pbs = await startFakeServer((req) => {
    const path = decodeURIComponent(req.path);
    if (path === '/api2/json/version') return { body: { version: '4.2.15' } };
    if (path === '/api2/json/status/datastore-usage') {
      return { body: [{ store: 'local', total: 1000, used: 250 }] };
    }
    if (path === '/api2/json/config/datastore') {
      return { body: [{ name: 'local', 'gc-schedule': 'daily' }] };
    }
    if (path === '/api2/json/admin/datastore/local/gc') {
      return { body: { 'index-data-bytes': 4000, 'disk-bytes': 1000, 'disk-chunks': 4 } };
    }
    if (path === '/api2/json/nodes/localhost/status') {
      return { body: { cpu: 0.1, cpuinfo: { cpus: 2 }, memory: { used: 1, total: 2 }, root: { used: 1, total: 2 } } };
    }
    if (path === '/api2/json/access/permissions') {
      return { body: { '/': { 'Sys.Modify': 1, 'Datastore.Modify': 1 } } };
    }
    if (path === '/api2/json/config/s3' && req.method === 'GET') {
      return { body: [{ id: 'garage', endpoint: 'garage.local' }] };
    }
    if (path === '/api2/json/config/s3' && req.method === 'POST') {
      s3Writes += 1;
      return { body: null };
    }
    if (path === '/api2/json/config/s3/garage' && req.method === 'GET') {
      return { body: { id: 'garage', endpoint: 'garage.local', 'access-key': 'AK' } };
    }
    return undefined;
  });
  const dir = mkdtempSync(join(tmpdir(), 'unidash-pbs-http-'));
  const baseConfig: Config = {
    server: { host: '127.0.0.1', port: 0, pollMs: 10_000, dataDir: dir, logLevel: 'error', gzip: true },
    providers: [],
    coverage: { maxAgeDays: 7, minFailureDomains: 2, links: [], failureDomains: {} },
    rules: { storageWarnPct: 85, storageCritPct: 95, taskFailWindowHours: 24, requireOverlay: false },
    actions: { confirmTtlSeconds: 60, dryRunTtlSeconds: 300 },
    overlayFile: './config/overlay.json',
  };
  const snapshot = {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    partial: false,
    health: {},
    sources: [],
    resources: [],
    tasks: [],
    findings: [],
    orphans: [],
    stats: {
      guests: 0,
      ct: 0,
      vm: 0,
      running: 0,
      stopped: 0,
      coverage: { redundant: 0, single: 0, stale: 0, missing: 0 },
      tasksFailed24h: 0,
      backupUsage: [],
    },
  } as Snapshot;
  const startHttp = async (pbsAdmin: boolean): Promise<{ baseUrl: string; close: () => Promise<void>; audit: AuditLog }> => {
    const adapter = new PbsAdapter(
      'pbs-lab',
      true,
      client(pbs.baseUrl, 'root@pam!unidash'),
      'localhost',
      undefined,
      client(pbs.baseUrl, 'root@pam!unidash-rw'),
    );
    const audit = new AuditLog(dir);
    const log = createLogger('error');
    const actions = new ActionService(
      [adapter],
      { current: snapshot },
      audit,
      { ...baseConfig, features: { shell: false, hostShell: false, guestAdmin: false, npmWrite: false, pbsAdmin } },
      log,
    );
    const server = createServer({
      config: { ...baseConfig, features: { shell: false, hostShell: false, guestAdmin: false, npmWrite: false, pbsAdmin } },
      log,
      aggregator: { current: snapshot, refresh: async () => snapshot } as never,
      actions,
      jobs: {} as never,
      alerts: { status: () => ({ enabled: false, minSeverity: 'high', repeatHours: 0, retryMinutes: 5, targets: [] }) } as never,
      bus: new Bus(),
      audit,
      startedAt: Date.now(),
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as AddressInfo;
    return {
      baseUrl: `http://127.0.0.1:${addr.port}`,
      audit,
      close: () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    };
  };
  let allowed: Awaited<ReturnType<typeof startHttp>> | null = null;
  try {
    const denied = await startHttp(false);
    const deniedRes = await fetch(`${denied.baseUrl}/api/v1/pbs/s3?source=pbs-lab`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'garage', endpoint: 'garage.local', accessKey: 'AK', secretKey: 'SEC' }),
    });
    assert.equal(deniedRes.status, 403);
    await denied.close();

    allowed = await startHttp(true);
    const overviewRes = await fetch(`${allowed.baseUrl}/api/v1/pbs/overview?source=pbs-lab`);
    assert.equal(overviewRes.status, 200);
    const overview = (await overviewRes.json()) as {
      sources: Array<{ source: string; stores: Array<{ store: string; dedup: { diskBytes: number } }> }>;
    };
    assert.equal(overview.sources[0]?.source, 'pbs-lab');
    assert.equal(overview.sources[0]?.stores[0]?.store, 'local');
    assert.equal(overview.sources[0]?.stores[0]?.dedup.diskBytes, 1000);

    const listRes = await fetch(`${allowed.baseUrl}/api/v1/pbs/s3?source=pbs-lab`);
    assert.equal(listRes.status, 200);
    const listed = (await listRes.json()) as { endpoints: Array<{ id: string }> };
    assert.equal(listed.endpoints[0]?.id, 'garage');
    assert.equal(JSON.stringify(listed).includes('SEC'), false);

    const createRes = await fetch(`${allowed.baseUrl}/api/v1/pbs/s3?source=pbs-lab`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'garage',
        endpoint: 'garage.local',
        accessKey: 'AK',
        secretKey: 'SEC',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { endpoint: { id: string; endpoint: string } };
    assert.equal(created.endpoint.id, 'garage');
    assert.equal(JSON.stringify(created).includes('SEC'), false);
    assert.equal(s3Writes, 1);
    const events = await allowed.audit.tail(20);
    assert.equal(JSON.stringify(events).includes('SEC'), false);
    assert.ok(events.some((e) => e.action === 'pbs.s3.create'));

    const badRes = await fetch(`${allowed.baseUrl}/api/v1/pbs/s3?source=pbs-lab`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'Bad Id', endpoint: 'x', accessKey: 'AK', secretKey: 'SEC' }),
    });
    assert.equal(badRes.status, 422);
  } finally {
    if (allowed) await allowed.close();
    await pbs.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('PBS admin feature flag gates actions and S3 secrets never reach audits', async () => {
  const requests: Array<{ method: string; path: string; body: string }> = [];
  const server = await startFakeServer((req) => {
    const path = decodeURIComponent(req.path);
    requests.push({ method: req.method, path, body: req.body });
    if (path === '/api2/json/access/permissions') {
      return { body: { '/': { 'Sys.Modify': 1, 'Datastore.Modify': 1 } } };
    }
    if (path === '/api2/json/admin/datastore/local/gc' && req.method === 'POST') {
      return { body: UPID };
    }
    if (path === '/api2/json/config/s3' && req.method === 'POST') return { body: null };
    if (path === '/api2/json/config/s3/garage' && req.method === 'GET') {
      return {
        body: { id: 'garage', endpoint: 'garage.local', 'access-key': 'AK' },
      };
    }
    return undefined;
  });
  const dir = mkdtempSync(join(tmpdir(), 'unidash-pbs-admin-'));
  try {
    const adapter = new PbsAdapter(
      'pbs-lab',
      true,
      client(server.baseUrl, 'root@pam!unidash'),
      'localhost',
      undefined,
      client(server.baseUrl, 'root@pam!unidash-rw'),
    );
    const snapshot = {
      resources: [
        {
          uid: 'pbs:pbs-lab/datastore/local',
          source: 'pbs-lab',
          sourceType: 'pbs',
          kind: 'datastore',
          name: 'local',
          status: 'running',
          node: 'localhost',
          tags: [],
        },
      ],
    } as unknown as Snapshot;
    const baseConfig: Config = {
      server: {
        host: '127.0.0.1',
        port: 8787,
        pollMs: 10_000,
        dataDir: dir,
        logLevel: 'error',
        gzip: true,
      },
      providers: [],
      coverage: { maxAgeDays: 7, minFailureDomains: 2, links: [], failureDomains: {} },
      rules: { storageWarnPct: 85, storageCritPct: 95, taskFailWindowHours: 24, requireOverlay: false },
      actions: { confirmTtlSeconds: 60, dryRunTtlSeconds: 300 },
      overlayFile: './config/overlay.json',
    };
    const log = createLogger('error');

    const auditOff = new AuditLog(dir);
    const off = new ActionService(
      [adapter],
      { current: snapshot },
      auditOff,
      { ...baseConfig, features: { shell: false, hostShell: false, guestAdmin: false, npmWrite: false, pbsAdmin: false } },
      log,
    );
    await assert.rejects(
      () => off.create({ type: 'pbs-gc', uid: 'pbs:pbs-lab/datastore/local' }),
      /PBS admin actions are disabled/,
    );
    await assert.rejects(
      () => off.createPbsS3('pbs-lab', { id: 'garage', endpoint: 'garage.local', accessKey: 'AK', secretKey: 'TOPSECRET' }),
      /PBS admin is disabled/,
    );

    const auditOn = new AuditLog(dir);
    const on = new ActionService(
      [adapter],
      { current: snapshot },
      auditOn,
      { ...baseConfig, features: { shell: false, hostShell: false, guestAdmin: false, npmWrite: false, pbsAdmin: true } },
      log,
    );
    const created = await on.create({ type: 'pbs-gc', uid: 'pbs:pbs-lab/datastore/local' });
    assert.equal(created.action.type, 'pbs-gc');
    assert.equal(created.action.state, 'pending');
    assert.equal(created.action.dryRun.summary.includes('garbage collection'), true);
    const confirmed = await on.confirm(created.action.id, created.confirmToken);
    assert.equal(confirmed.state, 'running');
    assert.equal(confirmed.upid, UPID);

    const s3 = await on.createPbsS3('pbs-lab', {
      id: 'garage',
      endpoint: 'garage.local',
      accessKey: 'AK',
      secretKey: 'TOPSECRET',
    });
    assert.equal(s3.id, 'garage');
    assert.equal(JSON.stringify(s3).includes('TOPSECRET'), false);
    const events = await auditOn.tail(50);
    assert.ok(events.some((e) => e.action === 'pbs.s3.create' && e.target === 'pbs:pbs-lab/s3/garage'));
    assert.equal(JSON.stringify(events).includes('TOPSECRET'), false);
    assert.ok(requests.some((r) => r.path === '/api2/json/config/s3' && r.body.includes('secret-key=TOPSECRET')));
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
