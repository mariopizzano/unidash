import type { Status, Usage } from './types.js';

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
  status: Status;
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

export interface PbsS3Input {
  id?: string;
  endpoint?: string;
  accessKey?: string;
  secretKey?: string;
  region?: string;
  port?: number;
  fingerprint?: string;
  pathStyle?: boolean;
  useNodeProxy?: boolean;
  providerQuirks?: string;
}
