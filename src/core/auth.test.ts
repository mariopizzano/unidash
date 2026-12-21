import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AuthService,
  buildOtpauthUri,
  clientIpFromRequest,
  generateTotpSecret,
  hashPassword,
  ipInCidr,
  totpCode,
  verifyPassword,
  verifyTotp,
  type AuthConfig,
} from './auth.js';
import { AuditLog } from './audit.js';
import { createLogger } from './logger.js';

const SECRET = generateTotpSecret();

function config(overrides: Partial<AuthConfig> = {}): AuthConfig {
  return {
    enabled: true,
    username: 'admin',
    passwordHash: hashPassword('correct horse battery staple'),
    totpSecret: SECRET,
    sessionSecret: 'test-session-secret-that-is-long-enough',
    sessionTtlSeconds: 3600,
    cookieSecure: false,
    trustedProxies: ['127.0.0.1'],
    shellAllowCidrs: ['100.64.0.0/10'],
    ...overrides,
  };
}

function nowSec(step: number): number {
  return step * 30 * 1000 + 1_000;
}

test('password hashing verifies the right password and rejects the wrong one', () => {
  const stored = hashPassword('s3cret-pass');
  assert.match(stored, /^scrypt\$/);
  assert.equal(verifyPassword('s3cret-pass', stored), true);
  assert.equal(verifyPassword('s3cret-pasS', stored), false);
  assert.equal(verifyPassword('anything', 'not-a-hash'), false);
});

test('TOTP codes are RFC-compatible, time-windowed and otpauth URI is well formed', () => {
  const step = 59_000_000;
  assert.equal(totpCode(SECRET, step), totpCode(SECRET, step));
  assert.match(totpCode(SECRET, step), /^\d{6}$/);
  const code = totpCode(SECRET, step);
  assert.equal(verifyTotp(SECRET, code, 1, nowSec(step)), true);
  assert.equal(verifyTotp(SECRET, code, 0, nowSec(step + 2)), false);
  assert.equal(verifyTotp(SECRET, '12', 1, nowSec(step)), false);
  const uri = buildOtpauthUri('unidash', 'admin', SECRET);
  assert.match(uri, /^otpauth:\/\/totp\/unidash%3Aadmin\?/);
  assert.match(uri, /secret=/);
});

test('login requires password and TOTP, sets a verifiable session cookie and audits', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unidash-auth-'));
  try {
    const audit = new AuditLog(dir);
    const fixedNow = 1_800_000_000_000;
    const auth = new AuthService(config(), audit, createLogger('error'), () => fixedNow);

    const wrong = await auth.login('admin', 'wrong', '000000', '192.168.1.50');
    assert.equal(wrong.ok, false);
    assert.equal(wrong.status, 401);

    const noTotp = await auth.login('admin', 'correct horse battery staple', undefined, '192.168.1.50');
    assert.equal(noTotp.ok, false);
    assert.match(noTotp.error ?? '', /TOTP/);

    const code = totpCode(SECRET, Math.floor(fixedNow / 1000 / 30));
    const ok = await auth.login('admin', 'correct horse battery staple', code, '192.168.1.50');
    assert.equal(ok.ok, true);
    assert.ok(ok.session);
    assert.ok(ok.cookie);
    assert.match(ok.cookie, /^unidash_session=/);
    assert.match(ok.cookie, /HttpOnly/);
    assert.match(ok.cookie, /SameSite=Strict/);

    const cookiePair = ok.cookie!.split(';')[0]!;
    const session = auth.sessionFromCookie(cookiePair);
    assert.equal(session?.username, 'admin');
    assert.equal(auth.csrfValid(session!, session!.csrfToken), true);
    assert.equal(auth.csrfValid(session!, 'wrong-token'), false);

    const reauthWrong = await auth.reauthenticate(session!, 'nope', code, '192.168.1.50');
    assert.equal(reauthWrong.ok, false);
    const reauthOk = await auth.reauthenticate(
      session!,
      'correct horse battery staple',
      code,
      '192.168.1.50',
    );
    assert.equal(reauthOk.ok, true);

    await auth.logout(cookiePair, '192.168.1.50');
    const events = await audit.tail(20);
    assert.ok(events.some((e) => e.action === 'auth.login' && e.result === 'ok'));
    assert.ok(events.some((e) => e.action === 'auth.login' && e.result === 'error'));
    assert.ok(events.some((e) => e.action === 'auth.reauth' && e.result === 'ok'));
    assert.ok(events.some((e) => e.action === 'auth.logout' && e.result === 'ok'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('repeated failures lock the account for a while', async () => {
  let now = 1_800_000_000_000;
  const auth = new AuthService(config({ totpSecret: undefined }), undefined, undefined, () => now);
  for (let i = 0; i < 5; i += 1) {
    const res = await auth.login('admin', 'wrong', undefined, '10.0.0.5');
    assert.equal(res.status, 401);
  }
  const locked = await auth.login('admin', 'correct horse battery staple', undefined, '10.0.0.5');
  assert.equal(locked.status, 429);
  assert.ok((locked.retryAfterSeconds ?? 0) > 0);

  now += 16 * 60 * 1000;
  const recovered = await auth.login('admin', 'correct horse battery staple', undefined, '10.0.0.5');
  assert.equal(recovered.ok, true);
});

test('disabled auth accepts any login and exposes no TOTP requirement', async () => {
  const auth = new AuthService(undefined);
  assert.equal(auth.enabled, false);
  assert.equal(auth.totpRequired, false);
  const result = await auth.login('', '', undefined, '127.0.0.1');
  assert.equal(result.ok, true);
});

test('CIDR, proxy and shell allowlist helpers behave as expected', () => {
  assert.equal(ipInCidr('100.64.1.20', '100.64.0.0/10'), true);
  assert.equal(ipInCidr('100.128.0.1', '100.64.0.0/10'), false);
  assert.equal(ipInCidr('192.168.1.20', '192.168.1.0/24'), true);
  assert.equal(ipInCidr('::ffff:100.70.2.3', '100.64.0.0/10'), true);
  assert.equal(ipInCidr('10.0.0.1', 'nonsense'), false);

  assert.equal(clientIpFromRequest('127.0.0.1', '100.70.23.10', ['127.0.0.1']), '100.70.23.10');
  assert.equal(clientIpFromRequest('192.168.1.50', '100.70.23.10', ['127.0.0.1']), '192.168.1.50');
  assert.equal(clientIpFromRequest('::ffff:192.168.1.50', undefined, ['127.0.0.1']), '192.168.1.50');

  const auth = new AuthService(config({ shellAllowCidrs: ['100.64.0.0/10', '192.168.1.0/24'] }));
  assert.equal(auth.shellAllowed('100.70.10.5'), true);
  assert.equal(auth.shellAllowed('192.168.1.99'), true);
  assert.equal(auth.shellAllowed('8.8.8.8'), false);
});
