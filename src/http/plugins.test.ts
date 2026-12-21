import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ActionService } from '../core/actions.js';
import type { Aggregator } from '../core/aggregator.js';
import type { AlertService } from '../core/alerts.js';
import type { JobService } from '../core/jobs.js';
import { AuditLog } from '../core/audit.js';
import { Bus } from '../core/bus.js';
import type { Config } from '../core/config.js';
import { createLogger } from '../core/logger.js';
import { PluginService } from '../core/plugins/service.js';
import type { Snapshot } from '../core/types.js';
import { createServer } from './server.js';

const TOKEN = 'test-mcp-token-0123456789abcdef';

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
      },
      async health() {
        return { state: 'ok', detail: 'demo healthy' };
      },
    };
  },
};
`;

const OTHER_CODE = `export default {
  async activate() {
    return {
      tools: {
        async ping() {
          return { pong: true };
        },
      },
    };
  },
};
`;

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function snapshot(): Snapshot {
  const at = new Date(1_800_000_000_000).toISOString();
  return {
    schemaVersion: 2,
    generatedAt: at,
    partial: false,
    health: {
      'pve-a': {
        source: 'pve-a',
        type: 'pve',
        state: 'ok',
        configured: true,
        required: true,
        detail: '1 node(s) online',
        checkedAt: at,
        stale: false,
      },
    },
    sources: [{ id: 'pve-a', type: 'pve', state: 'ok', required: true }],
    resources: [],
    tasks: [],
    findings: [],
    orphans: [],
    stats: {
      guests: 0,
      ct: 0,
      vm: 0,
      running: 0,
      stopped: 0,
      coverage: { redundant: 0, single: 0, stale: 0, missing: 0 },
      tasksFailed24h: 0,
      backupUsage: [],
    },
  };
}

function baseConfig(options: {
  dataDir: string;
  mcp?: Config['mcp'];
}): Config {
  return {
    server: {
      host: '127.0.0.1',
      port: 0,
      pollMs: 10_000,
      dataDir: options.dataDir,
      logLevel: 'error',
      gzip: true,
    },
    providers: [],
    coverage: { maxAgeDays: 7, minFailureDomains: 2, links: [], failureDomains: {} },
    rules: { storageWarnPct: 85, storageCritPct: 95, taskFailWindowHours: 24, requireOverlay: false },
    actions: { confirmTtlSeconds: 60, dryRunTtlSeconds: 300 },
    auth: {
      enabled: false,
      username: 'admin',
      sessionTtlSeconds: 28_800,
      cookieSecure: false,
      trustedProxies: ['127.0.0.1', '::1'],
      shellAllowCidrs: ['127.0.0.1/32'],
    },
    ...(options.mcp ? { mcp: options.mcp } : {}),
    overlayFile: './config/overlay.json',
  };
}

async function startRegistry(): Promise<{ url: string; close: () => Promise<void> }> {
  const demoManifest = {
    schemaVersion: 1,
    id: 'demo',
    name: 'Demo plugin',
    version: '1.2.3',
    description: 'HTTP/MCP plugin integration test fixture.',
    author: 'Test',
    compatibility: { pluginApi: 1, unidash: '>=0.4.0' },
    entry: 'index.mjs',
    files: [{ path: 'index.mjs', sha256: sha256(DEMO_CODE) }],
    config: [
      { key: 'endpoint', label: 'Endpoint', type: 'url', default: 'http://example.test' },
      { key: 'token', label: 'Token', type: 'secret', required: true },
    ],
    tools: [
      {
        name: 'echo',
        title: 'Echo',
        description: 'Echo arguments and effective config.',
        inputSchema: {
          type: 'object',
          properties: { text: { type: 'string' } },
          additionalProperties: false,
        },
      },
      {
        name: 'write',
        title: 'Write',
        description: 'Write a value.',
        write: true,
        inputSchema: {
          type: 'object',
          properties: { value: { type: 'string' } },
          required: ['value'],
          additionalProperties: false,
        },
      },
    ],
    ui: {
      tabs: [
        {
          id: 'overview',
          title: 'Overview',
          sources: [{ id: 'data', tool: 'echo' }],
          widgets: [
            { type: 'stats', source: 'data', items: [{ label: 'Endpoint', path: 'endpoint' }] },
            {
              type: 'form',
              title: 'Write',
              tool: 'write',
              fields: [{ key: 'value', label: 'Value', type: 'string', required: true }],
            },
          ],
        },
      ],
    },
  };
  const otherManifest = {
    schemaVersion: 1,
    id: 'other',
    name: 'Other plugin',
    version: '1.0.0',
    description: 'Second plugin installed from MCP.',
    author: 'Test',
    compatibility: { pluginApi: 1, unidash: '>=0.4.0' },
    entry: 'index.mjs',
    files: [{ path: 'index.mjs', sha256: sha256(OTHER_CODE) }],
    tools: [
      {
        name: 'ping',
        title: 'Ping',
        description: 'Ping the plugin.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      },
    ],
  };
  const registry = {
    schemaVersion: 1,
    plugins: [
      {
        id: 'demo',
        name: 'Demo plugin',
        version: '1.2.3',
        description: 'HTTP/MCP plugin integration test fixture.',
        author: 'Test',
        manifestUrl: 'demo/unidash-plugin.json',
      },
      {
        id: 'other',
        name: 'Other plugin',
        version: '1.0.0',
        description: 'Second plugin installed from MCP.',
        author: 'Test',
        manifestUrl: 'other/unidash-plugin.json',
      },
    ],
  };
  const files: Record<string, string> = {
    '/registry.json': JSON.stringify(registry),
    '/demo/unidash-plugin.json': JSON.stringify(demoManifest),
    '/demo/index.mjs': DEMO_CODE,
    '/other/unidash-plugin.json': JSON.stringify(otherManifest),
    '/other/index.mjs': OTHER_CODE,
  };
  const server = http.createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0]!;
    const body = files[path];
    if (body === undefined) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': path.endsWith('.json') ? 'application/json' : 'text/javascript' });
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}/registry.json`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

async function startServer(options: {
  dataDir: string;
  registryUrl: string;
  mcp?: Config['mcp'];
}): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const cfg = baseConfig({ dataDir: options.dataDir, ...(options.mcp ? { mcp: options.mcp } : {}) });
  const snap = snapshot();
  const aggregator = {
    get current() {
      return snap;
    },
    refresh: async () => snap,
  } as unknown as Aggregator;
  const actions = {
    capabilities: async () => [],
    create: async () => {
      throw new Error('not used');
    },
    confirm: async () => {
      throw new Error('not used');
    },
    get: () => null,
    list: () => [],
    taskLog: async () => [],
    listTemplates: async () => [],
    listGuestSnapshots: async () => [],
    stopTask: async () => undefined,
    pbsOverview: async () => ({ generatedAt: new Date().toISOString(), sources: [] }),
    listPbsS3: async () => [],
    listPbsBuckets: async () => [],
    createPbsS3: async () => {
      throw new Error('not used');
    },
    updatePbsS3: async () => {
      throw new Error('not used');
    },
    deletePbsS3: async () => undefined,
  } as unknown as ActionService;
  const jobs = { create: async () => ({}), confirm: async () => ({}), get: () => null, list: () => [] } as unknown as JobService;
  const alerts = {
    status: () => ({ enabled: false, minSeverity: 'high', repeatHours: 0, retryMinutes: 5, targets: [] }),
  } as unknown as AlertService;
  const audit = new AuditLog(options.dataDir);
  const log = createLogger('error');
  const plugins = new PluginService({ dataDir: options.dataDir, registryUrl: options.registryUrl, audit, log, env: {} });
  await plugins.init();
  const server = createServer({
    config: cfg,
    log,
    aggregator,
    actions,
    jobs,
    alerts,
    bus: new Bus(),
    audit,
    plugins,
    startedAt: Date.now(),
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

async function api(path: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
  const res = await fetch(`${activeBase}${path}`, {
    ...init,
    headers: {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function rpc(baseUrl: string, body: unknown, token: string = TOKEN): Promise<any> {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  return res.json();
}

let activeBase = '';

test('dashboard API and MCP manage plugins end-to-end with write gating', async () => {
  const registry = await startRegistry();
  const dataDir = mkdtempSync(join(tmpdir(), 'unidash-plugin-http-'));
  let server: Awaited<ReturnType<typeof startServer>> | null = null;
  try {
    // --- Dashboard API (auth disabled, same as local mode)
    server = await startServer({ dataDir, registryUrl: registry.url });
    activeBase = server.baseUrl;

    let response = await api('/api/v1/plugins');
    assert.equal(response.status, 200);
    assert.equal(response.body.apiVersion, 1);
    assert.deepEqual(response.body.registry.plugins.map((p: { id: string }) => p.id), ['demo', 'other']);
    assert.equal(response.body.installed.length, 0);

    response = await api('/api/v1/plugins/install', {
      method: 'POST',
      body: JSON.stringify({ id: 'demo' }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.installed[0].id, 'demo');
    assert.equal(response.body.installed[0].active, false);

    response = await api('/api/v1/plugins/install', {
      method: 'POST',
      body: JSON.stringify({ id: 'missing' }),
    });
    assert.equal(response.status, 404);
    assert.match(response.body.error, /plugin not found/);

    response = await api('/api/v1/plugins/demo/config', {
      method: 'POST',
      body: JSON.stringify({ config: { token: 'dashboard-secret', endpoint: 'http://plugin.test' } }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.installed[0].active, true);
    assert.equal(response.body.installed[0].health.state, 'ok');
    assert.equal(JSON.stringify(response.body).includes('dashboard-secret'), false);

    response = await api('/api/v1/plugins/demo/tools/echo', {
      method: 'POST',
      body: JSON.stringify({ text: 'hello' }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.result, {
      endpoint: 'http://plugin.test',
      token: 'dashboard-secret',
      args: { text: 'hello' },
    });

    response = await api('/api/v1/plugins/demo/tools/write', {
      method: 'POST',
      body: JSON.stringify({ value: 'from-dashboard' }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.result, { wrote: 'from-dashboard' });

    response = await api('/api/v1/plugins/demo/tools/echo', {
      method: 'POST',
      body: JSON.stringify({ bad: true }),
    });
    assert.equal(response.status, 400);
    assert.match(response.body.error, /not allowed/);

    response = await api('/api/v1/plugins/registry/refresh', { method: 'POST' });
    assert.equal(response.status, 200);
    assert.equal(response.body.registry.plugins.length, 2);

    await server.close();
    server = null;

    // --- MCP read-only mode: write tools and dynamic write plugin tools are hidden.
    server = await startServer({
      dataDir,
      registryUrl: registry.url,
      mcp: { token: TOKEN, allowWrite: false },
    });
    let rpcResponse = await rpc(server.baseUrl, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    let names: string[] = rpcResponse.result.tools.map((tool: { name: string }) => tool.name);
    assert.ok(names.includes('plugins_list'));
    assert.ok(names.includes('plugin_config'));
    assert.ok(names.includes('plugin_demo_echo'));
    assert.equal(names.includes('plugin_demo_write'), false);
    assert.equal(names.includes('plugin_install'), false);
    assert.equal(names.includes('plugin_uninstall'), false);
    assert.equal(names.includes('plugin_config_set'), false);

    rpcResponse = await rpc(server.baseUrl, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'plugin_demo_echo', arguments: { text: 'via-mcp' } },
    });
    const echoPayload = JSON.parse(rpcResponse.result.content[0].text);
    assert.equal(echoPayload.token, 'dashboard-secret');
    assert.equal(echoPayload.args.text, 'via-mcp');

    rpcResponse = await rpc(server.baseUrl, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'plugin_demo_write', arguments: { value: 'nope' } },
    });
    assert.equal(rpcResponse.error.code, -32602);
    assert.match(rpcResponse.error.message, /unknown tool/);

    rpcResponse = await rpc(server.baseUrl, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'plugin_config', arguments: { id: 'demo' } },
    });
    const configPayload = JSON.parse(rpcResponse.result.content[0].text);
    assert.equal(configPayload.config.secretsSet.token, true);
    assert.equal('token' in configPayload.config.values, false);
    assert.equal(JSON.stringify(configPayload).includes('dashboard-secret'), false);

    await server.close();
    server = null;

    // --- MCP write mode: management tools and write plugin tools are available.
    server = await startServer({
      dataDir,
      registryUrl: registry.url,
      mcp: { token: TOKEN, allowWrite: true },
    });
    rpcResponse = await rpc(server.baseUrl, { jsonrpc: '2.0', id: 10, method: 'tools/list' });
    names = rpcResponse.result.tools.map((tool: { name: string }) => tool.name);
    assert.ok(names.includes('plugin_install'));
    assert.ok(names.includes('plugin_uninstall'));
    assert.ok(names.includes('plugin_config_set'));
    assert.ok(names.includes('plugin_demo_write'));

    rpcResponse = await rpc(server.baseUrl, {
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'plugin_demo_write', arguments: { value: 'from-mcp' } },
    });
    const writePayload = JSON.parse(rpcResponse.result.content[0].text);
    assert.deepEqual(writePayload, { wrote: 'from-mcp' });

    rpcResponse = await rpc(server.baseUrl, {
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'plugin_install', arguments: { id: 'other' } },
    });
    const installPayload = JSON.parse(rpcResponse.result.content[0].text);
    assert.ok(installPayload.installed.some((p: { id: string; active: boolean }) => p.id === 'other' && p.active));

    rpcResponse = await rpc(server.baseUrl, { jsonrpc: '2.0', id: 13, method: 'tools/list' });
    names = rpcResponse.result.tools.map((tool: { name: string }) => tool.name);
    assert.ok(names.includes('plugin_other_ping'));

    rpcResponse = await rpc(server.baseUrl, {
      jsonrpc: '2.0',
      id: 14,
      method: 'tools/call',
      params: { name: 'plugin_other_ping', arguments: {} },
    });
    assert.deepEqual(JSON.parse(rpcResponse.result.content[0].text), { pong: true });

    rpcResponse = await rpc(server.baseUrl, {
      jsonrpc: '2.0',
      id: 15,
      method: 'tools/call',
      params: { name: 'plugin_config_set', arguments: { id: 'demo', config: { token: '' } } },
    });
    assert.ok(JSON.parse(rpcResponse.result.content[0].text).installed.some((p: { id: string; active: boolean }) => p.id === 'demo' && p.active));
    // The secret was preserved when the config update left it empty.
    rpcResponse = await rpc(server.baseUrl, {
      jsonrpc: '2.0',
      id: 16,
      method: 'tools/call',
      params: { name: 'plugin_demo_echo', arguments: {} },
    });
    assert.equal(JSON.parse(rpcResponse.result.content[0].text).token, 'dashboard-secret');

    rpcResponse = await rpc(server.baseUrl, {
      jsonrpc: '2.0',
      id: 17,
      method: 'tools/call',
      params: { name: 'plugin_uninstall', arguments: { id: 'other' } },
    });
    assert.equal(JSON.parse(rpcResponse.result.content[0].text).installed.some((p: { id: string }) => p.id === 'other'), false);

    rpcResponse = await rpc(server.baseUrl, { jsonrpc: '2.0', id: 18, method: 'tools/list' });
    names = rpcResponse.result.tools.map((tool: { name: string }) => tool.name);
    assert.equal(names.includes('plugin_other_ping'), false);

    const audit = await new AuditLog(dataDir).tail(200);
    assert.ok(audit.some((e) => e.actor === 'mcp' && e.action === 'plugin.install' && e.result === 'ok'));
    assert.ok(audit.some((e) => e.actor === 'mcp' && e.action === 'plugin.tool.call' && e.result === 'ok'));
    assert.ok(audit.some((e) => e.actor === 'web' && e.action === 'plugin.install' && e.result === 'ok'));
  } finally {
    if (server) await server.close();
    await registry.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('MCP safe mode hides and denies every write tool and persists across restarts', async () => {
  const registry = await startRegistry();
  const dataDir = mkdtempSync(join(tmpdir(), 'unidash-mcp-safe-mode-'));
  let server: Awaited<ReturnType<typeof startServer>> | null = null;
  try {
    server = await startServer({
      dataDir,
      registryUrl: registry.url,
      mcp: { token: TOKEN, allowWrite: true },
    });
    activeBase = server.baseUrl;

    // Install and configure the demo plugin so it exposes a read and a write tool.
    let response = await api('/api/v1/plugins/install', {
      method: 'POST',
      body: JSON.stringify({ id: 'demo' }),
    });
    assert.equal(response.status, 200);
    response = await api('/api/v1/plugins/demo/config', {
      method: 'POST',
      body: JSON.stringify({ config: { token: 'safe-secret' } }),
    });
    assert.equal(response.status, 200);

    response = await api('/api/v1/mcp/status');
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, {
      enabled: true,
      allowWrite: true,
      safeMode: false,
      writeEnabled: true,
    });

    let init = await rpc(server.baseUrl, { jsonrpc: '2.0', id: 100, method: 'initialize', params: {} });
    assert.match(init.result.instructions, /Current MCP safe mode: off\./);
    let list = await rpc(server.baseUrl, { jsonrpc: '2.0', id: 101, method: 'tools/list' });
    let names: string[] = list.result.tools.map((tool: { name: string }) => tool.name);
    assert.ok(names.includes('plugin_demo_write'));
    assert.ok(names.includes('plugin_demo_echo'));
    assert.ok(names.includes('plugin_install'));
    assert.ok(names.includes('action_create'));

    response = await api('/api/v1/mcp/safe-mode', {
      method: 'POST',
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, {
      enabled: true,
      allowWrite: true,
      safeMode: true,
      writeEnabled: false,
    });

    init = await rpc(server.baseUrl, { jsonrpc: '2.0', id: 102, method: 'initialize', params: {} });
    assert.match(init.result.instructions, /Current MCP safe mode: ON/);
    list = await rpc(server.baseUrl, { jsonrpc: '2.0', id: 103, method: 'tools/list' });
    names = list.result.tools.map((tool: { name: string }) => tool.name);
    for (const writeTool of [
      'plugin_demo_write',
      'plugin_install',
      'plugin_uninstall',
      'plugin_config_set',
      'action_create',
      'job_create',
      'npm_create',
      'pbs_s3_create',
      'exec',
      'console_ticket',
    ]) {
      assert.equal(names.includes(writeTool), false, `${writeTool} must be hidden in safe mode`);
    }
    assert.ok(names.includes('plugin_demo_echo'));
    assert.ok(names.includes('plugins_list'));
    assert.ok(names.includes('health'));
    assert.ok(names.includes('audit'));

    // Write tools are rejected as unknown, read tools keep working.
    let rpcResponse = await rpc(server.baseUrl, {
      jsonrpc: '2.0',
      id: 104,
      method: 'tools/call',
      params: { name: 'plugin_demo_write', arguments: { value: 'blocked' } },
    });
    assert.equal(rpcResponse.error.code, -32602);
    assert.match(rpcResponse.error.message, /unknown tool/);
    rpcResponse = await rpc(server.baseUrl, {
      jsonrpc: '2.0',
      id: 105,
      method: 'tools/call',
      params: { name: 'plugin_demo_echo', arguments: { text: 'still-read-only' } },
    });
    const echo = JSON.parse(rpcResponse.result.content[0].text);
    assert.equal(echo.args.text, 'still-read-only');

    response = await api('/api/v1/mcp/safe-mode', {
      method: 'POST',
      body: JSON.stringify({ enabled: 'yes' }),
    });
    assert.equal(response.status, 400);

    // Restart: safe mode is still on and persists.
    await server.close();
    server = await startServer({
      dataDir,
      registryUrl: registry.url,
      mcp: { token: TOKEN, allowWrite: true },
    });
    activeBase = server.baseUrl;
    response = await api('/api/v1/mcp/status');
    assert.equal(response.body.safeMode, true);
    assert.equal(response.body.writeEnabled, false);
    list = await rpc(server.baseUrl, { jsonrpc: '2.0', id: 106, method: 'tools/list' });
    names = list.result.tools.map((tool: { name: string }) => tool.name);
    assert.equal(names.includes('plugin_demo_write'), false);
    assert.equal(names.includes('plugin_demo_echo'), true);

    // Turning safe mode off restores write tools immediately, without restart.
    response = await api('/api/v1/mcp/safe-mode', {
      method: 'POST',
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.safeMode, false);
    assert.equal(response.body.writeEnabled, true);
    list = await rpc(server.baseUrl, { jsonrpc: '2.0', id: 107, method: 'tools/list' });
    names = list.result.tools.map((tool: { name: string }) => tool.name);
    assert.ok(names.includes('plugin_demo_write'));
    assert.ok(names.includes('plugin_install'));

    const audit = await new AuditLog(dataDir).tail(200);
    const toggles = audit.filter((e) => e.action === 'mcp.safe_mode');
    assert.deepEqual(
      toggles.map((e) => [e.actor, e.target, e.result]),
      [
        ['web', 'on', 'ok'],
        ['web', 'off', 'ok'],
      ],
    );
  } finally {
    if (server) await server.close();
    await registry.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
