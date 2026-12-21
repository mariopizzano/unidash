import type { CreateJobInput } from '../core/job-types.js';
import type { PbsS3Input } from '../core/pbs-types.js';

/** HTTP-ish validation error shared by the REST API and the MCP tools. */
export class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'RequestError';
  }
}

export function parseCreateAction(body: unknown): {
  type: string;
  uid: string;
  params?: Record<string, unknown>;
} {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new RequestError(400, 'body must be a JSON object');
  }
  const raw = body as Record<string, unknown>;
  if (typeof raw.type !== 'string' || raw.type.trim().length === 0) {
    throw new RequestError(400, 'type is required');
  }
  if (typeof raw.uid !== 'string' || raw.uid.trim().length === 0) {
    throw new RequestError(400, 'uid is required');
  }
  if (
    raw.params !== undefined &&
    (typeof raw.params !== 'object' || raw.params === null || Array.isArray(raw.params))
  ) {
    throw new RequestError(400, 'params must be an object');
  }
  return {
    type: raw.type,
    uid: raw.uid,
    ...(raw.params !== undefined ? { params: raw.params as Record<string, unknown> } : {}),
  };
}

export function parseCreateJob(body: unknown): CreateJobInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new RequestError(400, 'body must be a JSON object');
  }
  const raw = body as Record<string, unknown>;
  const required = ['type', 'pve', 'pbs', 'storage'] as const;
  for (const key of required) {
    if (typeof raw[key] !== 'string' || (raw[key] as string).trim().length === 0) {
      throw new RequestError(400, `${key} is required`);
    }
  }
  if (raw.verify !== undefined && typeof raw.verify !== 'boolean') {
    throw new RequestError(400, 'verify must be a boolean');
  }
  if (
    raw.pbsDatastore !== undefined &&
    (typeof raw.pbsDatastore !== 'string' || raw.pbsDatastore.trim().length === 0)
  ) {
    throw new RequestError(400, 'pbsDatastore must be a non-empty string');
  }
  return {
    type: raw.type as CreateJobInput['type'],
    pve: raw.pve as string,
    pbs: raw.pbs as string,
    storage: raw.storage as string,
    ...(raw.pbsDatastore !== undefined ? { pbsDatastore: raw.pbsDatastore as string } : {}),
    ...(raw.verify !== undefined ? { verify: raw.verify as boolean } : {}),
  };
}

export function parsePbsS3Body(body: unknown, mode: 'create' | 'update'): PbsS3Input {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new RequestError(400, 'body must be a JSON object');
  }
  const raw = body as Record<string, unknown>;
  const out: PbsS3Input = {};

  const readString = (
    key: 'id' | 'endpoint' | 'accessKey' | 'secretKey' | 'region' | 'fingerprint' | 'providerQuirks',
    required: boolean,
  ): void => {
    const value = raw[key];
    if (value === undefined || value === null || value === '') {
      if (required) throw new RequestError(400, `${key} is required`);
      return;
    }
    if (typeof value !== 'string') throw new RequestError(400, `${key} must be a string`);
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      if (required) throw new RequestError(400, `${key} is required`);
      return;
    }
    if (trimmed.length > 4096) throw new RequestError(400, `${key} is too long`);
    out[key] = trimmed;
  };

  readString('id', mode === 'create');
  readString('endpoint', mode === 'create');
  readString('accessKey', mode === 'create');
  readString('secretKey', mode === 'create');
  readString('region', false);
  readString('fingerprint', false);
  readString('providerQuirks', false);

  for (const key of ['pathStyle', 'useNodeProxy'] as const) {
    const value = raw[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'boolean') throw new RequestError(400, `${key} must be a boolean`);
    out[key] = value;
  }

  const port = raw.port;
  if (port !== undefined && port !== null && port !== '') {
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new RequestError(400, 'port must be an integer between 1 and 65535');
    }
    out.port = port;
  }

  if (mode === 'update' && Object.keys(out).length === 0) {
    throw new RequestError(400, 'no S3 endpoint changes provided');
  }
  return out;
}

export function parseConfirmBody(body: unknown): string {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new RequestError(400, 'body must be a JSON object');
  }
  const token = (body as Record<string, unknown>).token;
  if (typeof token !== 'string' || token.length < 16) {
    throw new RequestError(400, 'token is required');
  }
  return token;
}

export function parseConsoleTicketBody(body: unknown): {
  kind: 'node' | 'ct' | 'vm';
  sourceId: string;
  vmid?: number;
  node?: string;
  password: string;
  totp?: string;
} {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new RequestError(400, 'body must be a JSON object');
  }
  const raw = body as Record<string, unknown>;
  if (raw.kind !== 'node' && raw.kind !== 'ct' && raw.kind !== 'vm') {
    throw new RequestError(400, 'kind must be node, ct or vm');
  }
  if (typeof raw.sourceId !== 'string' || raw.sourceId.trim().length === 0) {
    throw new RequestError(400, 'sourceId is required');
  }
  if (raw.vmid !== undefined && (typeof raw.vmid !== 'number' || !Number.isInteger(raw.vmid) || raw.vmid <= 0)) {
    throw new RequestError(400, 'vmid must be a positive integer');
  }
  if (typeof raw.password !== 'string' || raw.password.length === 0) {
    throw new RequestError(400, 'password is required');
  }
  const totp = typeof raw.totp === 'string' ? raw.totp : undefined;
  const node = typeof raw.node === 'string' && raw.node.trim() ? raw.node.trim() : undefined;
  return {
    kind: raw.kind,
    sourceId: raw.sourceId.trim(),
    ...(raw.vmid !== undefined ? { vmid: raw.vmid } : {}),
    ...(node ? { node } : {}),
    password: raw.password,
    ...(totp !== undefined ? { totp } : {}),
  };
}
