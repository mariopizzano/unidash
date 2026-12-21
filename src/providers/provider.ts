import type { BackupSource, GuestSnapshot, Health, ProviderType, Resource, Task } from '../core/types.js';
import type {
  PbsS3Endpoint,
  PbsS3Input,
  PbsSourceOverview,
} from '../core/pbs-types.js';
import type {
  ActionExecutionRequest,
  ActionExecutionResult,
  ActionPreview,
  ActionTaskStatus,
  Capabilities,
} from '../core/action-types.js';

/**
 * Common provider contract. Every instance speaks its own API but returns only
 * normalized DTOs. Instances are independent: one failing must not affect the
 * others.
 *
 * The action methods are optional: a read-only provider simply omits them.
 */
export interface Provider {
  /** instance id from config, e.g. "pve-lab" */
  readonly id: string;
  readonly type: ProviderType;
  readonly required: boolean;
  health(): Promise<Health>;
  inventory(): Promise<Resource[]>;
  tasks(limit?: number): Promise<Task[]>;
  /** backup destinations this provider can observe (PVE storage, PBS datastores) */
  backupSources?(): Promise<BackupSource[]>;
  /** permission discovery for the configured read-write token */
  capabilities?(): Promise<Capabilities>;
  /** validates a specific target and produces the dry-run preview */
  previewAction?(request: ActionExecutionRequest): Promise<ActionPreview>;
  /** executes a confirmed action and returns the tracking UPID */
  executeAction?(request: ActionExecutionRequest): Promise<ActionExecutionResult>;
  /** normalized status of a tracked task */
  actionStatus?(upid: string, node?: string): Promise<ActionTaskStatus>;
  /** task log lines (PVE/PBS task viewer) */
  taskLog?(taskId: string, node?: string): Promise<string[]>;
  /** stop a running provider task */
  stopTask?(taskId: string, node?: string): Promise<void>;
  /** list snapshots of one guest */
  listSnapshots?(target: { kind: 'ct' | 'vm'; vmid?: number; node?: string }): Promise<GuestSnapshot[]>;
  /** list container OS templates (vztmpl volids) for CT creation */
  listTemplates?(node?: string): Promise<string[]>;
  /** PBS node + datastore overview (usage, dedup/GC info, config) */
  pbsOverview?(): Promise<PbsSourceOverview>;
  /** PBS S3 endpoints (secrets are never returned) */
  listS3Endpoints?(): Promise<PbsS3Endpoint[]>;
  createS3Endpoint?(input: PbsS3Input): Promise<PbsS3Endpoint>;
  updateS3Endpoint?(id: string, input: PbsS3Input): Promise<PbsS3Endpoint>;
  deleteS3Endpoint?(id: string): Promise<void>;
  listS3Buckets?(id: string): Promise<string[]>;
}
