import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConfigError, loadConfig, redactedConfig } from './config.js';

function writeConfig(content: unknown): { dir: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), 'unidash-config-'));
  const path = join(dir, 'unidash.json');
  writeFileSync(path, JSON.stringify(content), 'utf8');
  return { dir, path };
}

test('no config file and no env yields defaults and no providers', () => {
  const cfg = loadConfig({}, { configPath: null });
  assert.deepEqual(cfg.providers, []);
  assert.equal(cfg.server.host, '127.0.0.1');
  assert.equal(cfg.server.port, 8787);
  assert.equal(cfg.server.pollMs, 10_000);
  assert.equal(cfg.coverage.maxAgeDays, 7);
  assert.equal(cfg.coverage.minFailureDomains, 2);
  assert.equal(cfg.rules.storageWarnPct, 85);
  assert.deepEqual(cfg.alerts, {
    enabled: true,
    minSeverity: 'high',
    repeatHours: 0,
    retryMinutes: 5,
    timeoutMs: 5_000,
    targets: [],
  });
});

test('legacy PVE env becomes one instance', () => {
  const cfg = loadConfig(
    {
      PVE_URL: 'https://pve.example:8006/',
      PVE_TOKEN_ID: 'dashboard@pve!ro',
      PVE_SECRET: 'secret',
      PVE_INSECURE_TLS: 'true',
    },
    { configPath: null },
  );

  assert.equal(cfg.providers.length, 1);
  const pve = cfg.providers[0];
  assert.equal(pve?.type, 'pve');
  assert.equal(pve?.id, 'pve');
  assert.equal(pve?.required, true);
  if (pve?.type !== 'pve') throw new Error('expected pve');
  assert.equal(pve.url, 'https://pve.example:8006', 'trailing slash removed');
  assert.equal(pve.insecureTls, true);
});

test('legacy config links PVE and PBS automatically', () => {
  const cfg = loadConfig(
    {
      PVE_URL: 'https://pve.example:8006',
      PVE_TOKEN_ID: 't',
      PVE_SECRET: 's',
      PBS_URL: 'https://pbs.example:8007',
      PBS_TOKEN_ID: 't',
      PBS_SECRET: 's',
      PBS_DATASTORE: 'local',
    },
    { configPath: null },
  );

  assert.equal(cfg.providers.length, 2);
  assert.deepEqual(cfg.coverage.links, [{ pve: 'pve', pbs: 'pbs', datastores: ['local'] }]);
});

test('instance config supports multiple providers and env secrets', () => {
  const { dir, path } = writeConfig({
    server: { host: '0.0.0.0', port: 9000, pollMs: 5000, gzip: true },
    providers: [
      {
        id: 'pve-a',
        type: 'pve',
        url: 'https://pve-a.example:8006',
        token: 'dashboard@pve!ro',
        secretEnv: 'PVE_A_SECRET',
      },
      {
        id: 'pve-b',
        type: 'pve',
        url: 'https://pve-b.example:8006',
        token: 'dashboard@pve!ro',
        secretEnv: 'PVE_B_SECRET',
      },
      {
        id: 'pbs-a',
        type: 'pbs',
        url: 'https://pbs-a.example:8007',
        token: 'dashboard@pbs!ro',
        secretEnv: 'PBS_A_SECRET',
        node: 'localhost',
      },
      {
        id: 'pbs-b',
        type: 'pbs',
        url: 'https://pbs-b.example:8007',
        token: 'dashboard@pbs!ro',
        secretEnv: 'PBS_B_SECRET',
      },
      {
        id: 'host-a',
        type: 'ssh-host',
        host: 'host.example',
        user: 'dash',
        keyFile: '/etc/unidash/id_ed25519',
        required: false,
      },
    ],
    coverage: {
      maxAgeDays: 3,
      minFailureDomains: 2,
      links: [
        { pve: 'pve-a', pbs: 'pbs-a', datastores: ['store-a'] },
        { pve: 'pve-b', pbs: 'pbs-b' },
      ],
      failureDomains: { 'pbs-a/store-a': 'site-a' },
    },
    rules: { storageWarnPct: 80, storageCritPct: 90, taskFailWindowHours: 48 },
  });

  try {
    const cfg = loadConfig(
      {
        PVE_A_SECRET: 'a',
        PVE_B_SECRET: 'b',
        PBS_A_SECRET: 'c',
        PBS_B_SECRET: 'd',
      },
      { configPath: path },
    );

    assert.equal(cfg.providers.length, 5);
    assert.equal(cfg.server.port, 9000);
    assert.equal(cfg.coverage.maxAgeDays, 3);
    assert.equal(cfg.coverage.failureDomains['pbs-a/store-a'], 'site-a');
    assert.equal(cfg.rules.taskFailWindowHours, 48);

    const host = cfg.providers.find((p) => p.id === 'host-a');
    assert.equal(host?.type, 'ssh-host');
    if (host?.type === 'ssh-host') {
      assert.equal(host.command, 'unidash-agent');
      assert.equal(host.hostKeyPolicy, 'strict');
      assert.equal(host.required, false);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('inline secrets are rejected', () => {
  const { dir, path } = writeConfig({
    providers: [
      {
        id: 'pve-a',
        type: 'pve',
        url: 'https://pve.example:8006',
        token: 't',
        secret: 'do-not-put-secrets-here',
      },
    ],
  });

  try {
    assert.throws(
      () => loadConfig({}, { configPath: path }),
      (e: unknown) => e instanceof ConfigError && /secretEnv or secretFile/.test(e.message),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the same PBS cannot be linked to two clusters', () => {
  const { dir, path } = writeConfig({
    providers: [
      { id: 'pve-a', type: 'pve', url: 'https://a:8006', token: 't', secretEnv: 'S' },
      { id: 'pve-b', type: 'pve', url: 'https://b:8006', token: 't', secretEnv: 'S' },
      { id: 'pbs-a', type: 'pbs', url: 'https://c:8007', token: 't', secretEnv: 'S' },
    ],
    coverage: {
      links: [
        { pve: 'pve-a', pbs: 'pbs-a' },
        { pve: 'pve-b', pbs: 'pbs-a' },
      ],
    },
  });

  try {
    assert.throws(
      () => loadConfig({ S: 's' }, { configPath: path }),
      (e: unknown) => e instanceof ConfigError && /linked more than once/.test(e.message),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the optional rw token is resolved separately from the ro token', () => {
  const { dir, path } = writeConfig({
    providers: [
      {
        id: 'pve-a',
        type: 'pve',
        url: 'https://pve.example:8006',
        token: 'ro-id',
        secretEnv: 'RO_SECRET',
        rwToken: 'rw-id',
        rwSecretEnv: 'RW_SECRET',
      },
    ],
  });

  try {
    const cfg = loadConfig({ RO_SECRET: 'ro', RW_SECRET: 'rw' }, { configPath: path });
    const pve = cfg.providers[0];
    if (pve?.type !== 'pve') throw new Error('expected pve');
    assert.equal(pve.tokenId, 'ro-id');
    assert.equal(pve.secret, 'ro');
    assert.equal(pve.rwTokenId, 'rw-id');
    assert.equal(pve.rwSecret, 'rw');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('inline rw secrets are rejected and a partial rw pair is invalid', () => {
  const inline = writeConfig({
    providers: [
      {
        id: 'pve-a',
        type: 'pve',
        url: 'https://pve.example:8006',
        token: 'ro-id',
        secretEnv: 'RO_SECRET',
        rwSecret: 'not-allowed',
      },
    ],
  });
  try {
    assert.throws(
      () => loadConfig({ RO_SECRET: 'ro' }, { configPath: inline.path }),
      (e: unknown) => e instanceof ConfigError && /inline rwSecret/.test(e.message),
    );
  } finally {
    rmSync(inline.dir, { recursive: true, force: true });
  }

  const partial = writeConfig({
    providers: [
      {
        id: 'pve-a',
        type: 'pve',
        url: 'https://pve.example:8006',
        token: 'ro-id',
        secretEnv: 'RO_SECRET',
        rwToken: 'rw-id',
      },
    ],
  });
  try {
    assert.throws(
      () => loadConfig({ RO_SECRET: 'ro' }, { configPath: partial.path }),
      (e: unknown) => e instanceof ConfigError && /must be configured together/.test(e.message),
    );
  } finally {
    rmSync(partial.dir, { recursive: true, force: true });
  }
});

test('legacy env supports an optional rw token', () => {
  const cfg = loadConfig(
    {
      PVE_URL: 'https://pve.example:8006',
      PVE_TOKEN_ID: 'ro-id',
      PVE_SECRET: 'ro',
      PVE_RW_TOKEN_ID: 'rw-id',
      PVE_RW_SECRET: 'rw',
    },
    { configPath: null },
  );
  const pve = cfg.providers[0];
  if (pve?.type !== 'pve') throw new Error('expected pve');
  assert.equal(pve.rwTokenId, 'rw-id');
  assert.equal(pve.rwSecret, 'rw');
});

test('action timeouts have defaults and are validated', () => {
  const defaults = loadConfig({}, { configPath: null });
  assert.deepEqual(defaults.actions, { confirmTtlSeconds: 60, dryRunTtlSeconds: 300 });

  const custom = writeConfig({ actions: { confirmTtlSeconds: 120, dryRunTtlSeconds: 600 } });
  try {
    const cfg = loadConfig({}, { configPath: custom.path });
    assert.deepEqual(cfg.actions, { confirmTtlSeconds: 120, dryRunTtlSeconds: 600 });
  } finally {
    rmSync(custom.dir, { recursive: true, force: true });
  }

  const tooShort = writeConfig({ actions: { confirmTtlSeconds: 1 } });
  try {
    assert.throws(() => loadConfig({}, { configPath: tooShort.path }), ConfigError);
  } finally {
    rmSync(tooShort.dir, { recursive: true, force: true });
  }

  const inverted = writeConfig({ actions: { confirmTtlSeconds: 60, dryRunTtlSeconds: 10 } });
  try {
    assert.throws(() => loadConfig({}, { configPath: inverted.path }), ConfigError);
  } finally {
    rmSync(inverted.dir, { recursive: true, force: true });
  }
});

test('alert targets are parsed and secrets are redacted', () => {
  const { dir, path } = writeConfig({
    alerts: {
      enabled: true,
      minSeverity: 'medium',
      repeatHours: 12,
      retryMinutes: 3,
      timeoutMs: 2_000,
      targets: [
        {
          id: 'ntfy',
          type: 'ntfy',
          url: 'https://ntfy.sh/topic',
          tokenEnv: 'NTFY_TOKEN',
          priority: 'high',
        },
        {
          id: 'tg',
          type: 'telegram',
          botTokenEnv: 'TG_TOKEN',
          chatId: 42,
        },
        {
          id: 'gotify',
          type: 'gotify',
          url: 'https://gotify.example',
          tokenEnv: 'GOTIFY_TOKEN',
          priority: 9,
        },
      ],
    },
  });

  try {
    const cfg = loadConfig(
      { NTFY_TOKEN: 'n', TG_TOKEN: 't', GOTIFY_TOKEN: 'g' },
      { configPath: path },
    );
    const alerts = cfg.alerts;
    assert.ok(alerts);
    assert.equal(alerts.minSeverity, 'medium');
    assert.equal(alerts.repeatHours, 12);
    assert.equal(alerts.targets.length, 3);

    const ntfy = alerts.targets[0];
    assert.equal(ntfy?.type, 'ntfy');
    if (ntfy?.type === 'ntfy') assert.equal(ntfy.token, 'n');

    const telegram = alerts.targets[1];
    assert.equal(telegram?.type, 'telegram');
    if (telegram?.type === 'telegram') {
      assert.equal(telegram.chatId, '42');
      assert.equal(telegram.apiBase, 'https://api.telegram.org');
    }

    const gotify = alerts.targets[2];
    assert.equal(gotify?.type, 'gotify');
    if (gotify?.type === 'gotify') assert.equal(gotify.token, 'g');

    const redacted = redactedConfig(cfg) as {
      alerts: { targets: { token?: string; botToken?: string }[] };
    };
    assert.equal(redacted.alerts.targets[0]?.token, '***');
    assert.equal(redacted.alerts.targets[1]?.botToken, '***');
    assert.equal(redacted.alerts.targets[2]?.token, '***');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('inline alert secrets and invalid targets are rejected', () => {
  const inline = writeConfig({
    alerts: {
      targets: [{ id: 'ntfy', type: 'ntfy', url: 'https://ntfy.sh/topic', token: 'x' }],
    },
  });
  try {
    assert.throws(
      () => loadConfig({}, { configPath: inline.path }),
      (e: unknown) => e instanceof ConfigError && /inline token/.test(e.message),
    );
  } finally {
    rmSync(inline.dir, { recursive: true, force: true });
  }

  const invalid = writeConfig({
    alerts: { minSeverity: 'severe' },
  });
  try {
    assert.throws(() => loadConfig({}, { configPath: invalid.path }), ConfigError);
  } finally {
    rmSync(invalid.dir, { recursive: true, force: true });
  }
});

test('an explicit missing config file is an error', () => {
  assert.throws(
    () => loadConfig({}, { configPath: join(tmpdir(), 'unidash-does-not-exist.json') }),
    (e: unknown) => e instanceof ConfigError && /config file not found/.test(e.message),
  );
});

test('pollMs below the minimum is rejected', () => {
  const { dir, path } = writeConfig({ server: { pollMs: 10 } });
  try {
    assert.throws(() => loadConfig({}, { configPath: path }), ConfigError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a UTF-8 BOM is accepted', () => {
  const dir = mkdtempSync(join(tmpdir(), 'unidash-bom-'));
  const path = join(dir, 'unidash.json');
  writeFileSync(
    path,
    `\uFEFF${JSON.stringify({
      providers: [{ id: 'pve-a', type: 'pve', url: 'https://a:8006', token: 't', secretEnv: 'S' }],
    })}`,
    'utf8',
  );
  try {
    const cfg = loadConfig({ S: 's' }, { configPath: path });
    assert.equal(cfg.providers.length, 1);
    assert.equal(cfg.providers[0]?.id, 'pve-a');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('mcp config is parsed from env, requires a token for allowWrite and never prints the token', () => {
  const off = loadConfig({}, { configPath: null });
  assert.equal(off.mcp, undefined);
  assert.throws(
    () => loadConfig({ UNIDASH_MCP_ALLOW_WRITE: 'true' }, { configPath: null }),
    /requires UNIDASH_MCP_TOKEN/,
  );
  assert.throws(
    () => loadConfig({ UNIDASH_MCP_TOKEN: 'short' }, { configPath: null }),
    /at least 16 characters/,
  );
  const on = loadConfig(
    { UNIDASH_MCP_TOKEN: '0123456789abcdef', UNIDASH_MCP_ALLOW_WRITE: 'true' },
    { configPath: null },
  );
  assert.equal(on.mcp?.allowWrite, true);
  const redacted = JSON.stringify(redactedConfig(on));
  assert.doesNotMatch(redacted, /0123456789abcdef/);
  assert.match(redacted, /"allowWrite":true/);
});

test('pbsAdmin feature flag defaults off, requires auth and can be set via env', () => {
  const fallback = loadConfig({}, { configPath: null });
  assert.equal(fallback.features?.pbsAdmin, false);
  assert.throws(
    () => loadConfig({ UNIDASH_ENABLE_PBS_ADMIN: 'true' }, { configPath: null }),
    /require authentication/,
  );
  const enabled = loadConfig(
    {
      UNIDASH_ENABLE_PBS_ADMIN: 'true',
      UNIDASH_AUTH_PASSWORD_HASH: 'scrypt$test$hash',
    },
    { configPath: null },
  );
  assert.equal(enabled.features?.pbsAdmin, true);
});
