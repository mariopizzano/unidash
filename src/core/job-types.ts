import type {
  ActionParams,
  ActionRecord,
  ActionType,
  Capabilities,
} from './action-types.js';
import type { CoverageLink } from './config.js';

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

export interface JobCreation {
  job: JobRecord;
  confirmToken: string;
  confirmExpiresAt: string;
}

export interface CreateJobInput {
  type: unknown;
  pve: unknown;
  pbs: unknown;
  storage: unknown;
  pbsDatastore?: unknown;
  verify?: unknown;
}

/** Minimal surface JobService needs from ActionService (easy to fake in tests). */
export interface JobActionRunner {
  executeAuthorized(input: {
    type: ActionType;
    uid: string;
    params?: ActionParams;
  }): Promise<ActionRecord>;
  get(id: string): ActionRecord | null;
  capabilities(): Promise<Capabilities[]>;
}
