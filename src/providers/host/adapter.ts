import type { Health, Resource, Task } from '../../core/types.js';
import type {
  ActionCapability,
  ActionExecutionRequest,
  ActionExecutionResult,
  ActionPreview,
  ActionTaskStatus,
  ActionType,
  Capabilities,
} from '../../core/action-types.js';
import { ProviderError, errorMessage } from '../../core/errors.js';
import type { SshHostProviderConfig } from '../../core/config.js';
import { TtlCache } from '../../core/cache.js';
import type { Provider } from '../provider.js';
import { runRemote } from './ssh.js';

const HOST_ACTIONS: ActionType[] = ['docker-start', 'docker-stop', 'docker-restart'];
const CONTAINER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

export interface AgentContainer {
  name: string;
  image?: string;
  state?: string;
  status?: string;
}

/**
 * Read-only host agent payload. Every field except the containers array is
 * optional, so the same contract covers a full agent and a minimal script.
 * `docker` is accepted as a legacy alias for `containers`.
 */
export interface AgentPayload {
  hostname?: string;
  uptimeSeconds?: number;
  load?: number[];
  mem?: { total: number; available: number };
  disk?: { total: number; used: number };
  failedUnits?: number;
  systemd?: { failed?: number };
  containers?: AgentContainer[];
  docker?: AgentContainer[];
}

export interface AgentMapping {
  host: Resource;
  containers: Resource[];
  failedUnits: number;
}

export function mapAgentPayload(payload: unknown, cfg: SshHostProviderConfig): AgentMapping {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new ProviderError(cfg.id, 'parse', 'agent payload is not an object');
  }
  const p = payload as AgentPayload;
  const hostname = typeof p.hostname === 'string' && p.hostname ? p.hostname : cfg.host;
  const containers = normalizeContainers(p.containers ?? p.docker);
  const failedUnits = typeof p.failedUnits === 'number' ? p.failedUnits : p.systemd?.failed ?? 0;

  const host: Resource = {
    uid: `ssh:${cfg.id}/host/${hostname}`,
    source: cfg.id,
    sourceType: 'ssh-host',
    kind: 'host',
    name: hostname,
    status: 'running',
    node: hostname,
    tags: [],
    ...(typeof p.uptimeSeconds === 'number' ? { uptime: p.uptimeSeconds } : {}),
    ...(p.mem && typeof p.mem.total === 'number' && typeof p.mem.available === 'number'
      ? { mem: { used: Math.max(0, p.mem.total - p.mem.available), max: p.mem.total } }
      : {}),
    ...(p.disk && typeof p.disk.total === 'number' && typeof p.disk.used === 'number'
      ? { disk: { used: p.disk.used, max: p.disk.total } }
      : {}),
  };

  const resources = containers.map((c) => ({
    uid: `ssh:${cfg.id}/container/${c.name}`,
    source: cfg.id,
    sourceType: 'ssh-host' as const,
    kind: 'container' as const,
    name: c.name,
    status:
      c.state === 'running' ? ('running' as const) : c.state === 'paused' ? ('paused' as const) : ('stopped' as const),
    node: hostname,
    tags: [c.image, c.status].filter((v): v is string => typeof v === 'string' && v.length > 0),
  }));

  return { host, containers: resources, failedUnits };
}

function normalizeContainers(value: unknown): AgentContainer[] {
  if (!Array.isArray(value)) return [];
  const out: AgentContainer[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue;
    const c = item as Record<string, unknown>;
    const name = typeof c.name === 'string' ? c.name : typeof c.Names === 'string' ? c.Names : undefined;
    if (!name) continue;
    out.push({
      name,
      ...(typeof c.image === 'string' ? { image: c.image } : {}),
      ...(typeof c.state === 'string' ? { state: c.state } : {}),
      ...(typeof c.status === 'string' ? { status: c.status } : {}),
    });
  }
  return out;
}

export class HostAdapter implements Provider {
  readonly type = 'ssh-host' as const;
  private readonly cache = new TtlCache();

  constructor(
    readonly id: string,
    readonly required: boolean,
    private readonly cfg: SshHostProviderConfig,
    private readonly ttlMs = 20_000,
    private readonly runner: typeof runRemote = runRemote,
  ) {}

  private status(): Promise<AgentMapping> {
    return this.cache.get('status', this.ttlMs, async () => {
      const res = await this.runner(this.cfg, this.cfg.command);
      let parsed: unknown;
      try {
        parsed = JSON.parse(res.stdout);
      } catch {
        throw new ProviderError(
          'ssh',
          'parse',
          `agent returned invalid JSON (first 200 bytes: ${res.stdout.slice(0, 200)})`,
        );
      }
      return mapAgentPayload(parsed, this.cfg);
    });
  }

  async health(): Promise<Health> {
    const checkedAt = new Date().toISOString();
    const started = Date.now();
    try {
      const s = await this.status();
      const state = s.failedUnits > 0 ? 'degraded' : 'ok';
      return {
        source: this.id,
        type: this.type,
        state,
        configured: true,
        required: this.required,
        detail: `${s.containers.length} container(s), ${s.failedUnits} failed unit(s)`,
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
    const s = await this.status();
    return [s.host, ...s.containers];
  }

  async capabilities(): Promise<Capabilities> {
    return {
      source: this.id,
      type: this.type,
      readOnlyToken: false,
      checkedAt: new Date().toISOString(),
      actions: HOST_ACTIONS.map(
        (action): ActionCapability => ({ action, allowed: true }),
      ),
    };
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
    if (!request.type.startsWith('docker-')) {
      return deny(`action ${request.type} is not supported by the SSH host`);
    }
    if (request.target.kind !== 'container') return deny('target must be a container');
    const name = request.params.container ?? request.target.name;
    if (!CONTAINER_NAME.test(name)) return deny(`invalid container name: ${name}`);

    const verb =
      request.type === 'docker-start' ? 'start' : request.type === 'docker-stop' ? 'stop' : 'restart';
    const host = request.target.node ?? this.cfg.host;
    return {
      allowed: true,
      summary: `docker ${verb} ${name} on ${host}`,
      effects: [`Run docker ${verb} for container ${name} on ${host}.`],
      warnings:
        request.type === 'docker-stop'
          ? ['The container will stop.']
          : request.type === 'docker-restart'
            ? ['The container will restart; expect a brief downtime.']
            : [],
      willOverwrite: [],
    };
  }

  async executeAction(request: ActionExecutionRequest): Promise<ActionExecutionResult> {
    if (!request.type.startsWith('docker-')) {
      throw new Error(`action ${request.type} is not supported by the SSH host`);
    }
    if (request.target.kind !== 'container') throw new Error('target must be a container');
    const name = request.params.container ?? request.target.name;
    if (!CONTAINER_NAME.test(name)) throw new Error(`invalid container name: ${name}`);

    const verb =
      request.type === 'docker-start' ? 'start' : request.type === 'docker-stop' ? 'stop' : 'restart';
    await this.runner(this.cfg, `docker ${verb} ${name}`, 30_000);
    return {
      upid: `local:docker:${name}:${Date.now()}`,
      node: request.target.node ?? this.cfg.host,
    };
  }

  async actionStatus(upid: string): Promise<ActionTaskStatus> {
    if (upid.startsWith('local:docker:')) return { state: 'ok', exitStatus: 'OK' };
    return { state: 'unknown' };
  }

  async tasks(): Promise<Task[]> {
    // A generic host has no normalized task list yet; phase 3 may add unit logs.
    return [];
  }
}
