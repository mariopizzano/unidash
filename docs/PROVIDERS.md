# Providers

A provider is one configured instance. It speaks its own API and returns only
normalized DTOs from `src/core/types.ts`.

```ts
interface Provider {
  readonly id: string;          // instance id from config
  readonly type: ProviderType;  // 'pve' | 'pbs' | 'ssh-host'
  readonly required: boolean;
  health(): Promise<Health>;
  inventory(): Promise<Resource[]>;
  tasks(limit?: number): Promise<Task[]>;
  backupSources?(): Promise<BackupSource[]>;
}
```

Rules:

- never return raw provider shapes;
- `id` is the instance id, not the provider type;
- a failure throws; the aggregator isolates it and keeps last-known-good data;
- `required` is copied into `Health.required` and drives `/health` 503.

## Identity

```
pve:<instance>/<kind>/<id>
pbs:<instance>/datastore/<name>
ssh:<instance>/<kind>/<name>
```

`Resource` carries `source` (instance id) and `sourceType` separately from
`kind`.

## Backup sources

```ts
interface BackupSource {
  key: string;                  // "<instance>/<storage|datastore>"
  ownerType: 'pve' | 'pbs';
  label: string;
  failureDomain: string;        // defaults to key, override in config
  entries: Map<string, BackupEntry>; // key: "vmid:<n>"
  errors?: { target: string; message: string }[];
}
```

- `entries` are keyed by `vmid:<n>` for both PVE local backups and PBS
  snapshots. A PBS source is attributed to a cluster by `coverage.links`, so
  the same key can be used without ambiguity.
- `errors` must contain non-fatal read failures (403, missing storage). They
  become `source.read` findings and make the snapshot `partial`, but do not
  erase the source.
- PVE local sources are automatically linked to their own cluster. PBS sources
  are only linked through configuration.

## PVE adapter (`type: pve`)

Data sources:

| Data | Endpoint |
|---|---|
| inventory | `GET /cluster/resources` |
| nodes | `GET /nodes` |
| tasks | `GET /nodes/{node}/tasks` |
| backup storages | `GET /storage` |
| backup content | `GET /nodes/{node}/storage/{storage}/content?content=backup` |

Normalization:

- `lxc` → `ct`, `qemu` → `vm`, `node` → `node`, `storage` → `datastore`;
- `cpu` fraction × `maxcpu` → cores in use;
- `template` and `disable` can be boolean or 0/1;
- task outcome comes from the list `status` field (`running`, `OK`, error text);
  the vmid comes from `id` when numeric;
- shared storages are queried once and volumes are deduplicated by `volid`.

## PBS adapter (`type: pbs`)

Data sources:

| Data | Endpoint |
|---|---|
| datastores | `GET /status/datastore-usage` |
| namespaces | `GET /admin/datastore/{store}/namespace` |
| snapshots | `GET /admin/datastore/{store}/snapshots` (`ns` optional) |
| tasks | `GET /nodes/{node}/tasks` |

The datastore status path is `/admin/datastore/{store}/status`; the adapter does
not use the old `/datastore/{store}/status` (it does not exist). Datastores are
discovered unless `datastores` is configured. Namespaces are aggregated into
the datastore source: the failure domain is the datastore, not the namespace.

Snapshot rows use `backup-type`, `backup-id`, `backup-time`; `backup-id` must be
numeric to be attributed to a guest. Host backups are ignored.

## SSH host adapter (`type: ssh-host`)

The remote command must print one JSON object:

```json
{
  "hostname": "host-a",
  "uptimeSeconds": 3600,
  "load": [0.1, 0.2, 0.3],
  "mem": { "total": 8589934592, "available": 5368709120 },
  "disk": { "total": 107374182400, "used": 42949672960 },
  "failedUnits": 0,
  "systemd": { "failed": 0 },
  "containers": [
    { "name": "app", "image": "nginx:latest", "state": "running", "status": "Up 2 days" }
  ]
}
```

Every field except the containers array is optional. `docker` is accepted as a
legacy alias for `containers`. `state` maps to `running`, `paused` or `stopped`.
The repository ships `deploy/unidash-agent.sh`.

Security: use a dedicated user, a dedicated key, and a forced command in
`authorized_keys`:

```
restrict,no-pty,no-port-forwarding,no-agent-forwarding,command="/usr/local/bin/unidash-agent" ssh-ed25519 AAAA...
```

`hostKeyPolicy: "strict"` with a pinned `knownHostsFile` is the default.

## Adding a provider

1. Implement `Provider` in `src/providers/<type>/adapter.ts`.
2. Return normalized `Resource`, `Task`, `Health` and optional `BackupSource`.
3. Register it in `src/providers/registry.ts`.
4. Add the config type in `src/core/config.ts` and validation.
5. Add a fixture-based test that asserts the request paths and mapping.
6. Document the new `type` in `docs/CONFIG.md`.

The core does not need changes: aggregation, coverage, findings and the API
work on the normalized contract.

## Actions (phase 2)

Action support is optional per provider. A provider that omits these methods is
displayed as read-only.

```ts
capabilities?(): Promise<Capabilities>;
previewAction?(request: ActionExecutionRequest): Promise<ActionPreview>;
executeAction?(request: ActionExecutionRequest): Promise<ActionExecutionResult>;
actionStatus?(upid: string, node?: string): Promise<ActionTaskStatus>;
```

- `capabilities()` calls `GET /access/permissions` with the optional rw token
  and maps effective privileges to actions.
- `previewAction()` validates the exact target (for example
  `VM.Backup` on `/vms/<vmid>` plus `Datastore.AllocateSpace` on
  `/storage/<store>`) and returns effects, warnings and overwrite notes.
- `executeAction()` performs the POST and returns the UPID.
- `actionStatus()` reads `/nodes/{node}/tasks/{upid}/status` and, best-effort,
  the task log.

Permission mapping:

| Action | Provider | Privilege | Path |
|---|---|---|---|
| `vzdump` | PVE | `VM.Backup` + `Datastore.AllocateSpace` | `/vms/<vmid>`, `/storage/<store>` |
| `start`/`shutdown`/`stop`/`reboot` | PVE | `VM.PowerMgmt` | `/vms/<vmid>` |
| `pbs-verify` | PBS | `Datastore.Verify` or `Datastore.Backup` | `/datastore/<store>` |
| `pbs-forget` | PBS | `Datastore.Modify` or `Datastore.Prune` | `/datastore/<store>` |
| `docker-start`/`docker-stop`/`docker-restart` | SSH host | SSH key + docker group | remote `docker` CLI |

The effective-permission check walks parent paths and honors the propagate
flag; an exact grant applies regardless of propagate. An exact zero is not a
grant. There is no global "write enabled" switch: without an rw token, every
action is denied.

Restore and prune are not implemented and remain out of scope. `pbs-forget` is
implemented with a per-snapshot dry-run; adding another destructive action
should follow the same preview, executor and test pattern.

## Legacy SSH script

The first version used `deploy/dash-ro.sh` with the command `status`. It remains
compatible: the agent payload accepts `docker` and `failedUnits`. New
installations should use `deploy/unidash-agent.sh` and `containers`.

`HostAdapter` exposes `docker-start`, `docker-stop` and `docker-restart` for
`container` resources. The container name is validated against
`^[A-Za-z0-9][A-Za-z0-9_.-]*$` and passed as a single remote argument; no user
shell text reaches the host. `capabilities()` grants the verbs when the host is
configured, and every execution still goes through the dry-run and one-time
token. Install the agent and `jq` on the host, then grant the key `docker`
access (root, or a user in the `docker` group).
