import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapAgentPayload } from './adapter.js';
import type { SshHostProviderConfig } from '../../core/config.js';
import { ProviderError } from '../../core/errors.js';

const cfg: SshHostProviderConfig = {
  id: 'host-a',
  type: 'ssh-host',
  required: false,
  host: 'host.example',
  user: 'dash',
  keyFile: '/tmp/id',
  port: 22,
  command: 'unidash-agent',
  hostKeyPolicy: 'strict',
};

test('agent payload maps host and containers (legacy docker alias)', () => {
  const mapped = mapAgentPayload(
    {
      hostname: 'rp',
      uptimeSeconds: 3600,
      mem: { total: 1000, available: 400 },
      disk: { total: 2000, used: 500 },
      failedUnits: 2,
      docker: [
        { name: 'npm', image: 'nginx-proxy-manager', state: 'running', status: 'Up 2 days' },
        { name: 'kuma', image: 'uptime-kuma', state: 'exited', status: 'Exited (0)' },
      ],
    },
    cfg,
  );

  assert.equal(mapped.host.uid, 'ssh:host-a/host/rp');
  assert.equal(mapped.host.kind, 'host');
  assert.deepEqual(mapped.host.mem, { used: 600, max: 1000 });
  assert.deepEqual(mapped.host.disk, { used: 500, max: 2000 });
  assert.equal(mapped.host.uptime, 3600);
  assert.equal(mapped.failedUnits, 2);
  assert.equal(mapped.containers.length, 2);
  assert.equal(mapped.containers[0]?.uid, 'ssh:host-a/container/npm');
  assert.equal(mapped.containers[0]?.status, 'running');
  assert.equal(mapped.containers[1]?.status, 'stopped');
  assert.deepEqual(mapped.containers[1]?.tags, ['uptime-kuma', 'Exited (0)']);
});

test('agent payload accepts the new containers field and minimal data', () => {
  const mapped = mapAgentPayload(
    {
      containers: [{ name: 'app', state: 'paused' }],
    },
    cfg,
  );

  assert.equal(mapped.host.name, 'host.example', 'falls back to the configured host');
  assert.equal(mapped.host.mem, undefined);
  assert.equal(mapped.containers[0]?.status, 'paused');
  assert.deepEqual(mapped.containers[0]?.tags, []);
});

test('agent payload rejects non-objects', () => {
  assert.throws(
    () => mapAgentPayload([], cfg),
    (e: unknown) => e instanceof ProviderError && e.kind === 'parse',
  );
});
