import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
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
import { shQuote } from '../core/console.js';
import type { Snapshot } from '../core/types.js';
import { createServer } from '../http/server.js';

const TOKEN = 'test-mcp-token-0123456789abcdef';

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
    resources: [
      {
        uid: 'pve:pve-a/ct/101',
        source: 'pve-a',
        sourceType: 'pve',
        kind: 'ct',
        name: 'ct101',
        status: 'running',
        vmid: 101,
        tags: [],
        backup: { state: 'missing', domains: [], sources: [], newestAt: null },
      },
    ],
    tasks: [],
    findings: [],
    orphans: [],
    stats: {
      guests: 1,
      ct: 1,
      vm: 0,
      running: 1,
      stopped: 0,
      coverage: { redundant: 0, single: 0, stale: 0, missing: 1 },
      tasksFailed24h: 0,
      backupUsage: [],
    },
  };
}

interface StubHooks {
  create?: (input: unknown) => Promise<unknown>;
  createJob?: (input: unknown) => Promise<unknown>;
}

function baseConfig(mcp?: Config['mcp'], features?: Config['features'], consoleCfg?: Config['console']): Config {
  return {
    server: {
      host: '127.0.0.1',
      port: 0,
      pollMs: 10_000,
      dataDir: './data',
      logLevel: 'error',
      gzip: true,
    },
    providers: [],
    coverage: { maxAgeDays: 7, minFailureDomains: 2, links: [], failureDomains: {} },
    rules: {
      storageWarnPct: 85,
      storageCritPct: 95,
      taskFailWindowHours: 24,
      requireOverlay: false,
    },
    actions: { confirmTtlSeconds: 60, dryRunTtlSeconds: 300 },
    auth: {
      enabled: false,
      username: 'admin',
      sessionTtlSeconds: 28_800,
      cookieSecure: false,
      trustedProxies: ['127.0.0.1', '::1'],
      shellAllowCidrs: ['127.0.0.1/32', '100.64.0.0/10'],
    },
    ...(mcp ? { mcp } : {}),
    ...(features ? { features } : {}),
    ...(consoleCfg ? { console: consoleCfg } : {}),
    overlayFile: './config/overlay.json',
  };
}

async function start(
  cfg: Config,
  hooks: StubHooks = {},
): Promise<{
  baseUrl: string;
  auditDir: string;
  calls: { create: unknown[]; createJob: unknown[] };
  close: () => Promise<void>;
  cleanup: () => void;
}> {
  const auditDir = mkdtempSync(join(tmpdir(), 'unidash-mcp-'));
  const snap = snapshot();
  const aggregator = {
    get current() {
      return snap;
    },
    refresh: async () => snap,
  } as unknown as Aggregator;
  const calls: { create: unknown[]; createJob: unknown[] } = { create: [], createJob: [] };
  const actions = {
    capabilities: async () => [],
    create: async (input: unknown) => {
      calls.create.push(input);
      if (hooks.create) return await hooks.create(input);
      return { action: { id: 'act-1', state: 'pending' }, confirmToken: 'tok-0123456789abcdef', confirmExpiresAt: 'soon' };
    },
    confirm: async () => {
      throw new Error('not used');
    },
    get: (id: string) => (id === 'act-1' ? { id, state: 'pending' } : null),
    list: () => [],
    taskLog: async () => ['line 1'],
    listTemplates: async () => ['local:vztmpl/debian.tar.zst'],
    listGuestSnapshots: async () => [],
    stopTask: async () => undefined,
    pbsOverview: async () => ({ generatedAt: new Date().toISOString(), sources: [] }),
    listPbsS3: async () => [],
    listPbsBuckets: async () => ['bucket'],
    createPbsS3: async () => {
      throw new Error('not used');
    },
    updatePbsS3: async () => {
      throw new Error('not used');
    },
    deletePbsS3: async () => undefined,
  } as unknown as ActionService;
  const jobs = {
    create: async (input: unknown) => {
      calls.createJob.push(input);
      if (hooks.createJob) return await hooks.createJob(input);
      return { job: { id: 'job-1', state: 'pending' }, confirmToken: 'tok-0123456789abcdef', confirmExpiresAt: 'soon' };
    },
    confirm: async () => {
      throw new Error('not used');
    },
    get: () => null,
    list: () => [],
  } as unknown as JobService;
  const alerts = {
    status: () => ({ enabled: false, minSeverity: 'high', repeatHours: 0, retryMinutes: 5, targets: [] }),
  } as unknown as AlertService;

  const server = createServer({
    config: cfg,
    log: createLogger('error'),
    aggregator,
    actions,
    jobs,
    alerts,
    bus: new Bus(),
    audit: new AuditLog(auditDir),
    startedAt: Date.now(),
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    auditDir,
    calls,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
    cleanup: () => rmSync(auditDir, { recursive: true, force: true }),
  };
}

function rpc(
  baseUrl: string,
  body: unknown,
  token: string | null = TOKEN,
): Promise<Response> {
  return fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

function callTool(baseUrl: string, name: string, args: Record<string, unknown> = {}): Promise<Response> {
  return rpc(baseUrl, {
    jsonrpc: '2.0',
    id: 7,
    method: 'tools/call',
    params: { name, arguments: args },
  });
}

test('MCP endpoint is disabled without a token and requires the bearer token when enabled', async () => {
  const disabled = await start(baseConfig());
  try {
    const res = await fetch(`${disabled.baseUrl}/mcp`, { method: 'POST' });
    assert.equal(res.status, 404);
  } finally {
    await disabled.close();
    disabled.cleanup();
  }

  const enabled = await start(baseConfig({ token: TOKEN, allowWrite: false }));
  try {
    const missing = await rpc(
      enabled.baseUrl,
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      null,
    );
    assert.equal(missing.status, 401);
    assert.match(missing.headers.get('www-authenticate') ?? '', /Bearer/);
    const wrong = await rpc(enabled.baseUrl, { jsonrpc: '2.0', id: 1, method: 'ping' }, 'wrong-token-0123456789');
    assert.equal(wrong.status, 401);
    const get = await fetch(`${enabled.baseUrl}/mcp`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    assert.equal(get.status, 405);
    assert.equal(get.headers.get('allow'), 'POST, DELETE');
    const del = await fetch(`${enabled.baseUrl}/mcp`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(del.status, 200);
  } finally {
    await enabled.close();
    enabled.cleanup();
  }
});

test('MCP initialize, notification, ping and batch', async () => {
  const srv = await start(baseConfig({ token: TOKEN, allowWrite: false }));
  try {
    const init = await rpc(srv.baseUrl, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    });
    assert.equal(init.status, 200);
    const initBody = (await init.json()) as {
      result: { protocolVersion: string; capabilities: { tools: unknown }; serverInfo: { name: string } };
    };
    assert.equal(initBody.result.protocolVersion, '2025-06-18');
    assert.equal(initBody.result.serverInfo.name, 'unidash');
    assert.ok(initBody.result.capabilities.tools);

    const note = await rpc(srv.baseUrl, { jsonrpc: '2.0', method: 'notifications/initialized' });
    assert.equal(note.status, 202);
    assert.equal(await note.text(), '');

    const ping = await rpc(srv.baseUrl, { jsonrpc: '2.0', id: 'p', method: 'ping' });
    assert.deepEqual(await ping.json(), { jsonrpc: '2.0', id: 'p', result: {} });

    const batch = await rpc(srv.baseUrl, [
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'ping' },
    ]);
    const batchBody = (await batch.json()) as Array<{ id: number }>;
    assert.equal(batchBody.length, 2);
    assert.deepEqual(batchBody.map((r) => r.id), [1, 2]);

    const bad = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
      body: '{not json',
    });
    assert.equal(bad.status, 400);
    const badBody = (await bad.json()) as { error: { code: number } };
    assert.equal(badBody.error.code, -32700);

    const unknown = await rpc(srv.baseUrl, { jsonrpc: '2.0', id: 3, method: 'nope' });
    const unknownBody = (await unknown.json()) as { error: { code: number } };
    assert.equal(unknownBody.error.code, -32601);
  } finally {
    await srv.close();
    srv.cleanup();
  }
});

test('MCP tools/list hides write tools without allowWrite and tools/call serves read tools', async () => {
  const readOnly = await start(baseConfig({ token: TOKEN, allowWrite: false }));
  try {
    const list = await rpc(readOnly.baseUrl, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const names = ((await list.json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map(
      (t) => t.name,
    );
    assert.ok(names.includes('health'));
    assert.ok(names.includes('snapshot'));
    assert.ok(names.includes('pbs_overview'));
    assert.ok(names.includes('npm_list'));
    assert.ok(names.includes('exec') === false);
    assert.ok(names.includes('action_create') === false);

    const health = await callTool(readOnly.baseUrl, 'health');
    assert.equal(health.status, 200);
    const body = (await health.json()) as {
      result: { isError?: boolean; content: Array<{ type: string; text: string }> };
    };
    assert.equal(body.result.isError, undefined);
    const parsed = JSON.parse(body.result.content[0]?.text ?? '{}') as { status: string };
    assert.equal(parsed.status, 'ok');

    const write = await callTool(readOnly.baseUrl, 'action_create', {
      type: 'start',
      uid: 'pve:pve-a/ct/101',
    });
    const writeBody = (await write.json()) as { error: { code: number; message: string } };
    assert.equal(writeBody.error.code, -32602);
    assert.match(writeBody.error.message, /unknown tool/);

    const missing = await callTool(readOnly.baseUrl, 'does_not_exist');
    const missingBody = (await missing.json()) as { error: { code: number } };
    assert.equal(missingBody.error.code, -32602);

    const snap = await callTool(readOnly.baseUrl, 'inventory', { kind: 'ct' });
    const snapBody = (await snap.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const inventory = JSON.parse(snapBody.result.content[0]?.text ?? '{}') as { resources: Array<{ uid: string }> };
    assert.equal(inventory.resources.length, 1);
    assert.equal(inventory.resources[0]?.uid, 'pve:pve-a/ct/101');
  } finally {
    await readOnly.close();
    readOnly.cleanup();
  }
});

test('MCP write tools validate input, audit with actor mcp and return tool errors', async () => {
  const srv = await start(baseConfig({ token: TOKEN, allowWrite: true }));
  try {
    const list = await rpc(srv.baseUrl, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const names = ((await list.json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map(
      (t) => t.name,
    );
    for (const expected of [
      'action_create',
      'action_confirm',
      'job_create',
      'job_confirm',
      'task_stop',
      'npm_create',
      'npm_update',
      'npm_delete',
      'npm_renew_certificate',
      'pbs_s3_create',
      'pbs_s3_update',
      'pbs_s3_delete',
      'console_ticket',
      'exec',
    ]) {
      assert.ok(names.includes(expected), `missing write tool ${expected}`);
    }

    const created = await callTool(srv.baseUrl, 'action_create', {
      type: 'vzdump',
      uid: 'pve:pve-a/ct/101',
      params: { storage: 'hdd2' },
    });
    const createdBody = (await created.json()) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    assert.equal(createdBody.result.isError, undefined);
    const parsed = JSON.parse(createdBody.result.content[0]?.text ?? '{}') as {
      confirmToken: string;
    };
    assert.equal(parsed.confirmToken, 'tok-0123456789abcdef');
    assert.equal(srv.calls.create.length, 1);

    const audit = readFileSync(join(srv.auditDir, 'audit.jsonl'), 'utf8');
    assert.match(audit, /"actor":"mcp"/);
    assert.match(audit, /"action":"mcp\.action_create"/);

    const invalid = await callTool(srv.baseUrl, 'action_create', { type: 'start' });
    const invalidBody = (await invalid.json()) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    assert.equal(invalidBody.result.isError, true);
    assert.match(invalidBody.result.content[0]?.text ?? '', /uid is required/);

    const job = await callTool(srv.baseUrl, 'job_create', {
      type: 'backup-missing',
      pve: 'pve-a',
      pbs: 'pbs-a',
      storage: 'hdd2',
    });
    const jobBody = (await job.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    assert.equal(jobBody.result.isError, undefined);
    assert.equal(srv.calls.createJob.length, 1);

    const objs = await callTool(srv.baseUrl, 'action_get', { id: 'missing' });
    const objsBody = (await objs.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    assert.equal(objsBody.result.isError, true);
    assert.match(objsBody.result.content[0]?.text ?? '', /action not found/);
  } finally {
    await srv.close();
    srv.cleanup();
  }
});

test('MCP exec and console_ticket honour shell feature flags and validation', async () => {
  const consoleCfg: NonNullable<Config['console']> = {
    host: '192.0.2.1',
    user: 'root',
    port: 22,
    keyFile: '/nonexistent/key',
    hostKeyPolicy: 'accept-new',
  };
  const srv = await start(
    baseConfig(
      { token: TOKEN, allowWrite: true },
      { shell: true, hostShell: false, guestAdmin: true, npmWrite: true, pbsAdmin: true },
      consoleCfg,
    ),
  );
  try {
    const nodeExec = await callTool(srv.baseUrl, 'exec', { kind: 'node', command: 'hostname' });
    const nodeBody = (await nodeExec.json()) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    assert.equal(nodeBody.result.isError, true);
    assert.match(nodeBody.result.content[0]?.text ?? '', /node shell is disabled/);

    const ctNoVmid = await callTool(srv.baseUrl, 'exec', { kind: 'ct', command: 'hostname' });
    const ctBody = (await ctNoVmid.json()) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    assert.equal(ctBody.result.isError, true);
    assert.match(ctBody.result.content[0]?.text ?? '', /vmid is required/);

    const ticketVm = await callTool(srv.baseUrl, 'console_ticket', {
      kind: 'vm',
      sourceId: 'pve-a',
      vmid: 115,
    });
    const ticketBody = (await ticketVm.json()) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    assert.equal(ticketBody.result.isError, true);
    assert.match(ticketBody.result.content[0]?.text ?? '', /node are required/);
  } finally {
    await srv.close();
    srv.cleanup();
  }
});

test('shQuote escapes single quotes for remote shells', () => {
  assert.equal(shQuote("echo 'hi'"), "'echo '\\''hi'\\'''");
  assert.equal(shQuote('hostname'), "'hostname'");
});
