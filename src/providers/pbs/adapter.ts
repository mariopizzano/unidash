import type {
  BackupEntry,
  BackupSource,
  Health,
  Resource,
  SourceReadError,
  Task,
} from '../../core/types.js';
import { backupEntryKey } from '../../core/types.js';
import { TtlCache } from '../../core/cache.js';
import { ProviderError, errorMessage } from '../../core/errors.js';
import type {
  ActionCapability,
  ActionExecutionRequest,
  ActionExecutionResult,
  ActionPreview,
  ActionTaskStatus,
  ActionType,
  Capabilities,
} from '../../core/action-types.js';
import { hasAnyPrivilege, hasPrivilege, type PermissionMap } from '../../core/permissions.js';
import type { Provider } from '../provider.js';
import { ProxmoxClient, type FormBody } from '../proxmox/client.js';
import type {
  PbsDedupRaw,
  PbsNodeInfo,
  PbsS3Endpoint,
  PbsS3Input,
  PbsSourceOverview,
  PbsStoreInfo,
} from '../../core/pbs-types.js';

interface PbsVersion {
  version: string;
  release?: string;
  repoid?: string;
}

interface PbsDatastoreUsage {
  store: string;
  total?: number;
  used?: number;
  avail?: number;
  'mount-status'?: string;
}

interface PbsDatastoreInfo {
  store: string;
  total?: number;
  used?: number;
  avail?: number;
  mountStatus?: string;
}

interface PbsNamespace {
  ns: string;
  comment?: string;
}

interface PbsSnapshotRow {
  'backup-type'?: string;
  'backup-id'?: string;
  'backup-time'?: number;
  size?: number;
  ns?: string;
  verification?: { state?: string };
  'verify-state'?: string;
}

interface PbsTask {
  upid: string;
  node?: string;
  worker_type?: string;
  worker_id?: string;
  status?: string;
  starttime?: number;
  endtime?: number;
  user?: string;
}

interface PbsGcStatus {
  store?: string;
  'index-data-bytes'?: number;
  'disk-bytes'?: number;
  'disk-chunks'?: number;
  'last-run-endtime'?: number;
  'last-run-state'?: string;
  'next-run'?: number;
  duration?: number;
}

interface PbsNodeStatus {
  cpu?: number;
  cpuinfo?: { cpus?: number };
  memory?: { used?: number; total?: number };
  root?: { used?: number; total?: number; avail?: number };
  uptime?: number;
}

interface PbsDatastoreConfig {
  name: string;
  path?: string;
  comment?: string;
  'gc-schedule'?: string;
  'prune-schedule'?: string;
  'verify-new'?: boolean | number;
  'notification-mode'?: string;
  'notify-user'?: string;
  tuning?: string;
  'maintenance-mode'?: string;
  backend?: unknown;
  digest?: string;
}

interface PbsS3ConfigRow {
  id: string;
  endpoint?: string;
  'access-key'?: string;
  region?: string;
  port?: number | string;
  fingerprint?: string;
  'path-style'?: boolean | number;
  'use-node-proxy'?: boolean | number;
  'provider-quirks'?: string;
  'rate-in'?: number;
  'burst-in'?: number;
  'rate-out'?: number;
  'burst-out'?: number;
}

interface PbsBucketRow {
  name?: string;
}

const TTL_SNAPSHOTS_MS = 5 * 60_000;
const TTL_TASKS_MS = 30_000;
const TTL_VERSION_MS = 60_000;
const TTL_STATUS_MS = 30_000;
const TTL_OVERVIEW_MS = 5_000;
const TTL_PERMISSIONS_MS = 60_000;
const PBS_ACTIONS: ActionType[] = [
  'pbs-verify',
  'pbs-forget',
  'pbs-prune',
  'pbs-gc',
  'pbs-prune-store',
  'pbs-store-create',
  'pbs-store-update',
  'pbs-store-delete',
  'task-stop',
];

/**
 * PBS adapter.
 *
 * Datastores are discovered from `/status/datastore-usage` (or taken from
 * config). Snapshots are read per datastore and namespace; the source is the
 * datastore, because the failure domain is the datastore, not the namespace.
 */
export class PbsAdapter implements Provider {
  readonly type = 'pbs' as const;
  private readonly cache = new TtlCache();

  constructor(
    readonly id: string,
    readonly required: boolean,
    private readonly client: ProxmoxClient,
    private readonly node: string,
    private readonly configuredDatastores?: string[],
    private readonly rwClient?: ProxmoxClient,
  ) {}

  async version(): Promise<PbsVersion> {
    return this.cache.get('version', TTL_VERSION_MS, () => this.client.get<PbsVersion>('/version'));
  }

  async health(): Promise<Health> {
    const checkedAt = new Date().toISOString();
    const started = Date.now();
    try {
      const [v, stores] = await Promise.all([this.version(), this.datastores()]);
      return {
        source: this.id,
        type: this.type,
        state: 'ok',
        configured: true,
        required: this.required,
        detail: `${stores.length} datastore(s)`,
        version: v.version,
        latencyMs: Date.now() - started,
        checkedAt,
        stale: false,
      };
    } catch (e) {
      return {
        source: this.id,
        type: this.type,
        state: 'down',
        configured: true,
        required: this.required,
        detail: errorMessage(e),
        latencyMs: Date.now() - started,
        checkedAt,
        stale: false,
      };
    }
  }

  async inventory(): Promise<Resource[]> {
    const stores = await this.datastores();
    return stores.map((store) => ({
      uid: `pbs:${this.id}/datastore/${store.store}`,
      source: this.id,
      sourceType: 'pbs',
      kind: 'datastore',
      name: store.store,
      status: store.mountStatus === 'notmounted' ? 'error' : 'running',
      node: this.node,
      tags: [],
      disk: { used: store.used ?? 0, max: store.total ?? 0 },
      content: ['backup'],
    }));
  }

  async pbsOverview(): Promise<PbsSourceOverview> {
    return this.cache.get('overview', TTL_OVERVIEW_MS, async () => {
      const errors: string[] = [];
      const [stores, configs, node, version] = await Promise.all([
        this.datastores(),
        this.client.get<PbsDatastoreConfig[]>('/config/datastore').catch((e: unknown) => {
          errors.push(`datastore config: ${errorMessage(e)}`);
          return [] as PbsDatastoreConfig[];
        }),
        this.pbsNodeInfo(),
        this.version()
          .then((v) => v.version)
          .catch(() => undefined),
      ]);

      const configByName = new Map(configs.map((c) => [c.name, c]));
      const out: PbsStoreInfo[] = [];

      for (const store of stores) {
        let dedup: PbsDedupRaw | null = null;
        try {
          const gc = await this.client.get<PbsGcStatus>(
            `/admin/datastore/${encodeURIComponent(store.store)}/gc`,
          );
          const indexDataBytes =
            typeof gc['index-data-bytes'] === 'number' ? gc['index-data-bytes'] : 0;
          const diskBytes = typeof gc['disk-bytes'] === 'number' ? gc['disk-bytes'] : 0;
          const lastRun = typeof gc['last-run-endtime'] === 'number' ? gc['last-run-endtime'] : null;
          dedup = {
            indexDataBytes,
            diskBytes,
            ...(typeof gc['disk-chunks'] === 'number' ? { diskChunks: gc['disk-chunks'] } : {}),
            ...(lastRun !== null ? { gcAt: lastRun * 1000 } : { gcAt: null }),
            ...(typeof gc['last-run-state'] === 'string' ? { gcState: gc['last-run-state'] } : {}),
            ...(typeof gc.duration === 'number' ? { gcDurationMs: gc.duration * 1000 } : {}),
          };
        } catch (e) {
          errors.push(`gc ${store.store}: ${errorMessage(e)}`);
        }

        const cfg = configByName.get(store.store);
        const backend = parseS3Backend(cfg?.backend);
        out.push({
          store: store.store,
          uid: `pbs:${this.id}/datastore/${store.store}`,
          status: store.mountStatus === 'notmounted' ? 'error' : 'running',
          usage:
            store.total !== undefined || store.used !== undefined
              ? { used: store.used ?? 0, max: store.total ?? 0 }
              : null,
          dedup,
          backend,
          ...(store.mountStatus ? { mountStatus: store.mountStatus } : {}),
          ...(cfg?.comment ? { comment: cfg.comment } : {}),
          ...(cfg?.['gc-schedule'] ? { gcSchedule: cfg['gc-schedule'] } : {}),
          ...(cfg?.['verify-new'] !== undefined ? { verifyNew: Boolean(cfg['verify-new']) } : {}),
          ...(cfg?.['notification-mode']
            ? { notificationMode: cfg['notification-mode'] }
            : {}),
          ...(cfg?.['notify-user'] ? { notifyUser: cfg['notify-user'] } : {}),
          ...(cfg?.tuning ? { tuning: cfg.tuning } : {}),
          ...(cfg?.['maintenance-mode'] !== undefined
            ? { maintenanceMode: cfg['maintenance-mode'] ?? null }
            : {}),
          ...(cfg?.path ? { path: cfg.path } : {}),
        });
      }

      return {
        source: this.id,
        node: { ...node, ...(version ? { version } : {}) },
        stores: out,
        ...(errors.length > 0 ? { errors } : {}),
      };
    });
  }

  async listS3Endpoints(): Promise<PbsS3Endpoint[]> {
    const rows = await this.client.get<PbsS3ConfigRow[]>('/config/s3');
    if (!Array.isArray(rows)) throw new Error('PBS /config/s3 returned an unexpected response');
    return rows.map((row) => mapS3Endpoint(row));
  }

  async listS3Buckets(id: string): Promise<string[]> {
    const rows = await this.client.get<Array<PbsBucketRow | string>>(
      `/config/s3/${encodeURIComponent(id)}/list-buckets`,
    );
    if (!Array.isArray(rows)) return [];
    return rows
      .map((row) => (typeof row === 'string' ? row : row?.name))
      .filter((name): name is string => typeof name === 'string' && name.length > 0);
  }

  async createS3Endpoint(input: PbsS3Input): Promise<PbsS3Endpoint> {
    const rw = this.rwClient;
    if (!rw) throw new Error('read-write token not configured');
    const id = requireS3Id(input.id);
    const endpoint = requireText(input.endpoint, 'endpoint');
    const accessKey = requireText(input.accessKey, 'accessKey');
    const secretKey = requireText(input.secretKey, 'secretKey');
    const body: FormBody = {
      id,
      endpoint,
      'access-key': accessKey,
      'secret-key': secretKey,
    };
    addS3OptionalFields(body, input);
    await rw.post<null>('/config/s3', body);
    return this.readS3Endpoint(id);
  }

  async updateS3Endpoint(idValue: string, input: PbsS3Input): Promise<PbsS3Endpoint> {
    const rw = this.rwClient;
    if (!rw) throw new Error('read-write token not configured');
    const id = requireS3Id(idValue);
    const body: FormBody = {};
    if (input.endpoint !== undefined) body.endpoint = requireText(input.endpoint, 'endpoint');
    if (input.accessKey !== undefined) body['access-key'] = requireText(input.accessKey, 'accessKey');
    if (input.secretKey !== undefined && input.secretKey !== '') {
      body['secret-key'] = input.secretKey;
    }
    addS3OptionalFields(body, input);
    if (Object.keys(body).length === 0) throw new Error('no S3 endpoint changes provided');
    await rw.put<null>(`/config/s3/${encodeURIComponent(id)}`, body);
    return this.readS3Endpoint(id);
  }

  async deleteS3Endpoint(idValue: string): Promise<void> {
    const rw = this.rwClient;
    if (!rw) throw new Error('read-write token not configured');
    const id = requireS3Id(idValue);
    await rw.delete<null>(`/config/s3/${encodeURIComponent(id)}`);
  }

  private async readS3Endpoint(id: string): Promise<PbsS3Endpoint> {
    const row = await this.client.get<PbsS3ConfigRow>(`/config/s3/${encodeURIComponent(id)}`);
    return mapS3Endpoint({ ...row, id: row.id ?? id });
  }

  private async pbsNodeInfo(): Promise<PbsNodeInfo> {
    try {
      const status = await this.client.get<PbsNodeStatus>(
        `/nodes/${encodeURIComponent(this.node)}/status`,
      );
      const cpus =
        typeof status.cpuinfo?.cpus === 'number' && status.cpuinfo.cpus > 0
          ? status.cpuinfo.cpus
          : undefined;
      const cpu =
        typeof status.cpu === 'number' && cpus !== undefined
          ? { used: status.cpu * cpus, max: cpus }
          : undefined;
      const mem =
        typeof status.memory?.used === 'number' && typeof status.memory?.total === 'number'
          ? { used: status.memory.used, max: status.memory.total }
          : undefined;
      const root =
        typeof status.root?.used === 'number' && typeof status.root?.total === 'number'
          ? { used: status.root.used, max: status.root.total }
          : undefined;
      return {
        name: this.node,
        available: true,
        ...(cpu ? { cpu } : {}),
        ...(mem ? { mem } : {}),
        ...(root ? { root } : {}),
        ...(typeof status.uptime === 'number' ? { uptime: status.uptime } : {}),
      };
    } catch (e) {
      return { name: this.node, available: false, reason: errorMessage(e) };
    }
  }

  async tasks(limit = 25): Promise<Task[]> {
    const rows = await this.cache.get('tasks', TTL_TASKS_MS, () =>
      this.client.get<PbsTask[]>(`/nodes/${this.node}/tasks`, { limit }),
    );
    return rows
      .map((t) => mapTask(t, this.id))
      .sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))
      .slice(0, limit);
  }

  async taskLog(taskId: string, node?: string): Promise<string[]> {
    const client = this.rwClient ?? this.client;
    const taskNode = node ?? this.node;
    const rows = await client.get<{ t?: string }[]>(
      `/nodes/${encodeURIComponent(taskNode)}/tasks/${encodeURIComponent(taskId)}/log`,
      { limit: 500 },
    );
    return rows
      .map((r) => r.t)
      .filter((v): v is string => typeof v === 'string' && v.length > 0);
  }

  async stopTask(taskId: string, node?: string): Promise<void> {
    const rw = this.rwClient;
    if (!rw) throw new Error('read-write token not configured');
    const taskNode = node ?? this.node;
    await rw.delete<null>(
      `/nodes/${encodeURIComponent(taskNode)}/tasks/${encodeURIComponent(taskId)}`,
    );
  }

  async backupSources(): Promise<BackupSource[]> {
    return this.cache.get('backupSources', TTL_SNAPSHOTS_MS, async () => {
      const stores = await this.datastores();
      const out: BackupSource[] = [];

      for (const store of stores) {
        const errors: SourceReadError[] = [];
        const namespaces = await this.namespaces(store.store, errors);
        const entries = new Map<string, BackupEntry>();

        for (const ns of namespaces) {
          try {
            const rows = await this.client.get<PbsSnapshotRow[]>(
              `/admin/datastore/${encodeURIComponent(store.store)}/snapshots`,
              ns ? { ns } : undefined,
            );
            for (const row of rows) {
              const id = row['backup-id'];
              if (!id || !/^\d+$/.test(id)) continue;
              const vmid = Number(id);
              const at = (row['backup-time'] ?? 0) * 1000;
              const key = backupEntryKey(vmid);
              const verifyState = verifyStateOf(row);
              const cur = entries.get(key);
              if (cur) {
                cur.copies += 1;
                const newer = cur.lastAt === null || at >= cur.lastAt;
                cur.lastAt = cur.lastAt === null ? at : Math.max(cur.lastAt, at);
                if (newer) cur.verifyState = verifyState;
              } else {
                entries.set(key, {
                  copies: 1,
                  lastAt: at,
                  ...(verifyState ? { verifyState } : {}),
                });
              }
            }
          } catch (e) {
            errors.push({
              target: ns ? `${store.store}/${ns}` : store.store,
              message: errorMessage(e),
            });
          }
        }

        out.push({
          key: `${this.id}/${store.store}`,
          ownerType: 'pbs',
          label: store.store,
          failureDomain: `${this.id}/${store.store}`,
          entries,
          ...(errors.length > 0 ? { errors } : {}),
        });
      }

      return out;
    });
  }

  private datastores(): Promise<PbsDatastoreInfo[]> {
    return this.cache.get('datastores', TTL_STATUS_MS, async () => {
      const usage = await this.client.get<PbsDatastoreUsage[]>('/status/datastore-usage');
      if (!Array.isArray(usage)) throw new Error('datastore-usage: unexpected response');

      const info: PbsDatastoreInfo[] = usage.map((u) => ({
        store: u.store,
        ...(u.total !== undefined ? { total: u.total } : {}),
        ...(u.used !== undefined ? { used: u.used } : {}),
        ...(u.avail !== undefined ? { avail: u.avail } : {}),
        ...(u['mount-status'] ? { mountStatus: u['mount-status'] } : {}),
      }));

      if (!this.configuredDatastores || this.configuredDatastores.length === 0) return info;

      return this.configuredDatastores.map(
        (store) => info.find((i) => i.store === store) ?? { store },
      );
    });
  }

  private async namespaces(store: string, errors: SourceReadError[]): Promise<string[]> {
    try {
      const rows = await this.client.get<PbsNamespace[]>(
        `/admin/datastore/${encodeURIComponent(store)}/namespace`,
        { 'max-depth': 7 },
      );
      const names = rows.map((r) => r.ns).filter((ns) => typeof ns === 'string' && ns.length > 0);
      return ['', ...Array.from(new Set(names))];
    } catch (e) {
      // Older PBS releases may not expose namespaces: that is not an error,
      // the root namespace is still readable.
      if (!(e instanceof ProviderError) || (e.status !== 404 && e.status !== 501)) {
        errors.push({ target: `${store}/namespace`, message: errorMessage(e) });
      }
      return [''];
    }
  }

  async capabilities(): Promise<Capabilities> {
    const checkedAt = new Date().toISOString();
    if (!this.rwClient) {
      return this.deniedCapabilities('read-write token not configured', checkedAt);
    }
    try {
      const perms = await this.permissions();
      const verify =
        hasAnyPrivilege(perms, '/datastore', 'Datastore.Verify') ||
        hasAnyPrivilege(perms, '/datastore', 'Datastore.Backup');
      const modify = hasAnyPrivilege(perms, '/datastore', 'Datastore.Modify');
      const prune = hasAnyPrivilege(perms, '/datastore', 'Datastore.Prune');
      const allocate = hasAnyPrivilege(perms, '/datastore', 'Datastore.Allocate');
      const canCreateStore = hasPrivilege(perms, '/datastore', 'Datastore.Allocate');
      const forget = modify || prune;
      const s3Manage = hasAnyPrivilege(perms, '/system/s3-endpoint', 'Sys.Modify');
      const cap = (action: ActionType, allowed: boolean, reason: string): ActionCapability => ({
        action,
        allowed,
        ...(allowed ? {} : { reason }),
      });
      return {
        source: this.id,
        type: this.type,
        readOnlyToken: false,
        checkedAt,
        actions: [
          cap('pbs-verify', verify, 'Datastore.Verify or Datastore.Backup is not granted on /datastore'),
          cap('pbs-forget', forget, 'Datastore.Modify or Datastore.Prune is not granted on /datastore'),
          cap('pbs-prune', prune, 'Datastore.Prune is not granted on /datastore'),
          cap('pbs-gc', modify, 'Datastore.Modify is not granted on /datastore'),
          cap(
            'pbs-prune-store',
            modify || prune,
            'Datastore.Modify or Datastore.Prune is not granted on /datastore',
          ),
          cap('pbs-store-create', canCreateStore, 'Datastore.Allocate is not granted on /datastore'),
          cap('pbs-store-update', modify, 'Datastore.Modify is not granted on /datastore'),
          cap('pbs-store-delete', allocate, 'Datastore.Allocate is not granted on /datastore'),
          cap('task-stop', hasAnyPrivilege(perms, '/', 'Sys.Modify'), 'Sys.Modify is not granted'),
        ],
        s3Manage: {
          allowed: s3Manage,
          ...(s3Manage
            ? {}
            : { reason: 'Sys.Modify is not granted on /system/s3-endpoint' }),
        },
      };
    } catch (e) {
      return this.deniedCapabilities(errorMessage(e), checkedAt, false);
    }
  }

  private deniedCapabilities(
    reason: string,
    checkedAt: string,
    readOnlyToken = !this.rwClient,
  ): Capabilities {
    return {
      source: this.id,
      type: this.type,
      readOnlyToken,
      checkedAt,
      actions: PBS_ACTIONS.map((action): ActionCapability => ({ action, allowed: false, reason })),
      s3Manage: { allowed: false, reason },
    };
  }

  private permissions(): Promise<PermissionMap> {
    return this.cache.get('permissions', TTL_PERMISSIONS_MS, () => {
      if (!this.rwClient) throw new Error('read-write token not configured');
      return this.rwClient.get<PermissionMap>('/access/permissions');
    });
  }

  async previewAction(request: ActionExecutionRequest): Promise<ActionPreview> {
    const deny = (reason: string): ActionPreview => ({
      allowed: false,
      reason,
      summary: '',
      effects: [],
      warnings: [],
      willOverwrite: [],
    });

    if (!this.rwClient) return deny('read-write token not configured');
    if (request.target.kind !== 'datastore') return deny('target must be a PBS datastore');
    if (request.params.datastore && request.params.datastore !== request.target.name) {
      return deny('datastore param must match the target');
    }

    const store = request.target.name;
    const vmid = request.params.vmid;

    let perms: PermissionMap;
    try {
      perms = await this.permissions();
    } catch (e) {
      return deny(errorMessage(e));
    }

    if (request.type === 'pbs-verify') {
      if (vmid !== undefined && !request.params.backupType) {
        return deny('backupType (ct or vm) is required when vmid is set');
      }

      const allowed =
        hasPrivilege(perms, `/datastore/${store}`, 'Datastore.Verify') ||
        hasPrivilege(perms, `/datastore/${store}`, 'Datastore.Backup');
      if (!allowed) {
        return deny(`Datastore.Verify or Datastore.Backup is not granted on /datastore/${store}`);
      }

      const filters = [
        vmid !== undefined ? `backup-id ${vmid}` : undefined,
        request.params.backupType ? `backup-type ${request.params.backupType}` : undefined,
        request.params.namespace ? `namespace ${request.params.namespace}` : undefined,
        request.params.backupTime !== undefined
          ? `backup-time ${request.params.backupTime}`
          : undefined,
      ].filter((v): v is string => Boolean(v));

      return {
        allowed: true,
        summary: `verify datastore ${store}${filters.length > 0 ? ` (${filters.join(', ')})` : ''}`,
        effects: [
          `Run a PBS verify task on datastore ${store}${filters.length > 0 ? ` with ${filters.join(', ')}` : ''}.`,
          'Verification updates the verify state of the matching snapshots.',
        ],
        warnings:
          filters.length === 0
            ? ['No filters: every snapshot in the datastore is verified and the task can take a long time.']
            : [],
        willOverwrite: [],
      };
    }

    if (request.type === 'pbs-forget') {
      if (vmid === undefined || !request.params.backupType) {
        return deny('vmid and backupType (ct or vm) are required for pbs-forget');
      }
      const allowed =
        hasPrivilege(perms, `/datastore/${store}`, 'Datastore.Modify') ||
        hasPrivilege(perms, `/datastore/${store}`, 'Datastore.Prune');
      if (!allowed) {
        return deny(`Datastore.Modify or Datastore.Prune is not granted on /datastore/${store}`);
      }

      let rows: PbsSnapshotRow[];
      try {
        rows = await this.snapshots(store, {
          backupType: request.params.backupType,
          backupId: String(vmid),
          ...(request.params.namespace ? { ns: request.params.namespace } : {}),
          ...(request.params.backupTime !== undefined
            ? { backupTime: request.params.backupTime }
            : {}),
        });
      } catch (e) {
        return deny(errorMessage(e));
      }
      if (rows.length === 0) {
        return deny(`no matching snapshots in ${store} for ${request.params.backupType}/${vmid}`);
      }

      const times = rows.map((row) =>
        new Date((row['backup-time'] ?? 0) * 1000).toISOString(),
      );
      return {
        allowed: true,
        summary: `forget ${rows.length} snapshot(s) in ${store} for ${request.params.backupType}/${vmid}`,
        effects: rows.map(
          (row) =>
            `Delete ${store} · ${request.params.backupType}/${vmid} · ${new Date(
              (row['backup-time'] ?? 0) * 1000,
            ).toISOString()}.`,
        ),
        warnings: [
          'Destructive: the selected PBS snapshots are removed and cannot be recovered.',
          'The dry-run above lists every snapshot that will be deleted.',
        ],
        willOverwrite: times,
      };
    }

    if (request.type === 'pbs-prune') {
      const allowed = hasPrivilege(perms, `/datastore/${store}`, 'Datastore.Prune');
      if (!allowed) return deny(`Datastore.Prune is not granted on /datastore/${store}`);
      const p = request.params;
      if (vmid === undefined || !p.backupType) {
        return deny('vmid and backupType (ct or vm) are required for pbs-prune');
      }
      const policy: string[] = [];
      const keepFields: Array<[keyof typeof p, string]> = [
        ['keepLast', 'keep-last'],
        ['keepHourly', 'keep-hourly'],
        ['keepDaily', 'keep-daily'],
        ['keepWeekly', 'keep-weekly'],
        ['keepMonthly', 'keep-monthly'],
        ['keepYearly', 'keep-yearly'],
      ];
      for (const [key, label] of keepFields) {
        const value = p[key];
        if (typeof value === 'number') policy.push(`${label}=${value}`);
      }
      if (p.maxDepth !== undefined) policy.push(`max-depth=${p.maxDepth}`);
      if (policy.length === 0) {
        return deny('at least one keep-* or maxDepth retention option is required for pbs-prune');
      }
      return {
        allowed: true,
        summary: `prune ${p.backupType}/${vmid} in datastore ${store} (${policy.join(', ')})`,
        effects: [
          `Run PBS prune for ${p.backupType}/${vmid} on datastore ${store}${p.namespace ? ` namespace ${p.namespace}` : ''}.`,
          `Retention policy: ${policy.join(', ')}.`,
          'Snapshots outside the retention policy for this backup group are removed by PBS.',
        ],
        warnings: ['Destructive: pruned snapshots are removed and cannot be recovered.'],
        willOverwrite: [],
      };
    }

    if (request.type === 'pbs-gc') {
      const allowed = hasPrivilege(perms, `/datastore/${store}`, 'Datastore.Modify');
      if (!allowed) return deny(`Datastore.Modify is not granted on /datastore/${store}`);
      return {
        allowed: true,
        summary: `run garbage collection on datastore ${store}`,
        effects: [
          `Start a PBS garbage collection task on datastore ${store}.`,
          'Unreferenced chunks are removed; existing snapshots remain available.',
        ],
        warnings: ['Garbage collection can take a long time on large datastores.'],
        willOverwrite: [],
      };
    }

    if (request.type === 'pbs-prune-store') {
      const allowed =
        hasPrivilege(perms, `/datastore/${store}`, 'Datastore.Modify') ||
        hasPrivilege(perms, `/datastore/${store}`, 'Datastore.Prune');
      if (!allowed) {
        return deny(`Datastore.Modify or Datastore.Prune is not granted on /datastore/${store}`);
      }
      const { body, policy } = collectKeepOptions(request.params);
      if (policy.length === 0) {
        return deny('at least one keep-* or maxDepth retention option is required for pbs-prune-store');
      }
      return {
        allowed: true,
        summary: `prune datastore ${store}${request.params.namespace ? ` namespace ${request.params.namespace}` : ''} (${policy.join(', ')})`,
        effects: [
          `Run a datastore-wide PBS prune job on ${store}${request.params.namespace ? ` namespace ${request.params.namespace}` : ''}.`,
          `Retention policy: ${policy.join(', ')}.`,
          'Snapshots outside the retention policy are removed by PBS.',
        ],
        warnings: ['Destructive: pruned snapshots are removed and cannot be recovered.'],
        willOverwrite: [],
      };
    }

    if (request.type === 'pbs-store-create') {
      const p = request.params;
      if (!p.name || !/^[a-z][a-z0-9._-]{0,63}$/.test(p.name)) {
        return deny('params.name must be a valid datastore name ([a-z][a-z0-9._-]{0,63})');
      }
      if (!p.path || !p.path.startsWith('/')) {
        return deny('params.path must be an absolute path');
      }
      const backendType = p.backendType ?? 'local';
      if (backendType !== 'local' && backendType !== 's3') {
        return deny('params.backendType must be local or s3');
      }
      if (backendType === 's3' && (!p.s3Endpoint || !p.s3Bucket)) {
        return deny('params.s3Endpoint and params.s3Bucket are required for an S3-backed datastore');
      }
      if (!hasPrivilege(perms, '/datastore', 'Datastore.Allocate')) {
        return deny('Datastore.Allocate is not granted on /datastore');
      }
      return {
        allowed: true,
        summary: `create ${backendType} datastore ${p.name} at ${p.path}`,
        effects: [
          `Create PBS datastore ${p.name} with ${
            backendType === 's3'
              ? `S3 backend endpoint ${p.s3Endpoint} and bucket ${p.s3Bucket} (path is the local cache)`
              : `local path ${p.path}`
          }.`,
          ...(p.gcSchedule ? [`GC schedule: ${p.gcSchedule}.`] : []),
          ...(p.pruneSchedule ? [`Prune schedule: ${p.pruneSchedule}.`] : []),
          ...(p.comment ? [`Comment: ${p.comment}.`] : []),
        ],
        warnings:
          backendType === 's3'
            ? ['The path is used as a local cache for the S3-backed datastore.']
            : [],
        willOverwrite: [],
      };
    }

    if (request.type === 'pbs-store-update') {
      const allowed = hasPrivilege(perms, `/datastore/${store}`, 'Datastore.Modify');
      if (!allowed) return deny(`Datastore.Modify is not granted on /datastore/${store}`);
      if (request.params.clear?.some((field) => !STORE_CLEAR_FIELDS.has(field))) {
        return deny('params.clear contains an unsupported field');
      }
      if (
        request.params.notificationMode !== undefined &&
        !['legacy-sendmail', 'notification-system'].includes(request.params.notificationMode)
      ) {
        return deny('params.notificationMode must be legacy-sendmail or notification-system');
      }
      if (
        request.params.maintenanceMode !== undefined &&
        request.params.maintenanceMode !== null &&
        !['read-only', 'offline'].includes(request.params.maintenanceMode)
      ) {
        return deny('params.maintenanceMode must be read-only or offline');
      }
      if (
        request.params.verifyNew !== undefined &&
        typeof request.params.verifyNew !== 'boolean'
      ) {
        return deny('params.verifyNew must be a boolean');
      }
      const { changes, deletes } = collectStoreUpdate(request.params);
      if (changes.length === 0 && deletes.length === 0) {
        return deny('no datastore changes provided');
      }
      return {
        allowed: true,
        summary: `update datastore ${store} (${[...changes, ...deletes.map((d) => `clear ${d}`)].join(', ')})`,
        effects: [
          ...changes.map((c) => `Set ${c} on datastore ${store}.`),
          ...deletes.map((c) => `Clear ${c} on datastore ${store}.`),
        ],
        warnings: [],
        willOverwrite: [],
      };
    }

    if (request.type === 'pbs-store-delete') {
      const allowed = hasPrivilege(perms, `/datastore/${store}`, 'Datastore.Allocate');
      if (!allowed) return deny(`Datastore.Allocate is not granted on /datastore/${store}`);
      const destroyData = request.params.destroyData === true;
      const keepJobConfigs = request.params.keepJobConfigs === true;
      return {
        allowed: true,
        summary: `delete datastore ${store}${destroyData ? ' and DESTROY its data' : ' (configuration only)'}`,
        effects: [
          `Remove the PBS datastore configuration for ${store}.`,
          keepJobConfigs
            ? 'Related job configurations are kept.'
            : 'Related verify, sync, prune and tape job configurations and ACL entries are removed.',
          destroyData
            ? 'The underlying datastore contents are permanently deleted from disk.'
            : 'Backup data on the underlying path is NOT deleted.',
        ],
        warnings: destroyData
          ? [
              'DESTRUCTIVE: all snapshots and chunks stored under this datastore will be permanently deleted.',
            ]
          : ['The datastore is removed from PBS; the data directory is left untouched.'],
        willOverwrite: destroyData ? [store] : [],
      };
    }

    return deny(`action ${request.type} is not supported by PBS`);
  }

  async executeAction(request: ActionExecutionRequest): Promise<ActionExecutionResult> {
    const rw = this.rwClient;
    if (!rw) throw new Error('read-write token not configured');
    if (request.target.kind !== 'datastore') throw new Error('target must be a PBS datastore');
    if (request.params.datastore && request.params.datastore !== request.target.name) {
      throw new Error('datastore param must match the target');
    }

    const store = request.target.name;

    if (request.type === 'pbs-forget') {
      const vmid = request.params.vmid;
      const backupType = request.params.backupType;
      if (vmid === undefined || !backupType) {
        throw new Error('vmid and backupType are required for pbs-forget');
      }
      const rows = await this.snapshots(store, {
        backupType,
        backupId: String(vmid),
        ...(request.params.namespace ? { ns: request.params.namespace } : {}),
        ...(request.params.backupTime !== undefined
          ? { backupTime: request.params.backupTime }
          : {}),
      });
      if (rows.length === 0) throw new Error('no matching snapshots');
      for (const row of rows) {
        const time = row['backup-time'];
        if (time === undefined) throw new Error('snapshot without backup-time');
        await rw.delete<null>(`/admin/datastore/${encodeURIComponent(store)}/snapshots`, {
          'backup-type': backupType,
          'backup-id': String(vmid),
          'backup-time': time,
          ...(request.params.namespace ? { ns: request.params.namespace } : {}),
        });
      }
      return { upid: `pbs-forget:${store}:${vmid}:${Date.now()}`, node: this.node };
    }

    if (request.type === 'pbs-prune') {
      const p = request.params;
      if (p.vmid === undefined || !p.backupType) {
        throw new Error('vmid and backupType are required for pbs-prune');
      }
      const body: Record<string, string | number | boolean> = {
        'backup-id': p.vmid,
        'backup-type': p.backupType,
      };
      const keepFields: Array<[keyof typeof p, string]> = [
        ['keepLast', 'keep-last'],
        ['keepHourly', 'keep-hourly'],
        ['keepDaily', 'keep-daily'],
        ['keepWeekly', 'keep-weekly'],
        ['keepMonthly', 'keep-monthly'],
        ['keepYearly', 'keep-yearly'],
      ];
      for (const [key, label] of keepFields) {
        const value = p[key];
        if (typeof value === 'number') body[label] = value;
      }
      if (p.maxDepth !== undefined) body['max-depth'] = p.maxDepth;
      if (p.namespace) body.ns = p.namespace;
      if (Object.keys(body).filter((k) => k !== 'backup-id' && k !== 'backup-type' && k !== 'ns').length === 0) {
        throw new Error('at least one retention option is required for pbs-prune');
      }
      const res = await rw.post<unknown>(
        `/admin/datastore/${encodeURIComponent(store)}/prune`,
        body,
      );
      if (typeof res === 'string' && res.length > 0) return { upid: res, node: this.node };
      const items = Array.isArray(res) ? res : [];
      const removed = items.filter(
        (item) =>
          typeof item === 'object' &&
          item !== null &&
          (item as Record<string, unknown>).keep === false,
      ).length;
      return {
        upid: `local:pbs-prune:${store}:${removed}:${Date.now()}`,
        node: this.node,
      };
    }

    if (request.type === 'pbs-gc') {
      const upid = await rw.post<unknown>(
        `/admin/datastore/${encodeURIComponent(store)}/gc`,
      );
      if (typeof upid !== 'string' || upid.length === 0) {
        throw new Error('PBS did not return a task UPID for garbage collection');
      }
      this.cache.invalidate('overview');
      return { upid, node: this.node };
    }

    if (request.type === 'pbs-prune-store') {
      const { body } = collectKeepOptions(request.params);
      const res = await rw.post<unknown>(
        `/admin/datastore/${encodeURIComponent(store)}/prune-datastore`,
        body,
      );
      this.cache.invalidate('overview');
      if (typeof res === 'string' && res.length > 0) return { upid: res, node: this.node };
      return { upid: `local:pbs-prune-store:${store}:${Date.now()}`, node: this.node };
    }

    if (request.type === 'pbs-store-create') {
      const p = request.params;
      if (!p.name || !p.path) throw new Error('name and path are required for pbs-store-create');
      const body: FormBody = { name: p.name, path: p.path };
      if (p.comment !== undefined) body.comment = p.comment;
      if (p.gcSchedule !== undefined) body['gc-schedule'] = p.gcSchedule;
      if (p.pruneSchedule !== undefined) body['prune-schedule'] = p.pruneSchedule;
      if (p.verifyNew !== undefined) body['verify-new'] = p.verifyNew;
      if (p.notificationMode !== undefined) body['notification-mode'] = p.notificationMode;
      if (p.notifyUser !== undefined) body['notify-user'] = p.notifyUser;
      if (p.tuning !== undefined) body.tuning = p.tuning;
      const backendType = p.backendType ?? 'local';
      if (backendType === 's3') {
        if (!p.s3Endpoint || !p.s3Bucket) {
          throw new Error('s3Endpoint and s3Bucket are required for an S3-backed datastore');
        }
        body.backend = `type=s3,client=${p.s3Endpoint},bucket=${p.s3Bucket}`;
      }
      const res = await rw.post<unknown>('/config/datastore', body);
      this.cache.invalidate('overview');
      this.cache.invalidate('datastores');
      if (typeof res === 'string' && res.length > 0) return { upid: res, node: this.node };
      return { upid: `local:pbs-store-create:${p.name}:${Date.now()}`, node: this.node };
    }

    if (request.type === 'pbs-store-update') {
      const { body } = collectStoreUpdate(request.params);
      if (Object.keys(body).length === 0) throw new Error('no datastore changes provided');
      await rw.put<unknown>(`/config/datastore/${encodeURIComponent(store)}`, body);
      this.cache.invalidate('overview');
      return { upid: `local:pbs-store-update:${store}:${Date.now()}`, node: this.node };
    }

    if (request.type === 'pbs-store-delete') {
      const res = await rw.delete<unknown>(`/config/datastore/${encodeURIComponent(store)}`, {
        'destroy-data': request.params.destroyData === true ? 1 : 0,
        'keep-job-configs': request.params.keepJobConfigs === true ? 1 : 0,
      });
      this.cache.invalidate('overview');
      this.cache.invalidate('datastores');
      if (typeof res === 'string' && res.length > 0) return { upid: res, node: this.node };
      return { upid: `local:pbs-store-delete:${store}:${Date.now()}`, node: this.node };
    }

    if (request.type !== 'pbs-verify') throw new Error(`action ${request.type} is not supported by PBS`);

    const body: FormBody = { 'ignore-verified': false };
    if (request.params.vmid !== undefined) body['backup-id'] = request.params.vmid;
    if (request.params.backupType) body['backup-type'] = request.params.backupType;
    if (request.params.namespace) body.ns = request.params.namespace;
    if (request.params.backupTime !== undefined) body['backup-time'] = request.params.backupTime;

    const upid = await rw.post<string>(
      `/admin/datastore/${encodeURIComponent(store)}/verify`,
      body,
    );
    return { upid, node: this.node };
  }

  private async snapshots(
    store: string,
    filters: { backupType?: string; backupId?: string; ns?: string; backupTime?: number },
  ): Promise<PbsSnapshotRow[]> {
    const rw = this.rwClient;
    if (!rw) throw new Error('read-write token not configured');
    const params: Record<string, string | number | undefined> = {};
    if (filters.backupType) params['backup-type'] = filters.backupType;
    if (filters.backupId) params['backup-id'] = filters.backupId;
    if (filters.ns) params.ns = filters.ns;
    if (filters.backupTime !== undefined) params['backup-time'] = filters.backupTime;
    return rw.get<PbsSnapshotRow[]>(
      `/admin/datastore/${encodeURIComponent(store)}/snapshots`,
      params,
    );
  }

  async actionStatus(upid: string, node?: string): Promise<ActionTaskStatus> {
    if (
      upid.startsWith('pbs-forget:') ||
      upid.startsWith('local:pbs-prune:') ||
      upid.startsWith('local:pbs-prune-store:') ||
      upid.startsWith('local:pbs-store-')
    ) {
      return { state: 'ok', exitStatus: 'OK' };
    }
    const client = this.rwClient ?? this.client;
    const taskNode = node ?? this.node;
    const status = await client.get<{ status?: string; exitstatus?: string }>(
      `/nodes/${encodeURIComponent(taskNode)}/tasks/${encodeURIComponent(upid)}/status`,
    );
    if (status.status === 'running') return { state: 'running' };
    const exitStatus = status.exitstatus;
    if (!exitStatus) return { state: 'unknown' };
    const ok =
      exitStatus === 'OK' || exitStatus.startsWith('OK ') || exitStatus.startsWith('WARNINGS');

    let log: string[] | undefined;
    try {
      const rows = await client.get<{ t?: string }[]>(
        `/nodes/${encodeURIComponent(taskNode)}/tasks/${encodeURIComponent(upid)}/log`,
        { limit: 20 },
      );
      const lines = rows
        .map((r) => r.t)
        .filter((v): v is string => typeof v === 'string' && v.length > 0);
      if (lines.length > 0) log = lines;
    } catch {
      // best-effort
    }

    return { state: ok ? 'ok' : 'error', exitStatus, ...(log ? { log } : {}) };
  }
}

const STORE_CLEAR_FIELDS = new Set([
  'comment',
  'gc-schedule',
  'verify-new',
  'notification-mode',
  'notify-user',
  'tuning',
  'maintenance-mode',
]);

const KEEP_FIELDS: Array<[keyof ActionExecutionRequest['params'], string]> = [
  ['keepLast', 'keep-last'],
  ['keepHourly', 'keep-hourly'],
  ['keepDaily', 'keep-daily'],
  ['keepWeekly', 'keep-weekly'],
  ['keepMonthly', 'keep-monthly'],
  ['keepYearly', 'keep-yearly'],
];

function collectKeepOptions(params: ActionExecutionRequest['params']): {
  body: FormBody;
  policy: string[];
} {
  const body: FormBody = {};
  const policy: string[] = [];
  for (const [key, label] of KEEP_FIELDS) {
    const value = params[key];
    if (typeof value === 'number') {
      body[label] = value;
      policy.push(`${label}=${value}`);
    }
  }
  if (params.maxDepth !== undefined) {
    body['max-depth'] = params.maxDepth;
    policy.push(`max-depth=${params.maxDepth}`);
  }
  if (params.namespace) body.ns = params.namespace;
  return { body, policy };
}

function collectStoreUpdate(params: ActionExecutionRequest['params']): {
  body: FormBody;
  changes: string[];
  deletes: string[];
} {
  const body: FormBody = {};
  const changes: string[] = [];
  const deletes: string[] = [];
  if (params.comment !== undefined) {
    body.comment = params.comment;
    changes.push('comment');
  }
  if (params.gcSchedule !== undefined) {
    body['gc-schedule'] = params.gcSchedule;
    changes.push('gc-schedule');
  }
  if (params.verifyNew !== undefined) {
    body['verify-new'] = params.verifyNew;
    changes.push('verify-new');
  }
  if (params.notificationMode !== undefined) {
    body['notification-mode'] = params.notificationMode;
    changes.push('notification-mode');
  }
  if (params.notifyUser !== undefined) {
    body['notify-user'] = params.notifyUser;
    changes.push('notify-user');
  }
  if (params.tuning !== undefined) {
    body.tuning = params.tuning;
    changes.push('tuning');
  }
  if (typeof params.maintenanceMode === 'string') {
    body['maintenance-mode'] = params.maintenanceMode;
    changes.push('maintenance-mode');
  }
  for (const field of params.clear ?? []) {
    if (STORE_CLEAR_FIELDS.has(field)) deletes.push(field);
  }
  if (deletes.length > 0) body.delete = deletes;
  return { body, changes, deletes };
}

function parseS3Backend(raw: unknown): PbsStoreInfo['backend'] {
  const values: Record<string, string> = {};
  if (typeof raw === 'string') {
    for (const pair of raw.split(',')) {
      const idx = pair.indexOf('=');
      if (idx <= 0) continue;
      values[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
    }
  } else if (typeof raw === 'object' && raw !== null) {
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (value !== undefined && value !== null) values[key] = String(value);
    }
  }
  if ((values.type ?? '').toLowerCase() !== 's3') return { type: 'local' };
  return {
    type: 's3',
    endpoint: values.client ?? values.endpoint ?? '',
    bucket: values.bucket ?? '',
  };
}

function mapS3Endpoint(row: PbsS3ConfigRow): PbsS3Endpoint {
  const num = (value: unknown): number | undefined => {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
      return Number(value);
    }
    return undefined;
  };
  const bool = (value: unknown): boolean | undefined => {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    if (typeof value === 'string') return value === '1' || value.toLowerCase() === 'true';
    return undefined;
  };
  const port = num(row.port);
  const pathStyle = bool(row['path-style']);
  const useNodeProxy = bool(row['use-node-proxy']);
  const rateIn = num(row['rate-in']);
  const burstIn = num(row['burst-in']);
  const rateOut = num(row['rate-out']);
  const burstOut = num(row['burst-out']);
  return {
    id: String(row.id ?? ''),
    endpoint: typeof row.endpoint === 'string' ? row.endpoint : '',
    ...(typeof row['access-key'] === 'string' && row['access-key']
      ? { accessKey: row['access-key'] }
      : {}),
    ...(typeof row.region === 'string' && row.region ? { region: row.region } : {}),
    ...(port !== undefined ? { port } : {}),
    ...(typeof row.fingerprint === 'string' && row.fingerprint
      ? { fingerprint: row.fingerprint }
      : {}),
    ...(pathStyle !== undefined ? { pathStyle } : {}),
    ...(useNodeProxy !== undefined ? { useNodeProxy } : {}),
    ...(typeof row['provider-quirks'] === 'string' && row['provider-quirks']
      ? { providerQuirks: row['provider-quirks'] }
      : {}),
    ...(rateIn !== undefined ? { rateIn } : {}),
    ...(burstIn !== undefined ? { burstIn } : {}),
    ...(rateOut !== undefined ? { rateOut } : {}),
    ...(burstOut !== undefined ? { burstOut } : {}),
  };
}

function requireS3Id(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)) {
    throw new Error('S3 endpoint id must match [a-z0-9][a-z0-9_-]{0,63}');
  }
  return value;
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${field} is required`);
  }
  return value.trim();
}

function addS3OptionalFields(body: FormBody, input: PbsS3Input): void {
  if (typeof input.region === 'string' && input.region.trim() !== '') body.region = input.region.trim();
  if (typeof input.port === 'number') body.port = input.port;
  if (typeof input.fingerprint === 'string' && input.fingerprint.trim() !== '') {
    body.fingerprint = input.fingerprint.trim();
  }
  if (typeof input.pathStyle === 'boolean') body['path-style'] = input.pathStyle;
  if (typeof input.useNodeProxy === 'boolean') body['use-node-proxy'] = input.useNodeProxy;
  if (typeof input.providerQuirks === 'string' && input.providerQuirks.trim() !== '') {
    body['provider-quirks'] = input.providerQuirks.trim();
  }
}

function verifyStateOf(row: PbsSnapshotRow): 'ok' | 'failed' | 'unknown' | undefined {
  const value = row.verification?.state ?? row['verify-state'];
  if (value === 'ok' || value === 'failed') return value;
  if (value === 'unknown') return 'unknown';
  return undefined;
}

function mapTask(t: PbsTask, providerId: string): Task {
  let status: Task['status'] = 'unknown';
  if (t.status === 'running') status = 'running';
  else if (t.status === 'OK' || t.status?.startsWith('OK ') || t.status?.startsWith('WARNINGS')) {
    status = 'ok';
  } else if (t.endtime && t.status) status = 'error';

  const vmid = t.worker_id && /^\d+$/.test(t.worker_id) ? Number(t.worker_id) : undefined;

  return {
    id: t.upid,
    provider: providerId,
    sourceType: 'pbs',
    node: t.node,
    type: t.worker_type ?? 'unknown',
    status,
    startedAt: t.starttime ? t.starttime * 1000 : null,
    endedAt: t.endtime ? t.endtime * 1000 : null,
    user: t.user,
    ...(vmid !== undefined ? { vmid } : {}),
    ...(status === 'error' && t.status ? { summary: t.status } : {}),
  };
}
