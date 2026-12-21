import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PveAdapter } from './adapter.js';
import { ProxmoxClient } from '../proxmox/client.js';
import { startFakeServer } from '../../test-utils/fake-server.js';

function client(baseUrl: string): ProxmoxClient {
  return new ProxmoxClient({
    provider: 'pve-lab',
    providerType: 'pve',
    baseUrl,
    tokenId: 'dashboard@pve!ro',
    secret: 'secret',
    insecureTls: false,
  });
}

test('PVE mapping: resources, task status and local backup sources', async () => {
  const resources = [
    {
      type: 'node',
      node: 'pve',
      status: 'online',
      cpu: 0.5,
      maxcpu: 4,
      mem: 100,
      maxmem: 200,
      disk: 10,
      maxdisk: 100,
      uptime: 3600,
    },
    {
      type: 'lxc',
      vmid: 101,
      node: 'pve',
      name: 'ct101',
      status: 'running',
      cpu: 0.25,
      maxcpu: 2,
      mem: 50,
      maxmem: 100,
      disk: 10,
      maxdisk: 20,
      tags: 'media;community',
      template: true,
    },
    {
      type: 'qemu',
      vmid: 115,
      node: 'pve',
      name: 'vm115',
      status: 'stopped',
      template: 0,
    },
    {
      type: 'storage',
      storage: 'hdd2',
      node: 'pve',
      status: 'available',
      disk: 50,
      maxdisk: 100,
      content: 'backup,images',
    },
    {
      type: 'storage',
      storage: 'pbsstore',
      node: 'pve',
      status: 'available',
      content: 'backup',
    },
  ];

  const tasks = [
    {
      upid: 'UPID:pve:1:2:3:4:vzdump:101:root@pam:',
      id: '101',
      node: 'pve',
      type: 'vzdump',
      status: 'OK',
      starttime: 1000,
      endtime: 1100,
      userid: 'root@pam',
    },
    {
      upid: 'UPID:pve:5:6:7:8:vzdump:115:root@pam:',
      id: '115',
      node: 'pve',
      type: 'vzdump',
      status: 'job timed out',
      starttime: 2000,
      endtime: 2100,
    },
  ];

  const storages = [
    { storage: 'hdd2', type: 'dir', content: 'backup', shared: true },
    { storage: 'off', type: 'dir', content: 'backup', disable: true },
    { storage: 'pbsstore', type: 'pbs', content: 'backup' },
  ];

  const backupItems = [
    {
      volid: 'hdd2:backup/vzdump-lxc-101-2026_12_10-11_30_01.tar.zst',
      vmid: 101,
      ctime: 1000,
    },
    {
      // exact duplicate: must be counted once
      volid: 'hdd2:backup/vzdump-lxc-101-2026_12_10-11_30_01.tar.zst',
      vmid: 101,
      ctime: 1000,
    },
    {
      volid: 'hdd2:backup/vzdump-qemu-115-2026_12_10-11_30_01.vma.zst',
      ctime: 2000,
    },
  ];

  const server = await startFakeServer((req) => {
    switch (req.path) {
      case '/api2/json/version':
        return { body: { version: '9.2.0', release: '9.2' } };
      case '/api2/json/nodes':
        return {
          body: [
            { node: 'pve', status: 'online' },
            { node: 'pve2', status: 'online' },
          ],
        };
      case '/api2/json/cluster/resources':
        return { body: resources };
      case '/api2/json/nodes/pve/tasks':
        return { body: tasks };
      case '/api2/json/nodes/pve2/tasks':
        return { body: [] };
      case '/api2/json/storage':
        return { body: storages };
      case '/api2/json/nodes/pve/storage/hdd2/content':
        return { body: backupItems };
      default:
        return undefined;
    }
  });

  try {
    const adapter = new PveAdapter('pve-lab', true, client(server.baseUrl));

    const health = await adapter.health();
    assert.equal(health.state, 'ok');
    assert.equal(health.source, 'pve-lab');
    assert.equal(health.version, '9.2.0');
    assert.equal(
      server.requests[0]?.headers.authorization,
      'PVEAPIToken=dashboard@pve!ro=secret',
    );

    const inventory = await adapter.inventory();
    const ct = inventory.find((r) => r.vmid === 101);
    assert.equal(ct?.uid, 'pve:pve-lab/ct/101');
    assert.equal(ct?.source, 'pve-lab');
    assert.equal(ct?.kind, 'ct');
    assert.equal(ct?.template, true, 'boolean template is normalized');
    assert.deepEqual(ct?.tags, ['media', 'community']);
    assert.deepEqual(ct?.cpu, { used: 0.5, max: 2 });

    const vm = inventory.find((r) => r.vmid === 115);
    assert.equal(vm?.template, false);
    assert.equal(vm?.status, 'stopped');

    const tasksOut = await adapter.tasks(25);
    assert.equal(tasksOut.length, 2);
    assert.equal(tasksOut.find((t) => t.vmid === 101)?.status, 'ok');
    const failed = tasksOut.find((t) => t.vmid === 115);
    assert.equal(failed?.status, 'error');
    assert.equal(failed?.summary, 'job timed out');
    assert.equal(tasksOut[0]?.sourceType, 'pve');

    const sources = await adapter.backupSources();
    assert.equal(sources.length, 1, 'only the non-PBS enabled storage is a source');
    const source = sources[0];
    assert.ok(source);
    assert.equal(source.key, 'pve-lab/hdd2');
    assert.equal(source.ownerType, 'pve');
    assert.equal(source.entries.get('vmid:101')?.copies, 1, 'duplicate volid counted once');
    assert.equal(source.entries.get('vmid:115')?.copies, 1);
    assert.equal(source.entries.get('vmid:115')?.lastAt, 2_000_000);
    assert.equal(source.errors, undefined);

    const pve2Content = server.requests.filter(
      (r) => r.path === '/api2/json/nodes/pve2/storage/hdd2/content',
    );
    assert.equal(pve2Content.length, 0, 'shared storage is queried once');
  } finally {
    await server.close();
  }
});

test('PVE backup read errors are surfaced instead of silently ignored', async () => {
  const server = await startFakeServer((req) => {
    switch (req.path) {
      case '/api2/json/version':
        return { body: { version: '9.2.0' } };
      case '/api2/json/nodes':
        return { body: [{ node: 'pve', status: 'online' }] };
      case '/api2/json/storage':
        return { body: [{ storage: 'backup', type: 'dir', content: 'backup' }] };
      case '/api2/json/nodes/pve/storage/backup/content':
        return { status: 403, body: null };
      default:
        return undefined;
    }
  });

  try {
    const adapter = new PveAdapter('pve-lab', true, client(server.baseUrl));
    const sources = await adapter.backupSources();
    assert.equal(sources.length, 1);
    assert.equal(sources[0]?.entries.size, 0);
    assert.equal(sources[0]?.errors?.length, 1);
    assert.match(sources[0]?.errors?.[0]?.message ?? '', /403/);
  } finally {
    await server.close();
  }
});
