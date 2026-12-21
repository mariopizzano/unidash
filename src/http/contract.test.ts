import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'yaml';
import { Ajv } from 'ajv';
import type { Snapshot } from '../core/types.js';
import type { ActionCreation } from '../core/action-types.js';
import type { AlertStatus } from '../core/alerts.js';
import type { JobCreation } from '../core/job-types.js';

function loadContract(): { validate: (schema: string, value: unknown) => boolean } {
  const doc = parse(readFileSync(join(process.cwd(), 'docs', 'openapi.yaml'), 'utf8')) as Record<
    string,
    unknown
  >;
  const ajv = new Ajv({ strict: false, allErrors: true });
  ajv.addSchema(doc, 'openapi');
  const validators = new Map<string, ((value: unknown) => boolean) & { errors?: unknown }>();

  return {
    validate: (schema: string, value: unknown) => {
      let validate = validators.get(schema);
      if (!validate) {
        validate = ajv.compile({
          $ref: `openapi#/components/schemas/${schema}`,
        }) as (value: unknown) => boolean;
        validators.set(schema, validate);
      }
      const ok = validate(value) as boolean;
      if (!ok) {
        throw new Error(`${schema} does not match the OpenAPI contract: ${JSON.stringify(validate.errors)}`);
      }
      return ok;
    },
  };
}

function snapshot(): Snapshot {
  return {
    schemaVersion: 2,
    generatedAt: '2026-12-12T10:00:00.000Z',
    partial: false,
    health: {
      'pve-lab': {
        source: 'pve-lab',
        type: 'pve',
        state: 'ok',
        configured: true,
        required: true,
        detail: '1 node(s) online',
        version: '9.2.0',
        latencyMs: 12,
        checkedAt: '2026-12-12T10:00:00.000Z',
        lastOkAt: '2026-12-12T10:00:00.000Z',
        stale: false,
      },
    },
    sources: [{ id: 'pve-lab', type: 'pve', state: 'ok', required: true }],
    resources: [
      {
        uid: 'pve:pve-lab/ct/101',
        source: 'pve-lab',
        sourceType: 'pve',
        kind: 'ct',
        name: 'ct101',
        status: 'running',
        node: 'pve',
        vmid: 101,
        tags: ['media'],
        cpu: { used: 0.5, max: 2 },
        mem: { used: 100, max: 200 },
        disk: { used: 10, max: 20 },
        template: false,
        backup: {
          state: 'redundant',
          domains: ['pve-lab/hdd2', 'pbs-lab/local'],
          sources: [
            {
              key: 'pve-lab/hdd2',
              label: 'hdd2',
              failureDomain: 'pve-lab/hdd2',
              copies: 2,
              lastAt: 1_800_000_000_000,
              fresh: true,
            },
          ],
          newestAt: 1_800_000_000_000,
        },
        overlay: {
          role: 'test',
          ports: ['80 http'],
          addresses: [{ label: 'address', value: '10.0.0.10' }],
        },
      },
      {
        uid: 'pbs:pbs-lab/datastore/local',
        source: 'pbs-lab',
        sourceType: 'pbs',
        kind: 'datastore',
        name: 'local',
        status: 'running',
        node: 'localhost',
        tags: [],
        disk: { used: 460, max: 1000 },
        content: ['backup'],
      },
    ],
    tasks: [
      {
        id: 'UPID:pve:1',
        provider: 'pve-lab',
        sourceType: 'pve',
        type: 'vzdump',
        status: 'ok',
        startedAt: 1_800_000_000_000,
        endedAt: 1_800_000_000_000,
      },
    ],
    findings: [
      {
        id: 'backup.missing',
        code: 'backup.missing',
        severity: 'high',
        title: '1 guest(s) without any backup',
        text: 'text',
        params: { count: 1, guests: ['pve:pve-lab/ct/102'] },
        refs: ['pve:pve-lab/ct/102'],
      },
    ],
    orphans: [],
    stats: {
      guests: 1,
      ct: 1,
      vm: 0,
      running: 1,
      stopped: 0,
      coverage: { redundant: 1, single: 0, stale: 0, missing: 0 },
      tasksFailed24h: 0,
      backupUsage: [{ source: 'pbs-lab', label: 'local', used: 460, total: 1000, pct: 46 }],
    },
  };
}

function actionCreation(): ActionCreation {
  const target = {
    uid: 'pve:pve-lab/ct/101',
    source: 'pve-lab',
    sourceType: 'pve' as const,
    kind: 'ct' as const,
    name: 'ct101',
    vmid: 101,
    node: 'pve',
  };
  return {
    action: {
      id: 'act-1',
      type: 'vzdump',
      source: 'pve-lab',
      target,
      params: { storage: 'hdd2' },
      state: 'pending',
      dryRun: {
        summary: 'vzdump ct101',
        target,
        effects: ['Run vzdump for ct101.'],
        warnings: [],
        willOverwrite: [],
      },
      createdAt: '2026-12-12T10:00:00.000Z',
      expiresAt: '2026-12-12T10:05:00.000Z',
      confirmExpiresAt: '2026-12-12T10:01:00.000Z',
    },
    confirmToken: 'one-time-token',
    confirmExpiresAt: '2026-12-12T10:01:00.000Z',
  };
}

function jobCreation(): JobCreation {
  const link = { pve: 'pve-lab', pbs: 'pbs-lab', datastores: ['local'] };
  const target = {
    uid: 'pve:pve-lab/ct/101',
    vmid: 101,
    name: 'ct101',
    kind: 'ct' as const,
    backupState: 'missing' as const,
    status: 'pending' as const,
  };
  return {
    job: {
      id: 'job-1',
      type: 'backup-missing',
      state: 'pending',
      link,
      storage: 'hdd2',
      pbsDatastore: 'local',
      verify: true,
      targets: [target],
      dryRun: {
        summary: 'back up 1 guest(s)',
        link,
        storage: 'hdd2',
        pbsDatastore: 'local',
        verify: true,
        targets: [target],
        effects: ['Run vzdump.'],
        warnings: [],
        willOverwrite: [],
      },
      createdAt: '2026-12-12T10:00:00.000Z',
      expiresAt: '2026-12-12T10:05:00.000Z',
      confirmExpiresAt: '2026-12-12T10:01:00.000Z',
    },
    confirmToken: 'one-time-token',
    confirmExpiresAt: '2026-12-12T10:01:00.000Z',
  };
}

test('the snapshot contract matches the OpenAPI schema', () => {
  const { validate } = loadContract();
  assert.equal(validate('Snapshot', snapshot()), true);
});

test('the action creation contract matches the OpenAPI schema', () => {
  const { validate } = loadContract();
  assert.equal(validate('ActionCreation', actionCreation()), true);
});

function alertStatus(): AlertStatus {
  return {
    enabled: true,
    minSeverity: 'high',
    repeatHours: 0,
    retryMinutes: 5,
    targets: [{ id: 'ntfy', type: 'ntfy' }],
    lastRun: {
      at: '2026-12-12T10:00:00.000Z',
      evaluated: 1,
      sent: 1,
      skipped: 0,
      failed: 0,
      deliveries: [{ target: 'ntfy', finding: 'backup.missing', ok: true, status: 200 }],
    },
  };
}

test('the job creation contract matches the OpenAPI schema', () => {
  const { validate } = loadContract();
  assert.equal(validate('JobCreation', jobCreation()), true);
});

test('the alert status contract matches the OpenAPI schema', () => {
  const { validate } = loadContract();
  assert.equal(validate('AlertStatus', alertStatus()), true);
});

test('the contract rejects an incompatible schema version', () => {
  const { validate } = loadContract();
  const invalid = { ...snapshot(), schemaVersion: 1 };
  assert.throws(() => validate('Snapshot', invalid), /does not match/);
});
