/**
 * Normalized DTOs: the only vocabulary the backend exposes to clients.
 * No raw PVE/PBS/SSH shape ever leaves this layer.
 */

export type ProviderType = 'pve' | 'pbs' | 'ssh-host';

export type ResourceKind = 'node' | 'ct' | 'vm' | 'datastore' | 'host' | 'container';

export type Status = 'running' | 'stopped' | 'paused' | 'unknown' | 'error';

export interface Usage {
  used: number;
  max: number;
}

export type VerifyState = 'ok' | 'failed' | 'unknown';

/** Backup copies found for one guest inside one source. */
export interface BackupEntry {
  copies: number;
  /** epoch ms of the most recent copy, null when unknown */
  lastAt: number | null;
  /** verification state of the most recent snapshot, when the source exposes it */
  verifyState?: VerifyState;
}

/**
 * A backup destination. Entries are keyed by the provider-local guest key:
 * "vmid:101" for both PVE local backups and PBS snapshots.
 */
export interface BackupSource {
  /** stable key: "<instance>/<storage|datastore>" */
  key: string;
  ownerType: 'pve' | 'pbs';
  label: string;
  /** failure domain, defaults to the key and can be overridden in config */
  failureDomain: string;
  entries: Map<string, BackupEntry>;
  /** non-fatal read errors for this source (e.g. a storage returned 403) */
  errors?: SourceReadError[];
}

export interface SourceReadError {
  target: string;
  message: string;
}

export type CoverageState = 'redundant' | 'single' | 'stale' | 'missing';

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
  /** distinct failure domains with a fresh copy */
  domains: string[];
  sources: BackupStateSource[];
  /** most recent copy regardless of freshness */
  newestAt: number | null;
}

/** Generic addressing data; replaces the former Tailscale-specific field. */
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

export interface Resource {
  /** stable global key: "pve:pve-lab/ct/101" */
  uid: string;
  /** provider instance id */
  source: string;
  sourceType: ProviderType;
  kind: ResourceKind;
  name: string;
  status: Status;
  node?: string;
  vmid?: number;
  /** PVE 9 guest uid, stable across restores and migrations */
  guestUid?: string;
  tags: string[];
  cpu?: Usage;
  mem?: Usage;
  disk?: Usage;
  uptime?: number;
  template?: boolean;
  /** declared content types for datastores */
  content?: string[];
  addresses?: Address[];
  backup?: BackupState;
  /** manual enrichment from the overlay file */
  overlay?: GuestOverlay;
  /** true when the resource comes from last-known-good data */
  stale?: boolean;
}

export interface GuestSnapshot {
  name: string;
  description?: string;
  /** epoch seconds from the provider when known */
  snaptime?: number;
  parent?: string;
}

export interface Task {
  id: string;
  /** provider instance id */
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

export type ProviderState = 'ok' | 'degraded' | 'down' | 'disabled';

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

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';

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

/** PBS backup ID that no longer matches a guest on the linked PVE cluster. */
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

export function isGuest(r: Resource): boolean {
  return r.kind === 'ct' || r.kind === 'vm';
}

export function guestKey(source: string, vmid: number): string {
  return `${source}:${vmid}`;
}

export function backupEntryKey(vmid: number): string {
  return `vmid:${vmid}`;
}
