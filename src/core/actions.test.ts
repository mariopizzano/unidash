import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type {
  ActionExecutionRequest,
  ActionExecutionResult,
  ActionPreview,
  ActionTaskStatus,
  Capabilities,
} from './action-types.js';
import { ActionError, ActionService } from './actions.js';
import { AuditLog } from './audit.js';
import type { Config } from './config.js';
import { createLogger } from './logger.js';
import type { Provider } from '../providers/provider.js';
import type { Health, Resource, Snapshot, Task } from './types.js';

class FakeActionProvider implements Provider {
  readonly id = 'pve-a';
  readonly type = 'pve' as const;
  readonly required = true;
  calls: ActionExecutionRequest[] = [];
  capabilityAllowed = true;
  previewAllowed = true;
  taskStatus: ActionTaskStatus = { state: 'ok', exitStatus: 'OK' };

  async health(): Promise<Health> {
    return {
      source: this.id,
      type: this.type,
      state: 'ok',
      configured: true,
      required: true,
      detail: 'ok',
      checkedAt: new Date().toISOString(),
      stale: false,
    };
  }

  async inventory(): Promise<Resource[]> {
    return [];
  }

  async tasks(): Promise<Task[]> {
    return [];
  }

  async capabilities(): Promise<Capabilities> {
    return {
      source: this.id,
      type: this.type,
      readOnlyToken: false,
      checkedAt: new Date().toISOString(),
      actions: [
        {
          action: 'vzdump',
          allowed: this.capabilityAllowed,
          ...(this.capabilityAllowed ? {} : { reason: 'VM.Backup not granted' }),
        },
      ],
    };
  }

  async previewAction(request: ActionExecutionRequest): Promise<ActionPreview> {
    return {
      allowed: this.previewAllowed,
      ...(this.previewAllowed ? {} : { reason: 'specific permission denied' }),
      summary: `vzdump ${request.target.name}`,
      effects: ['effect'],
      warnings: [],
      willOverwrite: [],
    };
  }

  async executeAction(request: ActionExecutionRequest): Promise<ActionExecutionResult> {
    this.calls.push(request);
    return { upid: 'UPID:pve:1:2:3:4:vzdump:101:root@pam:', node: 'pve' };
  }

  async actionStatus(): Promise<ActionTaskStatus> {
    return this.taskStatus;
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
  const guest: Resource = {
    uid: 'pve:pve-a/ct/101',
    source: 'pve-a',
    sourceType: 'pve',
    kind: 'ct',
    name: 'ct101',
    status: 'running',
    node: 'pve',
    vmid: 101,
    tags: [],
  };
  const store: Resource = {
    uid: 'pve:pve-a/storage/hdd2',
    source: 'pve-a',
    sourceType: 'pve',
    kind: 'datastore',
    name: 'hdd2',
    status: 'running',
    tags: [],
    content: ['backup'],
    disk: { used: 1, max: 2 },
  };
  return {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    partial: false,
    health: {},
    sources: [],
    resources: [guest, store],
    tasks: [],
    findings: [],
    orphans: [],
    stats: {
      guests: 1,
      ct: 1,
      vm: 0,
      running: 1,
      stopped: 0,
      coverage: { redundant: 0, single: 1, stale: 0, missing: 0 },
      tasksFailed24h: 0,
      backupUsage: [],
    },
  };
}

function setup(provider = new FakeActionProvider()): {
  service: ActionService;
  provider: FakeActionProvider;
  audit: AuditLog;
  dir: string;
  tick: (ms: number) => void;
} {
  const dir = mkdtempSync(join(tmpdir(), 'unidash-actions-'));
  const audit = new AuditLog(dir);
  let now = 1_800_000_000_000;
  const service = new ActionService(
    [provider],
    { current: snapshot() },
    audit,
    config(),
    createLogger('error'),
    { now: () => now, pollIntervalMs: 1000 },
  );
  return {
    service,
    provider,
    audit,
    dir,
    tick: (ms: number) => {
      now += ms;
    },
  };
}

test('create returns a dry-run and an ephemeral token, and audits the request', async () => {
  const { service, audit, dir } = setup();
  try {
    const created = await service.create({
      type: 'vzdump',
      uid: 'pve:pve-a/ct/101',
      params: { storage: 'hdd2' },
    });

    assert.equal(created.action.state, 'pending');
    assert.equal(created.action.type, 'vzdump');
    assert.equal(created.action.dryRun.summary, 'vzdump ct101');
    assert.deepEqual(created.action.dryRun.effects, ['effect']);
    assert.ok(created.confirmToken.length > 20);
    assert.ok(
      Date.parse(created.action.confirmExpiresAt) < Date.parse(created.action.expiresAt),
      'confirm window is shorter than the dry-run lifetime',
    );
    assert.equal((created.action as unknown as Record<string, unknown>).confirmTokenHash, undefined);

    const events = await audit.tail(10);
    assert.equal(events[0]?.action, 'action.request');
    assert.equal(events[0]?.target, 'pve:pve-a/ct/101');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('wrong token does not execute and a correct token does', async () => {
  const { service, provider, dir } = setup();
  try {
    const created = await service.create({
      type: 'vzdump',
      uid: 'pve:pve-a/ct/101',
      params: { storage: 'hdd2' },
    });

    await assert.rejects(
      () => service.confirm(created.action.id, 'not-the-token'),
      (e: unknown) => e instanceof ActionError && e.status === 403,
    );
    assert.equal(provider.calls.length, 0);

    const confirmed = await service.confirm(created.action.id, created.confirmToken);
    assert.equal(confirmed.state, 'running');
    assert.equal(confirmed.upid, 'UPID:pve:1:2:3:4:vzdump:101:root@pam:');
    assert.equal(provider.calls.length, 1);
    assert.equal(provider.calls[0]?.params.storage, 'hdd2');

    await assert.rejects(
      () => service.confirm(created.action.id, created.confirmToken),
      (e: unknown) => e instanceof ActionError && e.status === 409,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('polling a task finalizes the action, releases the lock and audits the result', async () => {
  const { service, provider, audit, dir } = setup();
  try {
    const created = await service.create({
      type: 'vzdump',
      uid: 'pve:pve-a/ct/101',
      params: { storage: 'hdd2' },
    });
    await service.confirm(created.action.id, created.confirmToken);

    // a second action cannot start while the first holds the guest lock
    await assert.rejects(
      () =>
        service.create({
          type: 'vzdump',
          uid: 'pve:pve-a/ct/101',
          params: { storage: 'hdd2' },
        }),
      (e: unknown) =>
        e instanceof ActionError &&
        e.status === 409 &&
        (e.details as { activeActionId?: string }).activeActionId === created.action.id,
    );

    provider.taskStatus = { state: 'ok', exitStatus: 'OK' };
    await service.pollOnce();

    const done = service.get(created.action.id);
    assert.equal(done?.state, 'succeeded');
    assert.equal(done?.result, 'OK');
    assert.ok(done?.endedAt);

    const events = await audit.tail(20);
    assert.ok(events.some((e) => e.action === 'action.confirm'));
    assert.ok(events.some((e) => e.action === 'action.result' && e.result === 'ok'));

    // lock is released: a new action for the same guest is accepted
    const second = await service.create({
      type: 'vzdump',
      uid: 'pve:pve-a/ct/101',
      params: { storage: 'hdd2' },
    });
    assert.equal(second.action.state, 'pending');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an expired confirmation token is rejected with 410', async () => {
  const { service, tick, dir } = setup();
  try {
    const created = await service.create({
      type: 'vzdump',
      uid: 'pve:pve-a/ct/101',
      params: { storage: 'hdd2' },
    });
    tick(61_000);
    await assert.rejects(
      () => service.confirm(created.action.id, created.confirmToken),
      (e: unknown) => e instanceof ActionError && e.status === 410,
    );
    assert.equal(service.get(created.action.id)?.state, 'expired');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('capability and target preview denials are enforced', async () => {
  const { service, provider, dir } = setup();
  try {
    provider.capabilityAllowed = false;
    await assert.rejects(
      () =>
        service.create({
          type: 'vzdump',
          uid: 'pve:pve-a/ct/101',
          params: { storage: 'hdd2' },
        }),
      (e: unknown) => e instanceof ActionError && e.status === 403,
    );

    provider.capabilityAllowed = true;
    provider.previewAllowed = false;
    await assert.rejects(
      () =>
        service.create({
          type: 'vzdump',
          uid: 'pve:pve-a/ct/101',
          params: { storage: 'hdd2' },
        }),
      (e: unknown) => e instanceof ActionError && e.status === 403,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('invalid params and unknown targets are rejected', async () => {
  const { service, dir } = setup();
  try {
    await assert.rejects(
      () => service.create({ type: 'vzdump', uid: 'pve:pve-a/ct/101', params: { storage: 1 } }),
      (e: unknown) => e instanceof ActionError && e.status === 422,
    );
    await assert.rejects(
      () => service.create({ type: 'stop', uid: 'pve:pve-a/ct/101', params: { force: 'yes' } }),
      (e: unknown) => e instanceof ActionError && e.status === 422,
    );
    await assert.rejects(
      () => service.create({ type: 'vzdump', uid: 'pve:pve-a/ct/999' }),
      (e: unknown) => e instanceof ActionError && e.status === 404,
    );
    await assert.rejects(
      () => service.create({ type: 'explode', uid: 'pve:pve-a/ct/101' }),
      (e: unknown) => e instanceof ActionError && e.status === 422,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
