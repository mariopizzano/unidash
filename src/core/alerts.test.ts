import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AlertsConfig } from './config.js';
import type { Config } from './config.js';
import type { AlertFetch, AlertHttpInit, AlertHttpResponse } from './alerts.js';
import { AlertService } from './alerts.js';
import { AuditLog } from './audit.js';
import type { Finding } from './types.js';
import { createLogger } from './logger.js';

class FakeFetch {
  calls: { url: string; init: AlertHttpInit }[] = [];
  fail = false;

  fetch: AlertFetch = async (url: string, init: AlertHttpInit): Promise<AlertHttpResponse> => {
    this.calls.push({ url, init });
    if (this.fail) {
      return { ok: false, status: 500, text: async () => 'boom' };
    }
    return { ok: true, status: 200, text: async () => 'ok' };
  };
}

function config(alerts: Partial<AlertsConfig> = {}): Config {
  return {
    server: {
      host: '127.0.0.1',
      port: 8787,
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
    alerts: {
      enabled: true,
      minSeverity: 'high',
      repeatHours: 0,
      retryMinutes: 5,
      timeoutMs: 1_000,
      targets: [],
      ...alerts,
    },
    overlayFile: './config/overlay.json',
  };
}

function finding(
  id: string,
  severity: Finding['severity'],
  title = `finding ${id}`,
): Finding {
  return {
    id,
    code: 'test.finding',
    severity,
    title,
    text: `text for ${id}`,
    params: { id },
    refs: [],
  };
}

function setup(alerts: Partial<AlertsConfig> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'unidash-alerts-'));
  const audit = new AuditLog(dir);
  const fake = new FakeFetch();
  let now = 1_800_000_000_000;
  const cfg = config(alerts);
  cfg.server.dataDir = dir;
  const service = new AlertService(cfg, audit, createLogger('error'), {
    now: () => now,
    fetchImpl: fake.fetch,
  });
  return {
    dir,
    audit,
    fake,
    service,
    cfg,
    tick: (ms: number) => {
      now += ms;
    },
  };
}

test('critical and high findings are sent, medium is filtered', async () => {
  const { service, fake, dir } = setup({
    targets: [{ id: 'ntfy', type: 'ntfy', url: 'https://ntfy.sh/topic' }],
  });
  try {
    const result = await service.evaluateFindings([
      finding('critical', 'critical'),
      finding('high', 'high'),
      finding('medium', 'medium'),
    ]);

    assert.equal(result.evaluated, 2);
    assert.equal(result.sent, 2);
    assert.equal(fake.calls.length, 2);
    assert.equal(fake.calls[0]?.url, 'https://ntfy.sh/topic');
    assert.equal(fake.calls[0]?.init.method, 'POST');
    assert.equal(fake.calls[0]?.init.headers.Priority, 'urgent');
    assert.equal(fake.calls[1]?.init.headers.Priority, 'high');
    assert.match(fake.calls[0]?.init.body ?? '', /text for critical/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the same finding is deduplicated, a change or reappearance sends again', async () => {
  const { service, fake, dir } = setup({
    targets: [{ id: 'ntfy', type: 'ntfy', url: 'https://ntfy.sh/topic' }],
  });
  try {
    const first = finding('backup.missing', 'critical');
    await service.evaluateFindings([first]);
    assert.equal(fake.calls.length, 1);

    const second = await service.evaluateFindings([first]);
    assert.equal(second.sent, 0);
    assert.equal(second.skipped, 1);
    assert.equal(fake.calls.length, 1);

    const changed = { ...first, text: 'different text' };
    const third = await service.evaluateFindings([changed]);
    assert.equal(third.sent, 1);
    assert.equal(fake.calls.length, 2);

    await service.evaluateFindings([]);
    const reappeared = await service.evaluateFindings([changed]);
    assert.equal(reappeared.sent, 1);
    assert.equal(fake.calls.length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('dedup state survives a service restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unidash-alerts-'));
  const fake = new FakeFetch();
  let now = 1_800_000_000_000;
  try {
    const cfg = config({
      targets: [{ id: 'ntfy', type: 'ntfy', url: 'https://ntfy.sh/topic' }],
    });
    cfg.server.dataDir = dir;
    const audit = new AuditLog(dir);
    const first = new AlertService(cfg, audit, createLogger('error'), {
      now: () => now,
      fetchImpl: fake.fetch,
    });
    await first.evaluateFindings([finding('x', 'high')]);
    assert.equal(fake.calls.length, 1);

    const second = new AlertService(cfg, audit, createLogger('error'), {
      now: () => now,
      fetchImpl: fake.fetch,
    });
    const result = await second.evaluateFindings([finding('x', 'high')]);
    assert.equal(result.sent, 0);
    assert.equal(fake.calls.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('volatile params such as stale do not bypass deduplication', async () => {
  const { service, fake, dir } = setup({
    targets: [{ id: 'ntfy', type: 'ntfy', url: 'https://ntfy.sh/topic' }],
  });
  try {
    const first = {
      ...finding('source.down:x', 'high'),
      params: { source: 'x', required: true, stale: false },
    };
    const second = {
      ...first,
      params: { source: 'x', required: true, stale: true },
    };
    await service.evaluateFindings([first]);
    const result = await service.evaluateFindings([second]);
    assert.equal(result.sent, 0);
    assert.equal(fake.calls.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('repeatHours re-sends an unchanged active finding after the window', async () => {
  const { service, fake, tick, dir } = setup({
    repeatHours: 1,
    targets: [{ id: 'ntfy', type: 'ntfy', url: 'https://ntfy.sh/topic' }],
  });
  try {
    const item = finding('x', 'high');
    await service.evaluateFindings([item]);
    assert.equal(fake.calls.length, 1);

    tick(30 * 60_000);
    const skipped = await service.evaluateFindings([item]);
    assert.equal(skipped.sent, 0);

    tick(31 * 60_000);
    const repeated = await service.evaluateFindings([item]);
    assert.equal(repeated.sent, 1);
    assert.equal(fake.calls.length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('telegram and gotify payloads are built correctly', async () => {
  const { service, fake, dir } = setup({
    targets: [
      {
        id: 'tg',
        type: 'telegram',
        botToken: 'BOT',
        chatId: '42',
        apiBase: 'https://api.telegram.org',
      },
      {
        id: 'gotify',
        type: 'gotify',
        url: 'https://gotify.example',
        token: 'GOT',
        priority: 8,
      },
    ],
  });
  try {
    await service.evaluateFindings([finding('x', 'critical')]);

    const tg = fake.calls.find((c) => c.url.includes('/botBOT/sendMessage'));
    assert.ok(tg);
    const tgBody = JSON.parse(tg.init.body) as Record<string, unknown>;
    assert.equal(tgBody.chat_id, '42');
    assert.match(String(tgBody.text), /finding x/);

    const gotify = fake.calls.find((c) => c.url.includes('/message?token=GOT'));
    assert.ok(gotify);
    const gotifyBody = JSON.parse(gotify.init.body) as Record<string, unknown>;
    assert.equal(gotifyBody.priority, 10);
    assert.match(String(gotifyBody.title), /critical/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('failed deliveries are retried after the retry window and audited', async () => {
  const { service, fake, audit, tick, dir } = setup({
    targets: [{ id: 'ntfy', type: 'ntfy', url: 'https://ntfy.sh/topic' }],
  });
  try {
    fake.fail = true;
    const first = await service.evaluateFindings([finding('x', 'high')]);
    assert.equal(first.failed, 1);
    assert.equal(fake.calls.length, 1);

    const tooSoon = await service.evaluateFindings([finding('x', 'high')]);
    assert.equal(tooSoon.skipped, 1);
    assert.equal(fake.calls.length, 1);

    tick(6 * 60_000);
    fake.fail = false;
    const retried = await service.evaluateFindings([finding('x', 'high')]);
    assert.equal(retried.sent, 1);
    assert.equal(fake.calls.length, 2);

    const events = await audit.tail(20);
    assert.ok(events.some((e) => e.action === 'alert.sent' && e.result === 'error'));
    assert.ok(events.some((e) => e.action === 'alert.sent' && e.result === 'ok'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('alerts are a no-op when disabled or without targets', async () => {
  const disabled = setup({ enabled: false });
  try {
    const result = await disabled.service.evaluateFindings([finding('x', 'critical')]);
    assert.equal(result.sent, 0);
    assert.equal(disabled.fake.calls.length, 0);
  } finally {
    rmSync(disabled.dir, { recursive: true, force: true });
  }

  const empty = setup({ targets: [] });
  try {
    const result = await empty.service.evaluateFindings([finding('x', 'critical')]);
    assert.equal(result.sent, 0);
    assert.equal(empty.fake.calls.length, 0);
    assert.equal(empty.service.status().targets.length, 0);
  } finally {
    rmSync(empty.dir, { recursive: true, force: true });
  }
});
