import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BackupEntry, BackupSource, Resource } from './types.js';
import type { CoverageLink } from './config.js';
import { findOrphans } from './orphans.js';

function guest(source: string, vmid: number, template = false): Resource {
  return {
    uid: `pve:${source}/ct/${vmid}`,
    source,
    sourceType: 'pve',
    kind: 'ct',
    name: `ct${vmid}`,
    status: 'running',
    vmid,
    tags: [],
    template,
  };
}

function pbs(key: string, vmids: number[]): BackupSource {
  const entries = new Map<string, BackupEntry>();
  for (const vmid of vmids) entries.set(`vmid:${vmid}`, { copies: 2, lastAt: 1_800_000_000_000 });
  return { key, ownerType: 'pbs', label: key, failureDomain: key, entries };
}

const link: CoverageLink = { pve: 'pve-a', pbs: 'pbs-a', datastores: ['local'] };

test('orphans are PBS ids missing from the linked PVE cluster', () => {
  const orphans = findOrphans(
    [pbs('pbs-a/local', [101, 103, 104])],
    [guest('pve-a', 101), guest('pve-a', 102)],
    [link],
  );

  assert.deepEqual(
    orphans.map((o) => o.vmid),
    [103, 104],
  );
  assert.equal(orphans[0]?.sourceKey, 'pbs-a/local');
  assert.equal(orphans[0]?.datastore, 'local');
  assert.equal(orphans[0]?.copies, 2);
});

test('a vmid on another cluster is still an orphan for this link', () => {
  const orphans = findOrphans(
    [pbs('pbs-a/local', [101, 105])],
    [guest('pve-a', 101), guest('pve-b', 105)],
    [link],
  );
  assert.deepEqual(orphans.map((o) => o.vmid), [105]);
});

test('an unlinked PBS source is ignored (it is reported separately)', () => {
  const orphans = findOrphans(
    [pbs('pbs-b/local', [101])],
    [guest('pve-a', 101)],
    [link],
  );
  assert.deepEqual(orphans, []);
});

test('a datastore outside the link is not considered', () => {
  const orphans = findOrphans(
    [pbs('pbs-a/other', [999])],
    [guest('pve-a', 101)],
    [link],
  );
  assert.deepEqual(orphans, []);
});

test('templates count as known guests', () => {
  const orphans = findOrphans(
    [pbs('pbs-a/local', [101])],
    [guest('pve-a', 101, true)],
    [link],
  );
  assert.deepEqual(orphans, []);
});
