import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ActionError } from '../core/actions.js';
import type { ActionService } from '../core/actions.js';
import type { Aggregator } from '../core/aggregator.js';
import type { AlertService } from '../core/alerts.js';
import { AuditLog } from '../core/audit.js';
import { Bus } from '../core/bus.js';
import type { Config } from '../core/config.js';
import type { CreateJobInput, JobRecord } from '../core/job-types.js';
import type { JobService } from '../core/jobs.js';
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

function snapshot(): Snapshot {
  return {
    schemaVersion: 2,
    generatedAt: '2026-12-12T10:00:00.000Z',
    partial: false,
    health: {},
    sources: [],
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
      {
        uid: 'pve:pve-a/storage/hdd2',
        source: 'pve-a',
        sourceType: 'pve',
        kind: 'datastore',
        name: 'hdd2',
        status: 'running',
        tags: [],
        content: ['backup'],
        disk: { used: 1, max: 10 },
      },
      {
        uid: 'pbs:pbs-a/datastore/local',
        source: 'pbs-a',
        sourceType: 'pbs',
        kind: 'datastore',
        name: 'local',
        status: 'running',
        tags: [],
        content: ['backup'],
        disk: { used: 5, max: 10 },
      },
    ],
    tasks: [],
    findings: [],
    orphans: [
      {
        source: 'pbs-a',
        sourceKey: 'pbs-a/local',
        datastore: 'local',
        vmid: 999,
        copies: 1,
        lastAt: 1_799_000_000_000,
      },
    ],
    stats: {
      guests: 1,
      ct: 1,
      vm: 0,
      running: 1,
      stopped: 0,
      coverage: { redundant: 0, single: 0, stale: 0, missing: 1 },
      tasksFailed24h: 0,
      backupUsage: [{ source: 'pbs-a', label: 'local', used: 5, total: 10, pct: 50 }],
    },
  };
}

const JOB: JobRecord = {
  id: 'job-1',
  type: 'backup-missing',
  state: 'pending',
  link: { pve: 'pve-a', pbs: 'pbs-a', datastores: ['local'] },
  storage: 'hdd2',
  pbsDatastore: 'local',
  verify: true,
  targets: [
    {
      uid: 'pve:pve-a/ct/101',
      vmid: 101,
      name: 'ct101',
      kind: 'ct',
      backupState: 'missing',
      status: 'pending',
    },
  ],
  dryRun: {
    summary: 'back up 1 guest(s) from pve-a to hdd2 and verify on pbs-a/local',
    link: { pve: 'pve-a', pbs: 'pbs-a', datastores: ['local'] },
    storage: 'hdd2',
    pbsDatastore: 'local',
    verify: true,
    targets: [
      {
        uid: 'pve:pve-a/ct/101',
        vmid: 101,
        name: 'ct101',
        kind: 'ct',
        backupState: 'missing',
        status: 'pending',
      },
    ],
    effects: ['effect'],
    warnings: [],
    willOverwrite: [],
  },
  createdAt: '2026-12-12T10:00:00.000Z',
  expiresAt: '2026-12-12T10:05:00.000Z',
  confirmExpiresAt: '2026-12-12T10:01:00.000Z',
};

interface Calls {
  created?: CreateJobInput;
  confirmed?: { id: string; token: string };
}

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

function jobsStub(calls: Calls): JobService {
  return {
    create: async (input: CreateJobInput) => {
      calls.created = input;
      return {
        job: JOB,
        confirmToken: 'job-token-1234567890',
        confirmExpiresAt: JOB.confirmExpiresAt,
      };
    },
    confirm: async (id: string, token: string) => {
      calls.confirmed = { id, token };
      if (token !== 'job-good-token-1234567890') {
        throw new ActionError(403, 'invalid confirmation token');
      }
      return { ...JOB, state: 'running' };
    },
    get: (id: string) => (id === JOB.id ? JOB : null),
    list: () => [JOB],
  } as unknown as JobService;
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
    actions: actionsStub(),
    jobs: jobsStub(calls),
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

test('job endpoints create, read, list and confirm', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unidash-jobs-http-'));
  const calls: Calls = {};
  const server = await start(calls, dir);

  try {
    const created = await fetch(`${server.baseUrl}/api/v1/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'backup-missing',
        pve: 'pve-a',
        pbs: 'pbs-a',
        storage: 'hdd2',
        verify: true,
      }),
    });
    assert.equal(created.status, 201);
    const body = (await created.json()) as { confirmToken: string };
    assert.equal(body.confirmToken, 'job-token-1234567890');
    assert.deepEqual(calls.created, {
      type: 'backup-missing',
      pve: 'pve-a',
      pbs: 'pbs-a',
      storage: 'hdd2',
      verify: true,
    });

    const get = await fetch(`${server.baseUrl}/api/v1/jobs/${JOB.id}`);
    assert.equal(get.status, 200);
    assert.equal(((await get.json()) as { job: JobRecord }).job.id, JOB.id);

    const confirmed = await fetch(`${server.baseUrl}/api/v1/jobs/${JOB.id}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'job-good-token-1234567890' }),
    });
    assert.equal(confirmed.status, 200);
    assert.equal(((await confirmed.json()) as { job: JobRecord }).job.state, 'running');
    assert.deepEqual(calls.confirmed, { id: JOB.id, token: 'job-good-token-1234567890' });

    const list = await fetch(`${server.baseUrl}/api/v1/jobs`);
    assert.equal(list.status, 200);
    assert.equal(((await list.json()) as { jobs: JobRecord[] }).jobs.length, 1);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('job input, token and lookup errors keep their status', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unidash-jobs-http-'));
  const calls: Calls = {};
  const server = await start(calls, dir);

  try {
    const bad = await fetch(`${server.baseUrl}/api/v1/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'backup-missing', pve: 'pve-a' }),
    });
    assert.equal(bad.status, 400);

    const forbidden = await fetch(`${server.baseUrl}/api/v1/jobs/${JOB.id}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'wrong-token-1234567890' }),
    });
    assert.equal(forbidden.status, 403);

    const missing = await fetch(`${server.baseUrl}/api/v1/jobs/nope`);
    assert.equal(missing.status, 404);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('orphans and retention endpoints expose the report', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unidash-jobs-http-'));
  const calls: Calls = {};
  const server = await start(calls, dir);

  try {
    const orphans = await fetch(`${server.baseUrl}/api/v1/orphans`);
    assert.equal(orphans.status, 200);
    const orphansBody = (await orphans.json()) as { orphans: { vmid: number }[] };
    assert.equal(orphansBody.orphans[0]?.vmid, 999);

    const retention = await fetch(`${server.baseUrl}/api/v1/retention`);
    assert.equal(retention.status, 200);
    const retentionBody = (await retention.json()) as {
      summary: { guests: number; missing: number; orphans: number };
      policy: { maxAgeDays: number; minFailureDomains: number };
      guests: unknown[];
      datastores: unknown[];
    };
    assert.equal(retentionBody.summary.guests, 1);
    assert.equal(retentionBody.summary.missing, 1);
    assert.equal(retentionBody.summary.orphans, 1);
    assert.deepEqual(retentionBody.policy, { maxAgeDays: 7, minFailureDomains: 2 });
    assert.equal(retentionBody.guests.length, 1);
    assert.equal(retentionBody.datastores.length, 1);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
