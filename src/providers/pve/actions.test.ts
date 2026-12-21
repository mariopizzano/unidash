import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PveAdapter } from './adapter.js';
import { ProxmoxClient } from '../proxmox/client.js';
import { startFakeServer } from '../../test-utils/fake-server.js';
import type { ActionExecutionRequest, ActionTarget } from '../../core/action-types.js';

const UPID = 'UPID:pve:1:2:3:4:vzdump:101:root@pam:';

function client(baseUrl: string, token: string): ProxmoxClient {
  return new ProxmoxClient({
    provider: 'pve-lab',
    providerType: 'pve',
    baseUrl,
    tokenId: token,
    secret: 'secret',
    insecureTls: false,
  });
}

function target(overrides: Partial<ActionTarget> = {}): ActionTarget {
  return {
    uid: 'pve:pve-lab/ct/101',
    source: 'pve-lab',
    sourceType: 'pve',
    kind: 'ct',
    name: 'ct101',
    vmid: 101,
    node: 'pve',
    ...overrides,
  };
}

function request(
  type: ActionExecutionRequest['type'],
  overrides: Partial<ActionExecutionRequest> = {},
): ActionExecutionRequest {
  return {
    id: 'action-1',
    type,
    source: 'pve-lab',
    target: target(),
    params: {},
    ...overrides,
  };
}

function permissions() {
  return {
    '/': { 'VM.Audit': 1 },
    '/vms': { 'VM.Backup': 1, 'VM.Allocate': 1 },
    '/vms/101': {
      'VM.PowerMgmt': 1,
      'VM.Snapshot': 1,
      'VM.Snapshot.Rollback': 1,
      'VM.Allocate': 1,
    },
    '/storage/hdd2': { 'Datastore.AllocateSpace': 1 },
    '/sdn/zones/localnetwork/vmbr0': { 'SDN.Use': 1 },
  };
}

async function setup(withRw = true) {
  const server = await startFakeServer((req) => {
    const path = decodeURIComponent(req.path);
    if (path === '/api2/json/access/permissions') return { body: permissions() };
    if (path === '/api2/json/nodes/pve/vzdump' && req.method === 'POST') {
      return { body: UPID };
    }
    if (path === '/api2/json/nodes/pve/lxc/101/status/start' && req.method === 'POST') {
      return { body: UPID };
    }
    if (path === '/api2/json/cluster/nextid' && req.method === 'GET') {
      return { body: '120' };
    }
    if (path === '/api2/json/nodes/pve/lxc' && req.method === 'POST') {
      return { body: UPID };
    }
    if (path === '/api2/json/nodes/pve/lxc/101' && req.method === 'DELETE') {
      return { body: UPID };
    }
    if (path === '/api2/json/nodes/pve/qemu' && req.method === 'POST') {
      return { body: UPID };
    }
    if (path === '/api2/json/nodes/pve/qemu/101' && req.method === 'DELETE') {
      return { body: UPID };
    }
    if (path === '/api2/json/nodes/pve/lxc/101/status/shutdown' && req.method === 'POST') {
      return { body: UPID };
    }
    if (path === '/api2/json/nodes/pve/lxc/101/status/reboot' && req.method === 'POST') {
      return { body: UPID };
    }
    if (path === '/api2/json/nodes/pve/lxc/101/snapshot' && req.method === 'GET') {
      return {
        body: [
          { name: 'current' },
          { name: 'pre-upgrade', description: 'before upgrade', snaptime: 1_700_000_000 },
        ],
      };
    }
    if (path === '/api2/json/nodes/pve/lxc/101/snapshot' && req.method === 'POST') {
      return { body: UPID };
    }
    if (path === '/api2/json/nodes/pve/lxc/101/snapshot/pre-upgrade' && req.method === 'DELETE') {
      return { body: UPID };
    }
    if (
      path === '/api2/json/nodes/pve/lxc/101/snapshot/pre-upgrade/rollback' &&
      req.method === 'POST'
    ) {
      return { body: UPID };
    }
    if (path.endsWith('/status') && path.includes('/tasks/')) {
      return { body: { status: 'stopped', exitstatus: 'OK' } };
    }
    if (path.endsWith('/log') && path.includes('/tasks/')) {
      return { body: [{ n: 1, t: 'backup finished' }] };
    }
    return undefined;
  });

  const adapter = new PveAdapter(
    'pve-lab',
    true,
    client(server.baseUrl, 'dashboard@pve!ro'),
    'pve',
    withRw ? client(server.baseUrl, 'dashboard@pve!rw') : undefined,
  );
  return { server, adapter };
}

test('PVE capabilities come from effective permissions of the rw token', async () => {
  const { server, adapter } = await setup();
  try {
    const caps = await adapter.capabilities();
    assert.equal(caps.readOnlyToken, false);
    assert.equal(caps.actions.find((a) => a.action === 'vzdump')?.allowed, true);
    assert.equal(caps.actions.find((a) => a.action === 'start')?.allowed, true);
    assert.equal(caps.actions.find((a) => a.action === 'shutdown')?.allowed, true);
    assert.equal(caps.actions.find((a) => a.action === 'stop')?.allowed, true);
    assert.equal(caps.actions.find((a) => a.action === 'reboot')?.allowed, true);
  } finally {
    await server.close();
  }
});

test('without an rw token PVE actions are denied', async () => {
  const { server, adapter } = await setup(false);
  try {
    const caps = await adapter.capabilities();
    assert.equal(caps.readOnlyToken, true);
    assert.equal(caps.actions.every((a) => !a.allowed), true);
    assert.match(caps.actions[0]?.reason ?? '', /read-write token/);
  } finally {
    await server.close();
  }
});

test('PVE preview checks the exact guest and storage permissions', async () => {
  const { server, adapter } = await setup();
  try {
    const ok = await adapter.previewAction(request('vzdump', { params: { storage: 'hdd2' } }));
    assert.equal(ok.allowed, true);
    assert.match(ok.summary, /vzdump ct101/);

    const badStorage = await adapter.previewAction(
      request('vzdump', { params: { storage: 'other' } }),
    );
    assert.equal(badStorage.allowed, false);
    assert.match(badStorage.reason ?? '', /Datastore\.AllocateSpace/);

    const stopWithoutForce = await adapter.previewAction(request('stop'));
    assert.equal(stopWithoutForce.allowed, false);
    assert.match(stopWithoutForce.reason ?? '', /force=true/);

    const stop = await adapter.previewAction(
      request('stop', { params: { force: true } }),
    );
    assert.equal(stop.allowed, true);
  } finally {
    await server.close();
  }
});

test('PVE vzdump posts the expected form body and returns the UPID', async () => {
  const { server, adapter } = await setup();
  try {
    const result = await adapter.executeAction(
      request('vzdump', { params: { storage: 'hdd2' } }),
    );
    assert.equal(result.upid, UPID);
    assert.equal(result.node, 'pve');

    const call = server.requests.find((r) => r.path === '/api2/json/nodes/pve/vzdump');
    assert.ok(call);
    assert.equal(call.method, 'POST');
    const form = new URLSearchParams(call.body);
    assert.equal(form.get('vmid'), '101');
    assert.equal(form.get('storage'), 'hdd2');
    assert.equal(form.get('mode'), 'snapshot');
    assert.equal(form.get('compress'), 'zstd');
    assert.equal(form.get('remove'), '0');
  } finally {
    await server.close();
  }
});

test('PVE shutdown posts timeout and forceStop, and task status is normalized', async () => {
  const { server, adapter } = await setup();
  try {
    await adapter.executeAction(request('shutdown', { params: { timeoutSeconds: 45 } }));
    const call = server.requests.find(
      (r) => r.path === '/api2/json/nodes/pve/lxc/101/status/shutdown',
    );
    assert.ok(call);
    const form = new URLSearchParams(call.body);
    assert.equal(form.get('timeout'), '45');
    assert.equal(form.get('forceStop'), '0');

    const status = await adapter.actionStatus(UPID, 'pve');
    assert.equal(status.state, 'ok');
    assert.equal(status.exitStatus, 'OK');
    assert.deepEqual(status.log, ['backup finished']);
  } finally {
    await server.close();
  }
});

test('PVE snapshot capabilities, preview, list and execute', async () => {
  const { server, adapter } = await setup();
  try {
    const caps = await adapter.capabilities();
    assert.equal(caps.actions.find((a) => a.action === 'snapshot-create')?.allowed, true);
    assert.equal(caps.actions.find((a) => a.action === 'snapshot-delete')?.allowed, true);
    assert.equal(caps.actions.find((a) => a.action === 'snapshot-rollback')?.allowed, true);

    const list = await adapter.listSnapshots({ kind: 'ct', vmid: 101, node: 'pve' });
    assert.equal(list.length, 1);
    assert.equal(list[0]?.name, 'pre-upgrade');
    assert.equal(list[0]?.description, 'before upgrade');

    const badName = await adapter.previewAction(
      request('snapshot-create', { params: { snapshotName: 'bad name;rm' } }),
    );
    assert.equal(badName.allowed, false);

    const create = await adapter.previewAction(
      request('snapshot-create', { params: { snapshotName: 'pre-upgrade', description: 'before upgrade' } }),
    );
    assert.equal(create.allowed, true);
    assert.match(create.summary, /create snapshot pre-upgrade/);

    const missing = await adapter.previewAction(
      request('snapshot-delete', { params: { snapshotName: 'does-not-exist' } }),
    );
    assert.equal(missing.allowed, false);
    assert.match(missing.reason ?? '', /snapshot not found/);

    const rollback = await adapter.previewAction(
      request('snapshot-rollback', { params: { snapshotName: 'pre-upgrade' } }),
    );
    assert.equal(rollback.allowed, true);
    assert.match(rollback.warnings.join(' '), /discarded/);

    await adapter.executeAction(
      request('snapshot-create', { params: { snapshotName: 'pre-upgrade', description: 'before upgrade' } }),
    );
    const createCall = server.requests.find(
      (r) => r.path === '/api2/json/nodes/pve/lxc/101/snapshot' && r.method === 'POST',
    );
    assert.ok(createCall);
    const form = new URLSearchParams(createCall.body);
    assert.equal(form.get('snapname'), 'pre-upgrade');
    assert.equal(form.get('description'), 'before upgrade');

    await adapter.executeAction(request('snapshot-delete', { params: { snapshotName: 'pre-upgrade' } }));
    assert.ok(
      server.requests.some(
        (r) => r.path === '/api2/json/nodes/pve/lxc/101/snapshot/pre-upgrade' && r.method === 'DELETE',
      ),
    );

    const rolled = await adapter.executeAction(
      request('snapshot-rollback', { params: { snapshotName: 'pre-upgrade' } }),
    );
    assert.equal(rolled.upid, UPID);
    assert.ok(
      server.requests.some(
        (r) =>
          r.path === '/api2/json/nodes/pve/lxc/101/snapshot/pre-upgrade/rollback' &&
          r.method === 'POST',
      ),
    );
  } finally {
    await server.close();
  }
});

test('PVE CT create/delete capabilities, preview and execution', async () => {
  const { server, adapter } = await setup();
  try {
    const caps = await adapter.capabilities();
    assert.equal(caps.actions.find((a) => a.action === 'ct-create')?.allowed, true);
    assert.equal(caps.actions.find((a) => a.action === 'ct-delete')?.allowed, true);

    const params = {
      hostname: 'test-ct',
      ostemplate: 'local:vztmpl/debian-13.tar.zst',
      storage: 'hdd2',
      rootfsGb: 4,
      cores: 2,
      memoryMb: 1024,
      swapMb: 512,
      bridge: 'vmbr0',
      ipv4: 'dhcp',
      unprivileged: true,
      start: true,
    };
    const create = await adapter.previewAction(request('ct-create', { params }));
    assert.equal(create.allowed, true);
    assert.match(create.summary, /create CT test-ct/);
    assert.match(create.summary, /hdd2:4GB/);

    const bad = await adapter.previewAction(
      request('ct-create', { params: { ...params, hostname: 'bad host' } }),
    );
    assert.equal(bad.allowed, false);
    assert.match(bad.reason ?? '', /hostname/);

    const del = await adapter.previewAction(request('ct-delete', { params: { purge: false } }));
    assert.equal(del.allowed, true);
    assert.match(del.warnings.join(' '), /Destructive/);

    const createdResult = await adapter.executeAction(
      request('ct-create', {
        target: {
          uid: 'pve:pve-lab/ct/new',
          source: 'pve-lab',
          sourceType: 'pve',
          kind: 'ct',
          name: 'test-ct',
          node: 'pve',
        },
        params,
      }),
    );
    assert.equal(createdResult.upid, UPID);
    const createCall = server.requests.find(
      (r) => r.path === '/api2/json/nodes/pve/lxc' && r.method === 'POST',
    );
    assert.ok(createCall);
    const form = new URLSearchParams(createCall.body);
    assert.equal(form.get('vmid'), '120');
    assert.equal(form.get('hostname'), 'test-ct');
    assert.equal(form.get('ostemplate'), 'local:vztmpl/debian-13.tar.zst');
    assert.equal(form.get('storage'), 'hdd2');
    assert.equal(form.get('rootfs'), 'hdd2:4');
    assert.equal(form.get('cores'), '2');
    assert.equal(form.get('memory'), '1024');
    assert.equal(form.get('swap'), '512');
    assert.equal(form.get('net0'), 'name=eth0,bridge=vmbr0,ip=dhcp');
    assert.equal(form.get('unprivileged'), '1');
    assert.equal(form.get('start'), '1');

    const deleted = await adapter.executeAction(request('ct-delete', { params: { purge: false } }));
    assert.equal(deleted.upid, UPID);
    const deleteCall = server.requests.find(
      (r) => r.path === '/api2/json/nodes/pve/lxc/101' && r.method === 'DELETE',
    );
    assert.ok(deleteCall);
    assert.equal(deleteCall.query.get('purge'), '0');
    assert.equal(deleteCall.query.get('destroy-unreferenced-disks'), '1');
  } finally {
    await server.close();
  }
});

test('PVE VM create/delete capabilities, preview and execution', async () => {
  const { server, adapter } = await setup();
  try {
    const caps = await adapter.capabilities();
    assert.equal(caps.actions.find((a) => a.action === 'vm-create')?.allowed, true);
    assert.equal(caps.actions.find((a) => a.action === 'vm-delete')?.allowed, true);

    const params = {
      name: 'test-vm',
      storage: 'hdd2',
      diskGb: 8,
      cores: 2,
      memoryMb: 1024,
      bridge: 'vmbr0',
      iso: 'local:iso/debian.iso',
      start: true,
    };
    const create = await adapter.previewAction(request('vm-create', { params }));
    assert.equal(create.allowed, true);
    assert.match(create.summary, /create VM test-vm/);
    assert.match(create.effects.join(' '), /Attach ISO local:iso\/debian\.iso/);

    const badName = await adapter.previewAction(
      request('vm-create', { params: { ...params, name: 'bad vm' } }),
    );
    assert.equal(badName.allowed, false);
    assert.match(badName.reason ?? '', /name/);

    const vmTarget = target({ kind: 'vm' });
    const del = await adapter.previewAction(
      request('vm-delete', { target: vmTarget, params: { purge: true } }),
    );
    assert.equal(del.allowed, true);
    assert.match(del.summary, /delete VM ct101 \(101\) on pve/);
    assert.match(del.effects.join(' '), /Purge references/);

    const created = await adapter.executeAction(
      request('vm-create', {
        target: {
          uid: 'pve:pve-lab/vm/new',
          source: 'pve-lab',
          sourceType: 'pve',
          kind: 'vm',
          name: 'test-vm',
          node: 'pve',
        },
        params,
      }),
    );
    assert.equal(created.upid, UPID);
    const createCall = server.requests.find(
      (r) => r.path === '/api2/json/nodes/pve/qemu' && r.method === 'POST',
    );
    assert.ok(createCall);
    const form = new URLSearchParams(createCall.body);
    assert.equal(form.get('vmid'), '120');
    assert.equal(form.get('name'), 'test-vm');
    assert.equal(form.get('cores'), '2');
    assert.equal(form.get('memory'), '1024');
    assert.equal(form.get('scsihw'), 'virtio-scsi-pci');
    assert.equal(form.get('scsi0'), 'hdd2:8');
    assert.equal(form.get('net0'), 'virtio,bridge=vmbr0');
    assert.equal(form.get('ide2'), 'local:iso/debian.iso,media=cdrom');
    assert.equal(form.get('ostype'), 'l26');
    assert.equal(form.get('start'), '1');

    const deleted = await adapter.executeAction(
      request('vm-delete', { target: vmTarget, params: { purge: true } }),
    );
    assert.equal(deleted.upid, UPID);
    const deleteCall = server.requests.find(
      (r) => r.path === '/api2/json/nodes/pve/qemu/101' && r.method === 'DELETE',
    );
    assert.ok(deleteCall);
    assert.equal(deleteCall.query.get('purge'), '1');
    assert.equal(deleteCall.query.get('destroy-unreferenced-disks'), '1');
  } finally {
    await server.close();
  }
});

test('PVE restore CT/VM capabilities, previews and execution', async () => {
  const { server, adapter } = await setup();
  try {
    const caps = await adapter.capabilities();
    assert.equal(caps.actions.find((a) => a.action === 'restore-ct')?.allowed, true);
    assert.equal(caps.actions.find((a) => a.action === 'restore-vm')?.allowed, true);

    const ctPreview = await adapter.previewAction(
      request('restore-ct', {
        params: {
          backupVolume: 'hdd2:backup/vzdump-lxc-101.tar.zst',
          storage: 'hdd2',
          hostname: 'restored-ct',
          force: true,
        },
      }),
    );
    assert.equal(ctPreview.allowed, true);
    assert.match(ctPreview.summary, /restore CT from hdd2:backup/);
    assert.match(ctPreview.effects.join(' '), /force=1/);

    const missing = await adapter.previewAction(
      request('restore-vm', { target: target({ kind: 'vm' }), params: { storage: 'hdd2' } }),
    );
    assert.equal(missing.allowed, false);
    assert.match(missing.reason ?? '', /backupVolume/);

    const ctResult = await adapter.executeAction(
      request('restore-ct', {
        target: {
          uid: 'pve:pve-lab/ct/restore',
          source: 'pve-lab',
          sourceType: 'pve',
          kind: 'ct',
          name: 'restore',
          node: 'pve',
        },
        params: {
          backupVolume: 'hdd2:backup/vzdump-lxc-101.tar.zst',
          storage: 'hdd2',
          hostname: 'restored-ct',
          force: true,
        },
      }),
    );
    assert.equal(ctResult.upid, UPID);
    const lxcCall = server.requests.find(
      (r) => r.path === '/api2/json/nodes/pve/lxc' && r.method === 'POST',
    );
    assert.ok(lxcCall);
    const ctForm = new URLSearchParams(lxcCall.body);
    assert.equal(ctForm.get('vmid'), '120');
    assert.equal(ctForm.get('ostemplate'), 'hdd2:backup/vzdump-lxc-101.tar.zst');
    assert.equal(ctForm.get('restore'), '1');
    assert.equal(ctForm.get('storage'), 'hdd2');
    assert.equal(ctForm.get('hostname'), 'restored-ct');
    assert.equal(ctForm.get('force'), '1');

    const vmResult = await adapter.executeAction(
      request('restore-vm', {
        target: {
          uid: 'pve:pve-lab/vm/restore',
          source: 'pve-lab',
          sourceType: 'pve',
          kind: 'vm',
          name: 'restore',
          node: 'pve',
        },
        params: {
          backupVolume: 'hdd2:backup/vzdump-qemu-115.vma.zst',
          storage: 'hdd2',
          name: 'restored-vm',
        },
      }),
    );
    assert.equal(vmResult.upid, UPID);
    const qemuCall = server.requests.find(
      (r) => r.path === '/api2/json/nodes/pve/qemu' && r.method === 'POST',
    );
    assert.ok(qemuCall);
    const vmForm = new URLSearchParams(qemuCall.body);
    assert.equal(vmForm.get('vmid'), '120');
    assert.equal(vmForm.get('archive'), 'hdd2:backup/vzdump-qemu-115.vma.zst');
    assert.equal(vmForm.get('storage'), 'hdd2');
    assert.equal(vmForm.get('name'), 'restored-vm');
  } finally {
    await server.close();
  }
});

test('PVE reboot posts the timeout and returns the UPID', async () => {
  const { server, adapter } = await setup();
  try {
    const result = await adapter.executeAction(
      request('reboot', { params: { timeoutSeconds: 30 } }),
    );
    assert.equal(result.upid, UPID);
    const call = server.requests.find(
      (r) => r.path === '/api2/json/nodes/pve/lxc/101/status/reboot',
    );
    assert.ok(call);
    const form = new URLSearchParams(call.body);
    assert.equal(form.get('timeout'), '30');
  } finally {
    await server.close();
  }
});
