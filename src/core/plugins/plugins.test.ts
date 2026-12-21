import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AuditLog } from '../audit.js';
import { createLogger } from '../logger.js';
import { parsePluginManifest } from './manifest.js';
import { PluginService } from './service.js';
import type { PluginConfigField } from './types.js';

const DEMO_CODE = `export default {
  async activate(ctx) {
    return {
      tools: {
        async echo(args) {
          return { endpoint: ctx.config.endpoint, token: ctx.config.token, args };
        },
        async write(args) {
          return { wrote: args.value };
        },
        async fail() {
          throw new Error('boom');
        },
      },
      async health() {
        return { state: 'ok', detail: 'demo healthy' };
      },
    };
  },
};
`;

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function configField(key: string, type: PluginConfigField['type'], extra: Partial<PluginConfigField> = {}): PluginConfigField {
  return { key, label: key, type, ...extra };
}

function demoManifest(endpoint = 'http://example.test') {
  return {
    schemaVersion: 1,
    id: 'demo',
    name: 'Demo plugin',
    version: '1.2.3',
    description: 'Plugin used by the plugin manager tests.',
    author: 'Test',
    compatibility: { pluginApi: 1, unidash: '>=0.4.0' },
    entry: 'index.mjs',
    files: [{ path: 'index.mjs', sha256: sha256(DEMO_CODE) }],
    config: [
      configField('endpoint', 'url', { required: true, default: endpoint }),
      configField('token', 'secret', { required: true, env: 'DEMO_TOKEN' }),
      configField('limit', 'number', { default: 5 }),
      configField('enabled', 'boolean', { default: true }),
    ],
    tools: [
      {
        name: 'echo',
        title: 'Echo',
        description: 'Return configuration and arguments.',
        inputSchema: {
          type: 'object',
          properties: { text: { type: 'string', minLength: 1 } },
          additionalProperties: false,
        },
      },
      {
        name: 'write',
        title: 'Write',
        description: 'A write tool.',
        write: true,
        inputSchema: {
          type: 'object',
          properties: { value: { type: 'string' } },
          required: ['value'],
          additionalProperties: false,
        },
      },
      {
        name: 'fail',
        title: 'Fail',
        description: 'Always throws.',
        inputSchema: { type: 'object', properties: {} },
      },
    ],
    ui: {
      tabs: [
        {
          id: 'overview',
          title: 'Overview',
          sources: [{ id: 'data', tool: 'echo', args: { text: 'ui' } }],
          widgets: [
            {
              type: 'stats',
              title: 'Summary',
              items: [{ label: 'Endpoint', path: 'endpoint', format: 'text' }],
            },
            {
              type: 'table',
              title: 'Rows',
              source: 'data',
              path: 'args',
              columns: [{ key: 'text', label: 'Text' }],
            },
            {
              type: 'form',
              title: 'Write',
              tool: 'write',
              confirm: 'Write it?',
              fields: [{ key: 'value', label: 'Value', type: 'string', required: true }],
            },
          ],
        },
      ],
    },
  };
}

async function startRegistry(extraFiles: Record<string, string> = {}): Promise<{
  url: string;
  requests: string[];
  close: () => Promise<void>;
}> {
  const requests: string[] = [];
  const manifest = demoManifest();
  const badManifest = {
    ...demoManifest(),
    id: 'bad',
    name: 'Bad checksum',
    version: '1.0.0',
    files: [{ path: 'index.mjs', sha256: sha256('something else') }],
  };
  const registry = {
    schemaVersion: 1,
    updatedAt: '2026-12-21T00:00:00.000Z',
    plugins: [
      {
        id: 'demo',
        name: 'Demo plugin',
        version: '1.2.3',
        description: 'Plugin used by tests.',
        author: 'Test',
        categories: ['test'],
        manifestUrl: 'demo/unidash-plugin.json',
      },
      {
        id: 'bad',
        name: 'Bad checksum',
        version: '1.0.0',
        description: 'Fails checksum verification.',
        author: 'Test',
        manifestUrl: 'bad/unidash-plugin.json',
      },
    ],
  };
  const files: Record<string, string> = {
    '/registry.json': JSON.stringify(registry),
    '/demo/unidash-plugin.json': JSON.stringify(manifest),
    '/demo/index.mjs': DEMO_CODE,
    '/bad/unidash-plugin.json': JSON.stringify(badManifest),
    '/bad/index.mjs': DEMO_CODE,
    ...extraFiles,
  };
  const server = http.createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0]!;
    requests.push(path);
    const body = files[path];
    if (body === undefined) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': path.endsWith('.json') ? 'application/json' : 'text/javascript' });
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}/registry.json`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

function makeService(dataDir: string, registryUrl: string, env: NodeJS.ProcessEnv = {}): PluginService {
  return new PluginService({
    dataDir,
    registryUrl,
    env: { ...env },
    log: createLogger('error'),
    audit: new AuditLog(dataDir),
  });
}

test('manifest validation rejects unsafe paths and incompatible plugin APIs', () => {
  const base = demoManifest();
  assert.equal(parsePluginManifest(base).id, 'demo');
  assert.throws(() => parsePluginManifest({ ...base, entry: '../evil.mjs' }), /safe relative path|entry/);
  assert.throws(
    () =>
      parsePluginManifest({
        ...base,
        files: [{ path: 'index.mjs', sha256: sha256(DEMO_CODE) }, { path: '../evil.mjs', sha256: sha256('x') }],
      }),
    /safe relative path/,
  );
  assert.throws(
    () => parsePluginManifest({ ...base, compatibility: { pluginApi: 2 } }),
    /pluginApi must be 1/,
  );
  assert.throws(
    () =>
      parsePluginManifest({
        ...base,
        ui: { tabs: [{ id: 'x', title: 'X', widgets: [{ type: 'table', source: 'missing', columns: [{ key: 'a', label: 'A' }] }] }] },
      }),
    /unknown source/,
  );
  assert.throws(
    () =>
      parsePluginManifest({
        ...base,
        tools: [{ name: 'Upper', description: 'bad name', inputSchema: { type: 'object' } }],
      }),
    /tools\[0\]\.name/,
  );
});

test('install verifies checksums, loads, configures, persists and removes plugins', async () => {
  const registry = await startRegistry();
  const dataDir = mkdtempSync(join(tmpdir(), 'unidash-plugins-'));
  try {
    const service = makeService(dataDir, registry.url, { DEMO_TOKEN: '' });
    await service.init();
    const listing0 = await service.list();
    assert.equal(listing0.apiVersion, 1);
    assert.equal(listing0.registry.plugins.length, 2);
    assert.equal(listing0.installed.length, 0);

    // checksum mismatch does not install anything
    await assert.rejects(() => service.install('bad', 'tester'), /checksum mismatch/);
    assert.equal((await service.list()).installed.length, 0);

    const installed = await service.install('demo', 'tester');
    const demo = installed.installed.find((p) => p.id === 'demo');
    assert.ok(demo);
    assert.equal(demo.version, '1.2.3');
    assert.equal(demo.active, false, 'required config is missing');
    assert.deepEqual(demo.config.missing.sort(), ['token']);
    assert.equal(demo.health?.state, 'disabled');
    assert.equal(service.mcpTools().length, 0);

    await assert.rejects(() => service.callTool('demo', 'echo', {}, { actor: 'tester' }), /not configured/);

    const configured = await service.setConfig('demo', { token: 'top-secret-token' }, 'tester');
    const activeDemo = configured.installed.find((p) => p.id === 'demo')!;
    assert.equal(activeDemo.active, true);
    assert.equal(activeDemo.health?.state, 'ok');
    assert.equal(activeDemo.config.values.endpoint, 'http://example.test');
    assert.equal(activeDemo.config.values.limit, 5);
    assert.equal(activeDemo.config.secretsSet.token, true);
    assert.equal('token' in activeDemo.config.values, false);
    assert.equal(JSON.stringify(configured).includes('top-secret-token'), false, 'secrets never leave the service');

    const tools = service.mcpTools();
    assert.deepEqual(
      tools.map((t) => [t.name, t.write]),
      [
        ['plugin_demo_echo', false],
        ['plugin_demo_write', true],
        ['plugin_demo_fail', false],
      ],
    );

    const echo = await service.callTool('demo', 'echo', { text: 'hello' }, { actor: 'tester' });
    assert.deepEqual(echo, {
      endpoint: 'http://example.test',
      token: 'top-secret-token',
      args: { text: 'hello' },
    });
    await assert.rejects(() => service.callTool('demo', 'echo', { extra: true }), /not allowed/);
    await assert.rejects(() => service.callTool('demo', 'echo', { text: '' }), /too short/);
    await assert.rejects(() => service.callTool('demo', 'fail', {}), /plugin tool failed: boom/);
    await assert.rejects(() => service.callTool('demo', 'missing', {}), /unknown plugin tool/);

    // Updating config with an empty secret keeps the stored secret.
    const updated = await service.setConfig('demo', { token: '', limit: 9 }, 'tester');
    const updatedDemo = updated.installed.find((p) => p.id === 'demo')!;
    assert.equal(updatedDemo.config.values.limit, 9);
    assert.equal(updatedDemo.config.secretsSet.token, true);
    const echo2 = (await service.callTool('demo', 'echo', {})) as { token: string };
    assert.equal(echo2.token, 'top-secret-token');

    // Unknown keys and bad URLs are rejected.
    await assert.rejects(() => service.setConfig('demo', { nope: 1 }), /unknown config key/);
    await assert.rejects(() => service.setConfig('demo', { endpoint: 'ftp://example.test' }), /http\(s\) URL/);
    await assert.rejects(() => service.install('missing'), /plugin not found/);

    const audit = await new AuditLog(dataDir).tail(50);
    assert.ok(audit.some((e) => e.actor === 'tester' && e.action === 'plugin.install' && e.result === 'ok'));
    assert.ok(audit.some((e) => e.actor === 'tester' && e.action === 'plugin.config.set' && e.result === 'ok'));
    assert.ok(audit.some((e) => e.actor === 'tester' && e.action === 'plugin.tool.call' && e.result === 'ok'));
    assert.ok(audit.some((e) => e.actor === 'tester' && e.action === 'plugin.tool.call' && e.result === 'error'));

    // Restart: the installed plugin, config and secret survive.
    const restarted = makeService(dataDir, registry.url);
    await restarted.init();
    const afterRestart = await restarted.list();
    const restartedDemo = afterRestart.installed.find((p) => p.id === 'demo')!;
    assert.equal(restartedDemo.active, true);
    assert.equal(restartedDemo.health?.state, 'ok');
    const echo3 = (await restarted.callTool('demo', 'echo', {})) as { token: string; limit?: number };
    assert.equal(echo3.token, 'top-secret-token');

    // Uninstall removes files, config and runtime.
    const afterUninstall = await restarted.uninstall('demo', 'tester');
    assert.equal(afterUninstall.installed.length, 0);
    assert.equal(existsSync(join(dataDir, 'plugins', 'demo')), false);
    assert.equal(restarted.mcpTools().length, 0);
    const configFile = join(dataDir, 'plugins', 'config.json');
    assert.equal(readFileSync(configFile, 'utf8').includes('top-secret-token'), false);
  } finally {
    await registry.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('secret fields can come from the environment and refresh errors stay in the listing', async () => {
  const registry = await startRegistry();
  const dataDir = mkdtempSync(join(tmpdir(), 'unidash-plugins-env-'));
  try {
    const service = makeService(dataDir, registry.url, { DEMO_TOKEN: 'env-secret' });
    await service.init();
    const installed = await service.install('demo', 'tester');
    const demo = installed.installed[0]!;
    assert.equal(demo.active, true, 'the environment satisfies the required secret');
    assert.equal(demo.config.secretsSet.token, true);
    assert.equal('token' in demo.config.values, false);
    const echo = (await service.callTool('demo', 'echo', {})) as { token: string };
    assert.equal(echo.token, 'env-secret');

    await registry.close();
    const listing = await service.refreshRegistry('tester');
    assert.ok(listing.registry.error);
    assert.equal(listing.registry.plugins.length, 2, 'cached catalog remains available');
    assert.equal(listing.installed[0]?.active, true);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
