# API v1 (schemaVersion 2)

Base: `http://<host>:8787`. Read endpoints are `GET`; the only write endpoints
are the phase-2 action routes (`POST /api/v1/actions` and
`POST /api/v1/actions/{id}/confirm`) and the phase-3 job routes
(`POST /api/v1/jobs` and `POST /api/v1/jobs/{id}/confirm`). Responses are JSON
with `Cache-Control: no-store`. There is no application authentication: the
network (loopback, tailnet, reverse proxy) is the boundary.

`/api/v1/snapshot` and `/api/v1/sources` include `schemaVersion: 2`. Enum values
are stable and in English; text is rendered by the server.

## GET /health

`200` when every configured source is `ok` or `degraded`; `503` only when a
`required` source is `down`. A source that is not configured is not present at
all.

```json
{
  "status": "ok",
  "uptimeSeconds": 1840,
  "lastSnapshot": "2026-12-12T10:31:02.114Z",
  "partial": false,
  "providers": {
    "pve-lab": {
      "source": "pve-lab",
      "type": "pve",
      "state": "ok",
      "configured": true,
      "required": true,
      "detail": "1 node(s) online",
      "version": "9.2.26",
      "latencyMs": 48,
      "checkedAt": "2026-12-12T10:31:02.114Z",
      "lastOkAt": "2026-12-12T10:31:02.114Z",
      "stale": false
    },
    "pbs-lab": {
      "source": "pbs-lab",
      "type": "pbs",
      "state": "degraded",
      "configured": true,
      "required": false,
      "detail": "2 datastore(s) (stale data)",
      "stale": true,
      "ageSeconds": 42,
      "checkedAt": "2026-12-12T10:31:02.114Z"
    }
  }
}
```

`status`: `starting` before the first snapshot, then `ok`, `degraded` or `down`.

## GET /api/v1/snapshot

Complete payload. `resources` is ordered by kind: node, host, datastore, CT,
VM, container; then by source and vmid/name.

```json
{
  "schemaVersion": 2,
  "generatedAt": "2026-12-12T10:31:02.114Z",
  "partial": false,
  "health": { "pve-lab": {}, "pbs-lab": {} },
  "sources": [
    { "id": "pve-lab", "type": "pve", "state": "ok", "required": true }
  ],
  "resources": [
    {
      "uid": "pve:pve-lab/ct/101",
      "source": "pve-lab",
      "sourceType": "pve",
      "kind": "ct",
      "name": "metube",
      "status": "running",
      "node": "pve",
      "vmid": 101,
      "guestUid": "abcdefghijklmnopqrst",
      "tags": ["media"],
      "cpu": { "used": 0.4, "max": 1 },
      "mem": { "used": 1073741824, "max": 2147483648 },
      "disk": { "used": 8589934592, "max": 21474836480 },
      "uptime": 1728000,
      "template": false,
      "backup": {
        "state": "redundant",
        "domains": ["pve-lab/hdd2", "pbs-lab/local"],
        "sources": [
          {
            "key": "pbs-lab/local",
            "label": "local",
            "failureDomain": "pbs-lab/local",
            "copies": 7,
            "lastAt": 1796900000000,
            "fresh": true
          }
        ],
        "newestAt": 1796900000000
      },
      "overlay": {
        "role": "Downloader",
        "ports": ["8081 MeTube", "22 SSH"],
        "addresses": [{ "label": "lan", "value": "10.0.0.10" }],
        "notes": "optional note"
      }
    }
  ],
  "tasks": [],
  "findings": [],
  "orphans": [],
  "stats": {
    "guests": 19,
    "ct": 18,
    "vm": 1,
    "running": 17,
    "stopped": 2,
    "coverage": { "redundant": 12, "single": 3, "stale": 0, "missing": 4 },
    "tasksFailed24h": 0,
    "backupUsage": [
      { "source": "pbs-lab", "label": "local", "used": 214748364800, "total": 469175140352, "pct": 46 }
    ]
  }
}
```

Notes:

- `cpu.used` is **cores in use**, not a percentage (`0.4` = 0.4 of 1 core).
- `disk` on a guest is the rootfs declared by PVE, not internal usage.
- `backup.state`: `redundant` | `single` | `stale` | `missing`.
- `backup.sources[].verifyState` is `ok` | `failed` | `unknown` when the source
  exposes PBS verification state.
- `overlay` is present only when the overlay file has a matching key.
- `partial: true` means at least one source served stale data or had read
  errors. The snapshot is still valid.

## GET /api/v1/sources

```json
{
  "generatedAt": "2026-12-12T10:31:02.114Z",
  "schemaVersion": 2,
  "sources": [
    {
      "id": "pve-lab",
      "type": "pve",
      "state": "ok",
      "configured": true,
      "required": true,
      "detail": "1 node(s) online",
      "version": "9.2.26",
      "latencyMs": 48,
      "checkedAt": "2026-12-12T10:31:02.114Z",
      "lastOkAt": "2026-12-12T10:31:02.114Z",
      "stale": false
    }
  ]
}
```

## GET /api/v1/inventory

`{ generatedAt, stats, resources }`.

## GET /api/v1/coverage

```json
{
  "generatedAt": "2026-12-12T10:31:02.114Z",
  "total": 19,
  "redundant": 12,
  "single": 3,
  "stale": 0,
  "missing": 4,
  "guests": [
    {
      "uid": "pve:pve-lab/ct/101",
      "source": "pve-lab",
      "vmid": 101,
      "name": "metube",
      "kind": "ct",
      "status": "running",
      "backup": { "state": "redundant", "domains": [], "sources": [], "newestAt": null },
      "role": "Downloader"
    }
  ]
}
```

`redundant + single + stale + missing` equals `total`.

## GET /api/v1/tasks

```json
{
  "generatedAt": "2026-12-12T10:31:02.114Z",
  "tasks": [
    {
      "id": "UPID:pve:0001A2B3:...",
      "provider": "pve-lab",
      "sourceType": "pve",
      "node": "pve",
      "type": "vzdump",
      "status": "ok",
      "startedAt": 1796890800000,
      "endedAt": 1796891042000,
      "user": "root@pam",
      "vmid": 105
    }
  ]
}
```

At most 50, sorted by `startedAt` descending, PVE and PBS together.

## GET /api/v1/findings

```json
{
  "generatedAt": "2026-12-12T10:31:02.114Z",
  "findings": [
    {
      "id": "backup.missing",
      "code": "backup.missing",
      "severity": "high",
      "title": "4 guest(s) without any backup",
      "text": "109, 122, 130, 131 ...",
      "params": { "count": 4 },
      "refs": ["pve:pve-lab/ct/109"]
    }
  ]
}
```

Sorted by severity: `critical`, `high`, `medium`, `low`, `info`.

Stable codes include: `backup.missing`, `backup.single`, `backup.stale`,
`backup.verify`, `backup.orphan`, `source.down`, `source.partial`,
`source.read`, `tasks.failed`, `storage.high`, `guests.stopped`,
`overlay.missing`, `coverage.unlinked`.

## GET /api/v1/capabilities

Per-source actions discovered from the read-write token's effective
permissions (`/access/permissions`). When an instance has no rw token,
`readOnlyToken` is true and every action is denied.

```json
{
  "generatedAt": "2026-12-12T10:31:02.114Z",
  "sources": [
    {
      "source": "pve-lab",
      "type": "pve",
      "readOnlyToken": false,
      "checkedAt": "2026-12-12T10:31:02.114Z",
      "actions": [
        { "action": "vzdump", "allowed": true },
        { "action": "start", "allowed": true },
        { "action": "shutdown", "allowed": false, "reason": "VM.PowerMgmt is not granted on /vms" },
        { "action": "stop", "allowed": false, "reason": "VM.PowerMgmt is not granted on /vms" }
      ]
    },
    {
      "source": "pbs-lab",
      "type": "pbs",
      "readOnlyToken": false,
      "checkedAt": "2026-12-12T10:31:02.114Z",
      "actions": [{ "action": "pbs-verify", "allowed": true }]
    }
  ]
}
```

`GET /api/v1/sources` also includes the matching `capabilities` object per
source. PBS capabilities also include `s3Manage` (`Sys.Modify` on
`/system/s3-endpoint`) and the datastore actions `pbs-gc`, `pbs-prune-store`,
`pbs-store-create`, `pbs-store-update`, `pbs-store-delete`.

## PBS overview and S3 management

All endpoints require the normal session/CSRF rules when authentication is
enabled. Mutations require `features.pbsAdmin` (`UNIDASH_ENABLE_PBS_ADMIN`).

- `GET /api/v1/pbs/overview?source=<id>` — PBS node metrics (CPU, memory, root
  disk, uptime; best-effort, requires `Sys.Audit` on `/system/status`), and per
  datastore: usage, raw GC/dedup statistics (`indexDataBytes`, `diskBytes`,
  `diskChunks`, `gcAt`, `gcState`, `gcDurationMs`), backend (`local` or
  `s3`/endpoint/bucket) and editable configuration summary. `source` is optional
  to return all PBS sources.
- `GET /api/v1/pbs/s3?source=<id>` — S3 endpoints (`{ source, endpoints }`).
  Secrets are never returned.
- `POST /api/v1/pbs/s3?source=<id>` — create endpoint (`id`, `endpoint`,
  `accessKey`, `secretKey`, optional `region`, `port`, `fingerprint`,
  `pathStyle`, `useNodeProxy`, `providerQuirks`). Returns `201 { endpoint }`.
- `PUT /api/v1/pbs/s3/{id}?source=<id>` — update endpoint; omit `secretKey` to
  keep the stored secret. Returns `{ endpoint }`.
- `DELETE /api/v1/pbs/s3/{id}?source=<id>` — delete endpoint (PBS refuses if a
  datastore uses it). Returns `{ ok: true }`.
- `GET /api/v1/pbs/s3/{id}/list-buckets?source=<id>` — list accessible buckets
  (`{ source, id, buckets: string[] }`).

PBS S3 management requires PBS >= 4.2 and `Sys.Modify` on
`/system/s3-endpoint` for writes. Secret keys are write-only: they are never
included in responses, action records or audit details.

## Nginx Proxy Manager

When `npm.url` / `NPM_URL` and `npm.token` / `NPM_TOKEN` are configured:

- `GET /api/v1/npm/status` — `{ configured, writeEnabled, url }`.
- `GET /api/v1/npm/{kind}` and `GET /api/v1/npm/{kind}/{id}` — `kind` is one of
  `proxy-hosts`, `redirection-hosts`, `streams`, `certificates`, `access-lists`.
- `POST /api/v1/npm/{kind}`, `PUT /api/v1/npm/{kind}/{id}`,
  `DELETE /api/v1/npm/{kind}/{id}` — writes gated by
  `UNIDASH_ENABLE_NPM_WRITE=true` (`features.npmWrite`) and audited.
- `POST /api/v1/npm/certificates/{id}/renew` — renew a certificate.

The UI uses structured wizards for all kinds (Domains/Forwarding/Security for
proxy hosts, Let's Encrypt or custom certificates, access lists); the raw JSON
editor has been removed.

## POST /api/v1/actions

Creates a **pending** action with a mandatory dry-run. Nothing is executed
until `/confirm` is called with the one-time token.

```json
{
  "type": "vzdump",
  "uid": "pve:pve-lab/ct/101",
  "params": { "storage": "hdd2" }
}
```

Supported types and required parameters:

| Type | Target | Parameters |
|---|---|---|
| `vzdump` | CT or VM | `storage` (a backup-capable PVE storage) |
| `start` | CT or VM | none |
| `shutdown` | CT or VM | `timeoutSeconds` (default 60) |
| `stop` | CT or VM | `force: true` (explicit second factor) |
| `reboot` | CT or VM | `timeoutSeconds` (default 60) |
| `pbs-verify` | PBS datastore | optional `vmid`, `backupType` (`ct`/`vm`), `namespace`, `backupTime` |
| `pbs-forget` | PBS datastore | `vmid` and `backupType` required; optional `namespace`, `backupTime` |
| `pbs-prune` | PBS datastore | `vmid`, `backupType`, at least one `keep-*` / `maxDepth`, optional `namespace` |
| `pbs-gc` | PBS datastore | none (requires `UNIDASH_ENABLE_PBS_ADMIN=true` and `Datastore.Modify`) |
| `pbs-prune-store` | PBS datastore | at least one `keepLast`/`keepHourly`/`keepDaily`/`keepWeekly`/`keepMonthly`/`keepYearly` or `maxDepth`, optional `namespace`; requires `pbsAdmin` |
| `pbs-store-create` | `pbs:<source>/datastore/new` | `name`, `path`, optional `backendType` (`local`/`s3`), `s3Endpoint`, `s3Bucket`, `comment`, `gcSchedule`, `pruneSchedule`, `verifyNew`; requires `pbsAdmin` and `Datastore.Allocate` |
| `pbs-store-update` | PBS datastore | optional `comment`, `gcSchedule`, `verifyNew`, `notificationMode`, `notifyUser`, `tuning`, `maintenanceMode`, `clear` (kebab-case field names); requires `pbsAdmin` and `Datastore.Modify` |
| `pbs-store-delete` | PBS datastore | optional `destroyData`, `keepJobConfigs` (both default false); requires `pbsAdmin` and `Datastore.Allocate` |
| `docker-start` / `docker-stop` / `docker-restart` | SSH host container | `container` (defaults to the target name) |

`pbs-forget`, `pbs-prune*` and `pbs-store-delete` are destructive and always
require a dry-run + one-time token confirmation. `pbs-store-delete` removes only
the configuration by default; `destroyData: true` is called out in the preview
and warnings. The PBS admin actions are gated by `UNIDASH_ENABLE_PBS_ADMIN`
(default off, requires authentication) in addition to PBS permissions.

Response `201`:

```json
{
  "action": {
    "id": "4a7d…",
    "type": "vzdump",
    "source": "pve-lab",
    "target": {
      "uid": "pve:pve-lab/ct/101",
      "source": "pve-lab",
      "sourceType": "pve",
      "kind": "ct",
      "name": "metube",
      "vmid": 101,
      "node": "pve"
    },
    "params": { "storage": "hdd2" },
    "state": "pending",
    "dryRun": {
      "summary": "vzdump metube (101) on pve to hdd2",
      "effects": [
        "Run vzdump for metube (101) on node pve.",
        "Mode snapshot, compression zstd, target storage hdd2.",
        "A new backup volume is created; existing volumes are not removed (remove=0)."
      ],
      "warnings": [],
      "willOverwrite": []
    },
    "createdAt": "2026-12-12T10:31:02.114Z",
    "expiresAt": "2026-12-12T10:36:02.114Z",
    "confirmExpiresAt": "2026-12-12T10:32:02.114Z"
  },
  "confirmToken": "one-time-token-returned-only-here",
  "confirmExpiresAt": "2026-12-12T10:32:02.114Z"
}
```

The raw token is returned **once**; the server stores only its SHA-256 hash.
A lock is checked at creation and confirmation: one action per guest (or per
PBS datastore) at a time.

## GET /api/v1/actions

`{ "actions": [ ... ] }`, newest first, `limit` max 200.

## GET /api/v1/actions/{id}

`{ "action": { ... } }` or `404`.

## POST /api/v1/actions/{id}/confirm

```json
{ "token": "one-time-token-returned-only-here" }
```

On success `200` with the action in `running` state and the tracking UPID:

```json
{
  "action": {
    "id": "4a7d…",
    "state": "running",
    "confirmedAt": "2026-12-12T10:31:10.000Z",
    "startedAt": "2026-12-12T10:31:10.000Z",
    "upid": "UPID:pve:0001A2B3:…:vzdump:101:root@pam:",
    "node": "pve"
  }
}
```

The server polls the provider task status and finalizes the action with
`state: succeeded|failed`, `endedAt`, `result` or `error`. Audit events:
`action.request`, `action.confirm`, `action.result`, `action.expired`.

Errors:

| Status | When |
|---|---|
| `403` | invalid token, action not allowed, target permission missing |
| `409` | action not pending, or another action holds the resource lock |
| `410` | confirmation window expired |
| `422` | unsupported type or invalid params |
| `502` | the provider rejected the execution (action is marked failed) |

## GET /api/v1/orphans

PBS snapshots whose `backup-id` no longer matches a guest on the linked PVE
cluster. Read-only: it is a proposal, never a deletion.

```json
{
  "generatedAt": "2026-12-12T10:31:02.114Z",
  "orphans": [
    {
      "source": "pbs-lab",
      "sourceKey": "pbs-lab/local",
      "datastore": "local",
      "vmid": 103,
      "copies": 2,
      "lastAt": 1796900000000
    }
  ]
}
```

Orphan detection is read-only; `pbs-forget` is the only deletion action and is
not triggered by this endpoint. `prune` is not implemented. See `PLAN.md` for
the explicit scope boundary.

## GET /api/v1/retention

Retention report for the current snapshot:

```json
{
  "generatedAt": "2026-12-12T10:31:02.114Z",
  "policy": { "maxAgeDays": 7, "minFailureDomains": 2 },
  "summary": {
    "guests": 19,
    "redundant": 12,
    "single": 3,
    "stale": 0,
    "missing": 4,
    "oldestAgeDays": 42,
    "newestAgeDays": 0,
    "orphans": 2
  },
  "guests": [
    {
      "uid": "pve:pve-lab/ct/101",
      "source": "pve-lab",
      "vmid": 101,
      "name": "metube",
      "kind": "ct",
      "status": "running",
      "state": "redundant",
      "newestAt": 1796900000000,
      "ageDays": 1,
      "copies": { "total": 11, "fresh": 11 },
      "sources": [
        {
          "key": "pbs-lab/local",
          "label": "local",
          "failureDomain": "pbs-lab/local",
          "copies": 7,
          "lastAt": 1796900000000,
          "fresh": true,
          "verifyState": "ok"
        }
      ],
      "verifyState": "ok"
    }
  ],
  "sources": [
    { "key": "pbs-lab/local", "label": "local", "failureDomain": "pbs-lab/local", "guests": 12, "copies": 84, "lastAt": 1796900000000 }
  ],
  "datastores": [
    { "source": "pbs-lab", "label": "local", "used": 214748364800, "total": 469175140352, "pct": 46 }
  ]
}
```

## GET /api/v1/alerts

Alert configuration and the last evaluation, without secrets.

```json
{
  "enabled": true,
  "minSeverity": "high",
  "repeatHours": 0,
  "retryMinutes": 5,
  "targets": [
    { "id": "ntfy-home", "type": "ntfy" },
    { "id": "telegram-ops", "type": "telegram" }
  ],
  "lastRun": {
    "at": "2026-12-12T10:31:02.114Z",
    "evaluated": 3,
    "sent": 1,
    "skipped": 2,
    "failed": 0,
    "deliveries": [
      { "target": "ntfy-home", "finding": "backup.missing", "ok": true, "status": 200 }
    ]
  }
}
```

Alert evaluation runs after every poll, automatically. Only `critical`/`high`
findings are sent by default; deduplication and retry state are persisted in
`data/alerts-state.json`. There is no alert-send API: the webhook targets are
configuration.

## GET /api/v1/jobs

`{ "jobs": [ ... ] }`, newest first, `limit` max 200.

## POST /api/v1/jobs

Creates a **pending** backup orchestration job with a mandatory dry-run. Only
`backup-missing` is implemented: it targets guests on the linked PVE whose
coverage is `missing` or `stale`.

```json
{
  "type": "backup-missing",
  "pve": "pve-lab",
  "pbs": "pbs-lab",
  "storage": "hdd2",
  "verify": true,
  "pbsDatastore": "local"
}
```

- `pve`/`pbs` must match a `coverage.links` entry.
- `storage` must be a backup-capable PVE storage.
- `verify: true` runs a PBS verify for each guest after its backup; then
  `pbsDatastore` is required unless the link has exactly one datastore.
- Per-guest locks apply; a guest with another running action is skipped.

Response `201` has the same shape as an action creation: a job with `dryRun`
(`targets`, `effects`, `warnings`, `willOverwrite`), a one-time `confirmToken`
and `confirmExpiresAt`.

## GET /api/v1/jobs/{id}

`{ "job": { ... } }` or `404`.

## POST /api/v1/jobs/{id}/confirm

```json
{ "token": "one-time-token-returned-only-here" }
```

Runs the job sequentially. Each target goes through the normal action path
(capability check, dry-run preview, per-guest lock, UPID tracking, audit).
After a successful backup, if `verify` is true, a `pbs-verify` action runs for
that guest.

Job states: `pending`, `running`, `succeeded`, `partial`, `failed`, `expired`.
Target states: `pending`, `backing-up`, `verifying`, `backed-up`, `verified`,
`failed`, `skipped`. `result` counts `backedUp`, `verified`, `failed`, `skipped`.

Audit events: `job.request`, `job.confirm`, `job.target`, `job.verify`,
`job.result`, `job.expired`, plus the normal per-action events.

## GET /api/v1/audit?limit=50

`limit` max 500.

```json
{
  "events": [
    {
      "ts": "2026-12-12T10:20:00.000Z",
      "actor": "system",
      "action": "server.start",
      "result": "ok",
      "detail": "127.0.0.1:8787"
    }
  ]
}
```

## GET /api/v1/events

`text/event-stream`. The first event is the current snapshot; then one
`snapshot` event per poll. A `: ping` comment is sent every 15s.

```
event: snapshot
data: {"schemaVersion":2,"generatedAt":"...","resources":[...],...}

```

The client must handle reconnection. There is no `Last-Event-ID`: the snapshot
is always complete, so no replay is needed. Slow clients are bounded: only the
latest pending snapshot is kept.

## GET /

When `ui/dist` exists, serves the React UI (same origin as the API). Asset
requests go to `/assets/*` with a long immutable cache; the entry is
`no-store`. Without a build, `/` serves a small service page.

Unknown non-API paths fall back to `index.html` (SPA). Unknown `/api/*` paths
return JSON `404`, never HTML.

## Plugins

Plugins are downloaded from the registry configured by `plugins.registryUrl`
(default: the official GitHub registry), verified with SHA-256 and activated
in-process. See [`PLUGINS.md`](PLUGINS.md) for the manifest/standard.

| Method | Path | Body | Result |
|---|---|---|---|
| GET | `/api/v1/plugins` | - | installed plugins with health/redacted config and the registry catalog |
| POST | `/api/v1/plugins/registry/refresh` | - | re-fetch the catalog; errors are reported in `registry.error` |
| POST | `/api/v1/plugins/install` | `{ "id": "uptime-kuma" }` | `PluginsListing` |
| POST | `/api/v1/plugins/uninstall` | `{ "id": "uptime-kuma" }` | `PluginsListing` |
| POST | `/api/v1/plugins/:id/config` | `{ "config": { "url": "...", "token": "..." } }` | `PluginsListing`; empty/missing secrets keep stored values |
| POST | `/api/v1/plugins/:id/tools/:tool` | tool arguments object | `{ "ok": true, "result": ... }` |

Secret config fields are never returned: `config.values` contains non-secret
values only and `config.secretsSet` reports whether each secret is present.
Plugins with missing required fields are installed but inactive (health
`disabled`) until configured. Mutations and tool calls are audited
(`plugin.install`, `plugin.uninstall`, `plugin.config.set`,
`plugin.tool.call`).

`GET /api/v1/plugins` returns:

```json
{
  "apiVersion": 1,
  "unidashVersion": "0.4.0",
  "registry": {
    "url": "https://raw.githubusercontent.com/mariopizzano/unidash/main/plugins/registry.json",
    "fetchedAt": "2026-12-21T10:00:00.000Z",
    "plugins": [
      {
        "id": "uptime-kuma",
        "name": "Uptime Kuma",
        "version": "1.0.0",
        "description": "...",
        "author": "Mario Pizzano",
        "categories": ["monitoring"],
        "manifestUrl": "uptime-kuma/unidash-plugin.json",
        "installedVersion": "1.0.0"
      }
    ]
  },
  "installed": [
    {
      "id": "uptime-kuma",
      "version": "1.0.0",
      "name": "Uptime Kuma",
      "active": true,
      "error": null,
      "health": { "state": "ok", "detail": "2/2 up, 0 down, 0 pending", "checkedAt": "..." },
      "manifest": { "schemaVersion": 1, "id": "uptime-kuma", "...": "..." },
      "config": {
        "values": { "url": "http://192.168.1.169:3001", "slug": "status" },
        "secretsSet": {},
        "missing": [],
        "configured": true
      }
    }
  ]
}
```

Status codes for plugin errors: `400` invalid config/arguments, `404` unknown
plugin or tool, `409` plugin not configured, `413` package too large, `422`
invalid manifest or incompatible API, `500` activation failure, `502`
registry/download/checksum/tool failure, `504` timeout.

## MCP access and safe mode

Runtime MCP access state is exposed to the authenticated dashboard:

| Method | Path | Body | Result |
|---|---|---|---|
| GET | `/api/v1/mcp/status` | - | `{ "enabled": boolean, "allowWrite": boolean, "safeMode": boolean, "writeEnabled": boolean }` |
| POST | `/api/v1/mcp/safe-mode` | `{ "enabled": true }` | updated access state; audited as `mcp.safe_mode` |

`writeEnabled` is `allowWrite && !safeMode`. Safe mode is persisted in
`<dataDir>/mcp-safe-mode.json`, survives restarts and can only be changed from
the dashboard (not from MCP). When safe mode is on, all MCP write tools are
omitted from `tools/list` and rejected on `tools/call`, while read tools remain
available. Without a configured MCP token, `enabled` is `false` and the
dashboard hides the switch.

## MCP endpoint (`/mcp`)

Model Context Protocol over **Streamable HTTP** (stateless, JSON responses).
It is independent of the web session: requests need
`Authorization: Bearer <UNIDASH_MCP_TOKEN>` (timing-safe comparison). Without
`UNIDASH_MCP_TOKEN` the path returns `404`; a missing/wrong token returns `401`
with `WWW-Authenticate: Bearer`. `GET /mcp` returns `405` (no server-initiated
SSE stream), `DELETE /mcp` returns `200`.

Supported JSON-RPC 2.0 methods: `initialize` (protocol versions `2025-11-25`,
`2025-06-18`, `2025-03-26`, `2024-11-05`), `ping`, `tools/list`,
`tools/call`; notifications (`notifications/initialized`, ...) return `202`
with an empty body. Single messages and batches are accepted. `tools/list`
omits write tools unless `UNIDASH_MCP_ALLOW_WRITE=true` **and** MCP safe mode is
off (see above). `initialize` reports the current safe mode in its
`instructions`.

```bash
curl -s http://127.0.0.1:8787/mcp \
  -H "Authorization: Bearer $UNIDASH_MCP_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"health","arguments":{}}}'
```

Tool results use the MCP `content: [{ type: "text", text: <JSON> }]` shape;
domain errors are returned as tool results with `isError: true` and
`{ "error": "...", "details"?: ... }` in the text. Unknown tools and invalid
JSON-RPC requests are JSON-RPC errors.

**Tools**

| Group | Tools |
|---|---|
| Read | `health`, `sources`, `snapshot`, `inventory`, `coverage`, `findings`, `tasks`, `task_log`, `guest_snapshots`, `pve_templates`, `retention`, `orphans`, `alerts`, `audit`, `capabilities`, `actions_list`, `action_get`, `jobs_list`, `job_get`, `pbs_overview`, `pbs_s3_list`, `pbs_s3_buckets`, `npm_status`, `npm_list`, `npm_get` |
| Actions | `action_create` (dry-run + one-time `confirmToken`, every `ActionType`), `action_confirm`, `task_stop` |
| Jobs | `job_create` (`backup-missing`), `job_confirm` |
| NPM | `npm_create`, `npm_update`, `npm_delete`, `npm_renew_certificate` |
| PBS | `pbs_s3_create`, `pbs_s3_update`, `pbs_s3_delete` |
| Plugins (read) | `plugins_list` (`refresh: true` re-fetches registry), `plugin_config` |
| Plugins (write) | `plugin_install`, `plugin_uninstall`, `plugin_config_set` |
| Plugin tools (dynamic) | `plugin_<plugin_id>_<tool>` for every active plugin, e.g. `plugin_uptime_kuma_overview`, `plugin_cloudflare_dns_records`, `plugin_home_assistant_call_service` |
| Shell | `exec`, `console_ticket` |

Write tools require `UNIDASH_MCP_ALLOW_WRITE=true`; the existing feature flags
(`features.shell`, `hostShell`, `guestAdmin`, `npmWrite`, `pbsAdmin`) and
per-source rw tokens are still enforced. MCP write calls are audited with
actor `mcp` (`mcp.<tool>`), `console.exec` with actor `mcp`, and
`console_ticket` records `console.open` as before. Plugin tool calls are
audited as `plugin.tool.call` with actor `mcp`; plugin management tools are
audited as `plugin.install`, `plugin.uninstall` and `plugin.config.set`.
`tools/list` reflects installed/configured plugins immediately without a
restart. Write plugin tools are omitted unless `UNIDASH_MCP_ALLOW_WRITE=true`.

`exec` runs `sh -lc <command>` on the PVE node (`kind: "node"`, requires
`features.hostShell`) or `pct exec <vmid> -- sh -lc <command>` inside a
container (`kind: "ct"`, requires `features.shell`), using the SSH key already
configured in `console`/`PVE_SSH_KEY`. It returns `exitCode`, `stdout`,
`stderr`, `timedOut`, `truncated`, `durationMs`; default timeout 30 s (max
120 s) and output is capped at 200 KB per stream. Rejected from IPs outside
`auth.shellAllowCidrs`. VM targets are not supported by `exec`;
`console_ticket` returns a one-time WebSocket ticket (`wsPath`, plus
`vncPassword` for VMs) without password/TOTP re-auth.

## Errors

```json
{ "error": "message" }
```

| Status | When |
|---|---|
| 400 | missing/invalid JSON body or required field |
| 403 | action not allowed or invalid confirmation token |
| 404 | unknown path, resource or action |
| 405 | known path, wrong method (`Allow` lists the methods) |
| 409 | action not pending, or resource lock held |
| 410 | confirmation window expired |
| 413 | request body too large (16 KiB) |
| 415 | body is not `application/json` |
| 422 | unsupported action type or invalid params |
| 500 | unhandled exception in a handler |
| 502 | provider rejected action execution or plugin download/tool failure |
| 503 | `/health` with a required source down, or plugin not active |
| 504 | plugin tool or health check timeout |

A down source **never** produces 5xx on the other endpoints: the snapshot is
served with `partial: true` and the source marked `stale`.

## Compression

JSON responses larger than 1 KiB are gzip-compressed when the client sends
`Accept-Encoding: gzip`. SSE is not compressed.
