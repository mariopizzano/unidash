import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, writeFile, chmod } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AuditLog } from '../audit.js';
import { errorMessage } from '../errors.js';
import { httpRaw, type HttpResponse } from '../http.js';
import type { Logger } from '../logger.js';
import {
  assertPluginCompatible,
  parsePluginManifest,
  parseRegistryDocument,
  safeRelativePath,
  validateToolArguments,
} from './manifest.js';
import {
  DEFAULT_PLUGIN_REGISTRY_URL,
  PLUGIN_API_VERSION,
  PLUGIN_CONFIG_KEY_PATTERN,
  PLUGIN_ID_PATTERN,
  PLUGIN_TOOL_PATTERN,
  PluginError,
  UNIDASH_VERSION,
  type InstalledPluginInfo,
  type InstalledPluginRecord,
  type PluginActivation,
  type PluginConfigField,
  type PluginConfigSummary,
  type PluginContext,
  type PluginHealth,
  type PluginHealthResult,
  type PluginHttpClient,
  type PluginHttpRequestOptions,
  type PluginMcpTool,
  type PluginModule,
  type PluginServiceOptions,
  type PluginsListing,
  type RegistryEntry,
  type RegistryPluginInfo,
  type RegistrySummary,
} from './types.js';

const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;
const REGISTRY_TIMEOUT_MS = 8_000;
const FILE_TIMEOUT_MS = 10_000;
const HEALTH_TIMEOUT_MS = 4_000;
const HEALTH_FRESH_MS = 20_000;
const DEFAULT_TOOL_TIMEOUT_MS = 30_000;

interface ResolvedConfig {
  effective: Record<string, unknown>;
  summary: PluginConfigSummary;
}

interface RuntimeEntry {
  record: InstalledPluginRecord;
  config: ResolvedConfig;
  activation: PluginActivation | null;
  active: boolean;
  error?: string;
}

interface InstalledFile {
  schemaVersion: 1;
  plugins: InstalledPluginRecord[];
}

type ConfigFile = Record<string, Record<string, unknown>>;

interface RegistryCache {
  url: string;
  fetchedAt: string;
  plugins: RegistryEntry[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolveInside(base: string, relative: string): string {
  const root = resolve(base);
  const full = resolve(root, relative);
  if (full !== root && !full.startsWith(`${root}${sep}`)) {
    throw new PluginError(400, `path escapes plugin directory: ${relative}`);
  }
  return full;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      rejectPromise(new PluginError(504, `${label} timed out after ${ms}ms`));
    }, ms);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolvePromise(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        rejectPromise(error);
      },
    );
  });
}

async function readJsonIfExists(file: string): Promise<unknown | null> {
  try {
    const text = await readFile(file, 'utf8');
    return JSON.parse(text) as unknown;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

async function writeJsonAtomic(file: string, value: unknown, mode = 0o600): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode });
  try {
    await rename(temp, file);
  } catch {
    await rm(file, { force: true });
    await rename(temp, file);
  }
  try {
    await chmod(file, mode);
  } catch {
    // best effort on platforms without POSIX modes
  }
}

function normalizeUrl(value: string, field: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new PluginError(400, `${field} must be an http(s) URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new PluginError(400, `${field} must be an http(s) URL`);
  }
  return value;
}

function coerceStoredValue(field: PluginConfigField, value: unknown, fieldName: string): unknown {
  if (field.type === 'secret') {
    if (typeof value !== 'string') throw new PluginError(400, `${fieldName} must be a string`);
    return value;
  }
  if (field.type === 'string') {
    if (typeof value !== 'string') throw new PluginError(400, `${fieldName} must be a string`);
    return value.trim();
  }
  if (field.type === 'url') {
    if (typeof value !== 'string') throw new PluginError(400, `${fieldName} must be a string`);
    const trimmed = value.trim();
    if (trimmed.length === 0) return '';
    return normalizeUrl(trimmed, fieldName).replace(/\/+$/, '');
  }
  if (field.type === 'select') {
    if (typeof value !== 'string') throw new PluginError(400, `${fieldName} must be a string`);
    const trimmed = value.trim();
    if (trimmed.length === 0) return '';
    if (!field.options?.some((option) => option.value === trimmed)) {
      throw new PluginError(400, `${fieldName} must be one of: ${field.options?.map((o) => o.value).join(', ') ?? ''}`);
    }
    return trimmed;
  }
  if (field.type === 'number') {
    const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
    if (!Number.isFinite(n)) throw new PluginError(400, `${fieldName} must be a finite number`);
    return n;
  }
  if (field.type === 'boolean') {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
      const v = value.trim().toLowerCase();
      if (['1', 'true', 'yes', 'on'].includes(v)) return true;
      if (['0', 'false', 'no', 'off'].includes(v)) return false;
    }
    throw new PluginError(400, `${fieldName} must be a boolean`);
  }
  throw new PluginError(400, `unsupported config field type for ${fieldName}`);
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** Builds the HTTP client exposed to plugins. */
function createPluginHttp(defaultInsecureTls: boolean): PluginHttpClient {
  async function raw(options: PluginHttpRequestOptions): Promise<HttpResponse> {
    const url = new URL(normalizeUrl(options.url, 'url'));
    if (options.query) {
      for (const [key, value] of Object.entries(options.query)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }
    }
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    let body = options.body;
    if (options.json !== undefined) {
      body = JSON.stringify(options.json);
      if (!Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = 'application/json';
      }
    }
    return httpRaw({
      url: url.toString(),
      method: options.method ?? 'GET',
      headers,
      ...(body !== undefined ? { body } : {}),
      timeoutMs: clampInt(options.timeoutMs, 15_000, 500, 60_000),
      maxBytes: clampInt(options.maxBytes, 4 * 1024 * 1024, 1024, 16 * 1024 * 1024),
      insecureTls: options.insecureTls ?? defaultInsecureTls,
    });
  }

  return {
    raw,
    async json<T = unknown>(options: PluginHttpRequestOptions): Promise<T> {
      const res = await raw(options);
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`HTTP ${res.status} for ${options.url}: ${res.body.slice(0, 300)}`);
      }
      try {
        return JSON.parse(res.body) as T;
      } catch {
        throw new Error(`invalid JSON from ${options.url}: ${res.body.slice(0, 160)}`);
      }
    },
    async text(options: PluginHttpRequestOptions): Promise<string> {
      const res = await raw(options);
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`HTTP ${res.status} for ${options.url}: ${res.body.slice(0, 300)}`);
      }
      return res.body;
    },
  };
}

/**
 * Plugin manager: downloads, verifies, installs and runs trusted plugin modules
 * from a JSON registry. Installed plugins run in-process with the same OS
 * permissions as unidash; the manifest checksum and registry URL are the trust
 * boundary.
 */
export class PluginService {
  readonly registryUrl: string;
  readonly pluginsDir: string;
  readonly currentVersion: string;
  private readonly dataDir: string;
  private readonly audit?: AuditLog;
  private readonly log?: Logger;
  private readonly env: NodeJS.ProcessEnv;
  private readonly installedFile: string;
  private readonly configFile: string;
  private readonly registryCacheFile: string;
  private readonly stateDir: string;

  private initPromise: Promise<void> | null = null;
  private records = new Map<string, InstalledPluginRecord>();
  private runtimes = new Map<string, RuntimeEntry>();
  private configs: ConfigFile = {};
  private registryCache: RegistryCache | null = null;
  private registryError: string | null = null;
  private registryFetch: Promise<RegistryEntry[]> | null = null;
  private health = new Map<string, PluginHealth>();
  private healthCheckedAt = 0;
  private healthFetch: Promise<void> | null = null;
  private healthTimer: NodeJS.Timeout | null = null;
  private reloadSeq = 0;

  constructor(options: PluginServiceOptions) {
    this.dataDir = options.dataDir;
    this.pluginsDir = join(options.dataDir, 'plugins');
    this.registryUrl =
      options.registryUrl ??
      options.env?.UNIDASH_PLUGIN_REGISTRY ??
      process.env.UNIDASH_PLUGIN_REGISTRY ??
      DEFAULT_PLUGIN_REGISTRY_URL;
    this.audit = options.audit;
    this.log = options.log;
    this.env = options.env ?? process.env;
    this.currentVersion = options.currentVersion ?? UNIDASH_VERSION;
    this.installedFile = join(this.pluginsDir, 'installed.json');
    this.configFile = join(this.pluginsDir, 'config.json');
    this.registryCacheFile = join(this.pluginsDir, 'registry-cache.json');
    this.stateDir = join(this.pluginsDir, 'state');
  }

  /** Loads installed plugin metadata, config and modules. Idempotent. */
  init(): Promise<void> {
    this.initPromise ??= this.doInit();
    return this.initPromise;
  }

  private async doInit(): Promise<void> {
    await mkdir(this.pluginsDir, { recursive: true });
    await mkdir(this.stateDir, { recursive: true });

    try {
      const installedRaw = await readJsonIfExists(this.installedFile);
      if (isRecord(installedRaw) && Array.isArray(installedRaw.plugins)) {
        for (const item of installedRaw.plugins) {
          if (!isRecord(item)) continue;
          try {
            const manifest = parsePluginManifest(item.manifest);
            if (typeof item.manifestUrl !== 'string' || typeof item.installedAt !== 'string') continue;
            this.records.set(manifest.id, {
              id: manifest.id,
              version: manifest.version,
              manifestUrl: item.manifestUrl,
              installedAt: item.installedAt,
              manifest,
            });
          } catch (e) {
            this.log?.warn('plugin.record.invalid', { error: errorMessage(e) });
          }
        }
      }
    } catch (e) {
      this.log?.warn('plugin.installed.read_failed', { error: errorMessage(e) });
    }

    try {
      const configRaw = await readJsonIfExists(this.configFile);
      if (isRecord(configRaw)) {
        for (const [id, value] of Object.entries(configRaw)) {
          if (PLUGIN_ID_PATTERN.test(id) && isRecord(value)) this.configs[id] = { ...value };
        }
      }
    } catch (e) {
      this.log?.warn('plugin.config.read_failed', { error: errorMessage(e) });
    }

    try {
      const cacheRaw = await readJsonIfExists(this.registryCacheFile);
      if (isRecord(cacheRaw) && cacheRaw.url === this.registryUrl && Array.isArray(cacheRaw.plugins)) {
        const doc = parseRegistryDocument({
          schemaVersion: 1,
          ...(typeof cacheRaw.fetchedAt === 'string' ? { updatedAt: cacheRaw.fetchedAt } : {}),
          plugins: cacheRaw.plugins,
        });
        this.registryCache = {
          url: this.registryUrl,
          fetchedAt: typeof cacheRaw.fetchedAt === 'string' ? cacheRaw.fetchedAt : new Date().toISOString(),
          plugins: doc.plugins,
        };
      }
    } catch (e) {
      this.log?.warn('plugin.registry.cache_invalid', { error: errorMessage(e) });
    }

    for (const record of this.records.values()) {
      const runtime = await this.activateRecord(record);
      this.runtimes.set(record.id, runtime);
    }
    await this.refreshHealthInternal();
  }

  /** Starts the periodic health refresh loop used by the running server. */
  start(intervalMs = 30_000): void {
    if (this.healthTimer) return;
    this.healthTimer = setInterval(() => {
      void this.refreshHealth();
    }, intervalMs);
    this.healthTimer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = null;
    }
    for (const runtime of this.runtimes.values()) {
      await this.deactivateRuntime(runtime);
    }
  }

  // ----------------------------------------------------------------- helpers

  private async auditEvent(
    actor: string,
    action: string,
    target: string,
    result: 'ok' | 'error',
    detail?: string,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.write({
        actor,
        action,
        target,
        result,
        ...(detail ? { detail: detail.slice(0, 300) } : {}),
      });
    } catch (e) {
      this.log?.warn('plugin.audit.failed', { action, error: errorMessage(e) });
    }
  }

  private async fetchText(url: string, maxBytes: number, timeoutMs: number): Promise<string> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new PluginError(400, `invalid URL: ${url}`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new PluginError(400, `unsupported URL protocol: ${parsed.protocol}`);
    }
    let res: HttpResponse;
    try {
      res = await httpRaw({
        url: parsed.toString(),
        method: 'GET',
        headers: { Accept: 'application/json, text/plain, */*', 'User-Agent': 'unidash-plugin-manager/1' },
        timeoutMs,
        maxBytes,
      });
    } catch (e) {
      throw new PluginError(502, `request failed for ${parsed.host}: ${errorMessage(e)}`);
    }
    if (res.status < 200 || res.status >= 300) {
      throw new PluginError(502, `GET ${parsed.origin}${parsed.pathname} returned HTTP ${res.status}`);
    }
    return res.body;
  }

  private async loadRegistry(force: boolean): Promise<RegistryEntry[]> {
    if (!force && this.registryCache && this.registryCache.url === this.registryUrl) {
      return this.registryCache.plugins;
    }
    if (this.registryFetch) {
      // A concurrent non-forced caller can reuse an in-flight refresh.
      return this.registryFetch;
    }
    const task = (async (): Promise<RegistryEntry[]> => {
      try {
        const text = await this.fetchText(this.registryUrl, MAX_MANIFEST_BYTES, REGISTRY_TIMEOUT_MS);
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          throw new PluginError(502, 'invalid plugin registry: invalid JSON');
        }
        const doc = parseRegistryDocument(parsed);
        const cache: RegistryCache = {
          url: this.registryUrl,
          fetchedAt: new Date().toISOString(),
          plugins: doc.plugins,
        };
        this.registryCache = cache;
        this.registryError = null;
        try {
          await writeJsonAtomic(this.registryCacheFile, cache, 0o600);
        } catch (e) {
          this.log?.warn('plugin.registry.cache_write_failed', { error: errorMessage(e) });
        }
        return doc.plugins;
      } catch (e) {
        this.registryError = errorMessage(e);
        throw e instanceof PluginError ? e : new PluginError(502, `plugin registry fetch failed: ${errorMessage(e)}`);
      }
    })();
    this.registryFetch = task;
    try {
      return await task;
    } finally {
      if (this.registryFetch === task) this.registryFetch = null;
    }
  }

  /** Refresh the catalog from the registry. Errors are reported in the listing, not thrown. */
  async refreshRegistry(actor = 'api'): Promise<PluginsListing> {
    await this.init();
    try {
      await this.loadRegistry(true);
      await this.auditEvent(actor, 'plugin.registry.refresh', this.registryUrl, 'ok');
    } catch (e) {
      await this.auditEvent(actor, 'plugin.registry.refresh', this.registryUrl, 'error', errorMessage(e));
    }
    return this.buildListing();
  }

  // ------------------------------------------------------------- config

  private resolveConfig(record: InstalledPluginRecord): ResolvedConfig {
    const fields = record.manifest.config ?? [];
    const stored = this.configs[record.id] ?? {};
    const effective: Record<string, unknown> = {};
    const values: Record<string, unknown> = {};
    const secretsSet: Record<string, boolean> = {};
    const missing: string[] = [];

    for (const field of fields) {
      let value: unknown;
      const raw = stored[field.key];
      let fromEnv = false;
      if (field.type === 'secret') {
        if (typeof raw === 'string' && raw.length > 0) value = raw;
        else if (field.env && this.env[field.env] && this.env[field.env]!.length > 0) {
          value = this.env[field.env]!;
          fromEnv = true;
        }
        secretsSet[field.key] = value !== undefined;
      } else {
        if (raw !== undefined && raw !== null && raw !== '') value = raw;
        else if (field.env && this.env[field.env] && this.env[field.env]!.trim().length > 0) {
          value = this.env[field.env]!;
          fromEnv = true;
        } else if (field.default !== undefined) value = field.default;
        if (fromEnv && value !== undefined) {
          try {
            value = coerceStoredValue(field, value, `config.${field.key}`);
          } catch {
            value = undefined;
          }
        }
      }

      if (value !== undefined) {
        effective[field.key] = value;
        if (field.type !== 'secret') values[field.key] = value;
      }
      const isMissing =
        field.required === true &&
        (value === undefined || (typeof value === 'string' && value.trim().length === 0));
      if (isMissing) missing.push(field.key);
    }

    return {
      effective,
      summary: { values, secretsSet, missing, configured: missing.length === 0 },
    };
  }

  private validateConfigInput(record: InstalledPluginRecord, input: unknown): Record<string, unknown> {
    if (!isRecord(input)) throw new PluginError(400, 'config must be a JSON object');
    const fields = new Map((record.manifest.config ?? []).map((field) => [field.key, field]));
    const existing = { ...(this.configs[record.id] ?? {}) };
    for (const [key, raw] of Object.entries(input)) {
      if (!PLUGIN_CONFIG_KEY_PATTERN.test(key)) throw new PluginError(400, `invalid config key: ${key}`);
      const field = fields.get(key);
      if (!field) throw new PluginError(400, `unknown config key for plugin ${record.id}: ${key}`);
      if (field.type === 'secret') {
        if (raw === undefined || raw === null || raw === '') continue; // empty secret keeps the stored value
        existing[key] = coerceStoredValue(field, raw, `config.${key}`) as string;
        continue;
      }
      if (raw === undefined || raw === null || raw === '') {
        delete existing[key];
        continue;
      }
      const coerced = coerceStoredValue(field, raw, `config.${key}`);
      if (coerced === '') delete existing[key];
      else existing[key] = coerced;
    }
    return existing;
  }

  // ------------------------------------------------------------- runtime

  private deactivateRuntime(runtime: RuntimeEntry): Promise<void> {
    const deactivate = runtime.activation?.deactivate;
    if (!deactivate) return Promise.resolve();
    return Promise.resolve()
      .then(() => deactivate())
      .catch((e: unknown) => {
        this.log?.warn('plugin.deactivate.failed', { plugin: runtime.record.id, error: errorMessage(e) });
      });
  }

  private createContext(record: InstalledPluginRecord, config: Record<string, unknown>, dir: string): PluginContext {
    const pluginId = record.id;
    const stateFile = join(this.stateDir, `${pluginId}.json`);
    const insecureTls = config.insecureTls === true;
    const log: Logger = {
      debug: (msg, fields) => this.log?.debug(msg, { plugin: pluginId, ...fields }),
      info: (msg, fields) => this.log?.info(msg, { plugin: pluginId, ...fields }),
      warn: (msg, fields) => this.log?.warn(msg, { plugin: pluginId, ...fields }),
      error: (msg, fields) => this.log?.error(msg, { plugin: pluginId, ...fields }),
    };
    return {
      plugin: { id: pluginId, version: record.version, dataDir: dir },
      config,
      http: createPluginHttp(insecureTls),
      log,
      state: {
        async read<T = unknown>(): Promise<T | null> {
          try {
            return (await readJsonIfExists(stateFile)) as T | null;
          } catch {
            return null;
          }
        },
        async write(value: unknown): Promise<void> {
          await writeJsonAtomic(stateFile, value, 0o600);
        },
      },
      audit: async (action, target, result, detail) => {
        await this.auditEvent(`plugin:${pluginId}`, action, target, result, detail);
      },
    };
  }

  private async activateRecord(record: InstalledPluginRecord): Promise<RuntimeEntry> {
    const config = this.resolveConfig(record);
    if (!config.summary.configured) {
      return { record, config, activation: null, active: false };
    }
    const dir = resolveInside(this.pluginsDir, `${record.id}/${record.version}`);
    try {
      const entryPath = resolveInside(dir, safeRelativePath(record.manifest.entry, 'entry'));
      if (!existsSync(entryPath)) {
        throw new Error(`plugin entry not found: ${record.manifest.entry}`);
      }
      this.reloadSeq += 1;
      const importUrl = `${pathToFileURL(entryPath).href}?v=${encodeURIComponent(record.installedAt)}&r=${this.reloadSeq}`;
      const loaded = (await import(importUrl)) as Record<string, unknown>;
      const defaultExport = loaded.default;
      const candidate: unknown =
        isRecord(defaultExport) && typeof defaultExport.activate === 'function'
          ? defaultExport
          : loaded;
      if (!isRecord(candidate) || typeof candidate.activate !== 'function') {
        throw new Error('plugin entry must export { activate(context) }');
      }
      const module = candidate as unknown as PluginModule;
      const context = this.createContext(record, config.effective, dir);
      const activation = await module.activate(context);
      if (!isRecord(activation)) throw new Error('plugin activate() must return an object');
      return {
        record,
        config,
        activation: activation as PluginActivation,
        active: true,
      };
    } catch (e) {
      this.log?.warn('plugin.activate.failed', { plugin: record.id, version: record.version, error: errorMessage(e) });
      return {
        record,
        config,
        activation: null,
        active: false,
        error: errorMessage(e),
      };
    }
  }

  private async reloadRecord(record: InstalledPluginRecord): Promise<RuntimeEntry> {
    const previous = this.runtimes.get(record.id);
    if (previous) await this.deactivateRuntime(previous);
    const runtime = await this.activateRecord(record);
    this.runtimes.set(record.id, runtime);
    return runtime;
  }

  async refreshHealth(): Promise<void> {
    await this.init();
    return this.refreshHealthInternal();
  }

  private async refreshHealthInternal(): Promise<void> {
    if (this.healthFetch) return this.healthFetch;
    const task = (async () => {
      const checkedAt = new Date().toISOString();
      const entries = await Promise.all(
        [...this.records.values()].map(async (record): Promise<[string, PluginHealth]> => {
          const runtime = this.runtimes.get(record.id);
          if (!runtime) return [record.id, { state: 'down', detail: 'Plugin is not loaded', checkedAt }];
          if (!runtime.config.summary.configured) {
            const missing = runtime.config.summary.missing.join(', ');
            return [record.id, { state: 'disabled', detail: `Needs configuration: ${missing}`, checkedAt }];
          }
          if (!runtime.active || !runtime.activation) {
            return [record.id, { state: 'down', detail: runtime.error ?? 'Plugin is not active', checkedAt }];
          }
          if (!runtime.activation.health) {
            return [record.id, { state: 'ok', detail: `Loaded v${record.version}`, checkedAt }];
          }
          try {
            const result = await withTimeout(
              Promise.resolve(runtime.activation.health()),
              HEALTH_TIMEOUT_MS,
              `${record.id} health check`,
            );
            if (!isRecord(result) || !['ok', 'degraded', 'down'].includes(String(result.state))) {
              throw new Error('health() must return { state: "ok" | "degraded" | "down", detail? }');
            }
            const health = result as PluginHealthResult;
            return [
              record.id,
              { state: health.state, detail: health.detail ?? `Loaded v${record.version}`, checkedAt },
            ];
          } catch (e) {
            return [record.id, { state: 'down', detail: errorMessage(e), checkedAt }];
          }
        }),
      );
      const next = new Map<string, PluginHealth>(entries);
      // Keep only entries for still-installed plugins.
      for (const id of [...this.health.keys()]) {
        if (!this.records.has(id)) this.health.delete(id);
      }
      for (const [id, health] of next) this.health.set(id, health);
      this.healthCheckedAt = Date.now();
    })();
    this.healthFetch = task;
    try {
      await task;
    } finally {
      if (this.healthFetch === task) this.healthFetch = null;
    }
  }

  private async ensureFreshHealth(): Promise<void> {
    if (this.healthCheckedAt === 0 || Date.now() - this.healthCheckedAt > HEALTH_FRESH_MS) {
      await this.refreshHealthInternal();
    }
  }

  private buildListing(): PluginsListing {
    const registryPlugins: RegistryPluginInfo[] = (this.registryCache?.plugins ?? []).map((entry) => {
      const installed = this.records.get(entry.id);
      return {
        ...entry,
        ...(installed ? { installedVersion: installed.version } : {}),
        ...(installed && installed.version !== entry.version ? { updateAvailable: true } : {}),
      };
    });
    const registry: RegistrySummary = {
      url: this.registryUrl,
      ...(this.registryCache?.fetchedAt ? { fetchedAt: this.registryCache.fetchedAt } : {}),
      ...(this.registryError ? { error: this.registryError } : {}),
      plugins: registryPlugins,
    };

    const installed: InstalledPluginInfo[] = [...this.records.values()]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((record) => {
        const runtime = this.runtimes.get(record.id);
        const config = runtime?.config.summary ?? this.resolveConfig(record).summary;
        return {
          id: record.id,
          version: record.version,
          name: record.manifest.name,
          description: record.manifest.description,
          author: record.manifest.author,
          ...(record.manifest.license ? { license: record.manifest.license } : {}),
          ...(record.manifest.homepage ? { homepage: record.manifest.homepage } : {}),
          ...(record.manifest.categories ? { categories: record.manifest.categories } : {}),
          installedAt: record.installedAt,
          manifestUrl: record.manifestUrl,
          manifest: record.manifest,
          active: runtime?.active ?? false,
          ...(runtime?.error ? { error: runtime.error } : {}),
          health: this.health.get(record.id) ?? null,
          config,
        };
      });

    return {
      apiVersion: PLUGIN_API_VERSION,
      unidashVersion: this.currentVersion,
      registry,
      installed,
    };
  }

  // ------------------------------------------------------------- public API

  async list(): Promise<PluginsListing> {
    await this.init();
    if (!this.registryCache) {
      try {
        await this.loadRegistry(false);
      } catch {
        // the error is stored in registryError and returned in the listing
      }
    }
    await this.ensureFreshHealth();
    return this.buildListing();
  }

  async install(id: string, actor = 'api'): Promise<PluginsListing> {
    await this.init();
    const pluginId = id.trim();
    if (!PLUGIN_ID_PATTERN.test(pluginId)) throw new PluginError(400, 'invalid plugin id');
    try {
      let entries: RegistryEntry[];
      try {
        entries = await this.loadRegistry(false);
      } catch {
        entries = await this.loadRegistry(true);
      }
      let entry = entries.find((item) => item.id === pluginId);
      if (!entry) {
        const refreshed = await this.loadRegistry(true);
        entry = refreshed.find((item) => item.id === pluginId);
      }
      if (!entry) throw new PluginError(404, `plugin not found in registry: ${pluginId}`);

      const manifestUrl = new URL(entry.manifestUrl, this.registryUrl).toString();
      normalizeUrl(manifestUrl, 'manifestUrl');
      const manifestText = await this.fetchText(manifestUrl, MAX_MANIFEST_BYTES, FILE_TIMEOUT_MS);
      let rawManifest: unknown;
      try {
        rawManifest = JSON.parse(manifestText);
      } catch {
        throw new PluginError(502, `plugin manifest at ${manifestUrl} is not valid JSON`);
      }
      const manifest = parsePluginManifest(rawManifest);
      if (manifest.id !== pluginId) {
        throw new PluginError(422, `manifest id "${manifest.id}" does not match registry id "${pluginId}"`);
      }
      if (manifest.version !== entry.version) {
        throw new PluginError(502, `registry version ${entry.version} does not match manifest version ${manifest.version}`);
      }
      assertPluginCompatible(manifest, this.currentVersion);

      const contents = new Map<string, string>();
      let totalBytes = 0;
      for (const file of manifest.files) {
        const fileUrl = new URL(file.path, manifestUrl).toString();
        const body = await this.fetchText(fileUrl, MAX_FILE_BYTES, FILE_TIMEOUT_MS);
        const bytes = Buffer.byteLength(body, 'utf8');
        totalBytes += bytes;
        if (totalBytes > MAX_TOTAL_BYTES) throw new PluginError(413, 'plugin package is too large');
        const digest = createHash('sha256').update(body, 'utf8').digest('hex');
        if (digest !== file.sha256) {
          throw new PluginError(502, `checksum mismatch for ${file.path}`);
        }
        contents.set(file.path, body);
      }

      const previousRecord = this.records.get(pluginId) ?? null;
      const versionDir = resolveInside(this.pluginsDir, `${pluginId}/${manifest.version}`);
      const tempDir = resolveInside(this.pluginsDir, `.tmp/${pluginId}-${randomUUID()}`);
      await mkdir(tempDir, { recursive: true });
      try {
        for (const [filePath, body] of contents) {
          const target = resolveInside(tempDir, filePath);
          await mkdir(dirname(target), { recursive: true });
          await writeFile(target, body, { encoding: 'utf8', mode: 0o644 });
        }
        await writeFile(join(tempDir, 'unidash-plugin.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

        const previousRuntime = this.runtimes.get(pluginId);
        if (previousRuntime) await this.deactivateRuntime(previousRuntime);
        await rm(versionDir, { recursive: true, force: true });
        await mkdir(dirname(versionDir), { recursive: true });
        await rename(tempDir, versionDir);

        const record: InstalledPluginRecord = {
          id: pluginId,
          version: manifest.version,
          manifestUrl,
          installedAt: new Date().toISOString(),
          manifest,
        };
        this.records.set(pluginId, record);
        const runtime = await this.activateRecord(record);
        this.runtimes.set(pluginId, runtime);
        if (runtime.error) {
          // Roll back to the previous installation when activation fails.
          if (previousRecord) {
            this.records.set(pluginId, previousRecord);
            const restored = await this.activateRecord(previousRecord);
            this.runtimes.set(pluginId, restored);
          } else {
            this.records.delete(pluginId);
            this.runtimes.delete(pluginId);
            await rm(versionDir, { recursive: true, force: true });
          }
          throw new PluginError(500, `plugin failed to activate: ${runtime.error}`);
        }

        await this.persistInstalled();
        // Remove other versions of this plugin after a successful install.
        const pluginRoot = resolveInside(this.pluginsDir, pluginId);
        try {
          for (const child of await readdir(pluginRoot)) {
            if (child !== manifest.version) await rm(join(pluginRoot, child), { recursive: true, force: true });
          }
        } catch {
          // best effort cleanup
        }
        this.healthCheckedAt = 0;
        await this.refreshHealthInternal();
        await this.auditEvent(actor, 'plugin.install', pluginId, 'ok', `v${manifest.version}`);
        return this.buildListing();
      } catch (e) {
        await rm(tempDir, { recursive: true, force: true });
        throw e;
      }
    } catch (e) {
      await this.auditEvent(actor, 'plugin.install', pluginId, 'error', errorMessage(e));
      throw e;
    }
  }

  async uninstall(id: string, actor = 'api'): Promise<PluginsListing> {
    await this.init();
    const record = this.records.get(id);
    if (!record) throw new PluginError(404, `plugin not installed: ${id}`);
    try {
      const runtime = this.runtimes.get(id);
      if (runtime) await this.deactivateRuntime(runtime);
      this.runtimes.delete(id);
      this.records.delete(id);
      this.health.delete(id);
      delete this.configs[id];
      await rm(resolveInside(this.pluginsDir, id), { recursive: true, force: true });
      await rm(join(this.stateDir, `${id}.json`), { force: true });
      await this.persistInstalled();
      await this.persistConfig();
      this.healthCheckedAt = 0;
      await this.auditEvent(actor, 'plugin.uninstall', id, 'ok');
      return await this.list();
    } catch (e) {
      await this.auditEvent(actor, 'plugin.uninstall', id, 'error', errorMessage(e));
      throw e;
    }
  }

  async setConfig(id: string, input: unknown, actor = 'api'): Promise<PluginsListing> {
    await this.init();
    const record = this.records.get(id);
    if (!record) throw new PluginError(404, `plugin not installed: ${id}`);
    try {
      const merged = this.validateConfigInput(record, input);
      this.configs[id] = merged;
      await this.persistConfig();
      const runtime = await this.reloadRecord(record);
      if (runtime.error) {
        await this.auditEvent(actor, 'plugin.config.set', id, 'error', runtime.error);
        throw new PluginError(500, `plugin failed to activate: ${runtime.error}`);
      }
      this.healthCheckedAt = 0;
      await this.refreshHealthInternal();
      await this.auditEvent(actor, 'plugin.config.set', id, 'ok');
      return this.buildListing();
    } catch (e) {
      if (!(e instanceof PluginError && e.status === 500)) {
        await this.auditEvent(actor, 'plugin.config.set', id, 'error', errorMessage(e));
      }
      throw e;
    }
  }

  async callTool(
    id: string,
    toolName: string,
    rawArgs: unknown,
    options: { actor?: string } = {},
  ): Promise<unknown> {
    await this.init();
    const actor = options.actor ?? 'api';
    const tool = this.records.get(id)?.manifest.tools?.find((item) => item.name === toolName);
    if (!tool) throw new PluginError(404, `unknown plugin tool: ${id}.${toolName}`);

    const args =
      rawArgs === undefined || rawArgs === null
        ? {}
        : isRecord(rawArgs)
          ? rawArgs
          : (() => {
              throw new PluginError(400, 'tool arguments must be a JSON object');
            })();

    try {
      validateToolArguments(tool.inputSchema, args);
      const runtime = this.runtimes.get(id);
      if (!runtime) throw new PluginError(404, `plugin not installed: ${id}`);
      if (!runtime.config.summary.configured) {
        throw new PluginError(409, `plugin ${id} is not configured: missing ${runtime.config.summary.missing.join(', ')}`);
      }
      if (!runtime.active || !runtime.activation) {
        throw new PluginError(503, `plugin ${id} is not active: ${runtime.error ?? 'unknown error'}`);
      }
      const handler = runtime.activation.tools?.[toolName];
      if (typeof handler !== 'function') {
        throw new PluginError(501, `plugin ${id} does not implement tool "${toolName}"`);
      }
      const timeoutMs = tool.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
      const result = await withTimeout(
        Promise.resolve().then(() => handler(args)),
        timeoutMs,
        `${id}.${toolName}`,
      );
      await this.auditEvent(actor, 'plugin.tool.call', `${id}.${toolName}`, 'ok');
      return result;
    } catch (e) {
      const message = errorMessage(e);
      await this.auditEvent(actor, 'plugin.tool.call', `${id}.${toolName}`, 'error', message);
      if (e instanceof PluginError) throw e;
      this.log?.warn('plugin.tool.failed', { plugin: id, tool: toolName, error: message });
      throw new PluginError(502, `plugin tool failed: ${message}`);
    }
  }

  /** Tools exposed to the MCP server by currently active plugins. */
  mcpTools(): PluginMcpTool[] {
    const out: PluginMcpTool[] = [];
    for (const runtime of this.runtimes.values()) {
      if (!runtime.active || !runtime.activation) continue;
      const idPart = runtime.record.id.replace(/-/g, '_');
      for (const tool of runtime.record.manifest.tools ?? []) {
        if (!PLUGIN_TOOL_PATTERN.test(tool.name)) continue;
        out.push({
          name: `plugin_${idPart}_${tool.name}`,
          pluginId: runtime.record.id,
          tool: tool.name,
          title: `${runtime.record.manifest.name}: ${tool.title}`,
          description: `[${runtime.record.manifest.name} plugin] ${tool.description}`,
          inputSchema: tool.inputSchema,
          write: tool.write === true,
        });
      }
    }
    return out;
  }

  findMcpTool(name: string): PluginMcpTool | undefined {
    return this.mcpTools().find((tool) => tool.name === name);
  }

  private async persistInstalled(): Promise<void> {
    const file: InstalledFile = {
      schemaVersion: 1,
      plugins: [...this.records.values()],
    };
    await writeJsonAtomic(this.installedFile, file, 0o600);
  }

  private async persistConfig(): Promise<void> {
    await writeJsonAtomic(this.configFile, this.configs, 0o600);
  }
}
