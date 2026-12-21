import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AuditLog } from './audit.js';
import { McpAccessControl } from './mcp-access.js';
import { createLogger } from './logger.js';

test('MCP safe mode defaults off, forces read-only, persists and is audited', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unidash-mcp-access-'));
  try {
    const audit = new AuditLog(dir);
    const access = new McpAccessControl({
      dataDir: dir,
      mcpEnabled: true,
      allowWriteConfigured: true,
      audit,
      log: createLogger('error'),
    });
    assert.deepEqual(access.state(), {
      enabled: true,
      allowWrite: true,
      safeMode: false,
      writeEnabled: true,
    });

    await access.setSafeMode(true, 'admin');
    assert.deepEqual(access.state(), {
      enabled: true,
      allowWrite: true,
      safeMode: true,
      writeEnabled: false,
    });
    const file = join(dir, 'mcp-safe-mode.json');
    assert.equal(JSON.parse((await import('node:fs')).readFileSync(file, 'utf8')).safeMode, true);
    if (process.platform !== 'win32') {
      assert.equal(statSync(file).mode & 0o777, 0o600);
    }

    // A new instance reads the persisted state (restart).
    const restarted = new McpAccessControl({
      dataDir: dir,
      mcpEnabled: true,
      allowWriteConfigured: true,
    });
    assert.equal(restarted.state().safeMode, true);
    assert.equal(restarted.canWrite(), false);

    await access.setSafeMode(false, 'admin');
    assert.equal(access.state().writeEnabled, true);

    const events = await audit.tail(10);
    assert.ok(events.some((e) => e.actor === 'admin' && e.action === 'mcp.safe_mode' && e.target === 'on' && e.result === 'ok'));
    assert.ok(events.some((e) => e.actor === 'admin' && e.action === 'mcp.safe_mode' && e.target === 'off' && e.result === 'ok'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP safe mode cannot enable writes when allowWrite is configured off', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unidash-mcp-access-ro-'));
  try {
    const access = new McpAccessControl({
      dataDir: dir,
      mcpEnabled: true,
      allowWriteConfigured: false,
    });
    assert.equal(access.state().allowWrite, false);
    assert.equal(access.state().writeEnabled, false);
    await access.setSafeMode(true);
    assert.equal(access.state().safeMode, true);
    assert.equal(access.state().writeEnabled, false);
    await access.setSafeMode(false);
    assert.equal(access.state().writeEnabled, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
