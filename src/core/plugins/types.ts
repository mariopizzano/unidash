import type { AuditLog } from '../audit.js';
import type { Logger } from '../logger.js';

export const PLUGIN_API_VERSION = 1;
export const UNIDASH_VERSION = '0.4.0';
export const DEFAULT_PLUGIN_REGISTRY_URL =
  'https://raw.githubusercontent.com/mariopizzano/unidash/main/plugins/registry.json';

export const PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
export const PLUGIN_TOOL_PATTERN = /^[a-z][a-z0-9_]{0,40}$/;
export const PLUGIN_CONFIG_KEY_PATTERN = /^[a-z][a-zA-Z0-9_]{0,40}$/;
export const PLUGIN_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export type PluginHealthState = 'ok' | 'degraded' | 'down' | 'disabled';

export interface PluginHealth {
  state: PluginHealthState;
  detail: string;
  checkedAt: string;
}

export type PluginConfigType = 'string' | 'url' | 'secret' | 'number' | 'boolean' | 'select';
export const PLUGIN_CONFIG_TYPES: readonly PluginConfigType[] = [
  'string',
  'url',
  'secret',
  'number',
  'boolean',
  'select',
];

export interface PluginConfigOption {
  label: string;
  value: string;
}

export interface PluginConfigField {
  key: string;
  label: string;
  type: PluginConfigType;
  required?: boolean;
  default?: string | number | boolean;
  help?: string;
  placeholder?: string;
  options?: PluginConfigOption[];
  /** environment variable used as fallback when the field is not stored in the dashboard */
  env?: string;
}

export interface PluginToolManifest {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  write?: boolean;
  timeoutMs?: number;
}

export type PluginUiFormat =
  | 'text'
  | 'number'
  | 'bytes'
  | 'percent'
  | 'datetime'
  | 'duration'
  | 'code'
  | 'badge';

export interface PluginUiSource {
  id: string;
  tool: string;
  args?: Record<string, unknown>;
}

export interface PluginUiStatItem {
  label: string;
  path: string;
  source?: string;
  format?: Exclude<PluginUiFormat, 'badge'>;
  tone?: 'ok' | 'warn' | 'danger' | 'idle';
  toneMap?: Record<string, string>;
}

export interface PluginUiColumn {
  key: string;
  label: string;
  format?: PluginUiFormat;
  toneMap?: Record<string, string>;
}

export interface PluginUiFormField {
  key: string;
  label: string;
  type: 'string' | 'password' | 'number' | 'boolean' | 'select';
  required?: boolean;
  placeholder?: string;
  help?: string;
  options?: PluginConfigOption[];
  default?: string | number | boolean;
}

export interface PluginUiStatsWidget {
  type: 'stats';
  title?: string;
  source?: string;
  items: PluginUiStatItem[];
}

export interface PluginUiTableWidget {
  type: 'table';
  title?: string;
  source: string;
  path?: string;
  columns: PluginUiColumn[];
}

export interface PluginUiFormWidget {
  type: 'form';
  title: string;
  description?: string;
  tool: string;
  submitLabel?: string;
  confirm?: string;
  fields: PluginUiFormField[];
}

export interface PluginUiTextWidget {
  type: 'text';
  title?: string;
  content: string;
}

export interface PluginUiJsonWidget {
  type: 'json';
  title?: string;
  source?: string;
  path?: string;
}

export type PluginUiWidget =
  | PluginUiStatsWidget
  | PluginUiTableWidget
  | PluginUiFormWidget
  | PluginUiTextWidget
  | PluginUiJsonWidget;

export interface PluginUiTab {
  id: string;
  title: string;
  description?: string;
  sources?: PluginUiSource[];
  widgets: PluginUiWidget[];
}

export interface PluginUiManifest {
  tabs?: PluginUiTab[];
}

export interface PluginFileManifest {
  path: string;
  sha256: string;
}

export interface PluginCompatibility {
  pluginApi: number;
  /** minimum unidash version, for example ">=0.4.0" */
  unidash?: string;
}

export interface PluginManifest {
  schemaVersion: 1;
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  license?: string;
  homepage?: string;
  icon?: string;
  categories?: string[];
  keywords?: string[];
  compatibility: PluginCompatibility;
  entry: string;
  files: PluginFileManifest[];
  config?: PluginConfigField[];
  tools?: PluginToolManifest[];
  ui?: PluginUiManifest;
}

export interface RegistryEntry {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  categories?: string[];
  manifestUrl: string;
}

export interface RegistryDocument {
  schemaVersion: 1;
  updatedAt?: string;
  plugins: RegistryEntry[];
}

export interface InstalledPluginRecord {
  id: string;
  version: string;
  manifestUrl: string;
  installedAt: string;
  manifest: PluginManifest;
}

export interface PluginStateStore {
  read<T = unknown>(): Promise<T | null>;
  write(value: unknown): Promise<void>;
}

export interface PluginAuditFn {
  (action: string, target: string, result: 'ok' | 'error', detail?: string): Promise<void>;
}

export interface PluginHttpRequestOptions {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  query?: Record<string, string | number | boolean | undefined>;
  body?: string;
  /** JSON request body; sets Content-Type when not already provided */
  json?: unknown;
  timeoutMs?: number;
  maxBytes?: number;
  insecureTls?: boolean;
}

export interface PluginHttpResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

export interface PluginHttpClient {
  /** Raw request; never throws on HTTP 4xx/5xx. */
  raw(options: PluginHttpRequestOptions): Promise<PluginHttpResponse>;
  /** Parsed JSON response; throws on non-2xx or invalid JSON. */
  json<T = unknown>(options: PluginHttpRequestOptions): Promise<T>;
  /** Text response; throws on non-2xx. */
  text(options: PluginHttpRequestOptions): Promise<string>;
}

export interface PluginContext {
  plugin: {
    id: string;
    version: string;
    dataDir: string;
  };
  /** Effective configuration with defaults and environment fallbacks applied. */
  config: Record<string, unknown>;
  http: PluginHttpClient;
  log: Logger;
  state: PluginStateStore;
  audit: PluginAuditFn;
}

export type PluginToolHandler = (args: Record<string, unknown>) => Promise<unknown> | unknown;

export interface PluginHealthResult {
  state: Exclude<PluginHealthState, 'disabled'>;
  detail?: string;
}

export interface PluginActivation {
  tools?: Record<string, PluginToolHandler>;
  health?: () => Promise<PluginHealthResult> | PluginHealthResult;
  deactivate?: () => Promise<void> | void;
}

export interface PluginModule {
  activate(context: PluginContext): Promise<PluginActivation> | PluginActivation;
}

export interface PluginConfigSummary {
  values: Record<string, unknown>;
  secretsSet: Record<string, boolean>;
  missing: string[];
  configured: boolean;
}

export interface InstalledPluginInfo {
  id: string;
  version: string;
  name: string;
  description: string;
  author: string;
  license?: string;
  homepage?: string;
  categories?: string[];
  installedAt: string;
  manifestUrl: string;
  manifest: PluginManifest;
  active: boolean;
  error?: string;
  health: PluginHealth | null;
  config: PluginConfigSummary;
}

export interface RegistryPluginInfo extends RegistryEntry {
  installedVersion?: string;
  updateAvailable?: boolean;
}

export interface RegistrySummary {
  url: string;
  fetchedAt?: string;
  error?: string;
  plugins: RegistryPluginInfo[];
}

export interface PluginsListing {
  apiVersion: number;
  unidashVersion: string;
  registry: RegistrySummary;
  installed: InstalledPluginInfo[];
}

export interface PluginMcpTool {
  /** MCP-safe unique name, e.g. plugin_uptime_kuma_overview */
  name: string;
  pluginId: string;
  tool: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  write: boolean;
}

export class PluginError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'PluginError';
  }
}

export interface PluginServiceOptions {
  dataDir: string;
  registryUrl?: string;
  audit?: AuditLog;
  log?: Logger;
  env?: NodeJS.ProcessEnv;
  currentVersion?: string;
}
