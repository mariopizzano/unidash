# Architecture

## Flow

```
  browser / UI / curl
        │  HTTP (same origin)  +  SSE
        ▼
  ┌──────────────────────────────────────────────┐
  │  http/server.ts  (GET routes, gzip, SSE)      │
  └───────────────┬──────────────────────────────┘
                  │ always reads from here
                  ▼
  ┌──────────────────────────────────────────────┐
  │  core/aggregator.ts                           │
  │  • refresh() single-flight                    │
  │  • per-provider isolation + last-known-good   │
  │  • merge inventory + sources + overlay        │
  │  • coverage, findings, stats, partial         │
  └───┬──────────────┬──────────────┬─────────────┘
      │              │              │
  ┌───▼────┐   ┌─────▼─────┐   ┌────▼──────┐
  │ PVE    │   │ PBS       │   │ SSH host  │   ... N instances
  │adapter │   │adapter    │   │adapter    │
  └───┬────┘   └─────┬─────┘   └────┬──────┘
      │              │              │
  ProxmoxClient  ProxmoxClient   ssh + agent
  /api2/json     /api2/json      read-only JSON
```

The poller calls `aggregator.refresh()` every `server.pollMs` (default 10s),
publishes the snapshot on the bus, and SSE clients receive it. The first SSE
event is the current snapshot, so a new tab is never blank.

## UI serving

The React app lives in `ui/` (Vite + TypeScript). `npm run ui:build` writes
`ui/dist`; the HTTP server serves it at `/` when present, with immutable caching
for `/assets/*` and an SPA fallback for navigation paths. Without a build, `/`
serves the small service page. API paths are never handled by the static
handler, so a missing `/api/*` route stays JSON `404`. `UNIDASH_UI_DIR` can
point to a different build directory.

## Instances, not a fixed provider set

The first version assumed exactly one PVE, one PBS and one VPS. The v2 model
has a **list of instances**, each with its own `id`, `type` and health. The
registry is the only place where configuration becomes a provider object.

```ts
interface Provider {
  readonly id: string;          // instance id, "pve-lab"
  readonly type: ProviderType;  // 'pve' | 'pbs' | 'ssh-host'
  readonly required: boolean;
  health(): Promise<Health>;
  inventory(): Promise<Resource[]>;
  tasks(limit?: number): Promise<Task[]>;
  backupSources?(): Promise<BackupSource[]>;
}
```

`required` decides whether a failure returns `503` on `/health` or only
`degraded`. The dashboard itself keeps serving the snapshot in both cases.

## Identity

`uid` is globally unique and includes the instance:

```
pve:<instance>/node/<n>
pve:<instance>/ct/<vmid>
pve:<instance>/vm/<vmid>
pve:<instance>/storage/<name>
pbs:<instance>/datastore/<name>
ssh:<instance>/host/<hostname>
ssh:<instance>/container/<name>
```

`Resource.source` and `Resource.sourceType` are separate from `kind`, so a
client never has to parse the uid.

On PVE 9, `/cluster/resources` exposes a guest `uid` that is stable across
restores and migrations. It is stored as `guestUid` and can be used as an
overlay key.

## Manual enrichment

The APIs do not know roles, application ports or notes. `config/overlay.json`
(outside the repo) adds them. Accepted keys, in priority order:

1. full uid: `pve:pve-lab/ct/101`;
2. PVE guest uid: `guest:<pve-guest-uid>`;
3. instance + vmid: `pve-lab:101`;
4. bare vmid: `101`, only when a single PVE instance is configured.

Ambiguous keys are logged and ignored. The old `tailscale` field is accepted as
a legacy address and converted to `addresses[]`.

## Coverage

Two independent kinds of source:

1. **PVE local** — `/storage` finds storages whose content includes `backup`
   and whose type is not `pbs`; `/nodes/{node}/storage/{storage}/content`
   lists the volumes. Shared storages are queried once; volumes are deduplicated
   by `volid`.
2. **PBS** — datastores are discovered from `/status/datastore-usage` (or taken
   from config). Snapshots are read per datastore and namespace from
   `/admin/datastore/{store}/snapshots`.

Entries are keyed by `vmid:<n>` inside each source. A guest is linked to:

- its own PVE local sources;
- PBS sources declared in `coverage.links` for its cluster and datastore.

PBS does not know which cluster produced a snapshot, so the link is explicit.
Linking the same PBS to two clusters is a configuration error. Unlinked PBS
sources do not count and raise `coverage.unlinked`.

### States

Precedence, an exact partition of guests:

| State | Condition |
|---|---|
| `missing` | no entry in any linked source |
| `stale` | entries exist, none within `maxAgeDays` |
| `single` | fresh entries in fewer than `minFailureDomains` domains |
| `redundant` | fresh entries in at least `minFailureDomains` domains |

A failure domain defaults to the source key (`pbs-lab/local`) and can be
overridden in `coverage.failureDomains`. Two storages on the same physical
disk should share a domain; otherwise the dashboard would claim redundancy that
does not exist.

`maxAgeDays: 0` disables freshness.

## Health and degradation

States: `ok`, `degraded`, `down`, `disabled`.

- `disabled` means the instance is not configured. It is not in the registry,
  produces no finding, and never causes a `503`.
- `down` on a `required: true` instance returns `503` on `/health`. On an
  optional instance it is `degraded` with `200`.
- If a provider call fails after a successful cycle, the last-known-good
  inventory, tasks and sources are served with `stale: true` and
  `ageSeconds`. The snapshot has `partial: true`.
- Read errors on one storage (for example `403`) do not erase the source: they
  are collected in `source.errors` and reported by `source.read`.

## Polling and cache

| Data | Source | TTL / cadence |
|---|---|---|
| PVE inventory | `/cluster/resources` (one call) | every poll (10s) |
| PVE tasks | `/nodes/{n}/tasks` | 15s |
| PVE nodes | `/nodes` | 60s |
| local backup content | `/storage` + content | 5 min |
| PBS datastore usage | `/status/datastore-usage` | 30s |
| PBS snapshots | `/admin/datastore/{s}/snapshots` | 5 min |
| PBS tasks | `/nodes/{n}/tasks` | 30s |
| SSH host | configured command | 20s |

The cache is single-flight: concurrent loads of the same key share a promise.
The poller skips a cycle if the previous one is still running.

Cost at steady state: one inventory call per PVE instance per poll, a few
cached calls per minute to PBS, one SSH per host per 20s. No per-guest calls.

## Failure isolation

Every provider call is isolated. A provider that returns `500`, times out or is
unreachable contributes a `down` health entry and last-known-good data, not a
dashboard error. If PVE is down, PBS and hosts still contribute. If all
providers are down, the snapshot is still valid and `partial: true`.

Error kinds (`ProviderError.kind`): `auth`, `network`, `http`, `parse`,
`disabled`, `unknown`. A `401/403` is always `auth`, with the path and a
truncated body: that is the error seen most often with `privsep=1` tokens.

## Why zero runtime dependencies

Nine GET endpoints, one timer, one JSONL file. A framework, an ORM or a cache
server would add supply-chain surface without removing code. Dev dependencies
are used for TypeScript and for tests (Ajv/YAML in the contract test), but the
runtime image contains only `dist/` and Node.

If the HTTP surface grows in phase 5, only `http/server.ts` is replaced; the
handlers and the DTOs stay the same.

## Actions (phase 2)

Actions are opt-in per instance: the read-only token always works, and an
optional read-write token enables capability discovery and execution. Without
it, every action is denied; there is no global "write enabled" switch.

Flow:

1. `Provider.capabilities()` calls `/access/permissions` with the rw token and
   maps privileges to actions (`VM.Backup`, `VM.PowerMgmt`,
   `Datastore.Verify`/`Datastore.Backup`).
2. `POST /api/v1/actions` validates the target in the current snapshot, checks
   the capability, asks `Provider.previewAction()` for the exact dry-run, then
   stores a pending action with a one-time token (SHA-256 hash only) and a
   60s confirmation window.
3. `POST /api/v1/actions/{id}/confirm` verifies the token, re-checks the
   capability and the target preview, acquires the resource lock and calls
   `Provider.executeAction()`.
4. The returned UPID is polled through `Provider.actionStatus()`; the action
   ends as `succeeded` or `failed`, the lock is released and the result is
   audited.

Locks: `guest:<source>:<vmid>` for guest actions,
`guest:<source>:<uid>` for containers, `pbs:<source>:<datastore>` for verify and
forget. One action per key at a time; a second creation or confirmation returns
`409`.

Supported actions:

| Type | Provider | Permission | Notes |
|---|---|---|---|
| `vzdump` | PVE | `VM.Backup` + `Datastore.AllocateSpace` | mode snapshot, zstd, `remove=0` |
| `start` | PVE | `VM.PowerMgmt` | |
| `shutdown` | PVE | `VM.PowerMgmt` | timeout, `forceStop=0` |
| `stop` | PVE | `VM.PowerMgmt` | requires `force: true` |
| `reboot` | PVE | `VM.PowerMgmt` | timeout, `forceStop=0` |
| `pbs-verify` | PBS | `Datastore.Verify` or `Datastore.Backup` | optional vmid/type/namespace/time filters |
| `pbs-forget` | PBS | `Datastore.Modify` or `Datastore.Prune` | dry-run lists each snapshot; destructive |
| `docker-start`/`stop`/`restart` | SSH host | SSH key access | runs `docker <verb> <container>`; no shell input |

Restore and prune are deliberately **not** implemented: they are high-risk and
remain out of scope. Forget is available only as the explicit, dry-run gated
`pbs-forget` action and is not exposed by the UI.

Security properties:

- the raw confirmation token is returned once and never stored;
- the confirmation window is short (default 60s);
- the lock prevents double clicks from producing two tasks;
- every action is reconstructable from the audit log;
- no action exists without an rw token, even if it is configured read-only.

Actions are kept in memory (one process, phase 2). A restart loses pending and
running action records; the Proxmox task itself keeps running and remains
visible in PVE tasks. The audit log is on disk and survives restarts.

## Backup orchestration (phase 3)

`core/jobs.ts` builds on `ActionService`; it does not bypass it.

- `POST /api/v1/jobs` with `type: backup-missing` selects guests on one
  `coverage.links` pair whose state is `missing` or `stale`, validates the PVE
  storage and (optionally) the PBS datastore, checks `vzdump` and `pbs-verify`
  capabilities, and returns a dry-run with a one-time token.
- Confirming the job executes the targets sequentially through
  `ActionService.executeAuthorized`: capability check, per-target preview,
  per-guest lock, UPID tracking and audit all still apply. A locked target is
  skipped, not forced.
- When `verify: true`, a `pbs-verify` action for the backed-up guest runs after
  each successful vzdump. The job result is `succeeded`, `partial` or `failed`;
  every target keeps its own status and error.
- Jobs are in memory with the same TTLs as actions; audit is on disk. One
  running job per `pve -> pbs` link.

Orphans: `core/orphans.ts` compares PBS `backup-id`s with the guests of the
linked PVE cluster. The result is exposed at `/api/v1/orphans` and as the
`backup.orphan` finding. Detection is read-only; deletion requires the separate
`pbs-forget` action with its own dry-run and token.

Retention: `core/retention.ts` is a pure report over the snapshot: per-guest
copies and age, per-source totals, datastore usage and the number of orphans.
It is exposed at `/api/v1/retention`.

PBS snapshot verification state (`verification.state` / `verify-state`) is
carried into coverage as `verifyState`; a failed verification produces the
`backup.verify` finding.

**Explicitly out of scope for phase 3:** restore and prune. Restore is a
high-risk PVE operation that needs an explicit target VMID, storage and
overwrite policy; prune is a destructive PBS retention operation. Forget is
implemented as the standalone `pbs-forget` action with a dry-run that lists
every snapshot, but it is not part of any job and is not exposed by the UI.

## Alerting (phase 4)

`core/alerts.ts` runs after every poll (from `Poller`, without blocking the
snapshot cycle). It filters findings by `alerts.minSeverity` (default `high`)
and delivers them to ntfy, Telegram or Gotify targets. Its own single-flight
guard prevents overlapping evaluations; the next poll sees the latest snapshot.

Deduplication: each finding id has a SHA-256 fingerprint of severity, title,
text, refs and params in `data/alerts-state.json`. A delivery happens when the
finding appears, changes, reappears after disappearing, or `repeatHours`
expires. A failed delivery stays unresolved and is retried after
`retryMinutes`; a finding that drops below the severity threshold is removed
from state. State is written atomically so a restart does not resend
everything.

Every target delivery writes `alert.sent` to the audit log with target, finding
id, severity and result. `/api/v1/alerts` exposes the configuration without
secrets and the last run summary.

Other hooks:

- `Provider.backupSources?()` — a new backup source needs no core change.
- `Bus` — today SSE, tomorrow notifications.
- `TtlCache.stale()` — used by the aggregator for last-known-good data.
- `coverage` and `findings` are pure functions: easy to test and extend.

## Plugins

`core/plugins/service.ts` implements the plugin runtime and installer. A JSON
registry (default: `plugins/registry.json` on the `main` branch, override with
`plugins.registryUrl` / `UNIDASH_PLUGIN_REGISTRY`) lists plugin ids, versions
and manifest URLs. Installing downloads the manifest and each declared file
over HTTP(S), validates paths and limits, verifies SHA-256 checksums, writes
the package under `<dataDir>/plugins/<id>/<version>/`, imports the ESM entry
with a cache-busting URL and calls `activate(context)`. Failed activations roll
back to the previous version. Config is stored in
`<dataDir>/plugins/config.json` (mode `0600`); secret fields are redacted from
every response and can fall back to env variables. Plugins with missing
required config stay installed but inactive and expose no tools.

The service refreshes plugin health in the background (4 s timeout per plugin,
30 s loop), exposes management methods to REST and MCP, and appends dynamic
tools (`plugin_<id>_<tool>`) to the MCP registry. `createMcpTools` reads the
live list on every `tools/list` / `tools/call`, so installs, updates and
uninstalls take effect without a restart. Dashboard plugin tabs are rendered
from the declarative `ui.tabs` manifest: the browser calls
`POST /api/v1/plugins/:id/tools/:tool` with the normal session/CSRF rules, so
plugin code executes only server-side.

Security boundary: plugins run in-process with unidash's OS permissions. The
registry URL and manifest checksums are trusted; unidash validates manifests,
paths and checksums but does not sandbox plugin code. See
[`PLUGINS.md`](PLUGINS.md) for the standard.

## Tests

Unit and integration tests, no network:

- `core/config.test.ts` — legacy shim, multi-instance config, validation;
- `core/coverage.test.ts` — state precedence, freshness, failure domains,
  same vmid on two clusters, unlinked sources;
- `core/orphans.test.ts` — orphan detection and link/datastore boundaries;
- `core/retention.test.ts` — copies, age, source and datastore aggregates;
- `core/alerts.test.ts` — severity filtering, dedup/reappearance, repeat
  window, ntfy/Telegram/Gotify payloads, retry cooldown and audit;
- `core/jobs.test.ts` — backup-missing dry-run, sequential execution,
  post-backup verify, lock skip, no-op, expiry;
- `core/jobs.integration.test.ts` — real PVE/PBS adapters, vzdump then verify,
  job result and audit;
- `core/findings.test.ts` — codes, severities, thresholds, failed verify;
- `core/aggregator.test.ts` — merge, last-known-good, partial snapshots;
- `providers/pve/mapping.test.ts` — real request paths, boolean normalization,
  task status, shared storage deduplication, read errors;
- `providers/pbs/adapter.test.ts` — `/admin/datastore/.../status` is not used,
  datastore discovery, namespaces, task mapping, read errors;
- `providers/host/mapping.test.ts` — agent payload (legacy and new);
- `http/server.test.ts` — endpoints, 503, 405, service page;
- `http/actions.test.ts` / `http/actions.integration.test.ts` — action routes
  and the full dry-run → confirm → UPID → audit flow with a fake PVE;
- `http/jobs.test.ts` — job, orphan and retention routes;
- `http/contract.test.ts` — snapshot, action creation and job creation validate
  against `docs/openapi.yaml`.

`npm run probe` is the manual integration test against real hosts: it validates
the actual permissions, not a mock.
