import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ActionError } from '../core/actions.js';
import type { ActionCreation, ActionRecord, Capabilities } from '../core/action-types.js';
import type { ActionService, CreateActionInput } from '../core/actions.js';
import type { Aggregator } from '../core/aggregator.js';
import type { AlertService } from '../core/alerts.js';
import type { JobService } from '../core/jobs.js';
import { AuditLog } from '../core/audit.js';
import { Bus } from '../core/bus.js';
import type { Config } from '../core/config.js';
import { createLogger } from '../core/logger.js';
import type { Snapshot } from '../core/types.js';
import { createServer } from './server.js';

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

function snapshot(): Snapshot {
  return {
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
  };
}

const ACTION: ActionRecord = {
  id: 'act-1',
  type: 'vzdump',
  source: 'pve-a',
  target: {
    uid: 'pve:pve-a/ct/101',
    source: 'pve-a',
    sourceType: 'pve',
    kind: 'ct',
    name: 'ct101',
    vmid: 101,
    node: 'pve',
  },
  params: { storage: 'hdd2' },
  state: 'pending',
  dryRun: {
    summary: 'vzdump ct101',
    target: {
      uid: 'pve:pve-a/ct/101',
      source: 'pve-a',
      sourceType: 'pve',
      kind: 'ct',
      name: 'ct101',
      vmid: 101,
      node: 'pve',
    },
    effects: ['effect'],
    warnings: [],
    willOverwrite: [],
  },
  createdAt: '2026-12-12T10:00:00.000Z',
  expiresAt: '2026-12-12T10:05:00.000Z',
  confirmExpiresAt: '2026-12-12T10:01:00.000Z',
};

const CAPABILITIES: Capabilities[] = [
  {
    source: 'pve-a',
    type: 'pve',
    readOnlyToken: false,
    checkedAt: '2026-12-12T10:00:00.000Z',
    actions: [{ action: 'vzdump', allowed: true }],
  },
];

interface Calls {
  created?: CreateActionInput;
  confirmed?: { id: string; token: string };
}

function actionsStub(calls: Calls): ActionService {
  return {
    capabilities: async () => CAPABILITIES,
    create: async (input: CreateActionInput): Promise<ActionCreation> => {
      calls.created = input;
      return {
        action: ACTION,
        confirmToken: 'token-value-1234567890',
        confirmExpiresAt: ACTION.confirmExpiresAt,
      };
    },
    confirm: async (id: string, token: string): Promise<ActionRecord> => {
      calls.confirmed = { id, token };
      if (token !== 'good-token-1234567890') {
        throw new ActionError(403, 'invalid confirmation token');
      }
      return { ...ACTION, state: 'running' };
    },
    get: (id: string) => (id === ACTION.id ? ACTION : null),
    list: () => [ACTION],
  } as unknown as ActionService;
}

async function start(calls: Calls, dir: string): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const snap = snapshot();
  const aggregator = {
    get current() {
      return snap;
    },
    refresh: async () => snap,
  } as unknown as Aggregator;

  const server = createServer({
    config: config(),
    log: createLogger('error'),
    aggregator,
    actions: actionsStub(calls),
    jobs: {
      create: async () => {
        throw new Error('not used');
      },
      confirm: async () => {
        throw new Error('not used');
      },
      get: () => null,
      list: () => [],
    } as unknown as JobService,
    alerts: {
      status: () => ({
        enabled: false,
        minSeverity: 'high',
        repeatHours: 0,
        retryMinutes: 5,
        targets: [],
      }),
    } as unknown as AlertService,
    bus: new Bus(),
    audit: new AuditLog(dir),
    startedAt: Date.now(),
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

test('action endpoints create, read and confirm', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unidash-actions-http-'));
  const calls: Calls = {};
  const server = await start(calls, dir);

  try {
    const created = await fetch(`${server.baseUrl}/api/v1/actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'vzdump', uid: 'pve:pve-a/ct/101', params: { storage: 'hdd2' } }),
    });
    assert.equal(created.status, 201);
    const creation = (await created.json()) as ActionCreation;
    assert.equal(creation.confirmToken, 'token-value-1234567890');
    assert.deepEqual(calls.created, {
      type: 'vzdump',
      uid: 'pve:pve-a/ct/101',
      params: { storage: 'hdd2' },
    });

    const get = await fetch(`${server.baseUrl}/api/v1/actions/${ACTION.id}`);
    assert.equal(get.status, 200);
    assert.equal(((await get.json()) as { action: ActionRecord }).action.id, ACTION.id);

    const confirmed = await fetch(`${server.baseUrl}/api/v1/actions/${ACTION.id}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'good-token-1234567890' }),
    });
    assert.equal(confirmed.status, 200);
    assert.deepEqual(calls.confirmed, { id: ACTION.id, token: 'good-token-1234567890' });
    assert.equal(((await confirmed.json()) as { action: ActionRecord }).action.state, 'running');

    const list = await fetch(`${server.baseUrl}/api/v1/actions`);
    assert.equal(list.status, 200);
    assert.equal(((await list.json()) as { actions: ActionRecord[] }).actions.length, 1);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('action errors keep their status and body', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unidash-actions-http-'));
  const calls: Calls = {};
  const server = await start(calls, dir);

  try {
    const forbidden = await fetch(`${server.baseUrl}/api/v1/actions/${ACTION.id}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'wrong-token-1234567890' }),
    });
    assert.equal(forbidden.status, 403);
    assert.equal(((await forbidden.json()) as { error: string }).error, 'invalid confirmation token');

    const missing = await fetch(`${server.baseUrl}/api/v1/actions/nope`);
    assert.equal(missing.status, 404);

    const notJson = await fetch(`${server.baseUrl}/api/v1/actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: 'hello',
    });
    assert.equal(notJson.status, 415);

    const noBody = await fetch(`${server.baseUrl}/api/v1/actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    assert.equal(noBody.status, 400);

    const wrongMethod = await fetch(`${server.baseUrl}/api/v1/actions`, { method: 'PUT' });
    assert.equal(wrongMethod.status, 405);
    assert.match(wrongMethod.headers.get('allow') ?? '', /GET/);
    assert.match(wrongMethod.headers.get('allow') ?? '', /POST/);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('capabilities endpoint exposes per-source actions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unidash-actions-http-'));
  const calls: Calls = {};
  const server = await start(calls, dir);

  try {
    const res = await fetch(`${server.baseUrl}/api/v1/capabilities`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { sources: Capabilities[] };
    assert.equal(body.sources.length, 1);
    assert.equal(body.sources[0]?.source, 'pve-a');
    assert.equal(body.sources[0]?.actions[0]?.action, 'vzdump');
    assert.equal(body.sources[0]?.actions[0]?.allowed, true);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
