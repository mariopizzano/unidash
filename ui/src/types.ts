/**
 * DTOs of the unidash API v2. These mirror docs/openapi.yaml and
 * src/core/types.ts; nothing here adds a field the backend does not send.
 */

export type ProviderType = 'pve' | 'pbs' | 'ssh-host';

export type ResourceKind = 'node' | 'ct' | 'vm' | 'datastore' | 'host' | 'container';

export type ResourceStatus = 'running' | 'stopped' | 'paused' | 'unknown' | 'error';

export type CoverageState = 'redundant' | 'single' | 'stale' | 'missing';

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export type ProviderState = 'ok' | 'degraded' | 'down' | 'disabled';

export interface Usage {
  used: number;
  max: number;
}

export interface Address {
  label: string;
  value: string;
}

export interface GuestOverlay {
  role?: string;
  ports?: string[];
  notes?: string;
  addresses?: Address[];
  managed?: boolean;
}

export type VerifyState = 'ok' | 'failed' | 'unknown';

export interface BackupStateSource {
  key: string;
  label: string;
  failureDomain: string;
  copies: number;
  lastAt: number | null;
  fresh: boolean;
  verifyState?: VerifyState;
}

export interface BackupState {
  state: CoverageState;
  domains: string[];
  sources: BackupStateSource[];
  newestAt: number | null;
}

export interface Resource {
  uid: string;
  source: string;
  sourceType: ProviderType;
  kind: ResourceKind;
  name: string;
  status: ResourceStatus;
  node?: string;
  vmid?: number;
  guestUid?: string;
  tags: string[];
  cpu?: Usage;
  mem?: Usage;
  disk?: Usage;
  uptime?: number;
  template?: boolean;
  content?: string[];
  addresses?: Address[];
  backup?: BackupState;
  overlay?: GuestOverlay;
  stale?: boolean;
}

export interface Task {
  id: string;
  provider: string;
  sourceType: ProviderType;
  node?: string;
  type: string;
  status: 'ok' | 'error' | 'running' | 'unknown';
  startedAt: number | null;
  endedAt: number | null;
  user?: string;
  vmid?: number;
  summary?: string;
}

export interface Health {
  source: string;
  type: ProviderType;
  state: ProviderState;
  configured: boolean;
  required: boolean;
  detail: string;
  version?: string;
  latencyMs?: number;
  checkedAt: string;
  lastOkAt?: string;
  stale: boolean;
  ageSeconds?: number;
}

export interface Finding {
  id: string;
  code: string;
  severity: Severity;
  title: string;
  text: string;
  params: Record<string, unknown>;
  refs: string[];
}

export interface CoverageCounts {
  redundant: number;
  single: number;
  stale: number;
  missing: number;
}

export interface BackupUsage {
  source: string;
  label: string;
  used: number;
  total: number;
  pct: number;
}

export interface SnapshotStats {
  guests: number;
  ct: number;
  vm: number;
  running: number;
  stopped: number;
  coverage: CoverageCounts;
  tasksFailed24h: number;
  backupUsage: BackupUsage[];
}

export interface SourceSummary {
  id: string;
  type: ProviderType;
  state: ProviderState;
  required: boolean;
}

export interface OrphanSnapshot {
  source: string;
  sourceKey: string;
  datastore: string;
  vmid: number;
  copies: number;
  lastAt: number | null;
}

export interface Snapshot {
  schemaVersion: 2;
  generatedAt: string;
  partial: boolean;
  health: Record<string, Health>;
  sources: SourceSummary[];
  resources: Resource[];
  tasks: Task[];
  findings: Finding[];
  orphans: OrphanSnapshot[];
  stats: SnapshotStats;
}

export interface HealthResponse {
  status: 'starting' | 'ok' | 'degraded' | 'down';
  uptimeSeconds: number;
  lastSnapshot: string | null;
  partial: boolean;
  providers: Record<string, Health>;
}

/** GET /api/v1/sources */
export interface SourceRow {
  id: string;
  type: ProviderType;
  state: ProviderState;
  configured?: boolean;
  required: boolean;
  detail?: string;
  version?: string;
  latencyMs?: number;
  checkedAt?: string;
  lastOkAt?: string;
  stale?: boolean;
  ageSeconds?: number;
}

export interface SourcesResponse {
  generatedAt: string;
  schemaVersion: number;
  sources: SourceRow[];
}

/** GET /api/v1/coverage */
export interface CoverageGuest {
  uid: string;
  source: string;
  vmid?: number;
  name: string;
  kind: ResourceKind;
  status: ResourceStatus;
  backup: BackupState;
  role?: string;
}

export interface CoverageResponse {
  generatedAt: string;
  total: number;
  redundant: number;
  single: number;
  stale: number;
  missing: number;
  guests: CoverageGuest[];
}

export interface TasksResponse {
  generatedAt: string;
  tasks: Task[];
}

export interface FindingsResponse {
  generatedAt: string;
  findings: Finding[];
}

export interface AuditEvent {
  ts: string;
  actor: string;
  action: string;
  target?: string;
  result: 'ok' | 'error';
  detail?: string;
}

export interface AuditResponse {
  events: AuditEvent[];
}

export interface RetentionGuestSource {
  key: string;
  label: string;
  failureDomain: string;
  copies: number;
  lastAt: number | null;
  fresh: boolean;
  verifyState?: VerifyState;
}

export interface RetentionGuest {
  uid: string;
  source: string;
  vmid: number | null;
  name: string;
  kind: string;
  status: string;
  state: CoverageState;
  newestAt: number | null;
  ageDays: number | null;
  copies: { total: number; fresh: number };
  sources: RetentionGuestSource[];
  verifyState?: VerifyState;
}

export interface RetentionSource {
  key: string;
  label: string;
  failureDomain: string;
  guests: number;
  copies: number;
  lastAt: number | null;
}

export interface RetentionReport {
  generatedAt: string;
  policy: { maxAgeDays: number; minFailureDomains: number };
  summary: CoverageCounts & {
    guests: number;
    oldestAgeDays: number | null;
    newestAgeDays: number | null;
    orphans: number;
  };
  guests: RetentionGuest[];
  sources: RetentionSource[];
  datastores: BackupUsage[];
}

export type JobType = 'backup-missing';
export type JobState = 'pending' | 'running' | 'succeeded' | 'partial' | 'failed' | 'expired';
export type JobTargetStatus =
  | 'pending'
  | 'backing-up'
  | 'verifying'
  | 'backed-up'
  | 'verified'
  | 'failed'
  | 'skipped';

export interface CoverageLink {
  pve: string;
  pbs: string;
  datastores?: string[];
}

export interface JobTarget {
  uid: string;
  vmid: number;
  name: string;
  kind: 'ct' | 'vm';
  backupState: 'missing' | 'stale';
  status: JobTargetStatus;
  actionId?: string;
  verifyActionId?: string;
  upid?: string;
  error?: string;
}

export interface JobDryRun {
  summary: string;
  link: CoverageLink;
  storage: string;
  pbsDatastore?: string;
  verify: boolean;
  targets: JobTarget[];
  effects: string[];
  warnings: string[];
  willOverwrite: string[];
}

export interface JobResult {
  backedUp: number;
  verified: number;
  failed: number;
  skipped: number;
}

export interface JobRecord {
  id: string;
  type: JobType;
  state: JobState;
  link: CoverageLink;
  storage: string;
  pbsDatastore?: string;
  verify: boolean;
  targets: JobTarget[];
  dryRun: JobDryRun;
  createdAt: string;
  expiresAt: string;
  confirmExpiresAt: string;
  startedAt?: string;
  endedAt?: string;
  result?: JobResult;
}

export interface JobsResponse {
  jobs: JobRecord[];
}

export type ActionType =
  | 'vzdump'
  | 'start'
  | 'shutdown'
  | 'stop'
  | 'reboot'
  | 'pbs-verify'
  | 'pbs-forget'
  | 'docker-start'
  | 'docker-stop'
  | 'docker-restart'
  | 'task-stop'
  | 'snapshot-create'
  | 'snapshot-delete'
  | 'snapshot-rollback'
  | 'ct-create'
  | 'ct-delete'
  | 'vm-create'
  | 'vm-delete'
  | 'restore-ct'
  | 'restore-vm'
  | 'pbs-prune'
  | 'pbs-gc'
  | 'pbs-prune-store'
  | 'pbs-store-create'
  | 'pbs-store-update'
  | 'pbs-store-delete';

export interface ActionCapability {
  action: ActionType;
  allowed: boolean;
  reason?: string;
}

export interface Capabilities {
  source: string;
  type: ProviderType;
  readOnlyToken: boolean;
  actions: ActionCapability[];
  checkedAt: string;
  error?: string;
  s3Manage?: { allowed: boolean; reason?: string };
}

export interface CapabilitiesResponse {
  generatedAt: string;
  sources: Capabilities[];
}

export interface ActionParams {
  storage?: string;
  datastore?: string;
  namespace?: string;
  vmid?: number;
  backupType?: 'ct' | 'vm';
  backupTime?: number;
  timeoutSeconds?: number;
  force?: boolean;
  /** docker container name for SSH host actions */
  container?: string;
  /** snapshot name for snapshot-create/delete/rollback */
  snapshotName?: string;
  /** snapshot description for snapshot-create */
  description?: string;
  hostname?: string;
  ostemplate?: string;
  bridge?: string;
  ipv4?: string;
  gateway?: string;
  dns?: string;
  sshKeys?: string;
  node?: string;
  rootfsGb?: number;
  cores?: number;
  memoryMb?: number;
  swapMb?: number;
  unprivileged?: boolean;
  start?: boolean;
  purge?: boolean;
  name?: string;
  diskGb?: number;
  iso?: string;
  backupVolume?: string;
  keepLast?: number;
  keepHourly?: number;
  keepDaily?: number;
  keepWeekly?: number;
  keepMonthly?: number;
  keepYearly?: number;
  maxDepth?: number;
  /** PBS datastore management */
  path?: string;
  comment?: string;
  gcSchedule?: string;
  pruneSchedule?: string;
  verifyNew?: boolean;
  notificationMode?: string;
  notifyUser?: string;
  tuning?: string;
  maintenanceMode?: string | null;
  /** optional clear list for pbs-store-update */
  clear?: string[];
  /** S3 backend for pbs-store-create */
  backendType?: 'local' | 's3';
  s3Endpoint?: string;
  s3Bucket?: string;
  /** pbs-store-delete options */
  destroyData?: boolean;
  keepJobConfigs?: boolean;
}

export interface PbsDedupInfo {
  factor: number;
  logicalBytes: number;
  storedBytes: number;
  savedBytes: number;
  chunks: number;
  gcAt: number | null;
  gcState?: string;
  /** false when no GC has produced usable statistics yet */
  available: boolean;
}

export interface PbsDedupRaw {
  indexDataBytes: number;
  diskBytes: number;
  diskChunks?: number;
  gcAt?: number | null;
  gcState?: string;
  gcDurationMs?: number;
  gcError?: string;
}

export interface PbsStoreInfo {
  store: string;
  uid: string;
  status: ResourceStatus;
  usage: Usage | null;
  dedup: PbsDedupRaw | null;
  backend: { type: 'local' } | { type: 's3'; endpoint: string; bucket: string };
  mountStatus?: string;
  comment?: string;
  gcSchedule?: string;
  verifyNew?: boolean;
  notificationMode?: string;
  notifyUser?: string;
  tuning?: string;
  maintenanceMode?: string | null;
  path?: string;
}

export interface PbsNodeInfo {
  name: string;
  available: boolean;
  reason?: string;
  cpu?: Usage;
  mem?: Usage;
  root?: Usage;
  uptime?: number;
  version?: string;
}

export interface PbsSourceOverview {
  source: string;
  node: PbsNodeInfo;
  stores: PbsStoreInfo[];
  errors?: string[];
}

export interface PbsOverviewResponse {
  generatedAt: string;
  sources: PbsSourceOverview[];
}

export interface PbsS3Endpoint {
  id: string;
  endpoint: string;
  accessKey?: string;
  region?: string;
  port?: number;
  fingerprint?: string;
  pathStyle?: boolean;
  useNodeProxy?: boolean;
  providerQuirks?: string;
  rateIn?: number;
  burstIn?: number;
  rateOut?: number;
  burstOut?: number;
}

export interface PbsS3ListResponse {
  source: string;
  endpoints: PbsS3Endpoint[];
}

export interface PbsS3Input {
  id: string;
  endpoint: string;
  accessKey: string;
  secretKey?: string;
  region?: string;
  port?: number;
  fingerprint?: string;
  pathStyle?: boolean;
  useNodeProxy?: boolean;
}

export interface GuestSnapshot {
  name: string;
  description?: string;
  snaptime?: number;
  parent?: string;
}

export interface ActionTarget {
  uid: string;
  source: string;
  sourceType: ProviderType;
  kind: ResourceKind;
  name: string;
  vmid?: number;
  node?: string;
}

export interface ActionDryRun {
  summary: string;
  target: ActionTarget;
  effects: string[];
  warnings: string[];
  willOverwrite: string[];
}

export type ActionState = 'pending' | 'running' | 'succeeded' | 'failed' | 'expired';

export interface ActionRecord {
  id: string;
  type: ActionType;
  source: string;
  target: ActionTarget;
  params: ActionParams;
  state: ActionState;
  dryRun: ActionDryRun;
  createdAt: string;
  expiresAt: string;
  confirmExpiresAt: string;
  confirmedAt?: string;
  startedAt?: string;
  endedAt?: string;
  upid?: string;
  node?: string;
  result?: string;
  error?: string;
}

export interface ActionCreation {
  action: ActionRecord;
  confirmToken: string;
  confirmExpiresAt: string;
}

export interface AlertDelivery {
  target: string;
  finding: string;
  ok: boolean;
  status?: number;
  error?: string;
}

export interface AlertStatus {
  enabled: boolean;
  minSeverity: Severity;
  repeatHours: number;
  retryMinutes: number;
  targets: { id: string; type: string }[];
  lastRun?: {
    at: string;
    evaluated: number;
    sent: number;
    skipped: number;
    failed: number;
    deliveries: AlertDelivery[];
  };
}

export type ViewName =
  | 'overview'
  | 'guests'
  | 'backup'
  | 'hosts'
  | 'sources'
  | 'jobs'
  | 'retention'
  | 'tasks';

/* ---------------------------------------------------------------- plugins */

export type PluginHealthState = 'ok' | 'degraded' | 'down' | 'disabled';

export interface PluginHealth {
  state: PluginHealthState;
  detail: string;
  checkedAt: string;
}

export interface PluginConfigOption {
  label: string;
  value: string;
}

export interface PluginConfigField {
  key: string;
  label: string;
  type: 'string' | 'url' | 'secret' | 'number' | 'boolean' | 'select';
  required?: boolean;
  default?: string | number | boolean;
  help?: string;
  placeholder?: string;
  options?: PluginConfigOption[];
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

export type PluginUiWidget =
  | { type: 'stats'; title?: string; source?: string; items: PluginUiStatItem[] }
  | { type: 'table'; title?: string; source: string; path?: string; columns: PluginUiColumn[] }
  | {
      type: 'form';
      title: string;
      description?: string;
      tool: string;
      submitLabel?: string;
      confirm?: string;
      fields: PluginUiFormField[];
    }
  | { type: 'text'; title?: string; content: string }
  | { type: 'json'; title?: string; source?: string; path?: string };

export interface PluginUiTab {
  id: string;
  title: string;
  description?: string;
  sources?: PluginUiSource[];
  widgets: PluginUiWidget[];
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
  compatibility: { pluginApi: number; unidash?: string };
  entry: string;
  files: { path: string; sha256: string }[];
  config?: PluginConfigField[];
  tools?: PluginToolManifest[];
  ui?: { tabs?: PluginUiTab[] };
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

export interface RegistryPluginInfo {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  categories?: string[];
  manifestUrl: string;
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

export interface McpAccessState {
  enabled: boolean;
  allowWrite: boolean;
  safeMode: boolean;
  writeEnabled: boolean;
}
