import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BackupSource, BackupState, Health, Resource } from './types.js';
import { buildFindings } from './findings.js';
import type { RulesConfig } from './config.js';

const NOW = 1_800_000_000_000;

const rules: RulesConfig = {
  storageWarnPct: 85,
  storageCritPct: 95,
  taskFailWindowHours: 24,
  requireOverlay: false,
};

function state(value: BackupState['state'], lastAt: number | null = null): BackupState {
  return { state: value, domains: [], sources: [], newestAt: lastAt };
}

function guest(vmid: number, backup: BackupState): Resource {
  return {
    uid: `pve:a/ct/${vmid}`,
    source: 'a',
    sourceType: 'pve',
    kind: 'ct',
    name: `ct${vmid}`,
    status: 'running',
    vmid,
    tags: [],
    backup,
  };
}

test('coverage and storage findings use stable codes and severities', () => {
  const resources: Resource[] = [
    guest(101, state('missing')),
    guest(102, state('single', NOW)),
    guest(103, state('stale', NOW - 30 * 86_400_000)),
    {
      uid: 'pve:a/storage/hdd',
      source: 'a',
      sourceType: 'pve',
      kind: 'datastore',
      name: 'hdd',
      status: 'running',
      tags: [],
      disk: { used: 96, max: 100 },
    },
  ];

  const findings = buildFindings({
    resources,
    tasks: [
      {
        id: 'UPID:1',
        provider: 'a',
        sourceType: 'pve',
        type: 'vzdump',
        status: 'error',
        startedAt: NOW - 1000,
        endedAt: NOW - 500,
        summary: 'boom',
      },
    ],
    health: {},
    sources: [],
    unlinked: [],
    orphans: [],
    rules,
    now: NOW,
  });

  assert.equal(findings.find((f) => f.code === 'backup.missing')?.severity, 'high');
  assert.equal(findings.find((f) => f.code === 'backup.single')?.severity, 'medium');
  assert.equal(findings.find((f) => f.code === 'backup.stale')?.severity, 'medium');
  assert.equal(findings.find((f) => f.code === 'storage.high')?.severity, 'critical');
  assert.equal(findings.find((f) => f.code === 'tasks.failed')?.severity, 'high');
  assert.equal(findings.find((f) => f.code === 'overlay.missing'), undefined);
});

test('a failed PBS verification produces a backup.verify finding', () => {
  const resources = [
    guest(104, {
      state: 'single',
      domains: ['pbs/local'],
      newestAt: NOW,
      sources: [
        {
          key: 'pbs/local',
          label: 'local',
          failureDomain: 'pbs/local',
          copies: 1,
          lastAt: NOW,
          fresh: true,
          verifyState: 'failed',
        },
      ],
    }),
  ];

  const findings = buildFindings({
    resources,
    tasks: [],
    health: {},
    sources: [],
    unlinked: [],
    orphans: [],
    rules,
    now: NOW,
  });

  assert.equal(findings.find((f) => f.code === 'backup.verify')?.severity, 'medium');
});

test('source health and unlinked sources are reported', () => {
  const down: Health = {
    source: 'pve-a',
    type: 'pve',
    state: 'down',
    configured: true,
    required: true,
    detail: 'connection refused',
    checkedAt: new Date(NOW).toISOString(),
    stale: false,
  };
  const optional: Health = { ...down, source: 'pbs-a', type: 'pbs', required: false };
  const unlinked: BackupSource[] = [
    {
      key: 'pbs-a/local',
      ownerType: 'pbs',
      label: 'local',
      failureDomain: 'pbs-a/local',
      entries: new Map(),
    },
  ];

  const findings = buildFindings({
    resources: [],
    tasks: [],
    health: { 'pve-a': down, 'pbs-a': optional },
    sources: unlinked,
    unlinked,
    orphans: [],
    rules,
    now: NOW,
  });

  assert.equal(findings.find((f) => f.code === 'source.down' && f.params.source === 'pve-a')?.severity, 'critical');
  assert.equal(findings.find((f) => f.code === 'source.down' && f.params.source === 'pbs-a')?.severity, 'high');
  assert.equal(findings.find((f) => f.code === 'coverage.unlinked')?.severity, 'low');
});
