import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import type { Logger } from './logger.js';
import type { ProviderType, Severity } from './types.js';
import { defaultAuthConfig, type AuthConfig } from './auth.js';
import { DEFAULT_PLUGIN_REGISTRY_URL } from './plugins/types.js';

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export interface ServerConfig {
  host: string;
  port: number;
  pollMs: number;
  dataDir: string;
  logLevel: string;
  gzip: boolean;
}

interface ProviderBase {
  id: string;
  type: ProviderType;
  required: boolean;
}

export interface PveProviderConfig extends ProviderBase {
  type: 'pve';
  url: string;
  tokenId: string;
  secret: string;
  /** optional read-write token used only for actions and capability discovery */
  rwTokenId?: string;
  rwSecret?: string;
  insecureTls: boolean;
  caFile?: string;
  node?: string;
}

export interface PbsProviderConfig extends ProviderBase {
  type: 'pbs';
  url: string;
  tokenId: string;
  secret: string;
  /** optional read-write token used only for actions and capability discovery */
  rwTokenId?: string;
  rwSecret?: string;
  insecureTls: boolean;
  caFile?: string;
  node: string;
  /** empty/undefined means: discover every datastore */
  datastores?: string[];
}

export interface SshHostProviderConfig extends ProviderBase {
  type: 'ssh-host';
  host: string;
  user: string;
  keyFile: string;
  knownHostsFile?: string;
  port: number;
  command: string;
  hostKeyPolicy: 'strict' | 'accept-new';
}

export type ProviderConfig = PveProviderConfig | PbsProviderConfig | SshHostProviderConfig;

export interface CoverageLink {
  pve: string;
  pbs: string;
  /** empty/undefined means every datastore of that PBS */
  datastores?: string[];
}

export interface CoverageConfig {
  maxAgeDays: number;
  minFailureDomains: number;
  links: CoverageLink[];
  failureDomains: Record<string, string>;
}

export interface RulesConfig {
  storageWarnPct: number;
  storageCritPct: number;
  taskFailWindowHours: number;
  requireOverlay: boolean;
}

export interface ActionsConfig {
  /** lifetime of the confirmation token */
  confirmTtlSeconds: number;
  /** lifetime of the pending dry-run action */
  dryRunTtlSeconds: number;
}

export type AlertPriority = 'min' | 'low' | 'default' | 'high' | 'urgent';

export interface NtfyAlertTarget {
  id: string;
  type: 'ntfy';
  url: string;
  token?: string;
  priority?: AlertPriority;
}

export interface TelegramAlertTarget {
  id: string;
  type: 'telegram';
  botToken: string;
  chatId: string;
  apiBase: string;
}

export interface GotifyAlertTarget {
  id: string;
  type: 'gotify';
  url: string;
  token: string;
  priority: number;
}

export type AlertTarget = NtfyAlertTarget | TelegramAlertTarget | GotifyAlertTarget;

export interface AlertsConfig {
  enabled: boolean;
  minSeverity: Severity;
  repeatHours: number;
  retryMinutes: number;
  timeoutMs: number;
  targets: AlertTarget[];
}

export function defaultAlertsConfig(): AlertsConfig {
  return {
    enabled: true,
    minSeverity: 'high',
    repeatHours: 0,
    retryMinutes: 5,
    timeoutMs: 5_000,
    targets: [],
  };
}

export interface FeaturesConfig {
  /** guest console/shell support */
  shell: boolean;
  /** PVE node (hypervisor) shell support */
  hostShell: boolean;
  /** create/delete guests and snapshots */
  guestAdmin: boolean;
  /** NPM write actions (CRUD) */
  npmWrite: boolean;
  /** PBS datastore management and S3 endpoint CRUD */
  pbsAdmin: boolean;
}

export interface ConsoleConfig {
  host: string;
  user: string;
  port: number;
  keyFile: string;
  knownHostsFile?: string;
  hostKeyPolicy: 'strict' | 'accept-new';
  pveUser?: string;
  pvePassword?: string;
}

export interface McpConfig {
  /** bearer token required on /mcp; the endpoint stays disabled without it */
  token: string;
  /** enable the state-changing MCP tools (actions, jobs, NPM, PBS admin, exec) */
  allowWrite: boolean;
}

export interface NpmConfig {
  url: string;
  token: string;
  insecureTls: boolean;
}

export interface PluginsConfig {
  /** JSON catalog of downloadable plugins; defaults to the official GitHub registry */
  registryUrl: string;
}

export interface Config {
  server: ServerConfig;
  providers: ProviderConfig[];
  coverage: CoverageConfig;
  rules: RulesConfig;
  actions: ActionsConfig;
  alerts?: AlertsConfig;
  auth?: AuthConfig;
  features?: FeaturesConfig;
  console?: ConsoleConfig;
  npm?: NpmConfig;
  mcp?: McpConfig;
  plugins?: PluginsConfig;
  overlayFile: string;
}

export interface LoadConfigOptions {
  /** null disables the config file; a string forces that path to exist. */
  configPath?: string | null;
  cwd?: string;
}

const DEFAULT_CONFIG_PATH = 'config/unidash.json';
const DEFAULT_OVERLAY_PATH = 'config/overlay.json';
const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

function envRaw(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const v = env[name];
  return v && v.trim().length > 0 ? v.trim() : undefined;
}

function expandHome(p: string): string {
  if (p === '~') return homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return resolve(homedir(), p.slice(2));
  return p;
}

function resolvePath(cwd: string, p: string): string {
  return isAbsolute(p) ? p : resolve(cwd, p);
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ConfigError(`${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

function optString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new ConfigError(`${field} must be a string`);
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function reqString(value: unknown, field: string): string {
  const v = optString(value, field);
  if (!v) throw new ConfigError(`${field} is required`);
  return v;
}

function optNumber(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) throw new ConfigError(`${field} must be a number`);
  return n;
}

function optBool(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(v)) return true;
    if (['0', 'false', 'no', 'off'].includes(v)) return false;
  }
  throw new ConfigError(`${field} must be a boolean`);
}

function stringArray(value: unknown, field: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new ConfigError(`${field} must be an array of strings`);
  return value.map((item, i) => reqString(item, `${field}[${i}]`));
}

function envValue(env: NodeJS.ProcessEnv, name: string, field: string): string {
  const value = envRaw(env, name);
  if (!value) throw new ConfigError(`${field}: environment variable ${name} is not set`);
  return value;
}

function fileValue(path: string, field: string): string {
  try {
    return stripBom(readFileSync(expandHome(path), 'utf8')).trim();
  } catch (e) {
    throw new ConfigError(`${field}: cannot read ${path}: ${(e as Error).message}`);
  }
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function resolveInlineToken(raw: Record<string, unknown>, env: NodeJS.ProcessEnv, field: string): string {
  if (raw.token !== undefined) return reqString(raw.token, `${field}.token`);
  if (raw.tokenEnv !== undefined) return envValue(env, reqString(raw.tokenEnv, `${field}.tokenEnv`), field);
  if (raw.tokenFile !== undefined) return fileValue(reqString(raw.tokenFile, `${field}.tokenFile`), field);
  throw new ConfigError(`${field}: set token, tokenEnv or tokenFile`);
}

function resolveSecret(raw: Record<string, unknown>, env: NodeJS.ProcessEnv, field: string): string {
  if (raw.secretEnv !== undefined) return envValue(env, reqString(raw.secretEnv, `${field}.secretEnv`), field);
  if (raw.secretFile !== undefined) return fileValue(reqString(raw.secretFile, `${field}.secretFile`), field);
  throw new ConfigError(`${field}: set secretEnv or secretFile (secrets are never read from the config file)`);
}

function resolveOptionalToken(
  raw: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
  field: string,
  prefix: string,
): string | undefined {
  if (raw[prefix] !== undefined) return reqString(raw[prefix], `${field}.${prefix}`);
  if (raw[`${prefix}Env`] !== undefined) {
    return envValue(env, reqString(raw[`${prefix}Env`], `${field}.${prefix}Env`), field);
  }
  if (raw[`${prefix}File`] !== undefined) {
    return fileValue(reqString(raw[`${prefix}File`], `${field}.${prefix}File`), field);
  }
  return undefined;
}

function resolveOptionalSecret(
  raw: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
  field: string,
  prefix: string,
): string | undefined {
  if (raw[prefix] !== undefined) {
    throw new ConfigError(`${field}: inline ${prefix} is not allowed; use ${prefix}Env or ${prefix}File`);
  }
  if (raw[`${prefix}Env`] !== undefined) {
    return envValue(env, reqString(raw[`${prefix}Env`], `${field}.${prefix}Env`), field);
  }
  if (raw[`${prefix}File`] !== undefined) {
    return fileValue(reqString(raw[`${prefix}File`], `${field}.${prefix}File`), field);
  }
  return undefined;
}

function normalizeUrl(value: unknown, field: string): string {
  const url = reqString(value, field).replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(url)) throw new ConfigError(`${field} must start with http:// or https://`);
  return url;
}

function providerId(value: unknown, field: string): string {
  const id = reqString(value, field);
  if (!ID_PATTERN.test(id)) {
    throw new ConfigError(`${field} "${id}" must match ${ID_PATTERN.source}`);
  }
  return id;
}

function parseServer(raw: Record<string, unknown>, env: NodeJS.ProcessEnv): ServerConfig {
  const server = raw.server === undefined ? {} : asRecord(raw.server, 'server');
  const port = optNumber(server.port, 'server.port') ?? optNumber(envRaw(env, 'UNIDASH_PORT'), 'UNIDASH_PORT') ?? 8787;
  const pollMs =
    optNumber(server.pollMs, 'server.pollMs') ?? optNumber(envRaw(env, 'UNIDASH_POLL_MS'), 'UNIDASH_POLL_MS') ?? 10_000;
  if (port < 1 || port > 65_535) throw new ConfigError('server.port must be between 1 and 65535');
  if (pollMs < 1_000) throw new ConfigError('server.pollMs must be at least 1000');

  return {
    host: optString(server.host, 'server.host') ?? envRaw(env, 'UNIDASH_HOST') ?? '127.0.0.1',
    port,
    pollMs,
    dataDir: expandHome(
      optString(server.dataDir, 'server.dataDir') ?? envRaw(env, 'UNIDASH_DATA_DIR') ?? './data',
    ),
    logLevel: optString(server.logLevel, 'server.logLevel') ?? envRaw(env, 'UNIDASH_LOG_LEVEL') ?? 'info',
    gzip: optBool(server.gzip, 'server.gzip') ?? true,
  };
}

function parseProviders(raw: Record<string, unknown>, env: NodeJS.ProcessEnv): ProviderConfig[] {
  if (raw.providers === undefined) return [];
  if (!Array.isArray(raw.providers)) throw new ConfigError('providers must be an array');

  const out: ProviderConfig[] = [];
  const seen = new Set<string>();

  raw.providers.forEach((item, index) => {
    const field = `providers[${index}]`;
    const p = asRecord(item, field);
    const id = providerId(p.id, `${field}.id`);
    if (seen.has(id)) throw new ConfigError(`${field}.id "${id}" is duplicated`);
    seen.add(id);

    const type = reqString(p.type, `${field}.type`);
    if (type !== 'pve' && type !== 'pbs' && type !== 'ssh-host') {
      throw new ConfigError(`${field}.type must be pve, pbs or ssh-host`);
    }

    const required = optBool(p.required, `${field}.required`) ?? type === 'pve';

    if (type === 'pve' || type === 'pbs') {
      const url = normalizeUrl(p.url, `${field}.url`);
      const tokenId = resolveInlineToken(p, env, field);
      const secret = resolveSecret(p, env, field);
      const rwTokenId = resolveOptionalToken(p, env, field, 'rwToken');
      const rwSecret = resolveOptionalSecret(p, env, field, 'rwSecret');
      if ((rwTokenId && !rwSecret) || (!rwTokenId && rwSecret)) {
        throw new ConfigError(`${field}: rwToken and rwSecret must be configured together`);
      }
      const insecureTls = optBool(p.insecureTls, `${field}.insecureTls`) ?? false;
      const caFile = optString(p.caFile, `${field}.caFile`);
      const rw = {
        ...(rwTokenId ? { rwTokenId } : {}),
        ...(rwSecret ? { rwSecret } : {}),
      };

      if (type === 'pve') {
        out.push({
          id,
          type,
          required,
          url,
          tokenId,
          secret,
          ...rw,
          insecureTls,
          ...(caFile ? { caFile: expandHome(caFile) } : {}),
          ...(optString(p.node, `${field}.node`) ? { node: optString(p.node, `${field}.node`)! } : {}),
        });
        return;
      }

      out.push({
        id,
        type,
        required,
        url,
        tokenId,
        secret,
        ...rw,
        insecureTls,
        ...(caFile ? { caFile: expandHome(caFile) } : {}),
        node: optString(p.node, `${field}.node`) ?? 'localhost',
        ...(stringArray(p.datastores, `${field}.datastores`)
          ? { datastores: stringArray(p.datastores, `${field}.datastores`)! }
          : {}),
      });
      return;
    }

    const policy = optString(p.hostKeyPolicy, `${field}.hostKeyPolicy`) ?? 'strict';
    if (policy !== 'strict' && policy !== 'accept-new') {
      throw new ConfigError(`${field}.hostKeyPolicy must be strict or accept-new`);
    }

    out.push({
      id,
      type: 'ssh-host',
      required,
      host: reqString(p.host, `${field}.host`),
      user: reqString(p.user, `${field}.user`),
      keyFile: expandHome(reqString(p.keyFile, `${field}.keyFile`)),
      port: optNumber(p.port, `${field}.port`) ?? 22,
      command: optString(p.command, `${field}.command`) ?? 'unidash-agent',
      hostKeyPolicy: policy,
      ...(optString(p.knownHostsFile, `${field}.knownHostsFile`)
        ? { knownHostsFile: expandHome(optString(p.knownHostsFile, `${field}.knownHostsFile`)!) }
        : {}),
    });
  });

  return out;
}

function parseCoverage(raw: Record<string, unknown>, providers: ProviderConfig[]): CoverageConfig {
  const coverage = raw.coverage === undefined ? {} : asRecord(raw.coverage, 'coverage');
  const maxAgeDays = optNumber(coverage.maxAgeDays, 'coverage.maxAgeDays') ?? 7;
  const minFailureDomains = optNumber(coverage.minFailureDomains, 'coverage.minFailureDomains') ?? 2;
  if (maxAgeDays < 0) throw new ConfigError('coverage.maxAgeDays must be >= 0');
  if (minFailureDomains < 1) throw new ConfigError('coverage.minFailureDomains must be >= 1');

  const byId = new Map(providers.map((p) => [p.id, p]));
  const links: CoverageLink[] = [];
  const pbsSeen = new Set<string>();

  if (coverage.links !== undefined) {
    if (!Array.isArray(coverage.links)) throw new ConfigError('coverage.links must be an array');
    coverage.links.forEach((item, index) => {
      const field = `coverage.links[${index}]`;
      const link = asRecord(item, field);
      const pveId = reqString(link.pve, `${field}.pve`);
      const pbsId = reqString(link.pbs, `${field}.pbs`);
      if (byId.get(pveId)?.type !== 'pve') throw new ConfigError(`${field}.pve "${pveId}" is not a pve provider`);
      if (byId.get(pbsId)?.type !== 'pbs') throw new ConfigError(`${field}.pbs "${pbsId}" is not a pbs provider`);
      if (pbsSeen.has(pbsId)) {
        throw new ConfigError(`coverage.links: pbs "${pbsId}" is linked more than once (a datastore belongs to one cluster)`);
      }
      pbsSeen.add(pbsId);
      const datastores = stringArray(link.datastores, `${field}.datastores`);
      links.push({ pve: pveId, pbs: pbsId, ...(datastores ? { datastores } : {}) });
    });
  }

  const failureDomains: Record<string, string> = {};
  if (coverage.failureDomains !== undefined) {
    const domains = asRecord(coverage.failureDomains, 'coverage.failureDomains');
    for (const [key, value] of Object.entries(domains)) {
      failureDomains[key] = reqString(value, `coverage.failureDomains.${key}`);
    }
  }

  return { maxAgeDays, minFailureDomains, links, failureDomains };
}

function parseRules(raw: Record<string, unknown>): RulesConfig {
  const rules = raw.rules === undefined ? {} : asRecord(raw.rules, 'rules');
  const storageWarnPct = optNumber(rules.storageWarnPct, 'rules.storageWarnPct') ?? 85;
  const storageCritPct = optNumber(rules.storageCritPct, 'rules.storageCritPct') ?? 95;
  const taskFailWindowHours = optNumber(rules.taskFailWindowHours, 'rules.taskFailWindowHours') ?? 24;
  if (storageWarnPct <= 0 || storageWarnPct > 100) throw new ConfigError('rules.storageWarnPct must be in (0, 100]');
  if (storageCritPct < storageWarnPct || storageCritPct > 100) {
    throw new ConfigError('rules.storageCritPct must be >= storageWarnPct and <= 100');
  }
  if (taskFailWindowHours <= 0) throw new ConfigError('rules.taskFailWindowHours must be > 0');

  return {
    storageWarnPct,
    storageCritPct,
    taskFailWindowHours,
    requireOverlay: optBool(rules.requireOverlay, 'rules.requireOverlay') ?? false,
  };
}

function parseActions(raw: Record<string, unknown>): ActionsConfig {
  const actions = raw.actions === undefined ? {} : asRecord(raw.actions, 'actions');
  const confirmTtlSeconds = optNumber(actions.confirmTtlSeconds, 'actions.confirmTtlSeconds') ?? 60;
  const dryRunTtlSeconds = optNumber(actions.dryRunTtlSeconds, 'actions.dryRunTtlSeconds') ?? 300;
  if (confirmTtlSeconds < 5) throw new ConfigError('actions.confirmTtlSeconds must be at least 5');
  if (dryRunTtlSeconds < confirmTtlSeconds) {
    throw new ConfigError('actions.dryRunTtlSeconds must be >= actions.confirmTtlSeconds');
  }
  return { confirmTtlSeconds, dryRunTtlSeconds };
}

function isSeverity(value: string): value is Severity {
  return value === 'critical' || value === 'high' || value === 'medium' || value === 'low' || value === 'info';
}

function parseAlerts(raw: Record<string, unknown>, env: NodeJS.ProcessEnv): AlertsConfig {
  const alerts = raw.alerts === undefined ? {} : asRecord(raw.alerts, 'alerts');
  const enabled = optBool(alerts.enabled, 'alerts.enabled') ?? true;
  const minSeverityRaw = optString(alerts.minSeverity, 'alerts.minSeverity') ?? 'high';
  if (!isSeverity(minSeverityRaw)) {
    throw new ConfigError('alerts.minSeverity must be critical, high, medium, low or info');
  }
  const repeatHours = optNumber(alerts.repeatHours, 'alerts.repeatHours') ?? 0;
  const retryMinutes = optNumber(alerts.retryMinutes, 'alerts.retryMinutes') ?? 5;
  const timeoutMs = optNumber(alerts.timeoutMs, 'alerts.timeoutMs') ?? 5_000;
  if (repeatHours < 0) throw new ConfigError('alerts.repeatHours must be >= 0');
  if (retryMinutes < 0) throw new ConfigError('alerts.retryMinutes must be >= 0');
  if (timeoutMs < 1_000) throw new ConfigError('alerts.timeoutMs must be at least 1000');

  if (alerts.targets !== undefined && !Array.isArray(alerts.targets)) {
    throw new ConfigError('alerts.targets must be an array');
  }

  const targets: AlertTarget[] = [];
  const seen = new Set<string>();
  (alerts.targets ?? []).forEach((item, index) => {
    const field = `alerts.targets[${index}]`;
    const t = asRecord(item, field);
    const id = providerId(t.id, `${field}.id`);
    if (seen.has(id)) throw new ConfigError(`${field}.id "${id}" is duplicated`);
    seen.add(id);

    const type = reqString(t.type, `${field}.type`);
    if (type === 'ntfy') {
      const url = normalizeUrl(t.url, `${field}.url`);
      const token = resolveOptionalSecret(t, env, field, 'token');
      const priorityRaw = optString(t.priority, `${field}.priority`);
      if (
        priorityRaw !== undefined &&
        !['min', 'low', 'default', 'high', 'urgent'].includes(priorityRaw)
      ) {
        throw new ConfigError(`${field}.priority must be min, low, default, high or urgent`);
      }
      targets.push({
        id,
        type: 'ntfy',
        url,
        ...(token ? { token } : {}),
        ...(priorityRaw ? { priority: priorityRaw as AlertPriority } : {}),
      });
      return;
    }

    if (type === 'telegram') {
      const botToken = resolveOptionalSecret(t, env, field, 'botToken');
      if (!botToken) throw new ConfigError(`${field}: set botTokenEnv or botTokenFile`);
      const chat =
        typeof t.chatId === 'number'
          ? String(t.chatId)
          : reqString(t.chatId, `${field}.chatId`);
      targets.push({
        id,
        type: 'telegram',
        botToken,
        chatId: chat,
        apiBase: normalizeUrl(t.apiBase ?? 'https://api.telegram.org', `${field}.apiBase`),
      });
      return;
    }

    if (type === 'gotify') {
      const url = normalizeUrl(t.url, `${field}.url`);
      const token = resolveOptionalSecret(t, env, field, 'token');
      if (!token) throw new ConfigError(`${field}: set tokenEnv or tokenFile`);
      const priority = optNumber(t.priority, `${field}.priority`) ?? 8;
      if (priority < 0 || priority > 10) {
        throw new ConfigError(`${field}.priority must be between 0 and 10`);
      }
      targets.push({ id, type: 'gotify', url, token, priority });
      return;
    }

    throw new ConfigError(`${field}.type must be ntfy, telegram or gotify`);
  });

  return { enabled, minSeverity: minSeverityRaw, repeatHours, retryMinutes, timeoutMs, targets };
}

function splitList(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  const out = value
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return out;
}

function parseAuthConfig(raw: Record<string, unknown>, env: NodeJS.ProcessEnv): AuthConfig {
  const auth = raw.auth === undefined ? {} : asRecord(raw.auth, 'auth');
  const defaults = defaultAuthConfig();
  const passwordHash =
    optString(auth.passwordHash, 'auth.passwordHash') ?? envRaw(env, 'UNIDASH_AUTH_PASSWORD_HASH');
  const totpSecret = optString(auth.totpSecret, 'auth.totpSecret') ?? envRaw(env, 'UNIDASH_TOTP_SECRET');
  const sessionSecret =
    optString(auth.sessionSecret, 'auth.sessionSecret') ?? envRaw(env, 'UNIDASH_SESSION_SECRET');
  const fileEnabled = optBool(auth.enabled, 'auth.enabled');
  const enabled = fileEnabled ?? Boolean(passwordHash);
  if (enabled && !passwordHash) {
    throw new ConfigError('auth.enabled requires auth.passwordHash or UNIDASH_AUTH_PASSWORD_HASH');
  }
  const sessionTtlSeconds =
    optNumber(auth.sessionTtlSeconds, 'auth.sessionTtlSeconds') ??
    optNumber(envRaw(env, 'UNIDASH_SESSION_TTL'), 'UNIDASH_SESSION_TTL') ??
    defaults.sessionTtlSeconds;
  if (sessionTtlSeconds < 60) throw new ConfigError('auth.sessionTtlSeconds must be at least 60');
  const cookieSecure =
    optBool(auth.cookieSecure, 'auth.cookieSecure') ??
    optBool(envRaw(env, 'UNIDASH_COOKIE_SECURE'), 'UNIDASH_COOKIE_SECURE') ??
    defaults.cookieSecure;
  const trustedFile = stringArray(auth.trustedProxies, 'auth.trustedProxies');
  const trustedEnv = splitList(envRaw(env, 'UNIDASH_TRUSTED_PROXIES'));
  const shellFile = stringArray(auth.shellAllowCidrs, 'auth.shellAllowCidrs');
  const shellEnv = splitList(envRaw(env, 'UNIDASH_SHELL_ALLOW_CIDRS'));

  return {
    enabled,
    username:
      optString(auth.username, 'auth.username') ?? envRaw(env, 'UNIDASH_AUTH_USER') ?? defaults.username,
    ...(passwordHash ? { passwordHash } : {}),
    ...(totpSecret ? { totpSecret } : {}),
    ...(sessionSecret ? { sessionSecret } : {}),
    sessionTtlSeconds,
    cookieSecure,
    trustedProxies: trustedFile ?? trustedEnv ?? defaults.trustedProxies,
    shellAllowCidrs: shellFile ?? shellEnv ?? defaults.shellAllowCidrs,
  };
}

function parseFeatures(raw: Record<string, unknown>, env: NodeJS.ProcessEnv): FeaturesConfig {
  const features = raw.features === undefined ? {} : asRecord(raw.features, 'features');
  const read = (fileKey: string, envKey: string): boolean =>
    optBool(features[fileKey], `features.${fileKey}`) ?? optBool(envRaw(env, envKey), envKey) ?? false;
  return {
    shell: read('shell', 'UNIDASH_ENABLE_SHELL'),
    hostShell: read('hostShell', 'UNIDASH_ENABLE_HOST_SHELL'),
    guestAdmin: read('guestAdmin', 'UNIDASH_ENABLE_GUEST_ADMIN'),
    npmWrite: read('npmWrite', 'UNIDASH_ENABLE_NPM_WRITE'),
    pbsAdmin: read('pbsAdmin', 'UNIDASH_ENABLE_PBS_ADMIN'),
  };
}

function parseConsoleConfig(raw: Record<string, unknown>, env: NodeJS.ProcessEnv): ConsoleConfig | undefined {
  const c = raw.console === undefined ? {} : asRecord(raw.console, 'console');
  const host = optString(c.host, 'console.host') ?? envRaw(env, 'PVE_SSH_HOST');
  if (!host) return undefined;
  const keyFileRaw = optString(c.keyFile, 'console.keyFile') ?? envRaw(env, 'PVE_SSH_KEY');
  if (!keyFileRaw) throw new ConfigError('console / PVE_SSH_HOST requires a keyFile (PVE_SSH_KEY)');
  const policy = optString(c.hostKeyPolicy, 'console.hostKeyPolicy') ?? 'strict';
  if (policy !== 'strict' && policy !== 'accept-new') {
    throw new ConfigError('console.hostKeyPolicy must be strict or accept-new');
  }
  const knownHosts = optString(c.knownHostsFile, 'console.knownHostsFile') ?? envRaw(env, 'PVE_SSH_KNOWN_HOSTS');
  return {
    host,
    user: optString(c.user, 'console.user') ?? envRaw(env, 'PVE_SSH_USER') ?? 'root',
    port: optNumber(c.port, 'console.port') ?? optNumber(envRaw(env, 'PVE_SSH_PORT'), 'PVE_SSH_PORT') ?? 22,
    keyFile: expandHome(keyFileRaw),
    ...(knownHosts ? { knownHostsFile: expandHome(knownHosts) } : {}),
    hostKeyPolicy: policy,
    ...(optString(c.pveUser, 'console.pveUser') ?? envRaw(env, 'PVE_CONSOLE_USER')
      ? { pveUser: optString(c.pveUser, 'console.pveUser') ?? envRaw(env, 'PVE_CONSOLE_USER') }
      : {}),
    ...(optString(c.pvePassword, 'console.pvePassword') ?? envRaw(env, 'PVE_CONSOLE_PASSWORD')
      ? {
          pvePassword:
            optString(c.pvePassword, 'console.pvePassword') ?? envRaw(env, 'PVE_CONSOLE_PASSWORD'),
        }
      : {}),
  };
}

function parseNpmConfig(raw: Record<string, unknown>, env: NodeJS.ProcessEnv): NpmConfig | undefined {
  const npm = raw.npm === undefined ? {} : asRecord(raw.npm, 'npm');
  const url = optString(npm.url, 'npm.url') ?? envRaw(env, 'NPM_URL');
  const token = optString(npm.token, 'npm.token') ?? envRaw(env, 'NPM_TOKEN');
  if (!url && !token) return undefined;
  if (!url || !token) throw new ConfigError('NPM_URL and NPM_TOKEN must be set together');
  return {
    url: normalizeUrl(url, 'npm.url'),
    token,
    insecureTls:
      optBool(npm.insecureTls, 'npm.insecureTls') ??
      optBool(envRaw(env, 'NPM_INSECURE_TLS'), 'NPM_INSECURE_TLS') ??
      false,
  };
}

function parseMcpConfig(raw: Record<string, unknown>, env: NodeJS.ProcessEnv): McpConfig | undefined {
  const mcp = raw.mcp === undefined ? {} : asRecord(raw.mcp, 'mcp');
  const token = optString(mcp.token, 'mcp.token') ?? envRaw(env, 'UNIDASH_MCP_TOKEN');
  const allowWrite =
    optBool(mcp.allowWrite, 'mcp.allowWrite') ??
    optBool(envRaw(env, 'UNIDASH_MCP_ALLOW_WRITE'), 'UNIDASH_MCP_ALLOW_WRITE') ??
    false;
  if (!token) {
    if (allowWrite) {
      throw new ConfigError('mcp.allowWrite / UNIDASH_MCP_ALLOW_WRITE requires UNIDASH_MCP_TOKEN');
    }
    return undefined;
  }
  if (token.length < 16) throw new ConfigError('UNIDASH_MCP_TOKEN must be at least 16 characters');
  return { token, allowWrite };
}

function parsePluginsConfig(raw: Record<string, unknown>, env: NodeJS.ProcessEnv): PluginsConfig | undefined {
  const plugins = raw.plugins === undefined ? {} : asRecord(raw.plugins, 'plugins');
  const registryUrl =
    optString(plugins.registryUrl, 'plugins.registryUrl') ?? envRaw(env, 'UNIDASH_PLUGIN_REGISTRY');
  if (!registryUrl) return undefined;
  return { registryUrl: normalizeUrl(registryUrl, 'plugins.registryUrl') };
}

function validateAuthFeatures(auth: AuthConfig, features: FeaturesConfig): void {
  const privileged =
    features.shell || features.hostShell || features.guestAdmin || features.npmWrite || features.pbsAdmin;
  if (!privileged) return;
  if (!auth.enabled) {
    throw new ConfigError(
      'shell/hostShell/guestAdmin/npmWrite/pbsAdmin require authentication: set UNIDASH_AUTH_PASSWORD_HASH',
    );
  }
  if (features.hostShell && !features.shell) {
    throw new ConfigError('features.hostShell requires features.shell');
  }
  if (features.hostShell && auth.shellAllowCidrs.length === 0) {
    throw new ConfigError('features.hostShell requires at least one auth.shellAllowCidrs entry');
  }
}

function fromFile(raw: Record<string, unknown>, env: NodeJS.ProcessEnv, cwd: string): Config {
  const server = parseServer(raw, env);
  const providers = parseProviders(raw, env);
  const auth = parseAuthConfig(raw, env);
  const features = parseFeatures(raw, env);
  validateAuthFeatures(auth, features);
  const console = parseConsoleConfig(raw, env);
  const npm = parseNpmConfig(raw, env);
  const mcp = parseMcpConfig(raw, env);
  const plugins = parsePluginsConfig(raw, env);
  return {
    server,
    providers,
    coverage: parseCoverage(raw, providers),
    rules: parseRules(raw),
    actions: parseActions(raw),
    alerts: parseAlerts(raw, env),
    auth,
    features,
    ...(console ? { console } : {}),
    ...(npm ? { npm } : {}),
    ...(mcp ? { mcp } : {}),
    ...(plugins ? { plugins } : {}),
    overlayFile: expandHome(
      optString(raw.overlayFile, 'overlayFile') ?? resolvePath(cwd, DEFAULT_OVERLAY_PATH),
    ),
  };
}

function legacyRw(env: NodeJS.ProcessEnv, prefix: 'PVE' | 'PBS'): { rwTokenId?: string; rwSecret?: string } {
  const token = envRaw(env, `${prefix}_RW_TOKEN_ID`);
  const secret = envRaw(env, `${prefix}_RW_SECRET`);
  if (!token && !secret) return {};
  if (!token || !secret) {
    throw new ConfigError(`${prefix}_RW_TOKEN_ID and ${prefix}_RW_SECRET must be set together`);
  }
  return { rwTokenId: token, rwSecret: secret };
}

function fromLegacyEnv(env: NodeJS.ProcessEnv): Config {
  const providers: ProviderConfig[] = [];

  const pveUrl = envRaw(env, 'PVE_URL');
  if (pveUrl) {
    const missing = ['PVE_TOKEN_ID', 'PVE_SECRET'].filter((name) => !envRaw(env, name));
    if (missing.length > 0) throw new ConfigError(`PVE_URL is set but missing: ${missing.join(', ')}`);
    providers.push({
      id: 'pve',
      type: 'pve',
      required: true,
      url: normalizeUrl(pveUrl, 'PVE_URL'),
      tokenId: envValue(env, 'PVE_TOKEN_ID', 'PVE'),
      secret: envValue(env, 'PVE_SECRET', 'PVE'),
      ...legacyRw(env, 'PVE'),
      insecureTls: optBool(envRaw(env, 'PVE_INSECURE_TLS'), 'PVE_INSECURE_TLS') ?? false,
      ...(envRaw(env, 'PVE_NODE') ? { node: envRaw(env, 'PVE_NODE') } : {}),
    });
  }

  const pbsUrl = envRaw(env, 'PBS_URL');
  let pbsDatastores: string[] | undefined;
  if (pbsUrl) {
    const missing = ['PBS_TOKEN_ID', 'PBS_SECRET'].filter((name) => !envRaw(env, name));
    if (missing.length > 0) throw new ConfigError(`PBS_URL is set but missing: ${missing.join(', ')}`);
    const store = envRaw(env, 'PBS_DATASTORE');
    pbsDatastores = store ? [store] : undefined;
    providers.push({
      id: 'pbs',
      type: 'pbs',
      required: false,
      url: normalizeUrl(pbsUrl, 'PBS_URL'),
      tokenId: envValue(env, 'PBS_TOKEN_ID', 'PBS'),
      secret: envValue(env, 'PBS_SECRET', 'PBS'),
      ...legacyRw(env, 'PBS'),
      insecureTls: optBool(envRaw(env, 'PBS_INSECURE_TLS'), 'PBS_INSECURE_TLS') ?? false,
      node: envRaw(env, 'PBS_NODE') ?? 'localhost',
      ...(pbsDatastores ? { datastores: pbsDatastores } : {}),
    });
  }

  const vpsHost = envRaw(env, 'VPS_SSH_HOST');
  if (vpsHost) {
    const missing = ['VPS_SSH_USER', 'VPS_SSH_KEY'].filter((name) => !envRaw(env, name));
    if (missing.length > 0) throw new ConfigError(`VPS_SSH_HOST is set but missing: ${missing.join(', ')}`);
    providers.push({
      id: 'vps',
      type: 'ssh-host',
      required: false,
      host: vpsHost,
      user: envValue(env, 'VPS_SSH_USER', 'VPS'),
      keyFile: expandHome(envValue(env, 'VPS_SSH_KEY', 'VPS')),
      port: optNumber(envRaw(env, 'VPS_SSH_PORT'), 'VPS_SSH_PORT') ?? 22,
      command: envRaw(env, 'VPS_SSH_COMMAND') ?? 'status',
      hostKeyPolicy: envRaw(env, 'VPS_SSH_KNOWN_HOSTS') ? 'strict' : 'accept-new',
      ...(envRaw(env, 'VPS_SSH_KNOWN_HOSTS')
        ? { knownHostsFile: expandHome(envRaw(env, 'VPS_SSH_KNOWN_HOSTS')!) }
        : {}),
    });
  }

  const links: CoverageLink[] =
    providers.some((p) => p.type === 'pve') && providers.some((p) => p.type === 'pbs')
      ? [{ pve: 'pve', pbs: 'pbs', ...(pbsDatastores ? { datastores: pbsDatastores } : {}) }]
      : [];
  const auth = parseAuthConfig({}, env);
  const features = parseFeatures({}, env);
  validateAuthFeatures(auth, features);
  const console = parseConsoleConfig({}, env);
  const npm = parseNpmConfig({}, env);
  const mcp = parseMcpConfig({}, env);
  const plugins = parsePluginsConfig({}, env);

  return {
    server: {
      host: envRaw(env, 'UNIDASH_HOST') ?? '127.0.0.1',
      port: optNumber(envRaw(env, 'UNIDASH_PORT'), 'UNIDASH_PORT') ?? 8787,
      pollMs: optNumber(envRaw(env, 'UNIDASH_POLL_MS'), 'UNIDASH_POLL_MS') ?? 10_000,
      dataDir: expandHome(envRaw(env, 'UNIDASH_DATA_DIR') ?? './data'),
      logLevel: envRaw(env, 'UNIDASH_LOG_LEVEL') ?? 'info',
      gzip: true,
    },
    providers,
    coverage: {
      maxAgeDays: 7,
      minFailureDomains: 2,
      links,
      failureDomains: {},
    },
    rules: {
      storageWarnPct: 85,
      storageCritPct: 95,
      taskFailWindowHours: 24,
      requireOverlay: false,
    },
    actions: { confirmTtlSeconds: 60, dryRunTtlSeconds: 300 },
    alerts: defaultAlertsConfig(),
    auth,
    features,
    ...(console ? { console } : {}),
    ...(npm ? { npm } : {}),
    ...(mcp ? { mcp } : {}),
    ...(plugins ? { plugins } : {}),
    overlayFile: expandHome(DEFAULT_OVERLAY_PATH),
  };
}

/**
 * Loads the instance config. A config file wins; otherwise the legacy
 * PVE_*, PBS_* and VPS_* environment is translated into one instance per type.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, opts: LoadConfigOptions = {}): Config {
  const cwd = opts.cwd ?? process.cwd();
  const envPath = envRaw(env, 'UNIDASH_CONFIG');
  const explicit = opts.configPath !== undefined ? opts.configPath : envPath;
  const mustExist = typeof explicit === 'string' && explicit.length > 0;

  let configPath: string | null = null;
  if (explicit === null) {
    configPath = null;
  } else if (typeof explicit === 'string' && explicit.length > 0) {
    configPath = resolvePath(cwd, explicit);
  } else {
    configPath = resolvePath(cwd, DEFAULT_CONFIG_PATH);
  }

  if (configPath && existsSync(configPath)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(stripBom(readFileSync(configPath, 'utf8')));
    } catch (e) {
      throw new ConfigError(`invalid JSON in ${configPath}: ${(e as Error).message}`);
    }
    return fromFile(asRecord(parsed, configPath), env, cwd);
  }

  if (mustExist) throw new ConfigError(`config file not found: ${configPath}`);
  return fromLegacyEnv(env);
}

/**
 * Minimal .env loader (KEY=VALUE, # comments, no multiline).
 * Existing environment variables are never overwritten.
 */
export function loadDotEnv(path: string, env: NodeJS.ProcessEnv = process.env): void {
  let text: string;
  try {
    text = stripBom(readFileSync(path, 'utf8'));
  } catch {
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (env[key] === undefined) env[key] = value;
  }
}

export function describeConfig(cfg: Config, log: Logger): void {
  for (const p of cfg.providers) {
    const detail =
      p.type === 'ssh-host'
        ? `${p.user}@${p.host}:${p.port} cmd=${p.command}`
        : `${p.url}${p.type === 'pbs' ? ` stores=${p.datastores?.join(',') ?? '*'} node=${p.node}` : ''}`;
    log.info('provider', { provider: p.id, type: p.type, required: p.required, detail });
  }
  log.info('coverage', {
    maxAgeDays: cfg.coverage.maxAgeDays,
    minFailureDomains: cfg.coverage.minFailureDomains,
    links: cfg.coverage.links.length,
  });
  log.info('actions', {
    confirmTtlSeconds: cfg.actions.confirmTtlSeconds,
    dryRunTtlSeconds: cfg.actions.dryRunTtlSeconds,
  });
  const alerts = cfg.alerts ?? defaultAlertsConfig();
  log.info('alerts', {
    enabled: alerts.enabled,
    minSeverity: alerts.minSeverity,
    targets: alerts.targets.length,
  });
  const auth = cfg.auth ?? defaultAuthConfig();
  const features = cfg.features ?? { shell: false, hostShell: false, guestAdmin: false, npmWrite: false, pbsAdmin: false };
  log.info('auth', {
    enabled: auth.enabled,
    username: auth.username,
    totp: Boolean(auth.totpSecret),
    features,
  });
  log.info('mcp', {
    enabled: Boolean(cfg.mcp?.token),
    allowWrite: cfg.mcp?.allowWrite ?? false,
  });
  log.info('plugins', {
    registryUrl: cfg.plugins?.registryUrl ?? DEFAULT_PLUGIN_REGISTRY_URL,
  });
}

/** Effective config with secrets redacted, safe to print. */
export function redactedConfig(cfg: Config): unknown {
  const alerts = cfg.alerts ?? defaultAlertsConfig();
  const auth = cfg.auth ?? defaultAuthConfig();
  const features = cfg.features ?? { shell: false, hostShell: false, guestAdmin: false, npmWrite: false, pbsAdmin: false };
  return {
    server: cfg.server,
    providers: cfg.providers.map((p) => {
      if (p.type === 'ssh-host') return { ...p, keyFile: p.keyFile };
      return { ...p, secret: '***' };
    }),
    coverage: cfg.coverage,
    rules: cfg.rules,
    actions: cfg.actions,
    plugins: { registryUrl: cfg.plugins?.registryUrl ?? DEFAULT_PLUGIN_REGISTRY_URL },
    alerts: {
      ...alerts,
      targets: alerts.targets.map((t) => {
        if (t.type === 'telegram') return { ...t, botToken: '***' };
        if (t.type === 'gotify') return { ...t, token: '***' };
        return { ...t, ...(t.token ? { token: '***' } : {}) };
      }),
    },
    auth: {
      ...auth,
      ...(auth.passwordHash ? { passwordHash: '***' } : {}),
      ...(auth.totpSecret ? { totpSecret: '***' } : {}),
      ...(auth.sessionSecret ? { sessionSecret: '***' } : {}),
    },
    ...(cfg.npm ? { npm: { ...cfg.npm, token: '***' } } : {}),
    mcp: { enabled: Boolean(cfg.mcp?.token), allowWrite: cfg.mcp?.allowWrite ?? false },
    features,
    overlayFile: cfg.overlayFile,
  };
}
