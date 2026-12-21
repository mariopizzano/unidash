import { randomUUID } from 'node:crypto';
import type {
  ActionCapability,
  ActionCreation,
  ActionDryRun,
  ActionExecutionRequest,
  ActionParams,
  ActionPreview,
  ActionRecord,
  ActionState,
  ActionTarget,
  ActionType,
  Capabilities,
} from './action-types.js';
import { ACTION_TYPES } from './action-types.js';
import type { Provider } from '../providers/provider.js';
import type { AuditLog } from './audit.js';
import type { Config } from './config.js';
import type { Logger } from './logger.js';
import type { GuestSnapshot, Resource, Snapshot } from './types.js';
import { ProviderError, errorMessage } from './errors.js';
import { hashToken, newToken, verifyToken } from './token.js';
import type {
  PbsOverviewResponse,
  PbsS3Endpoint,
  PbsS3Input,
} from './pbs-types.js';

const CAPABILITIES_TTL_MS = 60_000;
const MAX_RUNNING_MS = 24 * 3_600_000;
const MAX_ACTIONS = 1_000;
const SNAPSHOT_ACTIONS: readonly ActionType[] = ['snapshot-create', 'snapshot-delete', 'snapshot-rollback'];
const SNAPSHOT_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const PBS_ADMIN_ACTIONS: readonly ActionType[] = [
  'pbs-gc',
  'pbs-prune-store',
  'pbs-store-create',
  'pbs-store-update',
  'pbs-store-delete',
];
const PBS_DATASTORE_ACTIONS: readonly ActionType[] = [
  'pbs-verify',
  'pbs-forget',
  'pbs-prune',
  'pbs-gc',
  'pbs-prune-store',
  'pbs-store-update',
  'pbs-store-delete',
];

export interface ActionSnapshotSource {
  readonly current: Snapshot | null;
}

export interface ActionServiceOptions {
  now?: () => number;
  pollIntervalMs?: number;
}

export interface CreateActionInput {
  type: unknown;
  uid: unknown;
  params?: unknown;
}

interface InternalAction extends ActionRecord {
  confirmTokenHash: string;
  lockKey: string;
}

interface CachedCapabilities {
  at: number;
  value: Capabilities;
}

export class ActionError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ActionError';
  }
}

/**
 * Capability-based action service.
 *
 * Flow: create (dry-run + ephemeral token) -> confirm (token + lock + execute)
 * -> poll the provider task -> audit result. The raw token is returned once and
 * only its SHA-256 hash is stored.
 */
export class ActionService {
  private readonly actions = new Map<string, InternalAction>();
  private readonly locks = new Map<string, string>();
  private readonly capabilitiesCache = new Map<string, CachedCapabilities>();
  private timer: NodeJS.Timeout | null = null;
  private polling = false;
  private readonly now: () => number;
  private readonly pollIntervalMs: number;

  constructor(
    private readonly providers: Provider[],
    private readonly snapshotSource: ActionSnapshotSource,
    private readonly audit: AuditLog,
    private readonly config: Config,
    private readonly log: Logger,
    options: ActionServiceOptions = {},
  ) {
    this.now = options.now ?? (() => Date.now());
    this.pollIntervalMs = options.pollIntervalMs ?? 2_000;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.pollOnce(), this.pollIntervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Creates a pending action after a dry-run. The token is returned once. */
  async create(input: CreateActionInput): Promise<ActionCreation> {
    const type = parseActionType(input.type);
    const uid = parseUid(input.uid);
    const params = parseParams(input.params);
    const now = this.now();

    if (PBS_ADMIN_ACTIONS.includes(type) && this.config.features?.pbsAdmin !== true) {
      throw new ActionError(403, 'PBS admin actions are disabled (UNIDASH_ENABLE_PBS_ADMIN)');
    }

    const snapshot = this.snapshotSource.current;
    if (!snapshot) throw new ActionError(409, 'no snapshot available yet');

    let resource: Resource | undefined;
    const isGuestCreate = type === 'ct-create' || type === 'vm-create';
    const isGuestRestore = type === 'restore-ct' || type === 'restore-vm';
    const isPbsStoreCreate = type === 'pbs-store-create';
    if (isPbsStoreCreate) {
      const match = /^pbs:([^/]+)\/datastore\/new$/.exec(uid);
      if (!match) {
        throw new ActionError(422, 'pbs-store-create uid must be pbs:<source>/datastore/new');
      }
      if (!params.name) {
        throw new ActionError(422, 'params.name is required for pbs-store-create');
      }
      const sourceId = match[1] as string;
      resource = {
        uid,
        source: sourceId,
        sourceType: 'pbs',
        kind: 'datastore',
        name: params.name,
        status: 'stopped',
        tags: [],
      };
    } else if (isGuestCreate || isGuestRestore) {
      if (this.config.features?.guestAdmin !== true) {
        throw new ActionError(403, 'guest admin actions are disabled (UNIDASH_ENABLE_GUEST_ADMIN)');
      }
      const expectedKind = type === 'ct-create' || type === 'restore-ct' ? 'ct' : 'vm';
      const suffix = isGuestCreate ? 'new' : 'restore';
      const match = new RegExp(`^pve:([^/]+)/${expectedKind}/${suffix}$`).exec(uid);
      if (!match) {
        throw new ActionError(422, `${type} uid must be pve:<source>/${expectedKind}/${suffix}`);
      }
      const sourceId = match[1] as string;
      const displayName = isGuestCreate
        ? type === 'ct-create'
          ? params.hostname
          : params.name
        : params.backupVolume ?? `${expectedKind}-restore`;
      if (!displayName) {
        throw new ActionError(422, `params display name is required for ${type}`);
      }
      const nodeResource = snapshot.resources.find(
        (r) => r.source === sourceId && r.kind === 'node',
      );
      const node = params.node ?? nodeResource?.node;
      resource = {
        uid,
        source: sourceId,
        sourceType: 'pve',
        kind: expectedKind,
        name: displayName,
        status: 'stopped',
        tags: [],
        ...(node ? { node } : {}),
      };
    } else {
      resource = snapshot.resources.find((r) => r.uid === uid);
      if (!resource) throw new ActionError(404, `resource not found: ${uid}`);
    }
    const provider = this.providers.find((p) => p.id === resource.source);
    if (!provider) throw new ActionError(404, `provider not found: ${resource.source}`);

    const capability = (await this.capabilitiesFor(provider)).actions.find((a) => a.action === type);
    if (!capability?.allowed) {
      throw new ActionError(
        403,
        capability?.reason ?? `action ${type} is not allowed for ${provider.id}`,
      );
    }

    const target: ActionTarget = {
      uid,
      source: resource.source,
      sourceType: resource.sourceType,
      kind: resource.kind,
      name: resource.name,
      ...(resource.vmid !== undefined ? { vmid: resource.vmid } : {}),
      ...(resource.node ? { node: resource.node } : {}),
    };

    if (type === 'vzdump') {
      if (!params.storage) throw new ActionError(422, 'params.storage is required for vzdump');
      const store = snapshot.resources.find(
        (r) =>
          r.kind === 'datastore' &&
          r.source === resource.source &&
          r.name === params.storage,
      );
      if (!store) throw new ActionError(422, `storage not found: ${params.storage}`);
      if (!(store.content ?? []).includes('backup')) {
        throw new ActionError(422, `storage ${params.storage} does not accept backups`);
      }
    }

    if (
      type === 'start' ||
      type === 'shutdown' ||
      type === 'stop' ||
      type === 'reboot'
    ) {
      if (resource.kind !== 'ct' && resource.kind !== 'vm') {
        throw new ActionError(422, `${type} requires a CT or VM target`);
      }
    }

    if (type === 'docker-start' || type === 'docker-stop' || type === 'docker-restart') {
      if (resource.kind !== 'container') {
        throw new ActionError(422, `${type} requires a container target`);
      }
    }

    if (SNAPSHOT_ACTIONS.includes(type)) {
      if (this.config.features?.guestAdmin !== true) {
        throw new ActionError(403, 'snapshot actions are disabled (UNIDASH_ENABLE_GUEST_ADMIN)');
      }
      if (resource.kind !== 'ct' && resource.kind !== 'vm') {
        throw new ActionError(422, `${type} requires a CT or VM target`);
      }
      if (type !== 'snapshot-create' && !params.snapshotName) {
        throw new ActionError(422, `params.snapshotName is required for ${type}`);
      }
      if (params.snapshotName !== undefined && !SNAPSHOT_NAME.test(params.snapshotName)) {
        throw new ActionError(422, 'params.snapshotName must match [A-Za-z][A-Za-z0-9_-]{0,39}');
      }
    }

    if (PBS_DATASTORE_ACTIONS.includes(type)) {
      if (resource.kind !== 'datastore') {
        throw new ActionError(422, `${type} requires a datastore target`);
      }
      if (params.datastore && params.datastore !== resource.name) {
        throw new ActionError(422, 'params.datastore must match the target datastore');
      }
    }

    if (type === 'ct-delete' || type === 'vm-delete') {
      if (this.config.features?.guestAdmin !== true) {
        throw new ActionError(403, 'guest admin actions are disabled (UNIDASH_ENABLE_GUEST_ADMIN)');
      }
      const expectedKind = type === 'ct-delete' ? 'ct' : 'vm';
      if (resource.kind !== expectedKind) {
        throw new ActionError(422, `${type} requires a ${expectedKind.toUpperCase()} target`);
      }
      if (resource.status === 'running') {
        throw new ActionError(409, `stop the ${expectedKind.toUpperCase()} before deleting it`);
      }
    }

    const lockKey = lockKeyFor(type, target);
    const active = this.locks.get(lockKey);
    if (active) {
      throw new ActionError(409, `another action is already running for ${lockKey}`, {
        activeActionId: active,
      });
    }

    const request: ActionExecutionRequest = {
      id: 'preview',
      type,
      source: provider.id,
      target,
      params,
    };
    const preview = provider.previewAction
      ? await provider.previewAction(request)
      : defaultPreview(request);
    if (!preview.allowed) {
      throw new ActionError(403, preview.reason ?? `action ${type} is not allowed on ${uid}`);
    }

    const id = randomUUID();
    const token = newToken();
    const confirmTtlMs = this.config.actions.confirmTtlSeconds * 1000;
    const dryRunTtlMs = this.config.actions.dryRunTtlSeconds * 1000;

    const action: InternalAction = {
      id,
      type,
      source: provider.id,
      target,
      params,
      state: 'pending',
      dryRun: {
        summary: preview.summary,
        target,
        effects: preview.effects,
        warnings: preview.warnings,
        willOverwrite: preview.willOverwrite,
      },
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + dryRunTtlMs).toISOString(),
      confirmExpiresAt: new Date(now + confirmTtlMs).toISOString(),
      confirmTokenHash: hashToken(token),
      lockKey,
    };

    this.actions.set(id, action);
    await this.audit.write({
      actor: 'api',
      action: 'action.request',
      target: uid,
      result: 'ok',
      detail: `${type}: ${preview.summary}`,
    });
    this.prune();

    return {
      action: publicAction(action),
      confirmToken: token,
      confirmExpiresAt: action.confirmExpiresAt,
    };
  }

  /**
   * Creates and immediately confirms an action. Used by orchestration jobs
   * after the job's own confirmation; the per-action checks and audit remain.
   */
  async executeAuthorized(input: {
    type: ActionType;
    uid: string;
    params?: ActionParams;
  }): Promise<ActionRecord> {
    const created = await this.create(input);
    return this.confirm(created.action.id, created.confirmToken);
  }

  /** Confirms a pending action with the ephemeral token. */
  async confirm(id: string, token: string): Promise<ActionRecord> {
    const action = this.actions.get(id);
    if (!action) throw new ActionError(404, `action not found: ${id}`);
    if (action.state !== 'pending') {
      throw new ActionError(409, `action is ${action.state}`, { action: publicAction(action) });
    }

    const now = this.now();
    if (now > Date.parse(action.expiresAt) || now > Date.parse(action.confirmExpiresAt)) {
      action.state = 'expired';
      action.endedAt = new Date(now).toISOString();
      await this.audit.write({
        actor: 'api',
        action: 'action.expired',
        target: action.target.uid,
        result: 'error',
        detail: action.id,
      });
      throw new ActionError(410, 'confirmation window expired', {
        action: publicAction(action),
      });
    }

    if (!verifyToken(token, action.confirmTokenHash)) {
      throw new ActionError(403, 'invalid confirmation token');
    }

    if (PBS_ADMIN_ACTIONS.includes(action.type) && this.config.features?.pbsAdmin !== true) {
      throw new ActionError(403, 'PBS admin actions are disabled (UNIDASH_ENABLE_PBS_ADMIN)');
    }

    const provider = this.providers.find((p) => p.id === action.source);
    if (!provider) throw new ActionError(404, `provider not found: ${action.source}`);
    if (!provider.executeAction) {
      throw new ActionError(501, `provider ${action.source} cannot execute actions`);
    }

    const capability = (await this.capabilitiesFor(provider, true)).actions.find(
      (a) => a.action === action.type,
    );
    if (!capability?.allowed) {
      throw new ActionError(403, capability?.reason ?? `action ${action.type} is not allowed`);
    }

    const request: ActionExecutionRequest = {
      id: action.id,
      type: action.type,
      source: action.source,
      target: action.target,
      params: action.params,
    };
    const preview: ActionPreview = provider.previewAction
      ? await provider.previewAction(request)
      : { allowed: true, summary: '', effects: [], warnings: [], willOverwrite: [] };
    if (!preview.allowed) {
      throw new ActionError(403, preview.reason ?? 'action is no longer allowed');
    }

    const active = this.locks.get(action.lockKey);
    if (active && active !== action.id) {
      throw new ActionError(409, `another action is already running for ${action.lockKey}`, {
        activeActionId: active,
      });
    }

    this.locks.set(action.lockKey, action.id);
    action.state = 'running';
    action.confirmedAt = new Date(now).toISOString();
    action.startedAt = action.confirmedAt;

    await this.audit.write({
      actor: 'api',
      action: 'action.confirm',
      target: action.target.uid,
      result: 'ok',
      detail: `${action.type} ${action.id}`,
    });

    try {
      const result = await provider.executeAction(request);
      if (!result.upid) throw new Error('provider returned no UPID');
      action.upid = result.upid;
      if (result.node) action.node = result.node;
      return publicAction(action);
    } catch (e) {
      action.state = 'failed';
      action.endedAt = new Date(this.now()).toISOString();
      action.error = errorMessage(e);
      this.locks.delete(action.lockKey);
      await this.audit.write({
        actor: 'api',
        action: 'action.result',
        target: action.target.uid,
        result: 'error',
        detail: `${action.id}: ${errorMessage(e)}`,
      });
      throw new ActionError(502, `action failed: ${errorMessage(e)}`, {
        action: publicAction(action),
      });
    }
  }

  get(id: string): ActionRecord | null {
    const action = this.actions.get(id);
    return action ? publicAction(action) : null;
  }

  list(limit = 50): ActionRecord[] {
    return Array.from(this.actions.values())
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, Math.max(1, Math.min(limit, 200)))
      .map(publicAction);
  }

  /** Reads the log of a provider task (PVE or PBS) for the task viewer. */
  async taskLog(source: string, taskId: string, node?: string): Promise<string[]> {
    const provider = this.providers.find((p) => p.id === source);
    if (!provider) throw new ActionError(404, `provider not found: ${source}`);
    if (!provider.taskLog) {
      throw new ActionError(422, `task logs are not supported by ${provider.type}`);
    }
    return provider.taskLog(taskId, node);
  }

  /** Lists container templates for a PVE source (for the create-CT wizard). */
  async listTemplates(source: string, node?: string): Promise<string[]> {
    const provider = this.providers.find((p) => p.id === source);
    if (!provider) throw new ActionError(404, `provider not found: ${source}`);
    if (!provider.listTemplates) {
      throw new ActionError(422, `templates are not supported by ${provider.type}`);
    }
    return provider.listTemplates(node);
  }

  /** Lists provider snapshots for a guest in the current snapshot. */
  async listGuestSnapshots(uid: string): Promise<GuestSnapshot[]> {
    const snapshot = this.snapshotSource.current;
    if (!snapshot) throw new ActionError(409, 'no snapshot available yet');
    const resource = snapshot.resources.find((r) => r.uid === uid);
    if (!resource) throw new ActionError(404, `resource not found: ${uid}`);
    if (resource.kind !== 'ct' && resource.kind !== 'vm') {
      throw new ActionError(422, 'snapshots require a CT or VM target');
    }
    const provider = this.providers.find((p) => p.id === resource.source);
    if (!provider) throw new ActionError(404, `provider not found: ${resource.source}`);
    if (!provider.listSnapshots) {
      throw new ActionError(422, `snapshots are not supported by ${provider.type}`);
    }
    return provider.listSnapshots({
      kind: resource.kind,
      ...(resource.vmid !== undefined ? { vmid: resource.vmid } : {}),
      ...(resource.node ? { node: resource.node } : {}),
    });
  }

  /** Stops a running provider task after the capability check. */
  async stopTask(source: string, taskId: string, node?: string): Promise<void> {
    const provider = this.providers.find((p) => p.id === source);
    if (!provider) throw new ActionError(404, `provider not found: ${source}`);
    if (!provider.stopTask) {
      throw new ActionError(422, `task stop is not supported by ${provider.type}`);
    }
    const capability = (await this.capabilitiesFor(provider)).actions.find(
      (a) => a.action === 'task-stop',
    );
    if (!capability?.allowed) {
      throw new ActionError(
        403,
        capability?.reason ?? `task-stop is not allowed for ${provider.id}`,
      );
    }
    const target = `${provider.id}:${taskId}`;
    await this.audit.write({
      actor: 'operator',
      action: 'task.stop',
      target,
      result: 'ok',
      detail: node ? `node=${node}` : undefined,
    });
    try {
      await provider.stopTask(taskId, node);
    } catch (e) {
      await this.audit.write({
        actor: 'operator',
        action: 'task.stop',
        target,
        result: 'error',
        detail: errorMessage(e),
      });
      throw e;
    }
  }

  /** PBS node + datastore overview (usage, dedup/GC state, config summary). */
  async pbsOverview(source?: string): Promise<PbsOverviewResponse> {
    const generatedAt = new Date(this.now()).toISOString();
    let providers = this.providers.filter((p) => p.type === 'pbs' && p.pbsOverview);
    if (source) {
      providers = providers.filter((p) => p.id === source);
      if (providers.length === 0) throw new ActionError(404, `PBS source not found: ${source}`);
    }
    const sources = await Promise.all(
      providers.map(async (p) => {
        try {
          return await p.pbsOverview!();
        } catch (e) {
          return {
            source: p.id,
            node: { name: p.id, available: false, reason: errorMessage(e) },
            stores: [],
            errors: [errorMessage(e)],
          };
        }
      }),
    );
    return { generatedAt, sources };
  }

  private pbsProviderFor(source: string): Provider {
    const provider = this.providers.find((p) => p.id === source);
    if (!provider) throw new ActionError(404, `PBS source not found: ${source}`);
    if (provider.type !== 'pbs') throw new ActionError(422, `source is not a PBS instance: ${source}`);
    return provider;
  }

  private requirePbsAdminFeature(): void {
    if (this.config.features?.pbsAdmin !== true) {
      throw new ActionError(403, 'PBS admin is disabled (UNIDASH_ENABLE_PBS_ADMIN)');
    }
  }

  private async requireS3Manage(provider: Provider): Promise<void> {
    const caps = await this.capabilitiesFor(provider, true);
    if (!caps.s3Manage?.allowed) {
      throw new ActionError(
        403,
        caps.s3Manage?.reason ?? 'Sys.Modify is not granted on /system/s3-endpoint',
      );
    }
  }

  private mapPbsError(e: unknown): ActionError {
    if (e instanceof ActionError) return e;
    if (e instanceof ProviderError) {
      if (e.kind === 'auth' || e.status === 401) return new ActionError(403, e.message);
      if (e.status && e.status >= 400 && e.status < 500) return new ActionError(e.status, e.message);
    }
    return new ActionError(502, errorMessage(e));
  }

  async listPbsS3(source: string): Promise<PbsS3Endpoint[]> {
    const provider = this.pbsProviderFor(source);
    if (!provider.listS3Endpoints) throw new ActionError(422, 'S3 endpoints are not supported');
    try {
      return await provider.listS3Endpoints();
    } catch (e) {
      throw this.mapPbsError(e);
    }
  }

  async listPbsBuckets(source: string, id: string): Promise<string[]> {
    const provider = this.pbsProviderFor(source);
    if (!provider.listS3Buckets) throw new ActionError(422, 'S3 endpoints are not supported');
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) {
      throw new ActionError(422, 'invalid S3 endpoint id');
    }
    try {
      return await provider.listS3Buckets(id);
    } catch (e) {
      throw this.mapPbsError(e);
    }
  }

  async createPbsS3(source: string, input: PbsS3Input): Promise<PbsS3Endpoint> {
    this.requirePbsAdminFeature();
    const provider = this.pbsProviderFor(source);
    if (!provider.createS3Endpoint) throw new ActionError(422, 'S3 endpoints are not supported');
    await this.requireS3Manage(provider);
    if (!input.id || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(input.id)) {
      throw new ActionError(422, 'id must match [a-z0-9][a-z0-9_-]{0,63}');
    }
    if (!input.endpoint?.trim()) throw new ActionError(422, 'endpoint is required');
    if (!input.accessKey?.trim()) throw new ActionError(422, 'accessKey is required');
    if (!input.secretKey?.trim()) throw new ActionError(422, 'secretKey is required');
    const target = `pbs:${source}/s3/${input.id}`;
    try {
      const endpoint = await provider.createS3Endpoint(input);
      await this.audit.write({
        actor: 'operator',
        action: 'pbs.s3.create',
        target,
        result: 'ok',
        detail: `endpoint ${endpoint.endpoint}`,
      });
      return endpoint;
    } catch (e) {
      await this.audit.write({
        actor: 'operator',
        action: 'pbs.s3.create',
        target,
        result: 'error',
        detail: errorMessage(e),
      });
      throw this.mapPbsError(e);
    }
  }

  async updatePbsS3(source: string, id: string, input: PbsS3Input): Promise<PbsS3Endpoint> {
    this.requirePbsAdminFeature();
    const provider = this.pbsProviderFor(source);
    if (!provider.updateS3Endpoint) throw new ActionError(422, 'S3 endpoints are not supported');
    await this.requireS3Manage(provider);
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) {
      throw new ActionError(422, 'invalid S3 endpoint id');
    }
    const target = `pbs:${source}/s3/${id}`;
    try {
      const endpoint = await provider.updateS3Endpoint(id, { ...input, id });
      await this.audit.write({
        actor: 'operator',
        action: 'pbs.s3.update',
        target,
        result: 'ok',
      });
      return endpoint;
    } catch (e) {
      await this.audit.write({
        actor: 'operator',
        action: 'pbs.s3.update',
        target,
        result: 'error',
        detail: errorMessage(e),
      });
      throw this.mapPbsError(e);
    }
  }

  async deletePbsS3(source: string, id: string): Promise<void> {
    this.requirePbsAdminFeature();
    const provider = this.pbsProviderFor(source);
    if (!provider.deleteS3Endpoint) throw new ActionError(422, 'S3 endpoints are not supported');
    await this.requireS3Manage(provider);
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) {
      throw new ActionError(422, 'invalid S3 endpoint id');
    }
    const target = `pbs:${source}/s3/${id}`;
    try {
      await provider.deleteS3Endpoint(id);
      await this.audit.write({
        actor: 'operator',
        action: 'pbs.s3.delete',
        target,
        result: 'ok',
      });
    } catch (e) {
      await this.audit.write({
        actor: 'operator',
        action: 'pbs.s3.delete',
        target,
        result: 'error',
        detail: errorMessage(e),
      });
      throw this.mapPbsError(e);
    }
  }

  async capabilities(): Promise<Capabilities[]> {
    return Promise.all(this.providers.map((p) => this.capabilitiesFor(p)));
  }

  private async capabilitiesFor(provider: Provider, refresh = false): Promise<Capabilities> {
    const now = this.now();
    const cached = this.capabilitiesCache.get(provider.id);
    if (!refresh && cached && now - cached.at < CAPABILITIES_TTL_MS) return cached.value;

    let value: Capabilities;
    try {
      value = provider.capabilities
        ? await provider.capabilities()
        : {
            source: provider.id,
            type: provider.type,
            readOnlyToken: true,
            actions: [],
            checkedAt: new Date(now).toISOString(),
          };
    } catch (e) {
      value = {
        source: provider.id,
        type: provider.type,
        readOnlyToken: true,
        actions: [],
        checkedAt: new Date(now).toISOString(),
        error: errorMessage(e),
      };
    }

    this.capabilitiesCache.set(provider.id, { at: now, value });
    return value;
  }

  /** Polls running actions and expires pending ones. Safe to call manually. */
  async pollOnce(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const now = this.now();

      for (const action of this.actions.values()) {
        if (action.state === 'pending' && now > Date.parse(action.expiresAt)) {
          action.state = 'expired';
          action.endedAt = new Date(now).toISOString();
          await this.audit.write({
            actor: 'system',
            action: 'action.expired',
            target: action.target.uid,
            result: 'error',
            detail: action.id,
          });
          continue;
        }

        if (action.state !== 'running' || !action.upid) continue;

        if (action.startedAt && now - Date.parse(action.startedAt) > MAX_RUNNING_MS) {
          await this.finish(action, 'failed', 'task tracking timed out', now);
          continue;
        }

        const provider = this.providers.find((p) => p.id === action.source);
        if (!provider?.actionStatus) {
          await this.finish(action, 'failed', 'provider cannot report task status', now);
          continue;
        }

        try {
          const status = await provider.actionStatus(action.upid, action.node);
          if (status.state === 'running' || status.state === 'unknown') continue;
          const detail =
            status.exitStatus ?? status.log?.slice(-3).join(' · ') ?? status.state;
          await this.finish(action, status.state === 'ok' ? 'succeeded' : 'failed', detail, now);
        } catch (e) {
          this.log.warn('action status poll failed', {
            action: action.id,
            error: errorMessage(e),
          });
        }
      }

      this.prune();
    } finally {
      this.polling = false;
    }
  }

  private async finish(
    action: InternalAction,
    state: Extract<ActionState, 'succeeded' | 'failed'>,
    detail: string,
    now: number,
  ): Promise<void> {
    action.state = state;
    action.endedAt = new Date(now).toISOString();
    if (state === 'succeeded') action.result = detail;
    else action.error = detail;
    this.locks.delete(action.lockKey);

    await this.audit.write({
      actor: 'system',
      action: 'action.result',
      target: action.target.uid,
      result: state === 'succeeded' ? 'ok' : 'error',
      detail: `${action.id}${action.upid ? ` ${action.upid}` : ''}: ${detail}`,
    });
  }

  private prune(): void {
    if (this.actions.size <= MAX_ACTIONS) return;
    const terminal = Array.from(this.actions.values())
      .filter((a) => a.state !== 'pending' && a.state !== 'running')
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    const remove = this.actions.size - MAX_ACTIONS;
    for (const action of terminal.slice(0, remove)) this.actions.delete(action.id);
  }
}

function parseActionType(value: unknown): ActionType {
  if (typeof value !== 'string' || !ACTION_TYPES.includes(value as ActionType)) {
    throw new ActionError(422, `unsupported action type: ${String(value)}`);
  }
  return value as ActionType;
}

function parseUid(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ActionError(422, 'uid is required');
  }
  return value.trim();
}

function parseParams(value: unknown): ActionParams {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new ActionError(422, 'params must be an object');
  }
  const raw = value as Record<string, unknown>;
  const out: ActionParams = {};

  const readString = (
    key:
      | 'storage'
      | 'datastore'
      | 'namespace'
      | 'container'
      | 'snapshotName'
      | 'description'
      | 'hostname'
      | 'ostemplate'
      | 'bridge'
      | 'ipv4'
      | 'gateway'
      | 'dns'
      | 'sshKeys'
      | 'node'
      | 'name'
      | 'iso'
      | 'backupVolume'
      | 'path'
      | 'comment'
      | 'gcSchedule'
      | 'pruneSchedule'
      | 'notificationMode'
      | 'notifyUser'
      | 'tuning'
      | 'maintenanceMode'
      | 's3Endpoint'
      | 's3Bucket',
  ): void => {
    const v = raw[key];
    if (v === undefined) return;
    if (typeof v !== 'string' || v.trim().length === 0) {
      throw new ActionError(422, `params.${key} must be a non-empty string`);
    }
    out[key] = v.trim();
  };

  readString('storage');
  readString('datastore');
  readString('namespace');
  readString('container');
  readString('snapshotName');
  readString('description');
  readString('hostname');
  readString('ostemplate');
  readString('bridge');
  readString('ipv4');
  readString('gateway');
  readString('dns');
  readString('sshKeys');
  readString('node');
  readString('name');
  readString('iso');
  readString('backupVolume');
  readString('path');
  readString('comment');
  readString('gcSchedule');
  readString('pruneSchedule');
  readString('notificationMode');
  readString('notifyUser');
  readString('tuning');
  readString('maintenanceMode');
  readString('s3Endpoint');
  readString('s3Bucket');

  if (raw.backendType !== undefined) {
    if (raw.backendType !== 'local' && raw.backendType !== 's3') {
      throw new ActionError(422, 'params.backendType must be local or s3');
    }
    out.backendType = raw.backendType;
  }

  if (raw.clear !== undefined) {
    if (
      !Array.isArray(raw.clear) ||
      raw.clear.some((item) => typeof item !== 'string' || item.trim().length === 0)
    ) {
      throw new ActionError(422, 'params.clear must be an array of non-empty strings');
    }
    out.clear = raw.clear.map((item) => (item as string).trim());
  }

  if (raw.backupType !== undefined) {
    if (raw.backupType !== 'ct' && raw.backupType !== 'vm') {
      throw new ActionError(422, 'params.backupType must be ct or vm');
    }
    out.backupType = raw.backupType;
  }

  const readNumber = (
    key:
      | 'vmid'
      | 'backupTime'
      | 'timeoutSeconds'
      | 'rootfsGb'
      | 'cores'
      | 'memoryMb'
      | 'swapMb'
      | 'diskGb'
      | 'keepLast'
      | 'keepHourly'
      | 'keepDaily'
      | 'keepWeekly'
      | 'keepMonthly'
      | 'keepYearly'
      | 'maxDepth',
    min: number,
    max: number,
    integer = false,
  ): void => {
    const v = raw[key];
    if (v === undefined) return;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
      throw new ActionError(422, `params.${key} must be a number in [${min}, ${max}]`);
    }
    if (integer && !Number.isInteger(v)) {
      throw new ActionError(422, `params.${key} must be an integer`);
    }
    out[key] = v;
  };

  readNumber('vmid', 1, 999_999_999, true);
  readNumber('backupTime', 1, 9_999_999_999_999, true);
  readNumber('timeoutSeconds', 5, 3_600, true);
  readNumber('rootfsGb', 1, 512, true);
  readNumber('cores', 1, 8192, true);
  readNumber('memoryMb', 16, 4_194_304, true);
  readNumber('swapMb', 0, 4_194_304, true);
  readNumber('diskGb', 1, 512, true);
  for (const key of [
    'keepLast',
    'keepHourly',
    'keepDaily',
    'keepWeekly',
    'keepMonthly',
    'keepYearly',
    'maxDepth',
  ] as const) {
    readNumber(key, 0, 1_000_000, true);
  }

  const readBoolean = (
    key: 'force' | 'unprivileged' | 'start' | 'purge' | 'verifyNew' | 'destroyData' | 'keepJobConfigs',
  ): void => {
    const v = raw[key];
    if (v === undefined) return;
    if (typeof v !== 'boolean') {
      throw new ActionError(422, `params.${key} must be a boolean`);
    }
    out[key] = v;
  };
  readBoolean('force');
  readBoolean('unprivileged');
  readBoolean('start');
  readBoolean('purge');
  readBoolean('verifyNew');
  readBoolean('destroyData');
  readBoolean('keepJobConfigs');

  return out;
}

function lockKeyFor(type: ActionType, target: ActionTarget): string {
  if (type === 'pbs-store-create') {
    return `pbs:${target.source}:datastore-config`;
  }
  if (
    type === 'pbs-verify' ||
    type === 'pbs-forget' ||
    type === 'pbs-prune' ||
    type === 'pbs-gc' ||
    type === 'pbs-prune-store' ||
    type === 'pbs-store-update' ||
    type === 'pbs-store-delete'
  ) {
    return `pbs:${target.source}:${target.name}`;
  }
  return `guest:${target.source}:${target.vmid ?? target.uid}`;
}

function defaultPreview(request: ActionExecutionRequest): ActionPreview {
  return {
    allowed: true,
    summary: `${request.type} on ${request.target.name}`,
    effects: [],
    warnings: [],
    willOverwrite: [],
  };
}

function publicAction(action: InternalAction): ActionRecord {
  const { confirmTokenHash: _hash, lockKey: _lock, ...record } = action;
  return record;
}

export type { ActionDryRun, ActionCapability };
