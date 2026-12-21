import type {
  BackupEntry,
  BackupSource,
  GuestSnapshot,
  Health,
  Resource,
  SourceReadError,
  Status,
  Task,
} from '../../core/types.js';
import { backupEntryKey } from '../../core/types.js';
import { TtlCache } from '../../core/cache.js';
import { errorMessage } from '../../core/errors.js';
import { parseVmidFromVolid } from '../../core/coverage.js';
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
import { ProxmoxClient } from '../proxmox/client.js';

interface PveVersion {
  version: string;
  release?: string;
  repoid?: string;
}

interface PveNode {
  node: string;
  status: string;
}

interface PveStorageConfig {
  storage: string;
  type: string;
  content?: string;
  disable?: boolean | number;
  shared?: boolean | number;
}

interface PveClusterResource {
  id?: string;
  type: string;
  node?: string;
  vmid?: number;
  name?: string;
  status?: string;
  cpu?: number;
  maxcpu?: number;
  mem?: number;
  maxmem?: number;
  disk?: number;
  maxdisk?: number;
  uptime?: number;
  storage?: string;
  content?: string;
  template?: boolean | number;
  tags?: string | string[];
  uid?: string;
}

interface PveTask {
  upid: string;
  node?: string;
  type?: string;
  status?: string;
  starttime?: number;
  endtime?: number;
  userid?: string;
  id?: string;
  vmid?: number;
}

interface PveBackupContent {
  volid: string;
  vmid?: number;
  ctime?: number;
  size?: number;
  format?: string;
}

const TTL_STORAGE_MS = 5 * 60_000;
const TTL_TASKS_MS = 15_000;
const TTL_VERSION_MS = 60_000;
const TTL_NODES_MS = 60_000;
const TTL_PERMISSIONS_MS = 60_000;
const PVE_ACTIONS: ActionType[] = [
  'vzdump',
  'start',
  'shutdown',
  'stop',
  'reboot',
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
];
const SNAPSHOT_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;

/**
 * PVE adapter.
 *
 * - inventory comes from a single `/cluster/resources` call;
 * - local backup coverage needs `/storage` + per-node content, cached for 5 min;
 * - `/cluster/resources` does not know roles or ports: that comes from the
 *   overlay file.
 */
export class PveAdapter implements Provider {
  readonly type = 'pve' as const;
  private readonly cache = new TtlCache();

  constructor(
    readonly id: string,
    readonly required: boolean,
    private readonly client: ProxmoxClient,
    private readonly nodeFallback?: string,
    private readonly rwClient?: ProxmoxClient,
  ) {}

  async version(): Promise<PveVersion> {
    return this.cache.get('version', TTL_VERSION_MS, () => this.client.get<PveVersion>('/version'));
  }

  async health(): Promise<Health> {
    const checkedAt = new Date().toISOString();
    const started = Date.now();
    try {
      const [v, nodes] = await Promise.all([
        this.version(),
        this.cache.get('nodes', TTL_NODES_MS, () => this.client.get<PveNode[]>('/nodes')),
      ]);
      return {
        source: this.id,
        type: this.type,
        state: 'ok',
        configured: true,
        required: this.required,
        detail: `${nodes.length} node(s) online`,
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
    const rows = await this.client.get<PveClusterResource[]>('/cluster/resources');
    const out: Resource[] = [];

    for (const r of rows) {
      if (r.type === 'node' && r.node) {
        out.push({
          uid: `pve:${this.id}/node/${r.node}`,
          source: this.id,
          sourceType: 'pve',
          kind: 'node',
          name: r.node,
          status: r.status === 'online' ? 'running' : 'unknown',
          node: r.node,
          tags: [],
          cpu: r.cpu !== undefined && r.maxcpu ? { used: r.cpu * r.maxcpu, max: r.maxcpu } : undefined,
          mem: r.mem !== undefined && r.maxmem ? { used: r.mem, max: r.maxmem } : undefined,
          disk: r.disk !== undefined && r.maxdisk ? { used: r.disk, max: r.maxdisk } : undefined,
          uptime: r.uptime,
        });
        continue;
      }

      if ((r.type === 'lxc' || r.type === 'qemu') && r.vmid !== undefined) {
        const kind = r.type === 'lxc' ? 'ct' : 'vm';
        out.push({
          uid: `pve:${this.id}/${kind}/${r.vmid}`,
          source: this.id,
          sourceType: 'pve',
          kind,
          name: r.name ?? `${kind}/${r.vmid}`,
          status: mapGuestStatus(r.status),
          node: r.node ?? this.nodeFallback,
          vmid: r.vmid,
          ...(r.uid ? { guestUid: r.uid } : {}),
          tags: parseTags(r.tags),
          cpu: r.cpu !== undefined && r.maxcpu ? { used: r.cpu * r.maxcpu, max: r.maxcpu } : undefined,
          mem: r.mem !== undefined && r.maxmem ? { used: r.mem, max: r.maxmem } : undefined,
          disk: r.disk !== undefined && r.maxdisk ? { used: r.disk, max: r.maxdisk } : undefined,
          uptime: r.uptime,
          template: asBoolean(r.template),
        });
        continue;
      }

      if (r.type === 'storage' && r.storage) {
        out.push({
          uid: `pve:${this.id}/storage/${r.storage}`,
          source: this.id,
          sourceType: 'pve',
          kind: 'datastore',
          name: r.storage,
          status: r.status === 'available' ? 'running' : 'unknown',
          node: r.node,
          tags: [],
          disk: r.disk !== undefined && r.maxdisk ? { used: r.disk, max: r.maxdisk } : undefined,
          content: r.content ? r.content.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
        });
      }
    }

    return out;
  }

  async tasks(limit = 25): Promise<Task[]> {
    const nodes = await this.cache.get('nodes', TTL_NODES_MS, () =>
      this.client.get<PveNode[]>('/nodes'),
    );
    const out: Task[] = [];

    for (const n of nodes) {
      const rows = await this.cache.get(`tasks:${n.node}`, TTL_TASKS_MS, () =>
        this.client.get<PveTask[]>(`/nodes/${n.node}/tasks`, { limit }),
      );
      for (const t of rows) out.push(mapTask(t, this.id));
    }

    return out.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0)).slice(0, limit);
  }

  async taskLog(taskId: string, node?: string): Promise<string[]> {
    const client = this.rwClient ?? this.client;
    const taskNode = node ?? taskId.split(':')[1] ?? this.nodeFallback ?? 'pve';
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
    const taskNode = node ?? taskId.split(':')[1] ?? this.nodeFallback ?? 'pve';
    await rw.delete<null>(
      `/nodes/${encodeURIComponent(taskNode)}/tasks/${encodeURIComponent(taskId)}`,
    );
  }

  /**
   * Backup copies found on local PVE storages (PBS storages are excluded: the
   * PBS adapter owns those). Shared storages are queried once.
   */
  async backupSources(): Promise<BackupSource[]> {
    return this.cache.get('backupSources', TTL_STORAGE_MS, async () => {
      const [storages, nodes] = await Promise.all([
        this.client.get<PveStorageConfig[]>('/storage'),
        this.cache.get('nodes', TTL_NODES_MS, () => this.client.get<PveNode[]>('/nodes')),
      ]);

      const backupStores = storages.filter(
        (s) =>
          s.type !== 'pbs' &&
          !asBoolean(s.disable) &&
          (s.content ?? '').split(',').map((c) => c.trim()).includes('backup'),
      );

      const out: BackupSource[] = [];

      for (const store of backupStores) {
        const key = `${this.id}/${store.storage}`;
        const shared = asBoolean(store.shared);
        const targets = shared ? nodes.slice(0, 1) : nodes;
        const seen = new Map<string, PveBackupContent>();
        const errors: SourceReadError[] = [];

        for (const node of targets) {
          try {
            const items = await this.client.get<PveBackupContent[]>(
              `/nodes/${node.node}/storage/${store.storage}/content`,
              { content: 'backup' },
            );
            for (const item of items) seen.set(item.volid, item);
          } catch (e) {
            errors.push({
              target: `${node.node}/${store.storage}`,
              message: errorMessage(e),
            });
          }
        }

        const entries = new Map<string, BackupEntry>();
        for (const item of seen.values()) {
          const vmid = item.vmid ?? parseVmidFromVolid(item.volid);
          if (vmid === null || vmid === undefined) continue;
          const at = (item.ctime ?? 0) * 1000;
          const entryKey = backupEntryKey(vmid);
          const cur = entries.get(entryKey);
          if (cur) {
            cur.copies += 1;
            cur.lastAt = cur.lastAt === null ? at : Math.max(cur.lastAt, at);
          } else {
            entries.set(entryKey, { copies: 1, lastAt: at });
          }
        }

        out.push({
          key,
          ownerType: 'pve',
          label: store.storage,
          failureDomain: key,
          entries,
          ...(errors.length > 0 ? { errors } : {}),
        });
      }

      return out;
    });
  }

  async capabilities(): Promise<Capabilities> {
    const checkedAt = new Date().toISOString();
    if (!this.rwClient) {
      return this.deniedCapabilities('read-write token not configured', checkedAt);
    }
    try {
      const perms = await this.permissions();
      const backup = hasAnyPrivilege(perms, '/vms', 'VM.Backup');
      const power = hasAnyPrivilege(perms, '/vms', 'VM.PowerMgmt');
      return {
        source: this.id,
        type: this.type,
        readOnlyToken: false,
        checkedAt,
        actions: [
          {
            action: 'vzdump',
            allowed: backup,
            ...(backup ? {} : { reason: 'VM.Backup is not granted on /vms' }),
          },
          {
            action: 'start',
            allowed: power,
            ...(power ? {} : { reason: 'VM.PowerMgmt is not granted on /vms' }),
          },
          {
            action: 'shutdown',
            allowed: power,
            ...(power ? {} : { reason: 'VM.PowerMgmt is not granted on /vms' }),
          },
          {
            action: 'stop',
            allowed: power,
            ...(power ? {} : { reason: 'VM.PowerMgmt is not granted on /vms' }),
          },
          {
            action: 'reboot',
            allowed: power,
            ...(power ? {} : { reason: 'VM.PowerMgmt is not granted on /vms' }),
          },
          {
            action: 'task-stop',
            allowed: hasAnyPrivilege(perms, '/', 'Sys.Modify'),
            ...(hasAnyPrivilege(perms, '/', 'Sys.Modify')
              ? {}
              : { reason: 'Sys.Modify is not granted' }),
          },
          {
            action: 'snapshot-create',
            allowed: hasAnyPrivilege(perms, '/vms', 'VM.Snapshot'),
            ...(hasAnyPrivilege(perms, '/vms', 'VM.Snapshot')
              ? {}
              : { reason: 'VM.Snapshot is not granted on /vms' }),
          },
          {
            action: 'snapshot-delete',
            allowed: hasAnyPrivilege(perms, '/vms', 'VM.Snapshot'),
            ...(hasAnyPrivilege(perms, '/vms', 'VM.Snapshot')
              ? {}
              : { reason: 'VM.Snapshot is not granted on /vms' }),
          },
          {
            action: 'snapshot-rollback',
            allowed: hasAnyPrivilege(perms, '/vms', 'VM.Snapshot.Rollback'),
            ...(hasAnyPrivilege(perms, '/vms', 'VM.Snapshot.Rollback')
              ? {}
              : { reason: 'VM.Snapshot.Rollback is not granted on /vms' }),
          },
          {
            action: 'ct-create',
            allowed:
              hasAnyPrivilege(perms, '/vms', 'VM.Allocate') &&
              hasAnyPrivilege(perms, '/storage', 'Datastore.AllocateSpace') &&
              hasAnyPrivilege(perms, '/sdn', 'SDN.Use'),
            ...(!hasAnyPrivilege(perms, '/vms', 'VM.Allocate')
              ? { reason: 'VM.Allocate is not granted on /vms' }
              : !hasAnyPrivilege(perms, '/storage', 'Datastore.AllocateSpace')
                ? { reason: 'Datastore.AllocateSpace is not granted on /storage' }
                : !hasAnyPrivilege(perms, '/sdn', 'SDN.Use')
                  ? { reason: 'SDN.Use is not granted on /sdn' }
                  : {}),
          },
          {
            action: 'ct-delete',
            allowed:
              hasAnyPrivilege(perms, '/vms', 'VM.Allocate') &&
              hasAnyPrivilege(perms, '/storage', 'Datastore.AllocateSpace'),
            ...(!hasAnyPrivilege(perms, '/vms', 'VM.Allocate')
              ? { reason: 'VM.Allocate is not granted on /vms' }
              : !hasAnyPrivilege(perms, '/storage', 'Datastore.AllocateSpace')
                ? { reason: 'Datastore.AllocateSpace is not granted on /storage' }
                : {}),
          },
          {
            action: 'vm-create',
            allowed:
              hasAnyPrivilege(perms, '/vms', 'VM.Allocate') &&
              hasAnyPrivilege(perms, '/storage', 'Datastore.AllocateSpace') &&
              hasAnyPrivilege(perms, '/sdn', 'SDN.Use'),
            ...(!hasAnyPrivilege(perms, '/vms', 'VM.Allocate')
              ? { reason: 'VM.Allocate is not granted on /vms' }
              : !hasAnyPrivilege(perms, '/storage', 'Datastore.AllocateSpace')
                ? { reason: 'Datastore.AllocateSpace is not granted on /storage' }
                : !hasAnyPrivilege(perms, '/sdn', 'SDN.Use')
                  ? { reason: 'SDN.Use is not granted on /sdn' }
                  : {}),
          },
          {
            action: 'vm-delete',
            allowed:
              hasAnyPrivilege(perms, '/vms', 'VM.Allocate') &&
              hasAnyPrivilege(perms, '/storage', 'Datastore.AllocateSpace'),
            ...(!hasAnyPrivilege(perms, '/vms', 'VM.Allocate')
              ? { reason: 'VM.Allocate is not granted on /vms' }
              : !hasAnyPrivilege(perms, '/storage', 'Datastore.AllocateSpace')
                ? { reason: 'Datastore.AllocateSpace is not granted on /storage' }
                : {}),
          },
          {
            action: 'restore-ct',
            allowed:
              hasAnyPrivilege(perms, '/vms', 'VM.Allocate') &&
              hasAnyPrivilege(perms, '/storage', 'Datastore.AllocateSpace'),
            ...(!hasAnyPrivilege(perms, '/vms', 'VM.Allocate')
              ? { reason: 'VM.Allocate is not granted on /vms' }
              : !hasAnyPrivilege(perms, '/storage', 'Datastore.AllocateSpace')
                ? { reason: 'Datastore.AllocateSpace is not granted on /storage' }
                : {}),
          },
          {
            action: 'restore-vm',
            allowed:
              hasAnyPrivilege(perms, '/vms', 'VM.Allocate') &&
              hasAnyPrivilege(perms, '/storage', 'Datastore.AllocateSpace'),
            ...(!hasAnyPrivilege(perms, '/vms', 'VM.Allocate')
              ? { reason: 'VM.Allocate is not granted on /vms' }
              : !hasAnyPrivilege(perms, '/storage', 'Datastore.AllocateSpace')
                ? { reason: 'Datastore.AllocateSpace is not granted on /storage' }
                : {}),
          },
        ],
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
      actions: PVE_ACTIONS.map((action): ActionCapability => ({ action, allowed: false, reason })),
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
    let perms: PermissionMap;
    try {
      perms = await this.permissions();
    } catch (e) {
      return deny(errorMessage(e));
    }

    const { target, params, type } = request;
    const vmid = target.vmid;
    const node = target.node ?? this.nodeFallback ?? 'pve';
    if (
      type !== 'ct-create' &&
      type !== 'vm-create' &&
      type !== 'restore-ct' &&
      type !== 'restore-vm' &&
      (vmid === undefined || (target.kind !== 'ct' && target.kind !== 'vm'))
    ) {
      return deny('target is not a guest');
    }

    if (type === 'vzdump') {
      const storage = params.storage;
      if (!storage) return deny('storage is required for vzdump');
      if (!hasPrivilege(perms, `/vms/${vmid}`, 'VM.Backup')) {
        return deny(`VM.Backup is not granted on /vms/${vmid}`);
      }
      if (!hasPrivilege(perms, `/storage/${storage}`, 'Datastore.AllocateSpace')) {
        return deny(`Datastore.AllocateSpace is not granted on /storage/${storage}`);
      }
      return {
        allowed: true,
        summary: `vzdump ${target.name} (${vmid}) on ${node} to ${storage}`,
        effects: [
          `Run vzdump for ${target.name} (${vmid}) on node ${node}.`,
          `Mode snapshot, compression zstd, target storage ${storage}.`,
          'A new backup volume is created; existing volumes are not removed (remove=0).',
        ],
        warnings:
          target.kind === 'vm'
            ? ['Snapshot mode on a VM may require space for the VM state depending on the job.']
            : [],
        willOverwrite: [],
      };
    }

    if (type === 'restore-ct' || type === 'restore-vm') {
      const expectedKind = type === 'restore-ct' ? 'ct' : 'vm';
      if (target.kind !== expectedKind) return deny(`${type} requires a ${expectedKind} restore target`);
      if (!hasAnyPrivilege(perms, '/vms', 'VM.Allocate')) return deny('VM.Allocate is not granted on /vms');
      const storage = params.storage;
      const backupVolume = params.backupVolume;
      if (!backupVolume) return deny('backupVolume is required');
      if (!storage) return deny('storage is required');
      if (!hasPrivilege(perms, `/storage/${storage}`, 'Datastore.AllocateSpace')) {
        return deny(`Datastore.AllocateSpace is not granted on /storage/${storage}`);
      }
      return {
        allowed: true,
        summary: `restore ${expectedKind.toUpperCase()} from ${backupVolume} on ${node} to ${storage}`,
        effects: [
          `Allocate a VMID${params.vmid ? ` (${params.vmid})` : ' (next free)'} on node ${node}.`,
          `Restore guest from backup ${backupVolume} into storage ${storage}.`,
          ...(params.force ? ['force=1: overwrite an existing guest with the same VMID.'] : []),
          ...(expectedKind === 'ct' && params.hostname ? [`Hostname: ${params.hostname}.`] : []),
          ...(expectedKind === 'vm' && params.name ? [`Name: ${params.name}.`] : []),
        ],
        warnings: ['Restore overwrites guest configuration/disks and can take a long time.'],
        willOverwrite: params.force ? [backupVolume] : [],
      };
    }

    if (type === 'vm-create') {
      if (!hasAnyPrivilege(perms, '/vms', 'VM.Allocate')) return deny('VM.Allocate is not granted on /vms');
      if (!hasAnyPrivilege(perms, '/sdn', 'SDN.Use')) return deny('SDN.Use is not granted on /sdn networks');
      const name = params.name;
      const storage = params.storage;
      if (!name || !/^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(name)) return deny('name is invalid');
      if (!storage) return deny('storage is required');
      if (!hasPrivilege(perms, `/storage/${storage}`, 'Datastore.AllocateSpace')) {
        return deny(`Datastore.AllocateSpace is not granted on /storage/${storage}`);
      }
      const cores = params.cores ?? 1;
      const memory = params.memoryMb ?? 512;
      const diskGb = params.diskGb ?? 8;
      const bridge = params.bridge ?? 'vmbr0';
      return {
        allowed: true,
        summary: `create VM ${name} on ${node} (${cores} core(s), ${memory}MB RAM, disk ${storage}:${diskGb}GB)`,
        effects: [
          `Allocate the next free VMID on node ${node}.`,
          `Create QEMU VM ${name} (virtio-scsi disk ${storage}:${diskGb}GB, ${cores} core(s), ${memory}MB RAM).`,
          `Network: virtio on ${bridge}.`,
          ...(params.iso ? [`Attach ISO ${params.iso} as CD-ROM.`] : []),
          ...(params.start ? ['Start the VM after creation.'] : []),
        ],
        warnings: ['A new VM and its disk are created; a blank VM needs an ISO or cloud image to boot.'],
        willOverwrite: [],
      };
    }

    if (type === 'ct-create') {
      if (!hasAnyPrivilege(perms, '/vms', 'VM.Allocate')) {
        return deny('VM.Allocate is not granted on /vms');
      }
      if (!hasAnyPrivilege(perms, '/sdn', 'SDN.Use')) {
        return deny('SDN.Use is not granted on /sdn networks');
      }
      const template = params.ostemplate;
      const storage = params.storage;
      const hostname = params.hostname;
      if (!template) return deny('ostemplate is required');
      if (!storage) return deny('storage is required');
      if (!hostname || !/^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(hostname)) {
        return deny('hostname is invalid');
      }
      if (!hasPrivilege(perms, `/storage/${storage}`, 'Datastore.AllocateSpace')) {
        return deny(`Datastore.AllocateSpace is not granted on /storage/${storage}`);
      }
      const cores = params.cores ?? 1;
      const memory = params.memoryMb ?? 512;
      const swap = params.swapMb ?? 512;
      const rootfsGb = params.rootfsGb ?? 4;
      const bridge = params.bridge ?? 'vmbr0';
      const ipv4 = params.ipv4 ?? 'dhcp';
      if (ipv4 !== 'dhcp' && !/^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(ipv4)) {
        return deny('ipv4 must be dhcp or a CIDR such as 192.168.1.50/24');
      }
      if (params.gateway && !/^\d{1,3}(\.\d{1,3}){3}$/.test(params.gateway)) {
        return deny('gateway must be an IPv4 address');
      }
      return {
        allowed: true,
        summary: `create CT ${hostname} on ${node} (${template}, rootfs ${storage}:${rootfsGb}GB)`,
        effects: [
          `Allocate the next free VMID on node ${node}.`,
          `Create LXC container ${hostname} from ${template}.`,
          `Root filesystem ${storage}:${rootfsGb}GB, ${cores} core(s), ${memory}MB RAM, ${swap}MB swap.`,
          `Network eth0 on ${bridge}, ip=${ipv4}${params.gateway ? `, gw=${params.gateway}` : ''}.`,
          ...(params.start ? ['Start the container after creation.'] : []),
          ...(params.sshKeys ? ['Install the provided SSH public key(s).'] : []),
        ],
        warnings: ['A new guest and its disk are created; check storage capacity first.'],
        willOverwrite: [],
      };
    }

    if (type === 'ct-delete' || type === 'vm-delete') {
      if (target.kind !== (type === 'ct-delete' ? 'ct' : 'vm')) {
        return deny(`${type} target kind mismatch`);
      }
      if (
        !hasPrivilege(perms, `/vms/${vmid}`, 'VM.Allocate') ||
        !hasAnyPrivilege(perms, '/storage', 'Datastore.AllocateSpace')
      ) {
        return deny('VM.Allocate and Datastore.AllocateSpace are required to delete a guest');
      }
      return {
        allowed: true,
        summary: `delete ${target.kind === 'ct' ? 'CT' : 'VM'} ${target.name} (${vmid}) on ${node}`,
        effects: [
          `Destroy ${target.kind === 'ct' ? 'container' : 'virtual machine'} ${vmid} and its disks on node ${node}.`,
          ...(params.purge ? ['Purge references from backup/replication/HA jobs.'] : []),
        ],
        warnings: ['Destructive: the guest and its disks cannot be recovered.'],
        willOverwrite: [target.uid],
      };
    }

    if (type === 'snapshot-create' || type === 'snapshot-delete' || type === 'snapshot-rollback') {
      const privilege = type === 'snapshot-rollback' ? 'VM.Snapshot.Rollback' : 'VM.Snapshot';
      if (!hasPrivilege(perms, `/vms/${vmid}`, privilege)) {
        return deny(`${privilege} is not granted on /vms/${vmid}`);
      }
      const name = params.snapshotName;
      if (!name || !SNAPSHOT_NAME.test(name)) {
        return deny('snapshotName is required and must match [A-Za-z][A-Za-z0-9_-]{0,39}');
      }
      if (type === 'snapshot-create') {
        return {
          allowed: true,
          summary: `create snapshot ${name} of ${target.name} (${vmid}) on ${node}`,
          effects: [
            `Create snapshot ${name} for guest ${vmid}.`,
            ...(params.description ? [`Description: ${params.description}`] : []),
          ],
          warnings: ['A snapshot consumes disk space and is not a backup.'],
          willOverwrite: [],
        };
      }
      let existing: GuestSnapshot[];
      try {
        existing = await this.listSnapshots({
          kind: target.kind === 'ct' ? 'ct' : 'vm',
          vmid,
          node,
        });
      } catch (e) {
        return deny(errorMessage(e));
      }
      if (!existing.some((s) => s.name === name)) {
        return deny(`snapshot not found: ${name}`);
      }
      if (type === 'snapshot-delete') {
        return {
          allowed: true,
          summary: `delete snapshot ${name} of ${target.name} (${vmid}) on ${node}`,
          effects: [`Delete snapshot ${name} from guest ${vmid}.`],
          warnings: ['Snapshot data is removed and cannot be recovered.'],
          willOverwrite: [],
        };
      }
      return {
        allowed: true,
        summary: `rollback ${target.name} (${vmid}) to snapshot ${name} on ${node}`,
        effects: [`Rollback guest ${vmid} to snapshot ${name}.`],
        warnings: ['Current disk state since the snapshot is discarded.', 'The guest may need a restart after rollback.'],
        willOverwrite: [name],
      };
    }

    if (type === 'start' || type === 'shutdown' || type === 'stop' || type === 'reboot') {
      if (!hasPrivilege(perms, `/vms/${vmid}`, 'VM.PowerMgmt')) {
        return deny(`VM.PowerMgmt is not granted on /vms/${vmid}`);
      }
      if (type === 'stop' && params.force !== true) {
        return deny('stop requires force=true as an explicit second factor');
      }
      const timeout = params.timeoutSeconds ?? 60;
      return {
        allowed: true,
        summary: `${type} ${target.name} (${vmid}) on ${node}`,
        effects: [
          type === 'start'
            ? `Start guest ${vmid}.`
            : type === 'shutdown'
              ? `Request a clean shutdown of guest ${vmid} (timeout ${timeout}s).`
              : type === 'reboot'
                ? `Request a clean reboot of guest ${vmid} (timeout ${timeout}s).`
                : `Force-stop guest ${vmid}.`,
        ],
        warnings:
          type === 'stop'
            ? ['Force stop can lose in-flight data.']
            : type === 'shutdown' || type === 'reboot'
              ? ['The guest may ignore the request until the timeout expires.']
              : [],
        willOverwrite: [],
      };
    }

    return deny(`action ${type} is not supported by PVE`);
  }

  async listSnapshots(target: {
    kind: 'ct' | 'vm';
    vmid?: number;
    node?: string;
  }): Promise<GuestSnapshot[]> {
    const vmid = target.vmid;
    if (vmid === undefined) throw new Error('target has no vmid');
    const node = target.node ?? this.nodeFallback ?? 'pve';
    const kindPath = target.kind === 'ct' ? 'lxc' : 'qemu';
    const client = this.client;
    const rows = await client.get<
      Array<{ name?: string; description?: string; snaptime?: number; parent?: string }>
    >(`/nodes/${encodeURIComponent(node)}/${kindPath}/${vmid}/snapshot`);
    return rows
      .filter((r) => typeof r.name === 'string' && r.name.length > 0 && r.name !== 'current')
      .map((r) => ({
        name: r.name as string,
        ...(r.description ? { description: r.description } : {}),
        ...(typeof r.snaptime === 'number' ? { snaptime: r.snaptime } : {}),
        ...(r.parent ? { parent: r.parent } : {}),
      }));
  }

  async listTemplates(node?: string): Promise<string[]> {
    const n = node ?? this.nodeFallback ?? 'pve';
    const storages = await this.cache.get('storages:config', TTL_STORAGE_MS, () =>
      this.client.get<PveStorageConfig[]>('/storage'),
    );
    const out: string[] = [];
    for (const store of storages) {
      if (asBoolean(store.disable)) continue;
      const content = (store.content ?? '').split(',').map((c) => c.trim());
      if (!content.includes('vztmpl')) continue;
      try {
        const rows = await this.client.get<{ volid?: string }[]>(
          `/nodes/${encodeURIComponent(n)}/storage/${encodeURIComponent(store.storage)}/content`,
          { content: 'vztmpl' },
        );
        for (const row of rows) if (row.volid) out.push(row.volid);
      } catch {
        // ignore unreadable storages
      }
    }
    return Array.from(new Set(out)).sort();
  }

  async executeAction(request: ActionExecutionRequest): Promise<ActionExecutionResult> {
    const rw = this.rwClient;
    if (!rw) throw new Error('read-write token not configured');
    const vmid = request.target.vmid;
    const node = request.target.node ?? request.params.node ?? this.nodeFallback ?? 'pve';

    if (request.type === 'restore-ct' || request.type === 'restore-vm') {
      const p = request.params;
      if (!p.backupVolume || !p.storage) throw new Error('backupVolume and storage are required');
      let targetVmid = p.vmid ?? request.target.vmid;
      if (targetVmid === undefined) {
        const nextIdRaw = await rw.get<string>('/cluster/nextid');
        targetVmid = Number(nextIdRaw);
        if (!Number.isInteger(targetVmid) || targetVmid <= 0) throw new Error('cannot allocate vmid');
      }
      if (request.type === 'restore-ct') {
        const body: Record<string, string | number | boolean> = {
          vmid: targetVmid,
          ostemplate: p.backupVolume,
          restore: 1,
          storage: p.storage,
          ...(p.force ? { force: 1 } : {}),
          ...(p.hostname ? { hostname: p.hostname } : {}),
        };
        const upid = await rw.post<string>(`/nodes/${encodeURIComponent(node)}/lxc`, body);
        return { upid, node };
      }
      const body: Record<string, string | number | boolean> = {
        vmid: targetVmid,
        archive: p.backupVolume,
        storage: p.storage,
        ...(p.force ? { force: 1 } : {}),
        ...(p.name ? { name: p.name } : {}),
      };
      const upid = await rw.post<string>(`/nodes/${encodeURIComponent(node)}/qemu`, body);
      return { upid, node };
    }

    if (request.type === 'vm-create') {
      const p = request.params;
      if (!p.name || !p.storage) throw new Error('name and storage are required');
      const nextIdRaw = await rw.get<string>('/cluster/nextid');
      const newVmid = Number(nextIdRaw);
      if (!Number.isInteger(newVmid) || newVmid <= 0) throw new Error('cannot allocate vmid');
      const body: Record<string, string | number | boolean> = {
        vmid: newVmid,
        name: p.name,
        cores: p.cores ?? 1,
        memory: p.memoryMb ?? 512,
        scsihw: 'virtio-scsi-pci',
        scsi0: `${p.storage}:${p.diskGb ?? 8}`,
        net0: `virtio,bridge=${p.bridge ?? 'vmbr0'}`,
        ostype: 'l26',
        start: p.start === true ? 1 : 0,
      };
      if (p.iso) body.ide2 = `${p.iso},media=cdrom`;
      const upid = await rw.post<string>(`/nodes/${encodeURIComponent(node)}/qemu`, body);
      return { upid, node };
    }

    if (request.type === 'ct-delete' || request.type === 'vm-delete') {
      if (vmid === undefined) throw new Error('target has no vmid');
      const kindPath = request.type === 'ct-delete' ? 'lxc' : 'qemu';
      const upid = await rw.delete<string>(`/nodes/${encodeURIComponent(node)}/${kindPath}/${vmid}`, {
        purge: request.params.purge ? 1 : 0,
        'destroy-unreferenced-disks': 1,
      });
      return { upid: upid || `local:guest-delete:${vmid}:${Date.now()}`, node };
    }

    if (request.type === 'ct-create') {
      const p = request.params;
      if (!p.ostemplate || !p.hostname || !p.storage) {
        throw new Error('ostemplate, hostname and storage are required');
      }
      const nextIdRaw = await rw.get<string>('/cluster/nextid');
      const newVmid = Number(nextIdRaw);
      if (!Number.isInteger(newVmid) || newVmid <= 0) throw new Error('cannot allocate vmid');
      const bridge = p.bridge ?? 'vmbr0';
      const ipv4 = p.ipv4 ?? 'dhcp';
      const net0 = `name=eth0,bridge=${bridge},ip=${ipv4}${p.gateway ? `,gw=${p.gateway}` : ''}`;
      const body: Record<string, string | number | boolean> = {
        vmid: newVmid,
        hostname: p.hostname,
        ostemplate: p.ostemplate,
        storage: p.storage,
        rootfs: `${p.storage}:${p.rootfsGb ?? 4}`,
        cores: p.cores ?? 1,
        memory: p.memoryMb ?? 512,
        swap: p.swapMb ?? 512,
        net0,
        unprivileged: p.unprivileged === false ? 0 : 1,
        start: p.start === true ? 1 : 0,
      };
      if (p.dns) body.nameserver = p.dns;
      if (p.sshKeys) body['ssh-public-keys'] = p.sshKeys;
      const upid = await rw.post<string>(`/nodes/${encodeURIComponent(node)}/lxc`, body);
      return { upid, node };
    }

    if (vmid === undefined) throw new Error('target has no vmid');

    if (request.type === 'vzdump') {
      const storage = request.params.storage;
      if (!storage) throw new Error('storage is required for vzdump');
      const upid = await rw.post<string>(`/nodes/${encodeURIComponent(node)}/vzdump`, {
        vmid,
        storage,
        mode: 'snapshot',
        compress: 'zstd',
        remove: 0,
      });
      return { upid, node };
    }

    if (request.type === 'snapshot-create') {
      const name = request.params.snapshotName;
      if (!name || !SNAPSHOT_NAME.test(name)) throw new Error('snapshotName is required');
      const kindPath = request.target.kind === 'ct' ? 'lxc' : 'qemu';
      const upid = await rw.post<string>(
        `/nodes/${encodeURIComponent(node)}/${kindPath}/${vmid}/snapshot`,
        { snapname: name, description: request.params.description ?? '' },
      );
      return { upid: upid || `local:snapshot:${vmid}:${Date.now()}`, node };
    }

    if (request.type === 'snapshot-delete') {
      const name = request.params.snapshotName;
      if (!name || !SNAPSHOT_NAME.test(name)) throw new Error('snapshotName is required');
      const kindPath = request.target.kind === 'ct' ? 'lxc' : 'qemu';
      const upid = await rw.delete<string>(
        `/nodes/${encodeURIComponent(node)}/${kindPath}/${vmid}/snapshot/${encodeURIComponent(name)}`,
      );
      return { upid: upid || `local:snapshot:${vmid}:${Date.now()}`, node };
    }

    if (request.type === 'snapshot-rollback') {
      const name = request.params.snapshotName;
      if (!name || !SNAPSHOT_NAME.test(name)) throw new Error('snapshotName is required');
      const kindPath = request.target.kind === 'ct' ? 'lxc' : 'qemu';
      const upid = await rw.post<string>(
        `/nodes/${encodeURIComponent(node)}/${kindPath}/${vmid}/snapshot/${encodeURIComponent(name)}/rollback`,
        {},
      );
      return { upid: upid || `local:snapshot:${vmid}:${Date.now()}`, node };
    }

    if (
      request.type === 'start' ||
      request.type === 'shutdown' ||
      request.type === 'stop' ||
      request.type === 'reboot'
    ) {
      const kindPath = request.target.kind === 'ct' ? 'lxc' : 'qemu';
      const body: Record<string, string | number | boolean> =
        request.type === 'shutdown'
          ? { timeout: request.params.timeoutSeconds ?? 60, forceStop: 0 }
          : request.type === 'reboot'
            ? { timeout: request.params.timeoutSeconds ?? 60 }
            : {};
      const upid = await rw.post<string>(
        `/nodes/${encodeURIComponent(node)}/${kindPath}/${vmid}/status/${request.type}`,
        body,
      );
      return { upid, node };
    }

    throw new Error(`action ${request.type} is not supported by PVE`);
  }

  async actionStatus(upid: string, node?: string): Promise<ActionTaskStatus> {
    if (upid.startsWith('local:')) return { state: 'ok', exitStatus: 'OK' };
    const client = this.rwClient ?? this.client;
    const taskNode = node ?? upid.split(':')[1] ?? this.nodeFallback ?? 'pve';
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
      // the log is best-effort; status is authoritative
    }

    return {
      state: ok ? 'ok' : 'error',
      exitStatus,
      ...(log ? { log } : {}),
    };
  }
}

function mapGuestStatus(status: string | undefined): Status {
  if (status === 'running') return 'running';
  if (status === 'stopped') return 'stopped';
  if (status === 'paused') return 'paused';
  return 'unknown';
}

function asBoolean(value: boolean | number | undefined): boolean {
  return value === true || value === 1;
}

function parseTags(tags: string | string[] | undefined): string[] {
  if (!tags) return [];
  if (Array.isArray(tags)) return tags;
  return tags
    .split(';')
    .map((t) => t.trim())
    .filter(Boolean);
}

function mapTask(t: PveTask, providerId: string): Task {
  const status = mapTaskStatus(t.status);
  const vmid = t.id && /^\d+$/.test(t.id) ? Number(t.id) : t.vmid;

  return {
    id: t.upid,
    provider: providerId,
    sourceType: 'pve',
    node: t.node,
    type: t.type ?? 'unknown',
    status,
    startedAt: t.starttime ? t.starttime * 1000 : null,
    endedAt: t.endtime ? t.endtime * 1000 : null,
    user: t.userid,
    ...(vmid !== undefined ? { vmid } : {}),
    ...(status === 'error' && t.status ? { summary: t.status } : {}),
  };
}

function mapTaskStatus(status: string | undefined): Task['status'] {
  if (!status) return 'unknown';
  if (status === 'running') return 'running';
  if (status === 'OK' || status.startsWith('OK ') || status.startsWith('WARNINGS')) return 'ok';
  return 'error';
}
