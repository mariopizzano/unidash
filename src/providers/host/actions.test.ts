import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HostAdapter } from './adapter.js';
import type { SshHostProviderConfig } from '../../core/config.js';
import type { ActionExecutionRequest, ActionTarget } from '../../core/action-types.js';

function cfg(): SshHostProviderConfig {
  return {
    type: 'ssh-host',
    id: 'vps',
    required: false,
    host: '203.0.113.10',
    user: 'root',
    keyFile: '/keys/vps',
    port: 22,
    command: '/usr/local/bin/unidash-agent',
    hostKeyPolicy: 'strict',
  };
}

function target(name = 'uptime-kuma-1'): ActionTarget {
  return {
    uid: `ssh:vps/container/${name}`,
    source: 'vps',
    sourceType: 'ssh-host',
    kind: 'container',
    name,
    node: 'vps.example',
  };
}

function request(overrides: Partial<ActionExecutionRequest> = {}): ActionExecutionRequest {
  return {
    id: 'action-1',
    type: 'docker-restart',
    source: 'vps',
    target: target(),
    params: {},
    ...overrides,
  };
}

function adapter(
  runner: (cfg: SshHostProviderConfig, command: string, timeoutMs?: number) => Promise<{ code: number; stdout: string; stderr: string }>,
): HostAdapter {
  return new HostAdapter('vps', false, cfg(), 20_000, runner);
}

test('SSH host capabilities expose docker verbs', async () => {
  const calls: string[] = [];
  const host = adapter(async (_cfg, command) => {
    calls.push(command);
    return { code: 0, stdout: '{}', stderr: '' };
  });

  const caps = await host.capabilities();
  assert.equal(caps.readOnlyToken, false);
  assert.deepEqual(
    caps.actions.map((a) => a.action).sort(),
    ['docker-restart', 'docker-start', 'docker-stop'],
  );
  assert.equal(caps.actions.every((a) => a.allowed), true);
  assert.deepEqual(calls, []);
});

test('SSH host refuses non-container targets and invalid names', async () => {
  const host = adapter(async () => ({ code: 0, stdout: '', stderr: '' }));

  const wrongKind = await host.previewAction(
    request({ target: { ...target(), kind: 'host' } }),
  );
  assert.equal(wrongKind.allowed, false);
  assert.match(wrongKind.reason ?? '', /container/);

  const injected = await host.previewAction(
    request({ target: target('name; rm -rf /') }),
  );
  assert.equal(injected.allowed, false);
  assert.match(injected.reason ?? '', /invalid container name/);
});

test('SSH host previews and executes docker verbs with no user shell input', async () => {
  const calls: Array<{ command: string; timeout?: number }> = [];
  const host = adapter(async (_cfg, command, timeoutMs) => {
    calls.push({ command, timeout: timeoutMs });
    return { code: 0, stdout: '', stderr: '' };
  });

  const preview = await host.previewAction(request());
  assert.equal(preview.allowed, true);
  assert.match(preview.summary, /docker restart uptime-kuma-1/);
  assert.match(preview.warnings.join(' '), /brief downtime/);

  const result = await host.executeAction(
    request({ target: target('root-app-1'), type: 'docker-stop' }),
  );
  assert.match(result.upid, /^local:docker:root-app-1:/);
  assert.deepEqual(calls, [{ command: 'docker stop root-app-1', timeout: 30_000 }]);

  const status = await host.actionStatus(result.upid);
  assert.equal(status.state, 'ok');
});
