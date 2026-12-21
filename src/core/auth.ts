import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { AuditLog } from './audit.js';
import type { Logger } from './logger.js';

export interface AuthConfig {
  enabled: boolean;
  username: string;
  passwordHash?: string;
  totpSecret?: string;
  sessionSecret?: string;
  sessionTtlSeconds: number;
  cookieSecure: boolean;
  /** proxies whose X-Forwarded-For header is trusted for client IP extraction */
  trustedProxies: string[];
  /** CIDRs allowed to open a shell once shell support is enabled */
  shellAllowCidrs: string[];
}

export function defaultAuthConfig(): AuthConfig {
  return {
    enabled: false,
    username: 'admin',
    sessionTtlSeconds: 8 * 60 * 60,
    cookieSecure: false,
    trustedProxies: ['127.0.0.1', '::1'],
    shellAllowCidrs: ['100.64.0.0/10'],
  };
}

export interface SessionInfo {
  username: string;
  csrfToken: string;
  issuedAt: number;
  expiresAt: number;
}

export interface LoginResult {
  ok: boolean;
  status: number;
  error?: string;
  retryAfterSeconds?: number;
  session?: SessionInfo;
  cookie?: string;
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 32;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const COOKIE_NAME = 'unidash_session';
const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60 * 1000;
const WINDOW_MS = 15 * 60 * 1000;

export function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(bytes = 20): string {
  return base32Encode(randomBytes(bytes));
}

export function totpCode(secret: string, step = Math.floor(Date.now() / 1000 / 30)): string {
  const key = base32Decode(secret);
  const counter = Buffer.alloc(8);
  const high = Math.floor(step / 0x100000000);
  counter.writeUInt32BE(high >>> 0, 0);
  counter.writeUInt32BE(step >>> 0, 4);
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const value =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff);
  return String(value % 1_000_000).padStart(6, '0');
}

export function verifyTotp(secret: string, code: string, window = 1, nowMs = Date.now()): boolean {
  const clean = code.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) return false;
  const step = Math.floor(nowMs / 1000 / 30);
  for (let delta = -window; delta <= window; delta += 1) {
    const expected = totpCode(secret, step + delta);
    if (safeEqual(expected, clean)) return true;
  }
  return false;
}

export function buildOtpauthUri(issuer: string, account: string, secret: string): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: '6',
    period: '30',
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return `scrypt$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  let salt: Buffer;
  let expected: Buffer;
  try {
    salt = Buffer.from(parts[1] ?? '', 'base64url');
    expected = Buffer.from(parts[2] ?? '', 'base64url');
  } catch {
    return false;
  }
  if (salt.length === 0 || expected.length === 0) return false;
  let actual: Buffer;
  try {
    actual = scryptSync(password, salt, expected.length, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
      maxmem: SCRYPT_MAXMEM,
    });
  } catch {
    return false;
  }
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

export function normalizeIp(ip: string | undefined): string {
  if (!ip) return '';
  let out = ip.trim();
  if (out.startsWith('[') && out.includes(']')) out = out.slice(1, out.indexOf(']'));
  if (out.startsWith('::ffff:')) out = out.slice('::ffff:'.length);
  return out;
}

export function isLoopbackAddress(ip: string | undefined): boolean {
  if (!ip) return false;
  const normalized = normalizeIp(ip);
  return normalized === '127.0.0.1' || normalized === '::1';
}

/** True when ip is part of an IPv4 CIDR like 100.64.0.0/10. */
export function ipInCidr(ip: string, cidr: string): boolean {
  const normalized = normalizeIp(ip);
  const [base, prefixRaw] = cidr.trim().split('/');
  if (!base || !/^\d+$/.test(prefixRaw ?? '')) return false;
  if (base.includes(':')) return normalized === base;
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(normalized)) return false;
  const prefix = Number(prefixRaw);
  if (prefix < 0 || prefix > 32) return false;
  const toInt = (v: string): number | null => {
    const parts = v.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    return (((parts[0] ?? 0) << 24) | ((parts[1] ?? 0) << 16) | ((parts[2] ?? 0) << 8) | (parts[3] ?? 0)) >>> 0;
  };
  const ipInt = toInt(normalized);
  const baseInt = toInt(base);
  if (ipInt === null || baseInt === null) return false;
  if (prefix === 0) return true;
  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

export function clientIpFromRequest(
  remoteAddress: string | undefined,
  forwardedFor: string | string[] | undefined,
  trustedProxies: string[],
): string {
  const remote = normalizeIp(remoteAddress);
  const trusted =
    trustedProxies.includes(remote) ||
    trustedProxies.some((entry) => {
      if (entry.includes('/')) return ipInCidr(remote, entry);
      return normalizeIp(entry) === remote;
    });
  if (trusted && forwardedFor) {
    const raw = Array.isArray(forwardedFor) ? forwardedFor.join(',') : forwardedFor;
    const first = raw.split(',')[0]?.trim();
    if (first) return normalizeIp(first);
  }
  return remote;
}

export class AuthService {
  readonly enabled: boolean;
  readonly totpRequired: boolean;
  private readonly username: string;
  private readonly passwordHash?: string;
  private readonly totpSecret?: string;
  private readonly sessionSecret: Buffer;
  private readonly ttlSeconds: number;
  private readonly cookieSecure: boolean;
  private readonly trustedProxies: string[];
  private readonly shellAllowCidrs: string[];
  private readonly failures = new Map<string, { count: number; windowStart: number; lockedUntil: number }>();
  private readonly revoked = new Map<string, number>();

  constructor(
    config: AuthConfig | undefined,
    private readonly audit?: AuditLog,
    private readonly log?: Logger,
    private readonly now: () => number = Date.now,
  ) {
    const cfg = config ?? defaultAuthConfig();
    this.username = cfg.username || 'admin';
    this.passwordHash = cfg.passwordHash;
    this.totpSecret = cfg.totpSecret;
    this.enabled = Boolean(cfg.enabled && cfg.passwordHash);
    this.totpRequired = Boolean(this.totpSecret);
    this.sessionSecret = cfg.sessionSecret ? Buffer.from(cfg.sessionSecret, 'utf8') : randomBytes(32);
    if (this.enabled && !cfg.sessionSecret) {
      this.log?.warn('auth: sessionSecret not set; sessions will not survive a restart');
    }
    this.ttlSeconds = Math.max(60, cfg.sessionTtlSeconds);
    this.cookieSecure = cfg.cookieSecure;
    this.trustedProxies = cfg.trustedProxies;
    this.shellAllowCidrs = cfg.shellAllowCidrs;
  }

  cookieName(): string {
    return COOKIE_NAME;
  }

  parseCookies(header: string | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    if (!header) return out;
    for (const part of header.split(';')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const key = part.slice(0, idx).trim();
      const value = part.slice(idx + 1).trim();
      try {
        out[key] = decodeURIComponent(value);
      } catch {
        out[key] = value;
      }
    }
    return out;
  }

  sessionFromCookie(header: string | undefined): SessionInfo | null {
    const token = this.parseCookies(header)[COOKIE_NAME];
    if (!token) return null;
    return this.verifyToken(token);
  }

  private sign(payload: string): string {
    return createHmac('sha256', this.sessionSecret).update(payload).digest('base64url');
  }

  private issueToken(session: SessionInfo): string {
    const payload = Buffer.from(JSON.stringify(session), 'utf8').toString('base64url');
    return `${payload}.${this.sign(payload)}`;
  }

  private verifyToken(token: string): SessionInfo | null {
    const idx = token.lastIndexOf('.');
    if (idx <= 0) return null;
    const payload = token.slice(0, idx);
    const sig = token.slice(idx + 1);
    if (!safeEqual(sig, this.sign(payload))) return null;
    const revokedUntil = this.revoked.get(sig);
    if (revokedUntil !== undefined) {
      if (revokedUntil > this.now()) return null;
      this.revoked.delete(sig);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    if (typeof parsed !== 'object' || parsed === null) return null;
    const s = parsed as Record<string, unknown>;
    if (
      typeof s.username !== 'string' ||
      typeof s.csrfToken !== 'string' ||
      typeof s.issuedAt !== 'number' ||
      typeof s.expiresAt !== 'number'
    ) {
      return null;
    }
    if (s.username !== this.username || s.expiresAt <= this.now()) return null;
    return {
      username: s.username,
      csrfToken: s.csrfToken,
      issuedAt: s.issuedAt,
      expiresAt: s.expiresAt,
    };
  }

  cookieHeader(token: string): string {
    const attrs = [
      `${COOKIE_NAME}=${encodeURIComponent(token)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Strict',
      `Max-Age=${this.ttlSeconds}`,
      ...(this.cookieSecure ? ['Secure'] : []),
    ];
    return attrs.join('; ');
  }

  clearCookieHeader(): string {
    return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${this.cookieSecure ? '; Secure' : ''}`;
  }

  private rateKey(ip: string, username: string): string {
    return `${ip}|${username.toLowerCase()}`;
  }

  private checkRate(ip: string, username: string): { locked: boolean; retryAfterSeconds?: number } {
    const now = this.now();
    const key = this.rateKey(ip, username);
    const entry = this.failures.get(key);
    if (!entry) return { locked: false };
    if (entry.lockedUntil > now) {
      return { locked: true, retryAfterSeconds: Math.ceil((entry.lockedUntil - now) / 1000) };
    }
    if (now - entry.windowStart > WINDOW_MS && entry.lockedUntil <= now) {
      this.failures.delete(key);
    }
    return { locked: false };
  }

  private recordFailure(ip: string, username: string): void {
    const now = this.now();
    const key = this.rateKey(ip, username);
    const entry = this.failures.get(key);
    if (!entry || now - entry.windowStart > WINDOW_MS) {
      this.failures.set(key, { count: 1, windowStart: now, lockedUntil: 0 });
    } else {
      entry.count += 1;
      if (entry.count >= MAX_FAILURES) entry.lockedUntil = now + LOCK_MS;
    }
    if (this.failures.size > 2000) {
      for (const [k, v] of this.failures) {
        if (v.lockedUntil <= now && now - v.windowStart > WINDOW_MS) this.failures.delete(k);
      }
    }
  }

  private clearFailures(ip: string, username: string): void {
    this.failures.delete(this.rateKey(ip, username));
  }

  private checkCredentials(
    username: string,
    password: string,
    totp: string | undefined,
  ): { ok: boolean; reason?: string } {
    if (!this.enabled) return { ok: true };
    if (username !== this.username) return { ok: false, reason: 'invalid credentials' };
    if (!this.passwordHash || !verifyPassword(password, this.passwordHash)) {
      return { ok: false, reason: 'invalid credentials' };
    }
    if (this.totpSecret && !verifyTotp(this.totpSecret, totp ?? '', 1, this.now())) {
      return { ok: false, reason: 'invalid or missing TOTP code' };
    }
    return { ok: true };
  }

  async login(
    usernameRaw: string,
    password: string,
    totp: string | undefined,
    ip: string,
  ): Promise<LoginResult> {
    const username = usernameRaw.trim();
    if (!this.enabled) {
      const session = this.createSession();
      return { ok: true, status: 200, session, cookie: this.cookieHeader(this.issueToken(session)) };
    }
    if (!username || !password) {
      return { ok: false, status: 400, error: 'username and password are required' };
    }
    const rate = this.checkRate(ip, username);
    if (rate.locked) {
      await this.audit?.write({
        actor: username,
        action: 'auth.login',
        result: 'error',
        detail: `${ip} rate limited`,
      });
      return {
        ok: false,
        status: 429,
        error: `too many attempts; retry after ${rate.retryAfterSeconds ?? 60}s`,
        retryAfterSeconds: rate.retryAfterSeconds,
      };
    }
    const check = this.checkCredentials(username, password, totp);
    if (!check.ok) {
      this.recordFailure(ip, username);
      await this.audit?.write({
        actor: username,
        action: 'auth.login',
        result: 'error',
        detail: `${ip} ${check.reason ?? 'failed'}`,
      });
      return { ok: false, status: 401, error: check.reason ?? 'invalid credentials' };
    }
    this.clearFailures(ip, username);
    const session = this.createSession();
    await this.audit?.write({
      actor: username,
      action: 'auth.login',
      result: 'ok',
      detail: `${ip} mfa=${this.totpSecret ? 'totp' : 'none'}`,
    });
    return {
      ok: true,
      status: 200,
      session,
      cookie: this.cookieHeader(this.issueToken(session)),
    };
  }

  private createSession(): SessionInfo {
    const now = this.now();
    return {
      username: this.username,
      csrfToken: randomBytes(24).toString('base64url'),
      issuedAt: now,
      expiresAt: now + this.ttlSeconds * 1000,
    };
  }

  csrfValid(session: SessionInfo, header: string | string[] | undefined): boolean {
    if (!this.enabled) return true;
    const token = Array.isArray(header) ? header[0] : header;
    if (!token) return false;
    return safeEqual(session.csrfToken, token);
  }

  async reauthenticate(
    session: SessionInfo,
    password: string,
    totp: string | undefined,
    ip: string,
  ): Promise<{ ok: boolean; status: number; error?: string; retryAfterSeconds?: number }> {
    if (!this.enabled) return { ok: true, status: 200 };
    const rate = this.checkRate(ip, session.username);
    if (rate.locked) {
      return {
        ok: false,
        status: 429,
        error: `too many attempts; retry after ${rate.retryAfterSeconds ?? 60}s`,
        retryAfterSeconds: rate.retryAfterSeconds,
      };
    }
    const check = this.checkCredentials(session.username, password, totp);
    if (!check.ok) {
      this.recordFailure(ip, session.username);
      await this.audit?.write({
        actor: session.username,
        action: 'auth.reauth',
        result: 'error',
        detail: `${ip} ${check.reason ?? 'failed'}`,
      });
      return { ok: false, status: 401, error: check.reason ?? 'invalid credentials' };
    }
    this.clearFailures(ip, session.username);
    await this.audit?.write({
      actor: session.username,
      action: 'auth.reauth',
      result: 'ok',
      detail: `${ip} mfa=${this.totpSecret ? 'totp' : 'none'}`,
    });
    return { ok: true, status: 200 };
  }

  async logout(cookieHeader: string | undefined, ip: string): Promise<void> {
    const session = this.sessionFromCookie(cookieHeader);
    if (session) {
      const token = this.parseCookies(cookieHeader)[COOKIE_NAME];
      if (token) {
        const idx = token.lastIndexOf('.');
        if (idx > 0) this.revoked.set(token.slice(idx + 1), session.expiresAt);
      }
      await this.audit?.write({
        actor: session.username,
        action: 'auth.logout',
        result: 'ok',
        detail: ip,
      });
    }
  }

  shellAllowed(ip: string): boolean {
    if (this.shellAllowCidrs.length === 0) return false;
    return this.shellAllowCidrs.some((cidr) => ipInCidr(ip, cidr));
  }

  clientIp(remoteAddress: string | undefined, forwardedFor: string | string[] | undefined): string {
    return clientIpFromRequest(remoteAddress, forwardedFor, this.trustedProxies);
  }
}
