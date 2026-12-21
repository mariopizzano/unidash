import { mkdtempSync, rmSync } from 'node:fs';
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
import { generateTotpSecret, hashPassword, totpCode } from '../core/auth.js';
import { createLogger } from '../core/logger.js';
import type { Snapshot } from '../core/types.js';
import { createServer } from './server.js';

const TOTP_SECRET = generateTotpSecret();

function testConfig(overrides: Partial<Config> = {}): Config {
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
    overlayFile: './config/overlay.json',
    auth: {
      enabled: true,
      username: 'admin',
      passwordHash: hashPassword('test-password'),
      totpSecret: TOTP_SECRET,
      sessionSecret: 'http-test-session-secret',
      sessionTtlSeconds: 3600,
      cookieSecure: false,
      trustedProxies: ['127.0.0.1'],
      shellAllowCidrs: ['100.64.0.0/10', '192.168.1.0/24'],
    },
    features: { shell: false, hostShell: false, guestAdmin: false, npmWrite: false, pbsAdmin: false },
    ...overrides,
  };
}

function snapshot(): Snapshot {
  return {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    partial: false,
    health: {},
    sources: [],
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

async function start(overrides: Partial<Config> = {}): Promise<{ baseUrl: string; close: () => Promise<void>; dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'unidash-auth-http-'));
  const snap = snapshot();
  const aggregator = {
    get current() {
      return snap;
    },
    refresh: async () => snap,
  } as unknown as Aggregator;
  const server = createServer({
    config: testConfig(overrides),
    log: createLogger('error'),
    aggregator,
    actions: {
      capabilities: async () => [],
      list: () => [],
      get: () => null,
    } as unknown as ActionService,
    jobs: { list: () => [], get: () => null } as unknown as JobService,
    alerts: { status: () => ({ enabled: false, minSeverity: 'high', targets: [] }) } as unknown as AlertService,
    bus: new Bus(),
    audit: new AuditLog(dir),
    startedAt: Date.now(),
    uiDir: join(dir, 'missing-ui'),
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    dir,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

async function login(baseUrl: string): Promise<{ cookie: string; csrf: string }> {
  const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'admin',
      password: 'test-password',
      totp: totpCode(TOTP_SECRET),
    }),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { csrfToken: string };
  const setCookie = res.headers.get('set-cookie');
  assert.ok(setCookie);
  return { cookie: setCookie.split(';')[0]!, csrf: body.csrfToken };
}

test('auth guards API routes while health and auth/me stay public', async () => {
  const server = await start();
  try {
    const health = await fetch(`${server.baseUrl}/health`);
    assert.equal(health.status, 200);

    const meAnon = await fetch(`${server.baseUrl}/api/v1/auth/me`);
    assert.equal(meAnon.status, 200);
    const meBody = (await meAnon.json()) as Record<string, unknown>;
    assert.equal(meBody.enabled, true);
    assert.equal(meBody.authenticated, false);
    assert.equal(meBody.totpRequired, true);

    const snapAnon = await fetch(`${server.baseUrl}/api/v1/snapshot`);
    assert.equal(snapAnon.status, 401);
    const eventsAnon = await fetch(`${server.baseUrl}/api/v1/events`);
    assert.equal(eventsAnon.status, 401);
    const loginAnon = await fetch(`${server.baseUrl}/api/v1/auth/logout`, { method: 'POST' });
    assert.equal(loginAnon.status, 401);
  } finally {
    await server.close();
    rmSync(server.dir, { recursive: true, force: true });
  }
});

test('console ticket endpoint enforces flags, allowlist and TOTP re-authentication', async () => {
  const disabled = await start();
  try {
    const { cookie, csrf } = await login(disabled.baseUrl);
    const res = await fetch(`${disabled.baseUrl}/api/v1/console/ticket`, {
      method: 'POST',
      headers: { cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'ct',
        sourceId: 'pve',
        vmid: 101,
        password: 'test-password',
        totp: totpCode(TOTP_SECRET),
      }),
    });
    assert.equal(res.status, 403);
  } finally {
    await disabled.close();
    rmSync(disabled.dir, { recursive: true, force: true });
  }

  const base = testConfig();
  const enabled = await start({
    auth: { ...base.auth!, shellAllowCidrs: ['127.0.0.1/32'] },
    features: { shell: true, hostShell: true, guestAdmin: false, npmWrite: false, pbsAdmin: false },
    console: {
      host: '127.0.0.1',
      user: 'root',
      port: 22,
      keyFile: '/nonexistent/key',
      hostKeyPolicy: 'accept-new',
    },
  });
  try {
    const { cookie, csrf } = await login(enabled.baseUrl);
    const headers = { cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' };
    const wrong = await fetch(`${enabled.baseUrl}/api/v1/console/ticket`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        kind: 'ct',
        sourceId: 'pve',
        vmid: 101,
        password: 'wrong',
        totp: '000000',
      }),
    });
    assert.equal(wrong.status, 401);

    const missingVmid = await fetch(`${enabled.baseUrl}/api/v1/console/ticket`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ kind: 'ct', sourceId: 'pve', password: 'test-password', totp: totpCode(TOTP_SECRET) }),
    });
    assert.equal(missingVmid.status, 400);

    const ok = await fetch(`${enabled.baseUrl}/api/v1/console/ticket`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        kind: 'ct',
        sourceId: 'pve',
        vmid: 101,
        password: 'test-password',
        totp: totpCode(TOTP_SECRET),
      }),
    });
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as { token: string; wsPath: string };
    assert.match(body.token, /^[A-Za-z0-9_-]{20,}$/);
    assert.equal(body.wsPath, `/ws/console?token=${body.token}`);

    const vm = await fetch(`${enabled.baseUrl}/api/v1/console/ticket`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        kind: 'vm',
        sourceId: 'pve',
        vmid: 115,
        password: 'test-password',
        totp: totpCode(TOTP_SECRET),
      }),
    });
    assert.equal(vm.status, 400);
  } finally {
    await enabled.close();
    rmSync(enabled.dir, { recursive: true, force: true });
  }
});

test('login sets a cookie, me reflects the session, CSRF guards writes and logout clears it', async () => {
  const server = await start();
  try {
    const bad = await fetch(`${server.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'wrong', totp: '000000' }),
    });
    assert.equal(bad.status, 401);

    const missingTotp = await fetch(`${server.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'test-password' }),
    });
    assert.equal(missingTotp.status, 401);

    const { cookie, csrf } = await login(server.baseUrl);
    assert.match(cookie, /^unidash_session=/);

    const me = await fetch(`${server.baseUrl}/api/v1/auth/me`, { headers: { cookie } });
    const meBody = (await me.json()) as Record<string, unknown>;
    assert.equal(meBody.authenticated, true);
    assert.equal(meBody.username, 'admin');
    assert.equal(meBody.csrfToken, csrf);

    const snap = await fetch(`${server.baseUrl}/api/v1/snapshot`, { headers: { cookie } });
    assert.equal(snap.status, 200);

    const logoutNoCsrf = await fetch(`${server.baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { cookie },
    });
    assert.equal(logoutNoCsrf.status, 403);

    const logoutWrongCsrf = await fetch(`${server.baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { cookie, 'X-CSRF-Token': 'wrong' },
    });
    assert.equal(logoutWrongCsrf.status, 403);

    const verifyWrong = await fetch(`${server.baseUrl}/api/v1/auth/verify`, {
      method: 'POST',
      headers: { cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'wrong', totp: totpCode(TOTP_SECRET) }),
    });
    assert.equal(verifyWrong.status, 401);

    const verifyOk = await fetch(`${server.baseUrl}/api/v1/auth/verify`, {
      method: 'POST',
      headers: { cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'test-password', totp: totpCode(TOTP_SECRET) }),
    });
    assert.equal(verifyOk.status, 200);

    const logout = await fetch(`${server.baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { cookie, 'X-CSRF-Token': csrf },
    });
    assert.equal(logout.status, 200);
    assert.match(logout.headers.get('set-cookie') ?? '', /Max-Age=0/);

    const snapshot = await fetch(`${server.baseUrl}/api/v1/snapshot`, {
      headers: { cookie },
    });
    assert.equal(snapshot.status, 401);
  } finally {
    await server.close();
    rmSync(server.dir, { recursive: true, force: true });
  }
});
