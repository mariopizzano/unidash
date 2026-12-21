import type { ProviderType, ResourceKind } from './types.js';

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

export const ACTION_TYPES: readonly ActionType[] = [
  'vzdump',
  'start',
  'shutdown',
  'stop',
  'reboot',
  'pbs-verify',
  'pbs-forget',
  'docker-start',
  'docker-stop',
  'docker-restart',
  'task-stop',
  'snapshot-create',
  'snapshot-delete',
  'snapshot-rollback',
  'ct-create',
  'ct-delete',
  'vm-create',
  'vm-delete',
  'restore-ct',
  'restore-vm',
  'pbs-prune',
  'pbs-gc',
  'pbs-prune-store',
  'pbs-store-create',
  'pbs-store-update',
  'pbs-store-delete',
];

export interface ActionCapability {
  action: ActionType;
  allowed: boolean;
  reason?: string;
}

export interface Capabilities {
  source: string;
  type: ProviderType;
  /** true when no read-write token is configured for this instance */
  readOnlyToken: boolean;
  actions: ActionCapability[];
  checkedAt: string;
  /** discovery error, when permission introspection failed */
  error?: string;
  /** PBS S3 endpoint management permission (Sys.Modify on /system/s3-endpoint) */
  s3Manage?: { allowed: boolean; reason?: string };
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

export interface ActionParams {
  storage?: string;
  datastore?: string;
  namespace?: string;
  /** guest vmid for PBS verify/forget filters */
  vmid?: number;
  backupType?: 'ct' | 'vm';
  backupTime?: number;
  timeoutSeconds?: number;
  force?: boolean;
  /** docker container name for host actions */
  container?: string;
  /** snapshot name for snapshot-create/delete/rollback */
  snapshotName?: string;
  /** snapshot description for snapshot-create */
  description?: string;
  /** CT create parameters */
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
  /** VM create parameters */
  name?: string;
  diskGb?: number;
  iso?: string;
  /** restore source backup volume */
  backupVolume?: string;
  /** PBS prune retention policy (0 = unlimited/keep none; omit = disabled) */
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
  clear?: string[];
  backendType?: 'local' | 's3';
  s3Endpoint?: string;
  s3Bucket?: string;
  destroyData?: boolean;
  keepJobConfigs?: boolean;
}

export interface ActionExecutionRequest {
  id: string;
  type: ActionType;
  source: string;
  target: ActionTarget;
  params: ActionParams;
}

export interface ActionExecutionResult {
  upid: string;
  node?: string;
}

export interface ActionTaskStatus {
  state: 'running' | 'ok' | 'error' | 'unknown';
  exitStatus?: string;
  log?: string[];
}

export interface ActionPreview {
  allowed: boolean;
  reason?: string;
  summary: string;
  effects: string[];
  warnings: string[];
  willOverwrite: string[];
}

export type ActionState = 'pending' | 'running' | 'succeeded' | 'failed' | 'expired';

export interface ActionDryRun {
  summary: string;
  target: ActionTarget;
  effects: string[];
  warnings: string[];
  willOverwrite: string[];
}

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
  /** returned only once; the server stores only a hash */
  confirmToken: string;
  confirmExpiresAt: string;
}
