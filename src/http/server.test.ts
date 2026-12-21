import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ActionService } from '../core/actions.js';
import type { Aggregator } from '../core/aggregator.js';
import type { AlertService } from '../core/alerts.js';
import type { JobService } from '../core/jobs.js';
import { AuditLog } from '../core/audit.js';
import { Bus } from '../core/bus.js';
import type { Config } from '../core/config.js';
import { createLogger } from '../core/logger.js';
import type { Snapshot } from '../core/types.js';
import { createServer } from './server.js';

function actionsStub(): ActionService {
  return {
    capabilities: async () => [],
    create: async () => {
      throw new Error('not used');
    },
    confirm: async () => {
      throw new Error('not used');
    },
    get: () => null,
    list: () => [],
  } as unknown as ActionService;
}

function jobsStub(): JobService {
  return {
    create: async () => {
      throw new Error('not used');
    },
    confirm: async () => {
      throw new Error('not used');
    },
    get: () => null,
    list: () => [],
  } as unknown as JobService;
}

function alertsStub(): AlertService {
  return {
    status: () => ({
      enabled: false,
      minSeverity: 'high',
      repeatHours: 0,
      retryMinutes: 5,
      targets: [],
    }),
  } as unknown as AlertService;
}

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

function snapshot(state: 'ok' | 'down'): Snapshot {
  return {
    schemaVersion: 2,
    generatedAt: new Date(1_800_000_000_000).toISOString(),
    partial: state === 'down',
    health: {
      'pve-a': {
        source: 'pve-a',
        type: 'pve',
        state,
        configured: true,
        required: true,
        detail: state === 'ok' ? '1 node(s) online' : 'connection refused',
        checkedAt: new Date(1_800_000_000_000).toISOString(),
        stale: state === 'down',
      },
    },
    sources: [{ id: 'pve-a', type: 'pve', state, required: true }],
    resources: [
      {
        uid: 'pve:pve-a/ct/101',
        source: 'pve-a',
        sourceType: 'pve',
        kind: 'ct',
        name: 'ct101',
        status: 'running',
        vmid: 101,
        tags: [],
        backup: { state: 'missing', domains: [], sources: [], newestAt: null },
      },
    ],
    tasks: [],
    findings: [],
    orphans: [],
    stats: {
      guests: 1,
      ct: 1,
      vm: 0,
      running: 1,
      stopped: 0,
      coverage: { redundant: 0, single: 0, stale: 0, missing: 1 },
      tasksFailed24h: 0,
      backupUsage: [],
    },
  };
}

async function start(
  holder: { current: Snapshot },
  auditDir: string,
  uiDir?: string,
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const aggregator = {
    get current() {
      return holder.current;
    },
    refresh: async () => holder.current,
  } as unknown as Aggregator;

  const server = createServer({
    config: config(),
    log: createLogger('error'),
    aggregator,
    actions: actionsStub(),
    jobs: jobsStub(),
    alerts: alertsStub(),
    bus: new Bus(),
    audit: new AuditLog(auditDir),
    startedAt: Date.now(),
    ...(uiDir ? { uiDir } : {}),
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

test('health, snapshot and sources endpoints', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unidash-http-'));
  const holder = { current: snapshot('ok') };
  const server = await start(holder, dir);

  try {
    const health = await fetch(`${server.baseUrl}/health`);
    assert.equal(health.status, 200);
    const healthBody = (await health.json()) as Record<string, unknown>;
    assert.equal(healthBody.status, 'ok');
    assert.equal((healthBody.providers as Record<string, { state: string }>)['pve-a']?.state, 'ok');

    const snap = await fetch(`${server.baseUrl}/api/v1/snapshot`);
    assert.equal(snap.status, 200);
    assert.equal(((await snap.json()) as { schemaVersion: number }).schemaVersion, 2);

    const sources = await fetch(`${server.baseUrl}/api/v1/sources`);
    assert.equal(sources.status, 200);
    const sourcesBody = (await sources.json()) as { sources: { id: string }[] };
    assert.equal(sourcesBody.sources[0]?.id, 'pve-a');

    const page = await fetch(`${server.baseUrl}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /unidash/);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('alert status endpoint exposes configuration without secrets', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unidash-http-'));
  const holder = { current: snapshot('ok') };
  const server = await start(holder, dir);

  try {
    const res = await fetch(`${server.baseUrl}/api/v1/alerts`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { enabled: boolean; targets: unknown[] };
    assert.equal(body.enabled, false);
    assert.deepEqual(body.targets, []);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a required source down yields 503 but the snapshot stays available', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unidash-http-'));
  const holder = { current: snapshot('down') };
  const server = await start(holder, dir);

  try {
    const health = await fetch(`${server.baseUrl}/health`);
    assert.equal(health.status, 503);
    const body = (await health.json()) as { status: string; partial: boolean };
    assert.equal(body.status, 'down');
    assert.equal(body.partial, true);

    const snap = await fetch(`${server.baseUrl}/api/v1/snapshot`);
    assert.equal(snap.status, 200);
    assert.equal(((await snap.json()) as { partial: boolean }).partial, true);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('serves the built UI with SPA fallback and keeps API 404s JSON', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unidash-ui-'));
  const uiDir = join(dir, 'ui');
  mkdirSync(join(uiDir, 'assets'), { recursive: true });
  writeFileSync(join(uiDir, 'index.html'), '<!doctype html><title>unidash</title><div id="root"></div>');
  writeFileSync(join(uiDir, 'assets', 'app.js'), 'console.log("ui");');

  const holder = { current: snapshot('ok') };
  const server = await start(holder, dir, uiDir);

  try {
    const root = await fetch(`${server.baseUrl}/`);
    assert.equal(root.status, 200);
    assert.match(root.headers.get('content-type') ?? '', /text\/html/);
    assert.match(root.headers.get('content-security-policy') ?? '', /fonts\.googleapis\.com/);
    assert.match(await root.text(), /id="root"/);

    const asset = await fetch(`${server.baseUrl}/assets/app.js`);
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get('content-type') ?? '', /javascript/);
    assert.match(asset.headers.get('cache-control') ?? '', /immutable/);
    assert.match(await asset.text(), /console\.log/);

    const spa = await fetch(`${server.baseUrl}/guests`);
    assert.equal(spa.status, 200);
    assert.match(await spa.text(), /id="root"/);

    const missingAsset = await fetch(`${server.baseUrl}/assets/missing.js`);
    assert.equal(missingAsset.status, 404);
    assert.match(missingAsset.headers.get('content-type') ?? '', /application\/json/);

    const api404 = await fetch(`${server.baseUrl}/api/v1/nope`);
    assert.equal(api404.status, 404);
    assert.match(api404.headers.get('content-type') ?? '', /application\/json/);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('write methods are rejected', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unidash-http-'));
  const holder = { current: snapshot('ok') };
  const server = await start(holder, dir);

  try {
    const res = await fetch(`${server.baseUrl}/health`, { method: 'POST' });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get('allow'), 'GET');
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
