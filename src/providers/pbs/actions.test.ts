import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PbsAdapter } from './adapter.js';
import { ProxmoxClient } from '../proxmox/client.js';
import { startFakeServer } from '../../test-utils/fake-server.js';
import type { ActionExecutionRequest, ActionTarget } from '../../core/action-types.js';

const UPID = 'UPID:localhost:1:2:3:4:verify:101:root@pam:';

function client(baseUrl: string, token: string): ProxmoxClient {
  return new ProxmoxClient({
    provider: 'pbs-lab',
    providerType: 'pbs',
    baseUrl,
    tokenId: token,
    secret: 'secret',
    insecureTls: false,
  });
}

function target(): ActionTarget {
  return {
    uid: 'pbs:pbs-lab/datastore/local',
    source: 'pbs-lab',
    sourceType: 'pbs',
    kind: 'datastore',
    name: 'local',
    node: 'localhost',
  };
}

function request(overrides: Partial<ActionExecutionRequest> = {}): ActionExecutionRequest {
  return {
    id: 'action-1',
    type: 'pbs-verify',
    source: 'pbs-lab',
    target: target(),
    params: {},
    ...overrides,
  };
}

async function setup(withRw = true) {
  const server = await startFakeServer((req) => {
    const path = decodeURIComponent(req.path);
    if (path === '/api2/json/access/permissions') {
      return {
        body: {
          '/datastore/local': {
            'Datastore.Verify': 1,
            'Datastore.Modify': 1,
            'Datastore.Prune': 1,
          },
        },
      };
    }
    if (path === '/api2/json/admin/datastore/local/verify' && req.method === 'POST') {
      return { body: UPID };
    }
    if (path === '/api2/json/admin/datastore/local/prune' && req.method === 'POST') {
      return { body: [{ keep: true }, { keep: false }] };
    }
    if (path === '/api2/json/admin/datastore/local/snapshots' && req.method === 'GET') {
      return {
        body: [
          { 'backup-type': 'ct', 'backup-id': '101', 'backup-time': 1_700_000_000 },
          { 'backup-type': 'ct', 'backup-id': '101', 'backup-time': 1_700_100_000 },
        ],
      };
    }
    if (path === '/api2/json/admin/datastore/local/snapshots' && req.method === 'DELETE') {
      return { body: null };
    }
    if (path.endsWith('/status') && path.includes('/tasks/')) {
      return { body: { status: 'stopped', exitstatus: 'OK' } };
    }
    if (path.endsWith('/log') && path.includes('/tasks/')) {
      return { body: [{ n: 1, t: 'verify finished' }] };
    }
    return undefined;
  });

  const adapter = new PbsAdapter(
    'pbs-lab',
    false,
    client(server.baseUrl, 'dashboard@pbs!ro'),
    'localhost',
    undefined,
    withRw ? client(server.baseUrl, 'dashboard@pbs!rw') : undefined,
  );
  return { server, adapter };
}

test('PBS capabilities expose pbs-verify only with the rw token', async () => {
  const withRw = await setup();
  try {
    const caps = await withRw.adapter.capabilities();
    assert.equal(caps.readOnlyToken, false);
    assert.equal(caps.actions.find((a) => a.action === 'pbs-verify')?.allowed, true);
    assert.equal(caps.actions.find((a) => a.action === 'pbs-forget')?.allowed, true);
    assert.equal(caps.actions.find((a) => a.action === 'pbs-prune')?.allowed, true);
  } finally {
    await withRw.server.close();
  }

  const withoutRw = await setup(false);
  try {
    const caps = await withoutRw.adapter.capabilities();
    assert.equal(caps.readOnlyToken, true);
    assert.equal(caps.actions.every((a) => !a.allowed), true);
  } finally {
    await withoutRw.server.close();
  }
});

test('PBS preview requires a backup type when filtering by vmid', async () => {
  const { server, adapter } = await setup();
  try {
    const missingType = await adapter.previewAction(
      request({ params: { vmid: 101 } }),
    );
    assert.equal(missingType.allowed, false);
    assert.match(missingType.reason ?? '', /backupType/);

    const ok = await adapter.previewAction(
      request({ params: { vmid: 101, backupType: 'ct', namespace: 'team-a' } }),
    );
    assert.equal(ok.allowed, true);
    assert.match(ok.summary, /backup-id 101/);
  } finally {
    await server.close();
  }
});

test('PBS verify posts filters and returns the UPID', async () => {
  const { server, adapter } = await setup();
  try {
    const result = await adapter.executeAction(
      request({ params: { vmid: 101, backupType: 'ct', namespace: 'team-a' } }),
    );
    assert.equal(result.upid, UPID);
    assert.equal(result.node, 'localhost');

    const call = server.requests.find(
      (r) => r.path === '/api2/json/admin/datastore/local/verify',
    );
    assert.ok(call);
    const form = new URLSearchParams(call.body);
    assert.equal(form.get('backup-id'), '101');
    assert.equal(form.get('backup-type'), 'ct');
    assert.equal(form.get('ignore-verified'), 'false');
    assert.equal(form.get('ns'), 'team-a');
  } finally {
    await server.close();
  }
});

test('PBS task status and log are normalized', async () => {
  const { server, adapter } = await setup();
  try {
    const status = await adapter.actionStatus(UPID, 'localhost');
    assert.equal(status.state, 'ok');
    assert.equal(status.exitStatus, 'OK');
    assert.deepEqual(status.log, ['verify finished']);
  } finally {
    await server.close();
  }
});

test('PBS prune requires a retention policy and posts keep-* options', async () => {
  const { server, adapter } = await setup();
  try {
    const missingType = await adapter.previewAction(request({ type: 'pbs-prune', params: {} }));
    assert.equal(missingType.allowed, false);
    assert.match(missingType.reason ?? '', /vmid and backupType/);

    const empty = await adapter.previewAction(
      request({ type: 'pbs-prune', params: { vmid: 101, backupType: 'ct' } }),
    );
    assert.equal(empty.allowed, false);
    assert.match(empty.reason ?? '', /retention option/);

    const preview = await adapter.previewAction(
      request({
        type: 'pbs-prune',
        params: { vmid: 101, backupType: 'ct', keepLast: 2, keepDaily: 7, maxDepth: 2, namespace: 'team-a' },
      }),
    );
    assert.equal(preview.allowed, true);
    assert.match(preview.summary, /ct\/101/);
    assert.match(preview.summary, /keep-last=2, keep-daily=7/);
    assert.match(preview.warnings.join(' '), /Destructive/);

    const result = await adapter.executeAction(
      request({
        type: 'pbs-prune',
        params: { vmid: 101, backupType: 'ct', keepLast: 2, keepDaily: 7, maxDepth: 2, namespace: 'team-a' },
      }),
    );
    assert.match(result.upid, /^local:pbs-prune:local:1:/);
    const call = server.requests.find(
      (r) => r.path === '/api2/json/admin/datastore/local/prune' && r.method === 'POST',
    );
    assert.ok(call);
    const form = new URLSearchParams(call.body);
    assert.equal(form.get('backup-id'), '101');
    assert.equal(form.get('backup-type'), 'ct');
    assert.equal(form.get('keep-last'), '2');
    assert.equal(form.get('keep-daily'), '7');
    assert.equal(form.get('max-depth'), '2');
    assert.equal(form.get('ns'), 'team-a');
    const status = await adapter.actionStatus(UPID, 'localhost');
    assert.equal(status.state, 'ok');
  } finally {
    await server.close();
  }
});

test('PBS forget preview lists every matching snapshot and refuses incomplete filters', async () => {
  const { server, adapter } = await setup();
  try {
    const incomplete = await adapter.previewAction(
      request({ type: 'pbs-forget', params: { vmid: 101 } }),
    );
    assert.equal(incomplete.allowed, false);
    assert.match(incomplete.reason ?? '', /backupType/);

    const preview = await adapter.previewAction(
      request({ type: 'pbs-forget', params: { vmid: 101, backupType: 'ct' } }),
    );
    assert.equal(preview.allowed, true);
    assert.match(preview.summary, /forget 2 snapshot\(s\)/);
    assert.equal(preview.effects.length, 2);
    assert.match(preview.warnings.join(' '), /Destructive/);

    const listed = server.requests.find(
      (r) => r.path === '/api2/json/admin/datastore/local/snapshots' && r.method === 'GET',
    );
    assert.ok(listed);
    assert.equal(listed.query.get('backup-id'), '101');
    assert.equal(listed.query.get('backup-type'), 'ct');
  } finally {
    await server.close();
  }
});

test('PBS forget deletes each matching snapshot with explicit query filters', async () => {
  const { server, adapter } = await setup();
  try {
    const result = await adapter.executeAction(
      request({
        type: 'pbs-forget',
        params: { vmid: 101, backupType: 'ct', namespace: 'team-a' },
      }),
    );
    assert.match(result.upid, /^pbs-forget:local:101:/);

    const deletes = server.requests.filter(
      (r) => r.path === '/api2/json/admin/datastore/local/snapshots' && r.method === 'DELETE',
    );
    assert.equal(deletes.length, 2);
    assert.deepEqual(
      deletes.map((d) => d.query.get('backup-time')).sort(),
      ['1700000000', '1700100000'],
    );
    for (const call of deletes) {
      assert.equal(call.query.get('backup-type'), 'ct');
      assert.equal(call.query.get('backup-id'), '101');
      assert.equal(call.query.get('ns'), 'team-a');
    }

    const status = await adapter.actionStatus(result.upid, 'localhost');
    assert.equal(status.state, 'ok');
  } finally {
    await server.close();
  }
});
