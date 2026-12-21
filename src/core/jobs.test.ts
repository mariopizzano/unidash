import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type {
  ActionParams,
  ActionRecord,
  ActionType,
  Capabilities,
} from './action-types.js';
import { ActionError } from './actions.js';
import { AuditLog } from './audit.js';
import type { Config } from './config.js';
import type { JobActionRunner, JobTarget } from './job-types.js';
import { JobService } from './jobs.js';
import { createLogger } from './logger.js';
import type { Resource, Snapshot } from './types.js';

const CAPS: Capabilities[] = [
  {
    source: 'pve-a',
    type: 'pve',
    readOnlyToken: false,
    checkedAt: '2026-12-12T10:00:00.000Z',
    actions: [{ action: 'vzdump', allowed: true }],
  },
  {
    source: 'pbs-a',
    type: 'pbs',
    readOnlyToken: false,
    checkedAt: '2026-12-12T10:00:00.000Z',
    actions: [{ action: 'pbs-verify', allowed: true }],
  },
];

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

function guest(vmid: number, state: 'missing' | 'stale' | 'redundant'): Resource {
  return {
    uid: `pve:pve-a/ct/${vmid}`,
    source: 'pve-a',
    sourceType: 'pve',
    kind: 'ct',
    name: `ct${vmid}`,
    status: 'running',
    vmid,
    tags: [],
    backup: {
      state,
      domains: state === 'redundant' ? ['pve-a/hdd2', 'pbs-a/local'] : [],
      newestAt: state === 'missing' ? null : 1_799_000_000_000,
      sources: [],
    },
  };
}

function snapshot(overrides: { guests?: Resource[] } = {}): Snapshot {
  return {
    schemaVersion: 2,
    generatedAt: '2026-12-12T10:00:00.000Z',
    partial: false,
    health: {},
    sources: [],
    resources: [
      ...(overrides.guests ?? [guest(101, 'missing'), guest(102, 'stale'), guest(103, 'redundant')]),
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
    orphans: [],
    stats: {
      guests: 3,
      ct: 3,
      vm: 0,
      running: 3,
      stopped: 0,
      coverage: { redundant: 1, single: 0, stale: 1, missing: 1 },
      tasksFailed24h: 0,
      backupUsage: [],
    },
  };
}

function action(type: ActionType, uid: string): ActionRecord {
  const target =
    type === 'pbs-verify'
      ? {
          uid,
          source: 'pbs-a',
          sourceType: 'pbs' as const,
          kind: 'datastore' as const,
          name: 'local',
        }
      : {
          uid,
          source: 'pve-a',
          sourceType: 'pve' as const,
          kind: 'ct' as const,
          name: 'guest',
          vmid: 101,
        };
  return {
    id: randomUUID(),
    type,
    source: type === 'pbs-verify' ? 'pbs-a' : 'pve-a',
    target,
    params: {},
    state: 'running',
    dryRun: { summary: '', target, effects: [], warnings: [], willOverwrite: [] },
    createdAt: '2026-12-12T10:00:00.000Z',
    expiresAt: '2026-12-12T10:05:00.000Z',
    confirmExpiresAt: '2026-12-12T10:01:00.000Z',
    upid: `UPID:${type}:1`,
  };
}

class FakeRunner implements JobActionRunner {
  calls: { type: ActionType; uid: string; params?: ActionParams }[] = [];
  actions = new Map<string, ActionRecord>();
  failUids = new Set<string>();
  capabilitiesValue = CAPS;

  async executeAuthorized(input: {
    type: ActionType;
    uid: string;
    params?: ActionParams;
  }): Promise<ActionRecord> {
    this.calls.push(input);
    if (this.failUids.has(input.uid)) throw new ActionError(409, 'locked');
    const record = action(input.type, input.uid);
    this.actions.set(record.id, record);
    return record;
  }

  get(id: string): ActionRecord | null {
    return this.actions.get(id) ?? null;
  }

  async capabilities(): Promise<Capabilities[]> {
    return this.capabilitiesValue;
  }

  completeLatest(state: 'succeeded' | 'failed', error?: string): void {
    const records = Array.from(this.actions.values());
    const last = records[records.length - 1];
    if (!last) return;
    this.actions.set(last.id, { ...last, state, ...(error ? { error } : {}) });
  }
}

function setup(overrides: { guests?: Resource[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'unidash-jobs-'));
  const audit = new AuditLog(dir);
  const runner = new FakeRunner();
  let now = 1_800_000_000_000;
  const service = new JobService(
    runner,
    { current: snapshot(overrides) },
    config(),
    audit,
    createLogger('error'),
    { now: () => now, pollIntervalMs: 1000 },
  );
  return {
    dir,
    audit,
    runner,
    service,
    tick: (ms: number) => {
      now += ms;
    },
  };
}

test('job dry-run lists missing and stale guests and returns a one-time token', async () => {
  const { service, audit, dir } = setup();
  try {
    const created = await service.create({
      type: 'backup-missing',
      pve: 'pve-a',
      pbs: 'pbs-a',
      storage: 'hdd2',
      verify: true,
    });

    assert.equal(created.job.state, 'pending');
    assert.deepEqual(
      created.job.targets.map((t) => [t.vmid, t.backupState]),
      [
        [101, 'missing'],
        [102, 'stale'],
      ],
    );
    assert.equal(created.job.verify, true);
    assert.equal(created.job.pbsDatastore, 'local');
    assert.match(created.job.dryRun.summary, /back up 2 guest/);
    assert.ok(created.confirmToken.length > 20);
    assert.equal(
      (created.job as unknown as Record<string, unknown>).confirmTokenHash,
      undefined,
    );

    const events = await audit.tail(10);
    assert.equal(events[0]?.action, 'job.request');
    assert.equal(events[0]?.target, 'pve-a->pbs-a');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('job confirm backs up targets sequentially without verify', async () => {
  const { service, runner, audit, dir } = setup();
  try {
    const created = await service.create({
      type: 'backup-missing',
      pve: 'pve-a',
      pbs: 'pbs-a',
      storage: 'hdd2',
      verify: false,
    });

    await service.confirm(created.job.id, created.confirmToken);
    assert.equal(runner.calls.length, 1);
    assert.equal(runner.calls[0]?.type, 'vzdump');
    assert.equal(runner.calls[0]?.uid, 'pve:pve-a/ct/101');

    runner.completeLatest('succeeded');
    await service.pollOnce();
    assert.equal(runner.calls.length, 2);
    assert.equal(runner.calls[1]?.uid, 'pve:pve-a/ct/102');

    runner.completeLatest('succeeded');
    await service.pollOnce();

    const job = service.get(created.job.id);
    assert.equal(job?.state, 'succeeded');
    assert.deepEqual(job?.result, { backedUp: 2, verified: 0, failed: 0, skipped: 0 });

    const events = await audit.tail(20);
    assert.ok(events.some((e) => e.action === 'job.confirm'));
    assert.ok(events.some((e) => e.action === 'job.result' && e.result === 'ok'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('job confirm runs a PBS verify after each successful backup', async () => {
  const { service, runner, dir } = setup();
  try {
    const created = await service.create({
      type: 'backup-missing',
      pve: 'pve-a',
      pbs: 'pbs-a',
      storage: 'hdd2',
      verify: true,
    });

    await service.confirm(created.job.id, created.confirmToken);
    runner.completeLatest('succeeded');
    await service.pollOnce();

    assert.equal(runner.calls.length, 2);
    assert.equal(runner.calls[1]?.type, 'pbs-verify');
    assert.equal(runner.calls[1]?.uid, 'pbs:pbs-a/datastore/local');
    assert.deepEqual(runner.calls[1]?.params, { vmid: 101, backupType: 'ct' });

    runner.completeLatest('succeeded');
    await service.pollOnce();

    assert.equal(runner.calls.length, 3);
    assert.equal(runner.calls[2]?.type, 'vzdump');
    assert.equal(runner.calls[2]?.uid, 'pve:pve-a/ct/102');

    runner.completeLatest('succeeded');
    await service.pollOnce();
    runner.completeLatest('succeeded');
    await service.pollOnce();

    const job = service.get(created.job.id);
    assert.equal(job?.state, 'succeeded');
    assert.deepEqual(job?.result, { backedUp: 0, verified: 2, failed: 0, skipped: 0 });
    assert.equal(job?.targets.every((t) => t.status === 'verified'), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a locked target is skipped and the job continues', async () => {
  const { service, runner, dir } = setup();
  try {
    runner.failUids.add('pve:pve-a/ct/101');
    const created = await service.create({
      type: 'backup-missing',
      pve: 'pve-a',
      pbs: 'pbs-a',
      storage: 'hdd2',
      verify: false,
    });

    await service.confirm(created.job.id, created.confirmToken);
    // first target skipped, second started in the same loop
    assert.equal(runner.calls.length, 2);
    runner.completeLatest('succeeded');
    await service.pollOnce();

    const job = service.get(created.job.id);
    assert.equal(job?.state, 'partial');
    assert.equal(job?.targets.find((t: JobTarget) => t.vmid === 101)?.status, 'skipped');
    assert.equal(job?.targets.find((t: JobTarget) => t.vmid === 102)?.status, 'backed-up');
    assert.deepEqual(job?.result, { backedUp: 1, verified: 0, failed: 0, skipped: 1 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a job with no targets succeeds as a no-op', async () => {
  const { service, runner, dir } = setup({ guests: [guest(103, 'redundant')] });
  try {
    const created = await service.create({
      type: 'backup-missing',
      pve: 'pve-a',
      pbs: 'pbs-a',
      storage: 'hdd2',
    });
    assert.equal(created.job.targets.length, 0);
    assert.match(created.job.dryRun.warnings.join(' '), /No guests/);

    await service.confirm(created.job.id, created.confirmToken);
    assert.equal(runner.calls.length, 0);
    const job = service.get(created.job.id);
    assert.equal(job?.state, 'succeeded');
    assert.deepEqual(job?.result, { backedUp: 0, verified: 0, failed: 0, skipped: 0 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('job token expiry and invalid input are rejected', async () => {
  const { service, runner, tick, dir } = setup();
  try {
    const created = await service.create({
      type: 'backup-missing',
      pve: 'pve-a',
      pbs: 'pbs-a',
      storage: 'hdd2',
      verify: true,
    });
    tick(61_000);
    await assert.rejects(
      () => service.confirm(created.job.id, created.confirmToken),
      (e: unknown) => e instanceof ActionError && e.status === 410,
    );
    assert.equal(service.get(created.job.id)?.state, 'expired');

    await assert.rejects(
      () =>
        service.create({
          type: 'backup-missing',
          pve: 'pve-a',
          pbs: 'pbs-a',
          storage: 'missing',
        }),
      (e: unknown) => e instanceof ActionError && e.status === 422,
    );

    await assert.rejects(
      () =>
        service.create({
          type: 'backup-missing',
          pve: 'pve-a',
          pbs: 'nope',
          storage: 'hdd2',
        }),
      (e: unknown) => e instanceof ActionError && e.status === 422,
    );

    runner.capabilitiesValue = CAPS.map((c) =>
      c.source === 'pve-a'
        ? { ...c, actions: [{ action: 'vzdump' as const, allowed: false, reason: 'denied' }] }
        : c,
    );
    await assert.rejects(
      () =>
        service.create({
          type: 'backup-missing',
          pve: 'pve-a',
          pbs: 'pbs-a',
          storage: 'hdd2',
        }),
      (e: unknown) => e instanceof ActionError && e.status === 403,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
