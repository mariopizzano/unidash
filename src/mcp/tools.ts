import type { AppContext } from '../http/context.js';
import type { AuthService } from '../core/auth.js';
import type { FeaturesConfig } from '../core/config.js';
import type { ConsoleHub, ConsoleTarget } from '../core/console.js';
import type { NpmService } from '../core/npm.js';
import { NPM_KINDS } from '../core/npm.js';
import type { PluginService } from '../core/plugins/service.js';
import { PluginError } from '../core/plugins/types.js';
import type { McpAccessControl } from '../core/mcp-access.js';
import { ACTION_TYPES } from '../core/action-types.js';
import { ActionError } from '../core/actions.js';
import { errorMessage } from '../core/errors.js';
import { buildRetentionReport } from '../core/retention.js';
import { isGuest, type BackupState, type Resource, type Snapshot } from '../core/types.js';
import {
  RequestError,
  parseConfirmBody,
  parseCreateAction,
  parseCreateJob,
  parsePbsS3Body,
} from '../http/parse.js';

export interface McpToolDeps {
  ctx: AppContext;
  plugins: PluginService;
  mcpAccess: McpAccessControl;
  npm: NpmService;
  consoleHub: ConsoleHub;
  auth: AuthService;
}

export interface McpCallContext {
  ip: string;
}

export interface McpToolInfo {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpCallOutcome {
  ok: boolean;
  result?: unknown;
  error?: string;
  details?: unknown;
}

export interface McpToolRegistry {
  list(): McpToolInfo[];
  has(name: string): boolean;
  call(name: string, args: unknown, call: McpCallContext): Promise<McpCallOutcome>;
}

type Args = Record<string, unknown>;

interface McpTool extends McpToolInfo {
  /** write tools require UNIDASH_MCP_ALLOW_WRITE=true and are omitted otherwise */
  write?: boolean;
  /** set false when the service already writes its own actor-mcp audit event */
  audit?: boolean;
  auditTarget?: (args: Args) => string;
  handler: (args: Args, call: McpCallContext) => Promise<unknown>;
}

const EMPTY_BACKUP: BackupState = { state: 'missing', domains: [], sources: [], newestAt: null };

function features(ctx: AppContext): FeaturesConfig {
  return (
    ctx.config.features ?? {
      shell: false,
      hostShell: false,
      guestAdmin: false,
      npmWrite: false,
      pbsAdmin: false,
    }
  );
}

function schemaObject(
  properties: Record<string, unknown>,
  required: string[] = [],
  additionalProperties = false,
): Record<string, unknown> {
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties,
  };
}

function reqString(args: Args, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new RequestError(400, `${key} is required`);
  }
  return value;
}

function optString(args: Args, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new RequestError(400, `${key} must be a string`);
  return value;
}

function reqId(args: Args, key: string): string {
  const value = args[key];
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  throw new RequestError(400, `${key} is required`);
}

function optInt(
  args: Args,
  key: string,
  bounds: { min?: number; max?: number } = {},
): number | undefined {
  const value = args[key];
  if (value === undefined || value === null || value === '') return undefined;
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isInteger(n)) throw new RequestError(400, `${key} must be an integer`);
  if (bounds.min !== undefined && n < bounds.min) {
    throw new RequestError(400, `${key} must be at least ${bounds.min}`);
  }
  if (bounds.max !== undefined && n > bounds.max) {
    throw new RequestError(400, `${key} must be at most ${bounds.max}`);
  }
  return n;
}

function reqInt(args: Args, key: string, bounds: { min?: number; max?: number } = {}): number {
  const value = optInt(args, key, bounds);
  if (value === undefined) throw new RequestError(400, `${key} is required`);
  return value;
}

function optLimit(args: Args, fallback: number, max: number): number {
  const raw = args.limit;
  if (raw === undefined || raw === null) return fallback;
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(Math.floor(n), max);
}

function reqBody(args: Args, key = 'body'): Record<string, unknown> {
  const value = args[key];
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new RequestError(400, `${key} is required and must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

function reqKind(args: Args, allowed: readonly string[], key = 'kind'): string {
  const value = reqString(args, key);
  if (!allowed.includes(value)) {
    throw new RequestError(400, `${key} must be one of: ${allowed.join(', ')}`);
  }
  return value;
}

async function snapshotOrRefresh(ctx: AppContext): Promise<Snapshot> {
  return ctx.aggregator.current ?? (await ctx.aggregator.refresh());
}

function assertPveSource(ctx: AppContext, sourceId: string): void {
  const source = ctx.aggregator.current?.health[sourceId];
  if (source && source.type !== 'pve') {
    throw new RequestError(422, `console source must be a PVE instance: ${sourceId}`);
  }
}

function requireShell(ctx: AppContext, auth: AuthService, ip: string): FeaturesConfig {
  const f = features(ctx);
  if (!f.shell) throw new RequestError(403, 'shell is disabled (UNIDASH_ENABLE_SHELL)');
  if (!auth.shellAllowed(ip)) throw new RequestError(403, `shell is not allowed from ${ip}`);
  return f;
}

const ACTION_HELP =
  'Create a PENDING action after a dry-run preview. Nothing executes until action_confirm is called with the returned confirmToken (valid for the confirmExpiresAt window). ' +
  'Set type, uid of the target resource (from inventory/snapshot) and params. ' +
  'Important types and params: ' +
  'vzdump (guest uid; params.storage required), start|shutdown|reboot (guest uid; optional params.timeoutSeconds), stop (guest uid; params.force:true required), ' +
  'docker-start|docker-stop|docker-restart (container uid; optional params.container), ' +
  'snapshot-create (ct/vm uid; optional params.snapshotName, description), snapshot-delete|snapshot-rollback (ct/vm uid; params.snapshotName required), ' +
  'ct-create (uid pve:<source>/ct/new; params.hostname, ostemplate, node, rootfsGb, cores, memoryMb, swapMb, bridge, ipv4, gateway, dns, sshKeys, unprivileged, start), ' +
  'vm-create (uid pve:<source>/vm/new; params.name, node, iso, diskGb, cores, memoryMb, bridge, start), ct-delete|vm-delete (guest uid, must be stopped; params.purge), ' +
  'restore-ct|restore-vm (uid pve:<source>/ct/restore or vm/restore; params.backupVolume, node), ' +
  'pbs-verify (datastore uid; optional params.vmid, backupType, namespace, backupTime), pbs-forget (datastore uid; params.vmid, backupType required; optional namespace, backupTime), ' +
  'pbs-prune (datastore uid; params.vmid, backupType and at least one keep-* or maxDepth), pbs-gc (datastore uid; no params), ' +
  'pbs-prune-store (datastore uid; at least one of params.keepLast, keepHourly, keepDaily, keepWeekly, keepMonthly, keepYearly or maxDepth), ' +
  'pbs-store-create (uid pbs:<source>/datastore/new; params.name, path, optional backendType, s3Endpoint, s3Bucket, comment, gcSchedule, pruneSchedule, verifyNew), ' +
  'pbs-store-update (datastore uid; optional comment, gcSchedule, verifyNew, notificationMode, notifyUser, tuning, maintenanceMode, clear), ' +
  'pbs-store-delete (datastore uid; optional destroyData, keepJobConfigs), task-stop (use the task_stop tool instead).';

const ACTION_PARAMS_SCHEMA: Record<string, unknown> = {
  type: 'object',
  description:
    'Type-specific parameters. See the tool description; unknown fields are ignored. Examples: {storage:"hdd2"}, {force:true}, {snapshotName:"before-upgrade"}, {hostname:"ct-new",ostemplate:"local:vztmpl/debian-13.tar.zst",node:"pve",cores:2,memoryMb:1024,rootfsGb:8,start:true}.',
  additionalProperties: true,
};

export function createMcpTools(deps: McpToolDeps): McpToolRegistry {
  const { ctx, plugins, mcpAccess, npm, consoleHub, auth } = deps;

  const tools: McpTool[] = [
    // ---------------------------------------------------------------- read-only
    {
      name: 'health',
      title: 'Health',
      description:
        'Aggregate health plus per-source status (state, required, version, latency, staleness) for every configured PVE, PBS and SSH host source.',
      inputSchema: schemaObject({}),
      handler: async () => {
        const snap = ctx.aggregator.current;
        const health = snap?.health ?? {};
        const list = Object.values(health);
        const requiredDown = list.some((h) => h.required && h.state === 'down');
        const anyDown = list.some((h) => h.state === 'down');
        const anyDegraded = list.some((h) => h.state === 'degraded');
        const partial = snap?.partial ?? false;
        const status = !snap
          ? 'starting'
          : requiredDown
            ? 'down'
            : anyDown || anyDegraded || partial
              ? 'degraded'
              : 'ok';
        return {
          status,
          uptimeSeconds: Math.round((Date.now() - ctx.startedAt) / 1000),
          lastSnapshot: snap?.generatedAt ?? null,
          partial,
          providers: health,
        };
      },
    },
    {
      name: 'sources',
      title: 'Sources',
      description:
        'Configured instances with health and capability discovery (which actions are allowed per source).',
      inputSchema: schemaObject({}),
      handler: async () => {
        const snap = await snapshotOrRefresh(ctx);
        const capabilities = await ctx.actions.capabilities();
        const capabilitiesById = new Map(capabilities.map((c) => [c.source, c]));
        return {
          generatedAt: snap.generatedAt,
          schemaVersion: snap.schemaVersion,
          sources: Object.values(snap.health).map((h) => ({
            id: h.source,
            type: h.type,
            state: h.state,
            configured: h.configured,
            required: h.required,
            detail: h.detail,
            ...(h.version ? { version: h.version } : {}),
            ...(h.latencyMs !== undefined ? { latencyMs: h.latencyMs } : {}),
            checkedAt: h.checkedAt,
            ...(h.lastOkAt ? { lastOkAt: h.lastOkAt } : {}),
            stale: h.stale,
            ...(h.ageSeconds !== undefined ? { ageSeconds: h.ageSeconds } : {}),
            capabilities: capabilitiesById.get(h.source) ?? null,
          })),
        };
      },
    },
    {
      name: 'snapshot',
      title: 'Full snapshot',
      description:
        'Complete unidash snapshot (schemaVersion 2): health, sources, resources (nodes, hosts, datastores, CTs, VMs, containers), backup coverage, tasks, findings, orphans and stats. Can be large.',
      inputSchema: schemaObject({}),
      handler: async () => await snapshotOrRefresh(ctx),
    },
    {
      name: 'inventory',
      title: 'Inventory',
      description:
        'Resources and stats. Optional filters: kind (node, host, datastore, ct, vm, container) and source id.',
      inputSchema: schemaObject({
        kind: { type: 'string', description: 'Filter by resource kind (node, host, datastore, ct, vm, container)' },
        source: { type: 'string', description: 'Filter by source id (e.g. pve, pbs, vps)' },
      }),
      handler: async (args) => {
        const snap = await snapshotOrRefresh(ctx);
        const kind = optString(args, 'kind');
        const source = optString(args, 'source');
        const resources = snap.resources.filter(
          (r) => (!kind || r.kind === kind) && (!source || r.source === source),
        );
        return { generatedAt: snap.generatedAt, stats: snap.stats, resources };
      },
    },
    {
      name: 'coverage',
      title: 'Backup coverage',
      description:
        'Per-guest backup coverage matrix. Optional state filter: redundant, single, stale or missing.',
      inputSchema: schemaObject({
        state: {
          type: 'string',
          enum: ['redundant', 'single', 'stale', 'missing'],
          description: 'Filter guests by backup coverage state',
        },
      }),
      handler: async (args) => {
        const snap = await snapshotOrRefresh(ctx);
        const state = optString(args, 'state');
        if (
          state !== undefined &&
          !['redundant', 'single', 'stale', 'missing'].includes(state)
        ) {
          throw new RequestError(400, 'state must be one of: redundant, single, stale, missing');
        }
        const all = snap.resources
          .filter((g) => isGuest(g) && !g.template)
          .map((g: Resource) => ({
            uid: g.uid,
            source: g.source,
            vmid: g.vmid,
            name: g.name,
            kind: g.kind,
            status: g.status,
            backup: g.backup ?? EMPTY_BACKUP,
            role: g.overlay?.role,
          }));
        const guests = state ? all.filter((g) => g.backup.state === state) : all;
        return {
          generatedAt: snap.generatedAt,
          total: guests.length,
          ...snap.stats.coverage,
          ...(state ? { state } : {}),
          guests,
        };
      },
    },
    {
      name: 'findings',
      title: 'Findings',
      description:
        'Operational findings by severity: missing/single/stale backups, source down, failed tasks, storage thresholds, stopped guests, unlinked sources, backup verify/retention issues.',
      inputSchema: schemaObject({}),
      handler: async () => {
        const snap = await snapshotOrRefresh(ctx);
        return { generatedAt: snap.generatedAt, findings: snap.findings };
      },
    },
    {
      name: 'tasks',
      title: 'Tasks',
      description: 'Recent PVE and PBS tasks with normalized outcomes (up to 50).',
      inputSchema: schemaObject({}),
      handler: async () => {
        const snap = await snapshotOrRefresh(ctx);
        return { generatedAt: snap.generatedAt, tasks: snap.tasks };
      },
    },
    {
      name: 'task_log',
      title: 'Task log',
      description: 'Read the log lines of a PVE or PBS task by source and task id (UPID).',
      inputSchema: schemaObject(
        {
          source: { type: 'string', description: 'Source id (PVE or PBS instance)' },
          taskId: { type: 'string', description: 'Task UPID/id' },
          node: { type: 'string', description: 'Optional node name when required by the provider' },
        },
        ['source', 'taskId'],
      ),
      handler: async (args) => {
        const source = reqString(args, 'source');
        const taskId = reqString(args, 'taskId');
        const node = optString(args, 'node');
        const lines = await ctx.actions.taskLog(source, taskId, node);
        return { source, taskId, lines };
      },
    },
    {
      name: 'guest_snapshots',
      title: 'Guest snapshots',
      description: 'Provider snapshots of a CT or VM by resource uid.',
      inputSchema: schemaObject(
        { uid: { type: 'string', description: 'Resource uid, e.g. pve:pve/ct/101' } },
        ['uid'],
      ),
      handler: async (args) => {
        const uid = reqString(args, 'uid');
        const snapshots = await ctx.actions.listGuestSnapshots(uid);
        return { uid, snapshots };
      },
    },
    {
      name: 'pve_templates',
      title: 'PVE container templates',
      description: 'Container templates available on a PVE source (for ct-create ostemplate).',
      inputSchema: schemaObject(
        {
          source: { type: 'string', description: 'PVE source id' },
          node: { type: 'string', description: 'Optional node' },
        },
        ['source'],
      ),
      handler: async (args) => {
        const source = reqString(args, 'source');
        const node = optString(args, 'node');
        const templates = await ctx.actions.listTemplates(source, node);
        return { source, node: node ?? null, templates };
      },
    },
    {
      name: 'retention',
      title: 'Retention report',
      description: 'Backup copies, ages, sources, datastore usage and retention report.',
      inputSchema: schemaObject({}),
      handler: async () => {
        const snap = await snapshotOrRefresh(ctx);
        return buildRetentionReport(snap, ctx.config.coverage);
      },
    },
    {
      name: 'orphans',
      title: 'Orphan backups',
      description: 'PBS snapshots without a matching PVE guest.',
      inputSchema: schemaObject({}),
      handler: async () => {
        const snap = await snapshotOrRefresh(ctx);
        return { generatedAt: snap.generatedAt, orphans: snap.orphans };
      },
    },
    {
      name: 'alerts',
      title: 'Alerts',
      description: 'Alert targets, thresholds and last delivery summary (secrets omitted).',
      inputSchema: schemaObject({}),
      handler: async () => ctx.alerts.status(),
    },
    {
      name: 'audit',
      title: 'Audit log',
      description: 'Recent audit events, newest last (limit up to 500, default 50).',
      inputSchema: schemaObject({
        limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Max events to return' },
      }),
      handler: async (args) => {
        const limit = optLimit(args, 50, 500);
        return { events: await ctx.audit.tail(limit) };
      },
    },
    {
      name: 'capabilities',
      title: 'Capabilities',
      description: 'Per-source action capabilities discovered from the read-write tokens.',
      inputSchema: schemaObject({}),
      handler: async () => ({
        generatedAt: new Date().toISOString(),
        sources: await ctx.actions.capabilities(),
      }),
    },
    {
      name: 'actions_list',
      title: 'List actions',
      description: 'Recent actions (default 50, max 200).',
      inputSchema: schemaObject({
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      }),
      handler: async (args) => ({ actions: ctx.actions.list(optLimit(args, 50, 200)) }),
    },
    {
      name: 'action_get',
      title: 'Get action',
      description: 'State, dry-run and UPID of one action by id.',
      inputSchema: schemaObject({ id: { type: 'string' } }, ['id']),
      handler: async (args) => {
        const action = ctx.actions.get(reqId(args, 'id'));
        if (!action) throw new RequestError(404, 'action not found');
        return { action };
      },
    },
    {
      name: 'jobs_list',
      title: 'List jobs',
      description: 'Recent backup orchestration jobs (default 50, max 200).',
      inputSchema: schemaObject({
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      }),
      handler: async (args) => ({ jobs: ctx.jobs.list(optLimit(args, 50, 200)) }),
    },
    {
      name: 'job_get',
      title: 'Get job',
      description: 'State, targets and result of one backup job by id.',
      inputSchema: schemaObject({ id: { type: 'string' } }, ['id']),
      handler: async (args) => {
        const job = ctx.jobs.get(reqId(args, 'id'));
        if (!job) throw new RequestError(404, 'job not found');
        return { job };
      },
    },
    {
      name: 'pbs_overview',
      title: 'PBS overview',
      description:
        'PBS node metrics and per-datastore usage, dedup/GC statistics, backend and configuration summary. Optional source id.',
      inputSchema: schemaObject({
        source: { type: 'string', description: 'Optional PBS source id; omit for all PBS sources' },
      }),
      handler: async (args) => ctx.actions.pbsOverview(optString(args, 'source')),
    },
    {
      name: 'pbs_s3_list',
      title: 'List PBS S3 endpoints',
      description: 'PBS S3 endpoints for a source (secrets are never returned).',
      inputSchema: schemaObject(
        { source: { type: 'string', description: 'PBS source id' } },
        ['source'],
      ),
      handler: async (args) => {
        const source = reqString(args, 'source');
        return { source, endpoints: await ctx.actions.listPbsS3(source) };
      },
    },
    {
      name: 'pbs_s3_buckets',
      title: 'List PBS S3 buckets',
      description: 'Buckets accessible through a PBS S3 endpoint.',
      inputSchema: schemaObject(
        {
          source: { type: 'string', description: 'PBS source id' },
          id: { type: 'string', description: 'S3 endpoint id' },
        },
        ['source', 'id'],
      ),
      handler: async (args) => {
        const source = reqString(args, 'source');
        const id = reqId(args, 'id');
        return { source, id, buckets: await ctx.actions.listPbsBuckets(source, id) };
      },
    },
    {
      name: 'npm_status',
      title: 'NPM status',
      description: 'Whether Nginx Proxy Manager is configured and if writes are enabled.',
      inputSchema: schemaObject({}),
      handler: async () => npm.status(),
    },
    {
      name: 'npm_list',
      title: 'List NPM resources',
      description: 'List Nginx Proxy Manager resources of a kind.',
      inputSchema: schemaObject(
        {
          kind: { type: 'string', enum: [...NPM_KINDS], description: 'NPM resource kind' },
        },
        ['kind'],
      ),
      handler: async (args) => {
        const kind = reqKind(args, NPM_KINDS);
        return { kind, items: await npm.list(kind) };
      },
    },
    {
      name: 'npm_get',
      title: 'Get NPM resource',
      description: 'Get one Nginx Proxy Manager resource by kind and numeric id.',
      inputSchema: schemaObject(
        {
          kind: { type: 'string', enum: [...NPM_KINDS] },
          id: { type: 'string', description: 'Numeric NPM resource id' },
        },
        ['kind', 'id'],
      ),
      handler: async (args) => {
        const kind = reqKind(args, NPM_KINDS);
        const id = reqId(args, 'id');
        return { kind, item: await npm.get(kind, id) };
      },
    },

    // ------------------------------------------------------------------ writes
    {
      name: 'action_create',
      title: 'Create pending action (dry-run)',
      description: ACTION_HELP,
      write: true,
      auditTarget: (args) => `${String(args.type ?? '?')} ${String(args.uid ?? '?')}`,
      inputSchema: schemaObject(
        {
          type: { type: 'string', enum: [...ACTION_TYPES], description: 'Action type' },
          uid: { type: 'string', description: 'Target resource uid (e.g. pve:pve/ct/101 or pbs:pbs/datastore/local)' },
          params: ACTION_PARAMS_SCHEMA,
        },
        ['type', 'uid'],
      ),
      handler: async (args) => ctx.actions.create(parseCreateAction(args)),
    },
    {
      name: 'action_confirm',
      title: 'Confirm and execute action',
      description:
        'Execute a pending action with the one-time confirmToken returned by action_create. This performs the real operation; check the dry-run first. Returns the running action with its UPID.',
      write: true,
      auditTarget: (args) => reqId(args, 'id'),
      inputSchema: schemaObject(
        {
          id: { type: 'string', description: 'Action id returned by action_create' },
          token: { type: 'string', description: 'One-time confirmToken returned by action_create' },
        },
        ['id', 'token'],
      ),
      handler: async (args) => {
        const id = reqId(args, 'id');
        const token = parseConfirmBody({ token: args.token });
        return { action: await ctx.actions.confirm(id, token) };
      },
    },
    {
      name: 'job_create',
      title: 'Create pending backup job (dry-run)',
      description:
        'Create a pending backup-missing job for a PVE to PBS coverage link: backs up every missing/stale guest, optionally verifies on PBS. Returns dry-run targets plus a one-time confirmToken; nothing runs until job_confirm.',
      write: true,
      auditTarget: (args) => `${String(args.pve ?? '?')}->${String(args.pbs ?? '?')} ${String(args.storage ?? '?')}`,
      inputSchema: schemaObject(
        {
          type: { type: 'string', enum: ['backup-missing'], description: 'Job type' },
          pve: { type: 'string', description: 'PVE source id' },
          pbs: { type: 'string', description: 'PBS source id' },
          storage: { type: 'string', description: 'PVE backup storage name' },
          pbsDatastore: { type: 'string', description: 'Optional PBS datastore' },
          verify: { type: 'boolean', description: 'Verify backups on PBS after each backup' },
        },
        ['type', 'pve', 'pbs', 'storage'],
      ),
      handler: async (args) => ctx.jobs.create(parseCreateJob(args)),
    },
    {
      name: 'job_confirm',
      title: 'Confirm and execute backup job',
      description:
        'Execute a pending backup-missing job with the one-time confirmToken returned by job_create. This starts real backups for every target.',
      write: true,
      auditTarget: (args) => reqId(args, 'id'),
      inputSchema: schemaObject(
        {
          id: { type: 'string', description: 'Job id returned by job_create' },
          token: { type: 'string', description: 'One-time confirmToken returned by job_create' },
        },
        ['id', 'token'],
      ),
      handler: async (args) => {
        const id = reqId(args, 'id');
        const token = parseConfirmBody({ token: args.token });
        return { job: await ctx.jobs.confirm(id, token) };
      },
    },
    {
      name: 'task_stop',
      title: 'Stop running task',
      description:
        'Stop a running PVE or PBS task (requires task-stop capability, usually Sys.Modify on the source).',
      write: true,
      auditTarget: (args) => `${String(args.source ?? '?')}:${String(args.taskId ?? '?')}`,
      inputSchema: schemaObject(
        {
          source: { type: 'string', description: 'Source id' },
          taskId: { type: 'string', description: 'Task UPID/id' },
          node: { type: 'string', description: 'Optional node name' },
        },
        ['source', 'taskId'],
      ),
      handler: async (args) => {
        const source = reqString(args, 'source');
        const taskId = reqString(args, 'taskId');
        const node = optString(args, 'node');
        await ctx.actions.stopTask(source, taskId, node);
        return { ok: true };
      },
    },
    {
      name: 'npm_create',
      title: 'Create NPM resource',
      description:
        'Create an Nginx Proxy Manager resource (kind: proxy-hosts, redirection-hosts, streams, certificates, access-lists) with the raw NPM payload in body. Requires features.npmWrite. For custom certificates pass provider/other body fields certificate, certificate_key, intermediate_certificate (PEM).',
      write: true,
      auditTarget: (args) => `npm:${String(args.kind ?? '?')}`,
      inputSchema: schemaObject(
        {
          kind: { type: 'string', enum: [...NPM_KINDS] },
          body: { type: 'object', description: 'Raw NPM create payload', additionalProperties: true },
        },
        ['kind', 'body'],
      ),
      handler: async (args) => {
        const kind = reqKind(args, NPM_KINDS);
        const body = reqBody(args);
        return { kind, item: await npm.create(kind, body) };
      },
    },
    {
      name: 'npm_update',
      title: 'Update NPM resource',
      description:
        'Update an Nginx Proxy Manager resource by kind and id with the raw NPM payload in body. Requires features.npmWrite.',
      write: true,
      auditTarget: (args) => `npm:${String(args.kind ?? '?')}/${String(args.id ?? '?')}`,
      inputSchema: schemaObject(
        {
          kind: { type: 'string', enum: [...NPM_KINDS] },
          id: { type: 'string', description: 'Numeric NPM resource id' },
          body: { type: 'object', description: 'Raw NPM update payload', additionalProperties: true },
        },
        ['kind', 'id', 'body'],
      ),
      handler: async (args) => {
        const kind = reqKind(args, NPM_KINDS);
        const id = reqId(args, 'id');
        const body = reqBody(args);
        return { kind, item: await npm.update(kind, id, body) };
      },
    },
    {
      name: 'npm_delete',
      title: 'Delete NPM resource',
      description: 'Delete an Nginx Proxy Manager resource by kind and id. Requires features.npmWrite.',
      write: true,
      auditTarget: (args) => `npm:${String(args.kind ?? '?')}/${String(args.id ?? '?')}`,
      inputSchema: schemaObject(
        {
          kind: { type: 'string', enum: [...NPM_KINDS] },
          id: { type: 'string', description: 'Numeric NPM resource id' },
        },
        ['kind', 'id'],
      ),
      handler: async (args) => {
        const kind = reqKind(args, NPM_KINDS);
        const id = reqId(args, 'id');
        const result = await npm.remove(kind, id);
        return { ok: true, kind, result };
      },
    },
    {
      name: 'npm_renew_certificate',
      title: 'Renew NPM certificate',
      description: 'Renew an Nginx Proxy Manager certificate (Let\'s Encrypt). Requires features.npmWrite.',
      write: true,
      auditTarget: (args) => `npm:certificates/${String(args.id ?? '?')}`,
      inputSchema: schemaObject(
        { id: { type: 'string', description: 'Numeric certificate id' } },
        ['id'],
      ),
      handler: async (args) => {
        const id = reqId(args, 'id');
        return { ok: true, result: await npm.renewCertificate(id) };
      },
    },
    {
      name: 'pbs_s3_create',
      title: 'Create PBS S3 endpoint',
      description:
        'Create a PBS S3 endpoint on a PBS source. Requires features.pbsAdmin and Sys.Modify on /system/s3-endpoint. secretKey is write-only and never returned.',
      write: true,
      auditTarget: (args) => `pbs:${String(args.source ?? '?')}/s3/${String(args.id ?? '?')}`,
      inputSchema: schemaObject(
        {
          source: { type: 'string', description: 'PBS source id' },
          id: { type: 'string', description: 'Endpoint id [a-z0-9][a-z0-9_-]*' },
          endpoint: { type: 'string', description: 'S3 endpoint URL' },
          accessKey: { type: 'string' },
          secretKey: { type: 'string' },
          region: { type: 'string' },
          port: { type: 'integer', minimum: 1, maximum: 65535 },
          fingerprint: { type: 'string' },
          pathStyle: { type: 'boolean' },
          useNodeProxy: { type: 'boolean' },
          providerQuirks: { type: 'string' },
        },
        ['source', 'id', 'endpoint', 'accessKey', 'secretKey'],
      ),
      handler: async (args) => {
        const source = reqString(args, 'source');
        const endpoint = await ctx.actions.createPbsS3(source, parsePbsS3Body(args, 'create'));
        return { endpoint };
      },
    },
    {
      name: 'pbs_s3_update',
      title: 'Update PBS S3 endpoint',
      description:
        'Update a PBS S3 endpoint. Omit secretKey to keep the stored secret. Requires features.pbsAdmin and Sys.Modify on /system/s3-endpoint.',
      write: true,
      auditTarget: (args) => `pbs:${String(args.source ?? '?')}/s3/${String(args.id ?? '?')}`,
      inputSchema: schemaObject(
        {
          source: { type: 'string', description: 'PBS source id' },
          id: { type: 'string', description: 'Endpoint id' },
          endpoint: { type: 'string' },
          accessKey: { type: 'string' },
          secretKey: { type: 'string' },
          region: { type: 'string' },
          port: { type: 'integer', minimum: 1, maximum: 65535 },
          fingerprint: { type: 'string' },
          pathStyle: { type: 'boolean' },
          useNodeProxy: { type: 'boolean' },
          providerQuirks: { type: 'string' },
        },
        ['source', 'id'],
      ),
      handler: async (args) => {
        const source = reqString(args, 'source');
        const id = reqId(args, 'id');
        const endpoint = await ctx.actions.updatePbsS3(source, id, parsePbsS3Body(args, 'update'));
        return { endpoint };
      },
    },
    {
      name: 'pbs_s3_delete',
      title: 'Delete PBS S3 endpoint',
      description:
        'Delete a PBS S3 endpoint (PBS refuses if a datastore uses it). Requires features.pbsAdmin and Sys.Modify on /system/s3-endpoint.',
      write: true,
      auditTarget: (args) => `pbs:${String(args.source ?? '?')}/s3/${String(args.id ?? '?')}`,
      inputSchema: schemaObject(
        {
          source: { type: 'string', description: 'PBS source id' },
          id: { type: 'string', description: 'Endpoint id' },
        },
        ['source', 'id'],
      ),
      handler: async (args) => {
        const source = reqString(args, 'source');
        const id = reqId(args, 'id');
        await ctx.actions.deletePbsS3(source, id);
        return { ok: true };
      },
    },
    {
      name: 'console_ticket',
      title: 'Create interactive console ticket',
      description:
        'Create a one-time WebSocket console ticket for a PVE node shell (kind node), container console (kind ct, needs vmid) or VM VNC console (kind vm, needs vmid and node). Returns wsPath (/ws/console?token=...) and, for VMs, vncPassword. Unlike the web API no password/TOTP re-auth is needed: the MCP bearer token and features.shell/hostShell rules apply. For one-shot commands prefer the exec tool.',
      write: true,
      audit: false,
      auditTarget: (args) => `${String(args.sourceId ?? '?')}:${String(args.kind ?? '?')}/${String(args.vmid ?? '')}`,
      inputSchema: schemaObject(
        {
          kind: { type: 'string', enum: ['node', 'ct', 'vm'] },
          sourceId: { type: 'string', description: 'PVE source id' },
          vmid: { type: 'integer', minimum: 1, description: 'Guest vmid (ct and vm)' },
          node: { type: 'string', description: 'PVE node name (vm only)' },
        },
        ['kind', 'sourceId'],
      ),
      handler: async (args, call) => {
        const kind = reqKind(args, ['node', 'ct', 'vm']);
        const sourceId = reqString(args, 'sourceId');
        const vmid = optInt(args, 'vmid', { min: 1 });
        const node = optString(args, 'node');
        const f = requireShell(ctx, auth, call.ip);
        if (kind === 'node' && !f.hostShell) {
          throw new RequestError(403, 'node shell is disabled (UNIDASH_ENABLE_HOST_SHELL)');
        }
        if (!consoleHub.available()) throw new RequestError(422, 'console SSH is not configured');
        assertPveSource(ctx, sourceId);
        if (kind === 'ct' && vmid === undefined) {
          throw new RequestError(400, 'vmid is required for a container console');
        }
        if (kind === 'vm' && (vmid === undefined || !node)) {
          throw new RequestError(400, 'vmid and node are required for a VM console');
        }
        const target: ConsoleTarget =
          kind === 'vm'
            ? { kind: 'vm', sourceId, vmid: vmid as number, node: node as string }
            : kind === 'ct'
              ? { kind: 'ct', sourceId, vmid: vmid as number }
              : { kind: 'node', sourceId };
        const created = await consoleHub.createTicket(target, 'mcp', call.ip);
        return {
          token: created.token,
          ...(created.vncPassword !== undefined ? { vncPassword: created.vncPassword } : {}),
          wsPath: `/ws/console?token=${encodeURIComponent(created.token)}`,
        };
      },
    },
    {
      name: 'exec',
      title: 'Execute shell command on PVE node or CT',
      description:
        'Run a one-shot shell command with the SSH key already configured on the unidash server, so the client needs no SSH keys: kind "node" runs on the PVE hypervisor (requires features.hostShell), kind "ct" runs inside a container via pct exec <vmid> (requires features.shell). No interactive/VNC support; VMs are not supported. Returns exitCode, stdout, stderr, timedOut, truncated, durationMs. Non-zero exit codes are results, not tool errors. Default timeout 30s (max 120s), output capped per stream.',
      write: true,
      audit: false,
      auditTarget: (args) =>
        `${String(args.sourceId ?? 'pve')}:${String(args.kind ?? '?')}/${String(args.vmid ?? '')}`,
      inputSchema: schemaObject(
        {
          kind: { type: 'string', enum: ['node', 'ct'], description: 'Where to run: PVE node shell or a container' },
          command: { type: 'string', description: 'Shell command to run (POSIX sh)' },
          sourceId: { type: 'string', description: 'Optional PVE source id (validated when given)' },
          vmid: { type: 'integer', minimum: 1, description: 'Container vmid (required for kind ct)' },
          timeoutSeconds: { type: 'integer', minimum: 1, maximum: 120, description: 'Command timeout, default 30' },
        },
        ['kind', 'command'],
      ),
      handler: async (args, call) => {
        const kind = reqKind(args, ['node', 'ct']);
        const command = reqString(args, 'command');
        const sourceId = optString(args, 'sourceId');
        const vmid = optInt(args, 'vmid', { min: 1 });
        const timeoutSeconds = optInt(args, 'timeoutSeconds', { min: 1, max: 120 });
        const f = requireShell(ctx, auth, call.ip);
        if (kind === 'node' && !f.hostShell) {
          throw new RequestError(403, 'node shell is disabled (UNIDASH_ENABLE_HOST_SHELL)');
        }
        if (!consoleHub.available()) throw new RequestError(422, 'console SSH is not configured');
        if (sourceId) assertPveSource(ctx, sourceId);
        if (kind === 'ct' && vmid === undefined) {
          throw new RequestError(400, 'vmid is required for a container exec');
        }
        const target: ConsoleTarget =
          kind === 'ct'
            ? { kind: 'ct', sourceId: sourceId ?? 'pve', vmid: vmid as number }
            : { kind: 'node', sourceId: sourceId ?? 'pve' };
        return await consoleHub.exec(target, command, 'mcp', {
          ...(timeoutSeconds !== undefined ? { timeoutMs: timeoutSeconds * 1000 } : {}),
        });
      },
    },
    // ---------------------------------------------------------------- plugins
    {
      name: 'plugins_list',
      title: 'Plugins',
      description:
        'Plugin manager state: installed plugins with health and redacted config, plus the downloadable registry catalog. Set refresh:true to re-fetch the registry from its URL.',
      inputSchema: schemaObject({
        refresh: { type: 'boolean', description: 'Re-fetch the plugin registry before returning the listing' },
      }),
      handler: async (args) => {
        if (args.refresh === true) return await plugins.refreshRegistry('mcp');
        return await plugins.list();
      },
    },
    {
      name: 'plugin_install',
      title: 'Install plugin',
      description:
        'Download and install (or update) a plugin from the configured registry by id. The manifest and every file are verified with SHA-256 before activation. Requires allowWrite.',
      inputSchema: schemaObject(
        {
          id: {
            type: 'string',
            pattern: '^[a-z0-9][a-z0-9-]*$',
            description: 'Plugin id from the registry catalog (for example "uptime-kuma")',
          },
        },
        ['id'],
      ),
      write: true,
      audit: false,
      handler: async (args) => await plugins.install(reqString(args, 'id'), 'mcp'),
    },
    {
      name: 'plugin_uninstall',
      title: 'Uninstall plugin',
      description: 'Deactivate and remove an installed plugin, its stored configuration and its plugin state. Requires allowWrite.',
      inputSchema: schemaObject(
        { id: { type: 'string', description: 'Installed plugin id' } },
        ['id'],
      ),
      write: true,
      audit: false,
      handler: async (args) => await plugins.uninstall(reqString(args, 'id'), 'mcp'),
    },
    {
      name: 'plugin_config',
      title: 'Plugin configuration',
      description:
        'Configuration schema and effective redacted configuration for one installed plugin. Secret values are never returned; secretsSet reports whether each secret is present.',
      inputSchema: schemaObject(
        { id: { type: 'string', description: 'Installed plugin id' } },
        ['id'],
      ),
      handler: async (args) => {
        const id = reqString(args, 'id');
        const listing = await plugins.list();
        const plugin = listing.installed.find((item) => item.id === id);
        if (!plugin) throw new PluginError(404, `plugin not installed: ${id}`);
        return {
          id: plugin.id,
          name: plugin.name,
          version: plugin.version,
          health: plugin.health,
          active: plugin.active,
          config: plugin.config,
          fields: plugin.manifest.config ?? [],
          tools: (plugin.manifest.tools ?? []).map((tool) => ({
            name: tool.name,
            mcpName: `plugin_${plugin.id.replace(/-/g, '_')}_${tool.name}`,
            title: tool.title,
            description: tool.description,
            write: tool.write === true,
          })),
        };
      },
    },
    {
      name: 'plugin_config_set',
      title: 'Configure plugin',
      description:
        'Set configuration values for an installed plugin. Non-secret fields are replaced; an empty/missing secret field keeps the stored secret. The plugin is reloaded afterwards. Requires allowWrite.',
      inputSchema: schemaObject(
        {
          id: { type: 'string', description: 'Installed plugin id' },
          config: {
            type: 'object',
            description: 'Key/value map using the keys from plugin_config fields; leave secrets empty to keep existing values',
            additionalProperties: true,
          },
        },
        ['id', 'config'],
      ),
      write: true,
      audit: false,
      handler: async (args) => {
        const id = reqString(args, 'id');
        const config = reqBody(args, 'config');
        return await plugins.setConfig(id, config, 'mcp');
      },
    },
  ];

  const byName = new Map(tools.map((t) => [t.name, t]));
  const writeEnabled = (): boolean => mcpAccess.canWrite();
  const writeDeniedError = (): string =>
    mcpAccess.state().safeMode
      ? 'write tools are disabled: MCP safe mode is on (turn it off from the unidash dashboard)'
      : 'write tools are disabled (set UNIDASH_MCP_ALLOW_WRITE=true on the unidash server)';

  return {
    list(): McpToolInfo[] {
      const canWrite = writeEnabled();
      const staticTools: McpToolInfo[] = tools
        .filter((t) => !t.write || canWrite)
        .map((t) => ({
          name: t.name,
          title: t.title,
          description: t.description,
          inputSchema: t.inputSchema,
        }));
      const pluginTools: McpToolInfo[] = plugins
        .mcpTools()
        .filter((t) => !t.write || canWrite)
        .map((t) => ({
          name: t.name,
          title: t.title,
          description: t.description,
          inputSchema: t.inputSchema,
        }));
      return [...staticTools, ...pluginTools];
    },
    has(name: string): boolean {
      const canWrite = writeEnabled();
      const tool = byName.get(name);
      if (tool) return !tool.write || canWrite;
      const dynamic = plugins.findMcpTool(name);
      if (!dynamic) return false;
      return !dynamic.write || canWrite;
    },
    async call(name: string, rawArgs: unknown, call: McpCallContext): Promise<McpCallOutcome> {
      let args: Args;
      if (rawArgs === undefined || rawArgs === null) {
        args = {};
      } else if (typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
        args = rawArgs as Args;
      } else {
        return { ok: false, error: 'arguments must be a JSON object' };
      }

      const canWrite = writeEnabled();
      const tool = byName.get(name);
      if (!tool) {
        const dynamic = plugins.findMcpTool(name);
        if (!dynamic) return { ok: false, error: `unknown tool: ${name}` };
        if (dynamic.write && !canWrite) {
          return { ok: false, error: writeDeniedError() };
        }
        try {
          const result = await plugins.callTool(dynamic.pluginId, dynamic.tool, args, { actor: 'mcp' });
          return { ok: true, result };
        } catch (e) {
          return { ok: false, error: errorMessage(e) };
        }
      }

      if (tool.write && !canWrite) {
        return { ok: false, error: writeDeniedError() };
      }
      let target = name;
      if (tool.auditTarget) {
        try {
          target = tool.auditTarget(args);
        } catch {
          target = name;
        }
      }
      try {
        const result = await tool.handler(args, call);
        if (tool.write && tool.audit !== false) {
          await ctx.audit.write({ actor: 'mcp', action: `mcp.${name}`, target, result: 'ok' });
        }
        return { ok: true, result };
      } catch (e) {
        const message = errorMessage(e);
        const details = e instanceof ActionError ? e.details : undefined;
        if (tool.write && tool.audit !== false) {
          await ctx.audit.write({
            actor: 'mcp',
            action: `mcp.${name}`,
            target,
            result: 'error',
            detail: message.slice(0, 300),
          });
        }
        return { ok: false, error: message, ...(details ? { details } : {}) };
      }
    },
  };
}
