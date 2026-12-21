import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Snapshot } from './types.js';
import type { CoverageConfig } from './config.js';
import { buildRetentionReport } from './retention.js';

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

function snapshot(): Snapshot {
  return {
    schemaVersion: 2,
    generatedAt: new Date(NOW).toISOString(),
    partial: false,
    health: {},
    sources: [],
    resources: [
      {
        uid: 'pve:a/ct/101',
        source: 'a',
        sourceType: 'pve',
        kind: 'ct',
        name: 'ct101',
        status: 'running',
        vmid: 101,
        tags: [],
        backup: {
          state: 'redundant',
          domains: ['a/hdd2', 'pbs/local'],
          newestAt: NOW - DAY,
          sources: [
            {
              key: 'a/hdd2',
              label: 'hdd2',
              failureDomain: 'a/hdd2',
              copies: 2,
              lastAt: NOW - 2 * DAY,
              fresh: true,
            },
            {
              key: 'pbs/local',
              label: 'local',
              failureDomain: 'pbs/local',
              copies: 1,
              lastAt: NOW - DAY,
              fresh: true,
              verifyState: 'ok',
            },
          ],
        },
      },
      {
        uid: 'pve:a/ct/102',
        source: 'a',
        sourceType: 'pve',
        kind: 'ct',
        name: 'ct102',
        status: 'running',
        vmid: 102,
        tags: [],
        backup: { state: 'missing', domains: [], sources: [], newestAt: null },
      },
    ],
    tasks: [],
    findings: [],
    orphans: [
      {
        source: 'pbs',
        sourceKey: 'pbs/local',
        datastore: 'local',
        vmid: 999,
        copies: 1,
        lastAt: NOW - 30 * DAY,
      },
    ],
    stats: {
      guests: 2,
      ct: 2,
      vm: 0,
      running: 2,
      stopped: 0,
      coverage: { redundant: 1, single: 0, stale: 0, missing: 1 },
      tasksFailed24h: 0,
      backupUsage: [{ source: 'pbs', label: 'local', used: 460, total: 1000, pct: 46 }],
    },
  };
}

const coverage: CoverageConfig = {
  maxAgeDays: 7,
  minFailureDomains: 2,
  links: [],
  failureDomains: {},
};

test('retention report summarizes copies, age, sources and datastores', () => {
  const report = buildRetentionReport(snapshot(), coverage, NOW);

  assert.equal(report.summary.guests, 2);
  assert.equal(report.summary.redundant, 1);
  assert.equal(report.summary.missing, 1);
  assert.equal(report.summary.orphans, 1);
  assert.equal(report.summary.newestAgeDays, 1);
  assert.equal(report.summary.oldestAgeDays, 1);

  const guest = report.guests.find((g) => g.vmid === 101);
  assert.equal(guest?.ageDays, 1);
  assert.deepEqual(guest?.copies, { total: 3, fresh: 3 });
  assert.equal(guest?.verifyState, 'ok');

  const source = report.sources.find((s) => s.key === 'pbs/local');
  assert.equal(source?.guests, 1);
  assert.equal(source?.copies, 1);
  assert.equal(source?.lastAt, NOW - DAY);

  assert.deepEqual(report.datastores, [
    { source: 'pbs', label: 'local', used: 460, total: 1000, pct: 46 },
  ]);
  assert.deepEqual(report.policy, { maxAgeDays: 7, minFailureDomains: 2 });
});
