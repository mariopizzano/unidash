import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PbsAdapter } from './adapter.js';
import { ProxmoxClient } from '../proxmox/client.js';
import { startFakeServer } from '../../test-utils/fake-server.js';

function client(baseUrl: string): ProxmoxClient {
  return new ProxmoxClient({
    provider: 'pbs-lab',
    providerType: 'pbs',
    baseUrl,
    tokenId: 'dashboard@pbs!ro',
    secret: 'secret',
    insecureTls: false,
  });
}

test('PBS mapping: datastore usage, namespaces, snapshots and tasks', async () => {
  const tasks = [
    {
      upid: 'UPID:localhost:1:2:3:4:backup:101:root@pam:',
      node: 'localhost',
      worker_type: 'backup',
      worker_id: '101',
      status: 'OK',
      starttime: 1000,
      endtime: 1100,
      user: 'root@pam',
    },
  ];

  const server = await startFakeServer((req) => {
    switch (req.path) {
      case '/api2/json/version':
        return { body: { version: '4.2.15' } };
      case '/api2/json/status/datastore-usage':
        return {
          body: [
            {
              store: 'local',
              total: 1000,
              used: 460,
              avail: 540,
              'mount-status': 'mounted',
            },
          ],
        };
      case '/api2/json/admin/datastore/local/namespace':
        return { body: [{ ns: 'team-a' }] };
      case '/api2/json/admin/datastore/local/snapshots':
        return req.query.get('ns') === 'team-a'
          ? {
              body: [
                {
                  'backup-type': 'ct',
                  'backup-id': '101',
                  'backup-time': 2000,
                  verification: { state: 'ok' },
                },
              ],
            }
          : {
              body: [
                { 'backup-type': 'ct', 'backup-id': '101', 'backup-time': 1000 },
                {
                  'backup-type': 'vm',
                  'backup-id': '115',
                  'backup-time': 3000,
                  verification: { state: 'failed' },
                },
                { 'backup-type': 'host', 'backup-id': 'pbs', 'backup-time': 4000 },
              ],
            };
      case '/api2/json/nodes/localhost/tasks':
        return { body: tasks };
      default:
        return undefined;
    }
  });

  try {
    const adapter = new PbsAdapter('pbs-lab', false, client(server.baseUrl), 'localhost');

    const health = await adapter.health();
    assert.equal(health.state, 'ok');
    assert.equal(health.detail, '1 datastore(s)');
    assert.equal(health.version, '4.2.15');
    assert.equal(
      server.requests[0]?.headers.authorization,
      'PBSAPIToken=dashboard@pbs!ro:secret',
    );

    const inventory = await adapter.inventory();
    assert.equal(inventory.length, 1);
    assert.equal(inventory[0]?.uid, 'pbs:pbs-lab/datastore/local');
    assert.deepEqual(inventory[0]?.disk, { used: 460, max: 1000 });
    assert.equal(inventory[0]?.sourceType, 'pbs');

    const tasksOut = await adapter.tasks(25);
    assert.equal(tasksOut.length, 1);
    assert.equal(tasksOut[0]?.status, 'ok');
    assert.equal(tasksOut[0]?.type, 'backup');
    assert.equal(tasksOut[0]?.vmid, 101);

    const sources = await adapter.backupSources();
    assert.equal(sources.length, 1);
    const source = sources[0];
    assert.ok(source);
    assert.equal(source.key, 'pbs-lab/local');
    assert.equal(source.ownerType, 'pbs');
    assert.equal(source.entries.get('vmid:101')?.copies, 2, 'root plus team-a namespace');
    assert.equal(source.entries.get('vmid:101')?.lastAt, 2_000_000);
    assert.equal(source.entries.get('vmid:101')?.verifyState, 'ok', 'newest snapshot verification wins');
    assert.equal(source.entries.get('vmid:115')?.copies, 1);
    assert.equal(source.entries.get('vmid:115')?.verifyState, 'failed');
    assert.equal(source.entries.get('vmid:pbs'), undefined, 'host backups are not guests');
    assert.equal(source.errors, undefined);

    const legacyStatus = server.requests.filter(
      (r) => r.path === '/api2/json/datastore/local/status' || r.path === '/api2/json/datastore/status',
    );
    assert.equal(legacyStatus.length, 0, 'the old broken /datastore path is never used');

    const namespaceCalls = server.requests.filter(
      (r) => r.path === '/api2/json/admin/datastore/local/snapshots',
    );
    assert.equal(namespaceCalls.length, 2, 'root and one namespace are both queried');
  } finally {
    await server.close();
  }
});

test('PBS snapshot read errors are surfaced and do not break the source', async () => {
  const server = await startFakeServer((req) => {
    switch (req.path) {
      case '/api2/json/version':
        return { body: { version: '4.2.15' } };
      case '/api2/json/status/datastore-usage':
        return { body: [{ store: 'local', total: 1000, used: 100 }] };
      case '/api2/json/admin/datastore/local/namespace':
        return { body: [] };
      case '/api2/json/admin/datastore/local/snapshots':
        return { status: 403, body: null };
      default:
        return undefined;
    }
  });

  try {
    const adapter = new PbsAdapter('pbs-lab', false, client(server.baseUrl), 'localhost');
    const sources = await adapter.backupSources();
    assert.equal(sources.length, 1);
    assert.equal(sources[0]?.entries.size, 0);
    assert.equal(sources[0]?.errors?.length, 1);
    assert.match(sources[0]?.errors?.[0]?.message ?? '', /403/);
  } finally {
    await server.close();
  }
});
