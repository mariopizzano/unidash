import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BackupEntry, BackupSource, Resource, Status } from './types.js';
import { computeCoverage, isRedundant, parseVmidFromVolid } from './coverage.js';
import type { CoverageConfig } from './config.js';

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

function guest(uid: string, source: string, vmid: number, status: Status = 'running'): Resource {
  return {
    uid,
    source,
    sourceType: 'pve',
    kind: 'ct',
    name: `ct${vmid}`,
    status,
    vmid,
    tags: [],
  };
}

function source(
  key: string,
  ownerType: 'pve' | 'pbs',
  entries: Record<number, BackupEntry>,
): BackupSource {
  const map = new Map<string, BackupEntry>();
  for (const [vmid, entry] of Object.entries(entries)) map.set(`vmid:${vmid}`, entry);
  return { key, ownerType, label: key, failureDomain: key, entries: map };
}

function config(overrides: Partial<CoverageConfig> = {}): CoverageConfig {
  return {
    maxAgeDays: 7,
    minFailureDomains: 2,
    links: [],
    failureDomains: {},
    ...overrides,
  };
}

test('a guest without any copy is missing', () => {
  const result = computeCoverage({
    guests: [guest('pve:a/ct/101', 'a', 101)],
    sources: [],
    config: config(),
    now: NOW,
  });
  assert.equal(result.states.get('pve:a/ct/101')?.state, 'missing');
  assert.deepEqual(result.counts, { redundant: 0, single: 0, stale: 0, missing: 1 });
});

test('local plus linked PBS copies in distinct domains are redundant', () => {
  const result = computeCoverage({
    guests: [guest('pve:a/ct/101', 'a', 101)],
    sources: [
      source('a/hdd2', 'pve', { 101: { copies: 2, lastAt: NOW - DAY } }),
      source('pbs/local', 'pbs', { 101: { copies: 7, lastAt: NOW - DAY } }),
    ],
    config: config({ links: [{ pve: 'a', pbs: 'pbs' }] }),
    now: NOW,
  });

  const state = result.states.get('pve:a/ct/101');
  assert.equal(state?.state, 'redundant');
  assert.deepEqual(state?.domains, ['a/hdd2', 'pbs/local']);
  assert.equal(state?.newestAt, NOW - DAY);
  assert.equal(isRedundant('redundant'), true);
});

test('two sources in the same failure domain are still single', () => {
  const result = computeCoverage({
    guests: [guest('pve:a/ct/101', 'a', 101)],
    sources: [
      source('a/hdd2', 'pve', { 101: { copies: 1, lastAt: NOW - DAY } }),
      source('pbs/local', 'pbs', { 101: { copies: 1, lastAt: NOW - DAY } }),
    ],
    config: config({
      links: [{ pve: 'a', pbs: 'pbs' }],
      failureDomains: { 'a/hdd2': 'same-host', 'pbs/local': 'same-host' },
    }),
    now: NOW,
  });

  const state = result.states.get('pve:a/ct/101');
  assert.equal(state?.state, 'single');
  assert.deepEqual(state?.domains, ['same-host']);
});

test('copies older than maxAgeDays are stale', () => {
  const result = computeCoverage({
    guests: [guest('pve:a/ct/101', 'a', 101)],
    sources: [source('a/hdd2', 'pve', { 101: { copies: 3, lastAt: NOW - 30 * DAY } })],
    config: config({ maxAgeDays: 7 }),
    now: NOW,
  });

  const state = result.states.get('pve:a/ct/101');
  assert.equal(state?.state, 'stale');
  assert.equal(state?.sources[0]?.fresh, false);
});

test('maxAgeDays 0 disables freshness, including unknown timestamps', () => {
  const result = computeCoverage({
    guests: [guest('pve:a/ct/101', 'a', 101)],
    sources: [source('a/hdd2', 'pve', { 101: { copies: 1, lastAt: null } })],
    config: config({ maxAgeDays: 0 }),
    now: NOW,
  });

  assert.equal(result.states.get('pve:a/ct/101')?.state, 'single');
  assert.equal(result.states.get('pve:a/ct/101')?.sources[0]?.fresh, true);
});

test('the same vmid on two clusters does not cross-match a PBS source', () => {
  const result = computeCoverage({
    guests: [guest('pve:a/ct/101', 'a', 101), guest('pve:b/ct/101', 'b', 101)],
    sources: [
      source('a/hdd2', 'pve', { 101: { copies: 1, lastAt: NOW } }),
      source('pbs/local', 'pbs', { 101: { copies: 1, lastAt: NOW } }),
    ],
    config: config({ links: [{ pve: 'a', pbs: 'pbs' }] }),
    now: NOW,
  });

  assert.equal(result.states.get('pve:a/ct/101')?.state, 'redundant');
  assert.equal(result.states.get('pve:b/ct/101')?.state, 'missing');
});

test('a PBS source without a link is reported as unlinked', () => {
  const result = computeCoverage({
    guests: [guest('pve:a/ct/101', 'a', 101)],
    sources: [source('pbs/local', 'pbs', { 101: { copies: 1, lastAt: NOW } })],
    config: config(),
    now: NOW,
  });

  assert.equal(result.states.get('pve:a/ct/101')?.state, 'missing');
  assert.deepEqual(result.unlinked.map((s) => s.key), ['pbs/local']);
});

test('minFailureDomains 1 makes a single fresh domain redundant', () => {
  const result = computeCoverage({
    guests: [guest('pve:a/ct/101', 'a', 101)],
    sources: [source('a/hdd2', 'pve', { 101: { copies: 1, lastAt: NOW } })],
    config: config({ minFailureDomains: 1 }),
    now: NOW,
  });

  assert.equal(result.states.get('pve:a/ct/101')?.state, 'redundant');
});

test('templates are excluded from coverage', () => {
  const template = { ...guest('pve:a/ct/900', 'a', 900), template: true };
  const result = computeCoverage({
    guests: [template],
    sources: [],
    config: config(),
    now: NOW,
  });
  assert.equal(result.states.size, 0);
  assert.deepEqual(result.counts, { redundant: 0, single: 0, stale: 0, missing: 0 });
});

test('parseVmidFromVolid reads the vzdump volume name', () => {
  assert.equal(
    parseVmidFromVolid('hdd2:backup/vzdump-lxc-105-2026_12_10-11_30_01.tar.zst'),
    105,
  );
  assert.equal(parseVmidFromVolid('ssd2:backup/vzdump-qemu-115-2026_12_10-11_30_01.vma.zst'), 115);
  assert.equal(parseVmidFromVolid('not-a-backup'), null);
});
