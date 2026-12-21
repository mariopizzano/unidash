# unidash plan v2

> Universal core (level B): N Proxmox VE clusters, N Proxmox Backup Server
> instances and N Linux hosts normalized into a single read-only snapshot.
> "Universal" means any deployment of the **same families** of systems Ã¢â‚¬â€ not any
> hypervisor or backup product.

## Status

- Phase 0, phases 1aÃ¢â‚¬â€œ1d, phase 2, phase 3 and **phase 4** are implemented (see
  the implementation log). `npm run typecheck`, `npm test` (146 tests) and
  `npm run build` are green.
- The real-instance `npm run probe` has been executed over Tailscale:
  PVE 9.2.26 (27 resources: 1 node, 7 storage, 18 CT, 1 VM), PBS 4.2
  (1 datastore, 260 copies) and the VPS SSH host (1 host, 2 containers), all
  `ok`.
- `docker build` remains pending: the Docker engine is not running.
- The reference instance is deployed in an unprivileged Debian 13 LXC on PVE
  (Node 22.24.0, systemd) and reachable on the LAN and through a tailnet-only
  Tailscale URL. The API reports `pve`, `pbs` and `vps` all `ok`, and real
  guest/container actions were executed from the deployed instance. Instance
  addresses and paths are kept in the gitignored instance notes.
- Actions and jobs require an optional read-write token per instance. Restore
  and prune are explicitly **out of scope** (see the phase 3 boundary section);
  `pbs-forget` is implemented as a standalone destructive action with a
  per-snapshot dry-run.
- Phase 5 UI is implemented: overview, guests, coverage, jobs,
  retention/orphans, hosts, sources (including alert status) and tasks/audit,
  plus full-screen detail modals with real write controls for guests and
  containers. Job creation remains API-only.
- The chosen universality level is **B**: instance-based configuration,
  qualified identities, coverage by sources and failure domains. Multi-user
  RBAC and multi-tenancy stay out of scope. A plugin platform (plugin API v1)
  is implemented: trusted ESM plugins downloaded from a JSON registry and
  managed from the dashboard and MCP.
- Estimated effort for level B: **11Ã¢â‚¬â€œ18 working days** (2Ã¢â‚¬â€œ3 weeks).

### Implementation log

Delivered in this pass:

- Phase 0 fixes: PBS uses `/admin/datastore/{store}/status` (via
  `/status/datastore-usage`); PVE tasks read `status` and `id`; `template` and
  `disable` accept boolean or 0/1; shared storages are queried once and
  deduplicated; content 403 becomes `source.read` instead of a silent `missing`;
  SSE sends the current snapshot immediately.
- Multi-instance registry and config file with legacy env shim.
- Qualified uids, overlay keyed by uid / guest uid / instance:vmid / bare vmid.
- Coverage by sources, failure domains and freshness
  (`redundant|single|stale|missing`), explicit PVEÃ¢â€ â€PBS links, PBS namespaces.
- Health model `ok|degraded|down|disabled`, last-known-good data, `partial`,
  `stale`, `ageSeconds`, `/api/v1/sources`.
- gzip, bounded SSE queue, response size cap, audit rotation.
- OpenAPI contract in `docs/openapi.yaml` with an Ajv contract test.
- Docker, compose, generic systemd unit, generic host agent, CI, git-ready
  repository layout.
- English product docs; instance data separated into gitignored `docs/instance/`.
- `probe --json`, `--print-config`, per-provider checks and exit codes.
- UI: the OpenDesign sketch was imported to `.design/unidash`, converted to a
  React app in `ui/` (Vite + TypeScript), wired to API v2 and SSE, and the
  backend now serves `ui/dist` at `/` with assets, SPA fallback and CSP.
  `ui/README.md` documents preview, mapping and remaining gaps.
- Phase 2 actions: optional rw token per instance, capability discovery from
  `/access/permissions`, `POST /api/v1/actions` with mandatory dry-run,
  one-time hashed token (60s), per-resource lock, UPID tracking, audit before
  and after, `GET /api/v1/capabilities` and `/api/v1/sources.capabilities`.
  Implemented types: `vzdump`, `start`, `shutdown`, `stop`, `reboot`,
  `pbs-verify`, `pbs-forget` and `docker-start|stop|restart`.
- Phase 3 backup orchestration: `backup-missing` jobs per PVEÃ¢â€ â€PBS link with
  dry-run/token, sequential per-guest execution through the action path,
  post-backup `pbs-verify`, orphan detection (`/api/v1/orphans` and
  `backup.orphan`), retention report (`/api/v1/retention`), PBS verify state in
  coverage (`backup.verify` finding).
- Explicit phase 3 boundary: restore and prune are not implemented and are not
  exposed by the API. Forget is exposed only as `pbs-forget`, with a dry-run
  that lists each snapshot, and is not part of any job or UI flow.
- Phase 4 alerts: ntfy/Telegram/Gotify targets, severity threshold, dedup by
  finding fingerprint, retry cooldown, persisted state, audit and
  `GET /api/v1/alerts`.
- Real probe fix: PBS uses `Authorization: PBSAPIToken=<id>:<secret>`, while
  PVE uses `PVEAPIToken=<id>=<secret>`. The shared client now selects the
  correct scheme per provider type; regression assertions cover both.
- Real PVE write setup: a dedicated `privsep=1` token needs the action role on
  **both** the user and the token; otherwise `/access/permissions` is empty.
  With both ACLs the real capabilities show `vzdump`, `start`, `shutdown`, `stop`
  allowed and a real dry-run returns `201`.
- Real VPS control: `deploy/unidash-agent.sh` plus `jq` are installed on the
  host; the probe reports 2 containers, capabilities expose the three docker
  verbs, and a real `docker-start` on an already running container completed as
  `succeeded`.
- Real PBS least privilege: the inventory token now has the `Audit` role
  (instead of `Admin`) and still reads the 260 copies; a separate
  `root@pam!unidash-rw` token with `DatastoreAdmin` only on
  `/datastore/local` serves verify/forget, so the read path no longer holds
  destructive privileges.
- Reference deployment: unprivileged Debian 13 LXC on PVE, Node 22.24.0 under
  systemd with a read-only filesystem and a dedicated `unidash` user, `.env`
  and SSH key mode 600, overlay copied from the instance config. The PVE host
  runs a `systemd-socket-proxyd` bridge on `127.0.0.1:8787` and Tailscale serve
  exposes the dashboard on a tailnet-only URL. Health, snapshot, capabilities,
  UI and a real `docker-start` were verified from the deployed CT.
- Phase 5 write UI: full-screen modals replace the side drawer; guest actions
  (start, shutdown, force stop, backup now, verify) and container actions
  (start, stop, restart) call the dry-run/confirm API after a server-side
  capability check. A real `pbs-forget` dry-run lists 18 snapshots for
  `ct/101` without deleting anything.
- Web console foundation (phases 0Ã¢â‚¬â€œ2 of the console plan):
  - login with scrypt password + TOTP, signed HttpOnly/SameSite=Strict session
    cookie, CSRF validation on writes, rate limiting, logout revocation and
    auth audit events; `/health`, `/api/v1/auth/me` and the static UI stay
    public, every other `/api/v1/*` route requires a session when auth is on;
  - `POST /api/v1/auth/login`, `/logout`, `/verify` (re-auth for shell) and
    `GET /api/v1/auth/me`; feature flags for shell, host shell, guest admin and
    NPM writes (all off by default, privileged features require auth);
  - task center: `GET /api/v1/tasks/{id}/log` and
    `POST /api/v1/tasks/{id}/stop` with `task-stop` capabilities on PVE/PBS
    (`Sys.Modify`);
  - new Proxmox-style UI: dark header, gray workspace, resource tree with
    search, workspace tabs, compact tables/form panels, guest tab with
    Summary/Resources/Network/Backup/Snapshots/Console/Tasks/Notes, container
    tab, login page, persistent taskbar with log viewer and confirmed stop;
  - `npm run auth -- setup` generates password hash, TOTP secret/session
    secret and the otpauth URI;
  - 113 tests green; deployed to the reference LXC with login enabled.
- Snapshot management: PVE `snapshot-create`, `snapshot-delete`,
  `snapshot-rollback` actions with `VM.Snapshot` / `VM.Snapshot.Rollback`
  capabilities, dry-run preview, existence checks, one-time token and UPID
  tracking; `GET /api/v1/snapshots?uid=` lists snapshots; the guest UI tab now
  lists, creates, deletes and rolls back snapshots behind
  `UNIDASH_ENABLE_GUEST_ADMIN` (enabled on the reference CT).
- PVE role `UnidashActions` expanded with `VM.Allocate`, `VM.Config.*`,
  `VM.Snapshot`, `VM.Snapshot.Rollback`, `VM.Console`, `Sys.Console`,
  `Sys.Modify` and `Datastore.Allocate`; `task-stop` is now allowed on the
  reference instance.
- Proxmox client fix: form POSTs now send `Content-Length`; PVE returned 501
  for chunked snapshot-create POSTs. Snapshot create/delete verified on a real
  CT and the temporary snapshots removed. 114 tests green.
- Console/shell (CT + PVE node): `ws` WebSocket bridge and ticket flow
  (`POST /api/v1/console/ticket`, TOTP reauth, shell allowlist CIDRs, feature
  flags, one-time 30s ticket, origin check, audit). The bridge runs SSH against
  the PVE host (`pct enter <vmid>` for CTs, `bash -l` for the node); the UI uses
  xterm.js in the guest Console tab and PVE node Summary tab. Verified live:
  CT shell returned `root@metube`, node shell returned `root@server`. VM
  graphical console (noVNC) is still pending; NPM CRUD is blocked on
  credentials; CT create/delete is next. 115 tests green.
- VM lifecycle: `vm-create` / `vm-delete` actions through dry-run, token, lock
  and UPID; PVE role gained `VM.Config.HWType` (required by qemu create);
  `+ Create VM` wizard and `Delete VM` action in the UI; template-less blank VM
  with virtio-scsi disk and virtio NIC, optional ISO. Real end-to-end test
  created `unidash-smoke-vm` (vmid 100, local-lvm:1GB) and deleted it; snapshot
  clean. Remaining: VM noVNC console, NPM CRUD (credentials), restore/prune.
- NPM integration: `core/npm.ts` generic adapter for proxy hosts,
  redirection hosts, streams, certificates and access lists with Bearer JWT,
  read endpoints, write gating (`UNIDASH_ENABLE_NPM_WRITE`), audit and error
  mapping; `/api/v1/npm/*` routes; Nginx Proxy Manager tab in the UI with list,
  JSON create/edit, delete and certificate renew. CI write-route guard updated
  for actions/jobs/console/tasks/npm. Fake-server tests cover list, bearer
  header, CRUD, renew, write gating and upstream errors (120 tests green).
  Verified live through the SSH tunnel: 9 proxy hosts, 10 certificates, streams
  readable, GET host works, create/delete of an access list succeeded and was
  audited. NPM token is a 1-year RS256 JWT generated from NPM's private key and
  stored only in the CT `.env`; tunnel `unidash-npm-tunnel.service` active.
  Remaining: restore/prune, browser E2E of noVNC, Docker build.
- Restore/prune actions: `restore-ct` / `restore-vm` (PVE backup volume to
  next free or explicit VMID, storage, optional hostname/name/force) and
  `pbs-prune` (keep-last/hourly/daily/weekly/monthly/yearly, max-depth,
  namespace) with capabilities, previews, UPID tracking, audit and tests;
  PVE restore requires VM.Allocate + Datastore.AllocateSpace, PBS prune requires
  Datastore.Prune; gated by `UNIDASH_ENABLE_GUEST_ADMIN`. Unit tests: 122/122
  green. Verified on the deployed CT: capabilities allow restore-ct,
  restore-vm, pbs-prune; dry-run previews return 201 for all three (no
  execution). UI: Restore tab under PVE (CT/VM, backupVolume, storage, name,
  VMID, force) and PBS Prune panel with keep-* options, deployed to the CT.
  Docker build verified on the VPS Docker engine from `git archive HEAD`:
  exit 0, image `unidash:ci` 356MB; first run exposed missing `@types/node`
  in the UI clean build, fixed in commit 775541f. 122 tests green.
- Real restore/prune verification: restored `vzdump-lxc-107-2026_12_16-11_44_09`
  from `hdd2:backup` into new CT 140 on `hdd` (state succeeded, guest appeared
  stopped in snapshot, then ct-delete succeeded and guest removed); audit shows
  action.request/confirm/result ok. Real PBS prune on `ct/101` with
  `keep-last=100000` completed `succeeded` (result OK, 0 removed, PBS copies
  unchanged 248). Bug fixes from real tests: PBS prune requires
  `backup-id`/`backup-type`, returns a synchronous array (handled as synthetic
  `local:pbs-prune:*` UPID), and PBS UI panel now asks backup type + VMID.
  Browser E2E (Chrome CDP): Restore form button enabled with backup volume,
  PBS Prune panel button enabled with VMID + keep-last, no runtime errors.
- CT lifecycle: `ct-create` and `ct-delete` actions through the same dry-run,
  one-time token, lock and UPID flow; PVE capabilities require `VM.Allocate`,
  `Datastore.AllocateSpace` and (for create) `SDN.Use`; `SDN.Use` added to the
  PVE role. `GET /api/v1/pve/templates` lists available `vztmpl`; delete refuses
  running CTs. UI: `+ Create CT` tree entry with a wizard and a Delete CT button
  in the CT toolbar. Real end-to-end verification created `unidash-smoke-ct`
  (vmid 100) from the Alpine template on `hdd` and deleted it; snapshot removed.
  117 tests green (including VM create/delete unit tests). Remaining: VM lifecycle, VM noVNC console, NPM CRUD
  (credentials required), restore/prune.
- Real probe observation: the live snapshot currently reports 20 guests
  (19 original + the unidash CT), coverage 8 redundant / 9 single / 0 stale /
  3 missing and 260 PBS copies. The previously reported 0 redundant was a
  point-in-time reading of the same data, not a mapping bug.

- Dashboard/UI/PBS pass:
  - full dark-first card UI restyle (violet accent, image-2 visual language)
    with coherent light theme, dark default; all previous class contracts kept;
  - PVE Datacenter/Node `Resources` gauges (CPU/Memory/Storage) + Nodes usage
    rows; PBS source view with node CPU/Memory/datastore-storage gauges and a
    graphical dedup chart (factor, saved bytes, logical vs on-disk bars),
    backed by `GET /api/v1/pbs/overview` (PBS GC status, config, node status);
  - PBS admin behind `UNIDASH_ENABLE_PBS_ADMIN` (default off): dedicated store
    page with Run GC, Verify all, store-wide prune, settings edit, create/delete
    store actions (`pbs-gc`, `pbs-prune-store`, `pbs-store-create/update/delete`
    through the dry-run/token/audit flow), plus S3 endpoint manager
    (`/api/v1/pbs/s3` CRUD + list-buckets, PBS >= 4.2, secrets write-only never
    returned/audited), and `s3Manage` capability from `Sys.Modify` on
    `/system/s3-endpoint`;
  - Nginx Proxy Manager UI wizards for proxy hosts, redirection hosts, streams,
    certificates (Let's Encrypt/custom) and access lists; raw JSON editor
    removed;
  - tab bar rework: single-row scroll, max 10 tabs with LRU auto-close,
    pinning, overflow menu (close others/right/all), sessionStorage restore;
  - console re-auth autofill fix: shared `ReauthForm` with hidden username
    input, search/filter inputs marked autocomplete off / password-manager
    ignore (username no longer fills the resource search);
  - `npm test` 131 tests green (new PBS admin/HTTP/overview/config tests and
    NPM 2.x compatibility tests), `npm run typecheck`, `npm run ui:typecheck`,
    `npm run build` and `npm run ui:build` green; browser E2E against a mock
    API verified charts, PBS source/store/S3 forms, NPM wizards, tab overflow
    and console re-auth fields.

  - Live read-only PBS check (no writes): PBS 4.2 node metrics readable,
    datastore `local` reported dedup GC stats (`index-data-bytes` ~3.98 TB,
    `disk-bytes` ~231 GB, last GC state OK), S3 endpoint list empty. No S3
    endpoint or datastore was created and nothing was written to Garage.

- Plugin platform (plugin API v1) and official registry:
  - `docs/PLUGINS.md` standard (trust model, manifest/registry schema, ESM
    activation contract, context HTTP/log/state/audit API, JSON Schema subset,
    declarative dashboard UI DSL, MCP/REST integration, authoring guide);
  - backend `src/core/plugins/` manager: registry fetch/cache, manifest/file
    validation, SHA-256 verification, atomic install/update/uninstall with
    rollback, JSON config storage (secrets write-only, env fallback), dynamic
    ESM activation/reload, health polling, timeouts, audit;
  - REST `/api/v1/plugins*` and dashboard **Plugins** manager plus per-plugin
    tabs (stats, tables, forms with confirm, JSON/text widgets) and tree links;
  - MCP management tools (`plugins_list`, `plugin_config`, `plugin_install`,
    `plugin_uninstall`, `plugin_config_set`) and dynamic
    `plugin_<id>_<tool>` tools; write plugin tools and management tools gated by
    `UNIDASH_MCP_ALLOW_WRITE`;
  - official first-party plugins in `plugins/` with generated manifests and
    checksums (`npm run plugins:manifests`): `uptime-kuma`, `cloudflare`,
    `home-assistant`, `jellyfin`, `immich`, `garage`, `vaultwarden`;
  - tests: plugin manager install/config/secrets/persistence/rollback,
    all seven official plugins against fake service APIs, HTTP+MCP end-to-end
    with write gating; 143 tests green, typecheck, backend build, UI typecheck
    and UI build green.
  - MCP safe mode: persisted dashboard header switch (and
    `GET /api/v1/mcp/status`, `POST /api/v1/mcp/safe-mode`) that forces every
    MCP write tool, including write plugin tools, to be hidden and denied while
    read tools stay available; audited as `mcp.safe_mode`, survives restarts,
    reported in `initialize` instructions; 146 tests green.
  - Plugin write capabilities v1.1.0: Jellyfin (users list/create/delete,
    password, enable/disable, library refresh), Immich (admin users
    create/update/delete, queues, pause/resume, manual jobs) and Garage
    (buckets/keys create/delete, website access, quotas, keys list/info);
    dashboard **Users & admin** / **Queues & users** / **Buckets & keys** tabs
    with confirmation forms; `httpRaw` now sends an explicit Content-Length for
    bodies on every method (fixes DELETE/PUT JSON bodies); tool argument
    validator now applies `enum` alongside `type`.

Pending:

- Live PBS write verification (GC/store CRUD/S3 endpoint CRUD): dry-run and
  read-only checks only; no S3-backed datastore or data writes to Garage
  (space constraint).
- `docker build` could not be executed locally because the Docker engine was
  not running; the Dockerfile builds backend and UI in two stages.

### Reference instance

The instance used for development and verification consists of one PVE cluster,
one PBS and one host reached over SSH. Real numbers, IPs, jobs and domains live
in `docs/instance/INFRA-FATTI.md` (gitignored): they are an **instance
example**, not product criteria, and must not become test constants.

---

## Goal

A single TypeScript process exposing a stable contract:

- normalized inventory of guests, nodes, storage pools, hosts and containers;
- backup coverage computed over multiple sources and failure domains;
- recent tasks with normalized outcome;
- rule-based findings with stable codes;
- per-instance health with explicit degradation and last-known-good data;
- append-only audit and SSE.

Standing constraints: Node Ã¢â€°Â¥ 22, zero runtime dependencies (devDependencies are
allowed for tests and build), one process, read-only in phase 1.

---

## Decisions

| # | Decision | Value | Status |
|---|---|---|---|
| D1 | Universality | level B: universal core, instance configuration | closed |
| D2 | Configuration | instance JSON file + secrets via env/file; legacy env shim | closed (implemented) |
| D3 | Identity | instance-qualified `uid`; overlay keyed by `uid` | closed |
| D4 | Coverage | sources + failure domains + freshness; explicit PVEÃ¢â€ â€PBS matching | closed |
| D5 | Language | **English** for API, docs, code comments and finding text | closed |
| D6 | Deployment | systemd and Docker both first-class; default bind `127.0.0.1` | closed (implemented) |
| D7 | Contract | `/api/v1` with `schemaVersion: 2` + `docs/openapi.yaml` | closed (implemented) |
| D8 | Failures | a down provider never erases data: `partial` + `stale` + `ageSeconds` | closed |
| D9 | Repository | `git init`, license, CI; product docs separated from instance data | closed (implemented) |
| D10 | Plugins | plugin API v1: JSON registry + manifest, trusted ESM entry, declarative dashboard UI, SHA-256 verified downloads from the dashboard and MCP | closed (implemented) |

Decisions marked "proposed" must be confirmed before Phase 1a.

### Non-goals

- other hypervisors or backup products (XCP-ng, K8s, Veeam, Ã¢â‚¬Â¦);
- untrusted plugin sandboxing (plugins are trusted in-process ESM modules);
- multi-user, RBAC, multi-tenancy;
- noVNC console, PVE user/pool management;
- uptime monitoring: Uptime Kuma stays; unidash exposes `/health`;
- UI (phase 5);
- any write operation in phase 1.

---

## Data model v2

```ts
type ProviderType = 'pve' | 'pbs' | 'ssh-host';
type ResourceKind = 'node' | 'ct' | 'vm' | 'datastore' | 'host' | 'container';
type Status = 'running' | 'stopped' | 'paused' | 'unknown' | 'error';

interface Resource {
  uid: string;             // "pve:pve-lab/ct/101"
  source: string;          // "pve-lab"
  sourceType: ProviderType;
  kind: ResourceKind;
  name: string;
  status: Status;
  node?: string;
  vmid?: number;
  guestUid?: string;       // PVE 9: stable across restores and migrations
  tags: string[];
  cpu?: Usage;
  mem?: Usage;
  disk?: Usage;
  uptime?: number;
  template?: boolean;
  content?: string[];
  addresses?: { label: string; value: string }[];
  backup?: BackupState;
  overlay?: GuestOverlay;
}
```

Rules:

- `source` and `sourceType` are separate from `kind`: the frontend never infers
  the instance from the uid prefix.
- `uid` is the stable key: `pve:<instance>/<kind>/<id>`,
  `pbs:<instance>/datastore/<name>`, `ssh:<instance>/<kind>/<name>`.
- `overlay.tailscale` is removed in favor of a generic `addresses[]`.

### Coverage

```ts
interface BackupSource {
  key: string;              // "pbs-lab/local", "pve-lab/hdd2"
  label: string;
  failureDomain: string;    // defaults to key, override in config
  entries: Map<string, { copies: number; lastAt: number | null }>;
}

type CoverageState = 'redundant' | 'single' | 'stale' | 'missing';

interface BackupState {
  state: CoverageState;
  domains: string[];
  sources: { key: string; copies: number; lastAt: number | null }[];
  newestAt: number | null;
}
```

State precedence (an exact partition of guests):

1. `missing` Ã¢â‚¬â€ no copy in any linked source;
2. `stale` Ã¢â‚¬â€ copies exist, none within `maxAgeDays`;
3. `single` Ã¢â‚¬â€ fresh copies in fewer than `minFailureDomains` domains;
4. `redundant` Ã¢â‚¬â€ fresh copies in at least `minFailureDomains` domains.

### Health

```ts
type ProviderState = 'ok' | 'degraded' | 'down' | 'disabled';

interface Health {
  source: string;
  type: ProviderType;
  state: ProviderState;
  configured: boolean;
  detail: string;
  version?: string;
  latencyMs?: number;
  checkedAt: string;
  lastOkAt?: string;
  stale: boolean;
  ageSeconds?: number;
}
```

### Finding and snapshot

```ts
type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';

interface Finding {
  id: string;
  code: string;
  severity: Severity;
  title: string;
  text: string;
  params: Record<string, unknown>;
  refs: string[];
}

interface Snapshot {
  schemaVersion: 2;
  generatedAt: string;
  partial: boolean;
  health: Record<string, Health>;
  sources: { id: string; type: ProviderType; state: ProviderState }[];
  resources: Resource[];
  tasks: Task[];
  findings: Finding[];
  stats: SnapshotStats;
}
```

`code` and `params` enable a multilingual UI; `title`/`text` are localized by
the server (English by default).

---

## Configuration

Instance file lives outside the repo (`/etc/unidash/unidash.json`); the repo
ships `config/unidash.example.json`. Secrets never live in the file: only
environment variable names or file paths.

```json
{
  "server": {
    "host": "127.0.0.1",
    "port": 8787,
    "pollMs": 10000,
    "dataDir": "/var/lib/unidash",
    "logLevel": "info",
    "gzip": true
  },
  "providers": [
    {
      "id": "pve-lab",
      "type": "pve",
      "url": "https://pve.example:8006",
      "tokenEnv": "PVE_LAB_TOKEN_ID",
      "secretEnv": "PVE_LAB_SECRET",
      "caFile": "/etc/unidash/pve-ca.pem",
      "required": true
    },
    {
      "id": "pbs-lab",
      "type": "pbs",
      "url": "https://pbs.example:8007",
      "tokenEnv": "PBS_LAB_TOKEN_ID",
      "secretEnv": "PBS_LAB_SECRET",
      "node": "localhost",
      "required": false
    },
    {
      "id": "rp",
      "type": "ssh-host",
      "host": "rp.example.net",
      "user": "dash",
      "keyFile": "/etc/unidash/id_ed25519",
      "knownHostsFile": "/etc/unidash/known_hosts",
      "command": "/usr/local/bin/unidash-agent",
      "required": false
    }
  ],
  "coverage": {
    "maxAgeDays": 7,
    "minFailureDomains": 2,
    "links": [
      { "pve": "pve-lab", "pbs": "pbs-lab", "datastores": ["local"] }
    ],
    "failureDomains": {
      "pbs-lab/local": "pbs-host-a",
      "pve-lab/hdd2": "pve-host-a"
    }
  },
  "rules": {
    "storageWarnPct": 85,
    "storageCritPct": 95,
    "taskFailWindowHours": 24,
    "requireOverlay": false
  },
  "overlayFile": "/etc/unidash/overlay.json"
}
```

Loader:

- `UNIDASH_CONFIG` Ã¢â€ â€™ explicit path, then `config/unidash.json`; if absent, a
  **legacy shim** reads `PVE_*`, `PBS_*`, `VPS_*` (one instance per type) and
  logs a warning.
- `id` values are unique and match `^[a-z0-9][a-z0-9-]*$`.
- validation: URLs, ports, `pollMs Ã¢â€°Â¥ 1000`, `maxAgeDays Ã¢â€°Â¥ 0`,
  `minFailureDomains Ã¢â€°Â¥ 1`; links must reference existing instances and
  datastores, and the same datastore cannot be linked to two clusters.
- `probe --print-config` (or equivalent) prints the effective config with
  secrets redacted.

---

## Identity and matching

### UID

```
pve:<instance>/node/<n>
pve:<instance>/ct/<vmid>
pve:<instance>/vm/<vmid>
pve:<instance>/storage/<name>
pbs:<instance>/datastore/<name>
ssh:<instance>/host/<hostname>
ssh:<instance>/container/<name>
```

### Overlay

- primary key: the full `uid`;
- compatibility: `<instance>:<vmid>`, and the old bare `<vmid>` only when a
  single PVE instance is configured (with a warning);
- if PVE 9 exposes `guestUid`, the key `guest:<guestUid>` is also accepted, so
  enrichment survives a restore with a different vmid;
- ambiguous keys: warn and discard, never pick silently.

### Backup matching

`vmid` is unique per cluster, not globally; PBS does not know the cluster.
Therefore:

- `guestKey = "<pveId>:<vmid>"`;
- a PBS source is associated with **exactly one** cluster via `coverage.links`;
- linking the same datastore to two clusters is a configuration error;
- PBS namespaces: each namespace is a separate source and must be linked;
- unlinked PBS copies do not count and raise the `coverage.unlinked` finding.

---

## Coverage

| Adapter | Sources | Notes |
|---|---|---|
| PVE | one per storage whose `content` includes `backup`, `type != pbs`, not disabled | deduplicate by `volid`; if `shared`, query a single node |
| PBS | one per datastore, discovered via `/status/datastore-usage` | snapshots per datastore and namespace |
| SSH host | none | the contract may grow in phase 3 |

Computation:

1. collect the sources linked to the guest's cluster;
2. count distinct domains with a copy where
   `lastAt >= now - maxAgeDays`;
3. apply the precedence `missing Ã¢â€ â€™ stale Ã¢â€ â€™ single Ã¢â€ â€™ redundant`;
4. `maxAgeDays: 0` disables the freshness check.

Why `pbs && local` is not enough:

- two storages on the same disk are not redundant;
- an old copy must not mask the absence of recent backups;
- N PBS instances and N storages work without new code.

---

## Health and degradation

- `disabled` = instance not configured: no findings, no 503.
- `down` on a `required: true` instance Ã¢â€ â€™ `/health` 503; on
  `required: false` Ã¢â€ â€™ `degraded` with 200.
- The last good inventory is kept per source: if the source goes down, data is
  still served with `stale: true` and `ageSeconds`; the snapshot carries
  `partial: true`.
- `degraded` also when the adapter responds but part of the data is unreadable
  (e.g. storage 403): the `source.partial` finding reports it.
- `GET /health` always exposes per-source detail; 503 is reserved for a truly
  down `required` source.

---

## Architecture

```
http/server.ts  Ã¢â€â‚¬Ã¢â€â‚¬ snapshot / sources / coverage / tasks / findings / audit / SSE
        Ã¢â€â€š
core/aggregator.ts Ã¢â€â‚¬Ã¢â€â‚¬ registry Ã¢â€ â€™ N providers, isolation, last-good, findings
        Ã¢â€â€š
core/registry.ts Ã¢â€â‚¬Ã¢â€â‚¬ config Ã¢â€ â€™ provider instances
        Ã¢â€â€š
providers/
  pve/       ProxmoxClient
  pbs/       ProxmoxClient
  ssh-host/  ssh + read-only agent
core/coverage.ts Ã¢â€â‚¬Ã¢â€â‚¬ sources, domains, freshness, matching
core/config.ts   Ã¢â€â‚¬Ã¢â€â‚¬ loader + validation + legacy shim
```

- The fixed `ProviderSet` is removed; `Provider.id` is an instance string.
- `Provider.backupSources?()` replaces `coverage?()`.
- `Provider.capabilities?()` (phase 2) exposes permission discovery.
- `DisabledProvider` is no longer needed: an absent instance never enters the
  registry.

---

## API v1 (schemaVersion 2)

| Method | Path | Content |
|---|---|---|
| GET | `/health` | aggregate + per-source status |
| GET | `/api/v1/snapshot` | full snapshot |
| GET | `/api/v1/sources` | instances, health, capabilities |
| GET | `/api/v1/inventory` | resources + stats |
| GET | `/api/v1/coverage` | per-guest matrix: `redundant/single/stale/missing` |
| GET | `/api/v1/tasks` | merged tasks, max 50 |
| GET | `/api/v1/findings` | findings by severity |
| GET | `/api/v1/audit?limit=` | audit events |
| GET | `/api/v1/events` | SSE with an immediate initial snapshot |

Conscious breaking changes (no UI consumes them yet):

- `severity` and `state` in English;
- `health` keyed by instance;
- `stats.pbsUsed/pbsTotal` Ã¢â€ â€™ `stats.backupUsage[]`;
- `Resource.provider` Ã¢â€ â€™ `source` + `sourceType`;
- `overlay.tailscale` Ã¢â€ â€™ `addresses[]`;
- `schemaVersion` and `partial` in the payload.

`docs/openapi.yaml` is the source of truth; a contract test validates the
snapshot against the schema.

---

## Phases

### Phase 0 Ã¢â‚¬â€ Fidelity and blocking fixes (1Ã¢â‚¬â€œ2 days)

Phase 0 must be reopened: without these fixes, Phase 1 measures wrong data.

| # | Where | Defect | Effect |
|---|---|---|---|
| 1 | `src/providers/pbs/adapter.ts` | `storeStatus()` calls `/datastore/{store}/status` | PBS always down: the correct path is `/admin/datastore/{store}/status` |
| 2 | `src/providers/pve/adapter.ts` | tasks read `exitstatus` and `vmid` | the list returns `status` and `id`: finished tasks stay `unknown`, `tasksFailed24h` is always 0 |
| 3 | `src/http/server.ts` + `disabled.ts` | an unconfigured provider is `ok: false` | 503 and a "unreachable" finding even when it is intentionally absent |
| 4 | `src/providers/pve/adapter.ts` | local coverage has no deduplication | shared storages are counted once per node |
| 5 | `src/providers/pve/adapter.ts` | `template === 1`, `disable !== 1` | templates counted as guests; disabled storages included |
| 6 | `src/providers/pve/adapter.ts` | `catch {}` around storage content | a 403 produces silent false `missing` states |

Other work:

- SSE: send the current snapshot immediately on connect.
- `probe --json`: per-instance capability matrix, per-provider exit codes.
- Sanitized PVE/PBS/agent fixtures and first mapping tests.

Files: `src/providers/pbs/adapter.ts`, `src/providers/pve/adapter.ts`,
`src/http/server.ts`, `src/scripts/probe.ts`, `test/**`, `package.json`.

### Phase 1a Ã¢â‚¬â€ Registry, config, identity (3Ã¢â‚¬â€œ5 days)

- Rewrite `core/config.ts`: types, loader, validation, legacy shim.
- New `core/registry.ts`; `providers/factory.ts` is absorbed.
- `Provider.id: string`, `type`, `backupSources?`, `capabilities?`.
- `core/types.ts`: uid, source/sourceType, per-instance health, English enums,
  `schemaVersion`.
- `core/overlay.ts`: uid keys + legacy fallback with warnings.
- `core/aggregator.ts`: dynamic list, isolation, last-good.
- `config/unidash.example.json`, `config/overlay.example.json`.
- Tests: config, uid, collisions, overlay.

### Phase 1b Ã¢â‚¬â€ Coverage v2 (3Ã¢â‚¬â€œ5 days)

- Rewrite `core/coverage.ts`: sources, domains, freshness, matching.
- PVE `backupSources()`; PBS datastore/namespace discovery; `ssh-host` no
  sources.
- `core/findings.ts`: stable codes, config-driven thresholds.
- Tests: multi-instance, same vmid on two clusters, `maxAgeDays` boundary,
  shared storage, unlinked datastore.

### Phase 1c Ã¢â‚¬â€ Health, degradation, contract (2Ã¢â‚¬â€œ3 days)

- Per-source last-good + `partial`/`stale`/`ageSeconds`.
- `/health` with `required`; `/api/v1/sources`.
- `docs/openapi.yaml` + contract test.
- Bounded SSE queue; gzip; size limits; audit rotation.
- State tests: required/optional down, disabled, storage 403.

### Phase 1d Ã¢â‚¬â€ Language, deployment, docs, CI (2Ã¢â‚¬â€œ3 days)

- Translate the product to English: `README.md`, `docs/ARCHITECTURE.md`,
  `docs/API.md`, code comments, finding text, CLI messages.
- Move instance-specific material (IPs, domains, secret locations, real overlay)
  to non-committed instance docs; keep examples sanitized.
- `Dockerfile`, `docker-compose.yml`, `.dockerignore`.
- Generic `deploy/unidash.service`; Tailscale wait as an optional drop-in.
- `docs/CONFIG.md`, `docs/PROVIDERS.md`, `docs/API.md`, `docs/DEPLOY-*.md`.
- `git init`, license, `.github/workflows/ci.yml` (typecheck, test, backend
  build, UI build, action-only write-route check).
- Update `README.md` (product vs instance).

### Phase 2 Ã¢â‚¬â€ Capability-based actions (implemented)

- Per-instance permission discovery from `/access/permissions` with an optional
  rw token; no global read-write switch.
- `capabilities()` drives the UI and `/api/v1/capabilities`.
- `POST /api/v1/actions` with mandatory dry-run, one-time token (SHA-256 at
  rest, default 60s), per-resource lock, UPID tracking, audit before/after.
- Actions always target `(instance, resource)`.
- Implemented: `vzdump`, `start`, `shutdown`, `stop`, `reboot` (PVE),
  `pbs-verify`, `pbs-forget` (PBS) and `docker-start|stop|restart` (SSH host).
- Not implemented: restore and prune. They are high-risk and remain out of
  scope (see the phase 3 boundary). The API marks them as unsupported rather
  than pretending they work.

### Phase 3 Ã¢â‚¬â€ Backup orchestration (implemented)

- `POST /api/v1/jobs` with `type: backup-missing` per declared PVEÃ¢â€ â€PBS link:
  selects guests whose coverage is `missing` or `stale`, validates storage and
  PBS datastore, checks capabilities, returns a dry-run and a one-time token.
- Confirmation runs targets sequentially through `ActionService`
  (`vzdump` + optional `pbs-verify`). Per-guest locks still apply; a locked
  guest is skipped. Job states: `succeeded`, `partial`, `failed`, `expired`.
- Post-backup verification: `verify: true` runs a PBS verify for each
  successfully backed-up guest; verify failures make the job `partial` and are
  visible per target.
- Orphan detection: `/api/v1/orphans` and the `backup.orphan` finding compare
  PBS `backup-id`s with the linked PVE inventory. Read-only proposal.
- Retention report: `/api/v1/retention` with per-guest copies/age, per-source
  totals, datastore usage, summary and orphan count.
- PBS verification state is carried in coverage as `verifyState`; a failed
  verification produces the `backup.verify` finding.

**Explicitly out of scope for phase 3:**

- **Restore**: needs an explicit target VMID, storage, overwrite policy and a
  second factor. It is not implemented and not advertised by the API.
- **Prune**: a destructive PBS retention operation that removes whole groups
  according to a policy. Orphan detection only proposes. `pbs-forget` is the
  only deletion path and requires an explicit vmid/type plus a dry-run that
  lists every snapshot.

The API returns `422` for unsupported action/job types rather than pretending
they exist.

### Phase 4 Ã¢â‚¬â€ Alerts (implemented)

- Configurable targets: ntfy, Telegram, Gotify. Secrets via env/file only.
- Driven by `minSeverity` (default `high`), so `critical`/`high` findings.
- Deduplication by finding id + SHA-256 fingerprint of severity/title/text/refs
  /params; state survives restarts in `data/alerts-state.json`.
- Optional `repeatHours` for ongoing findings and `retryMinutes` cooldown for
  failed deliveries.
- Every delivery is audited (`alert.sent`) and `GET /api/v1/alerts` exposes the
  effective configuration and last run without secrets.
- `/health` and `/api/v1/sources` remain consumable by Uptime Kuma.

### Phase 5 Ã¢â‚¬â€ UI (implemented)

- React + Vite app served same-origin from `ui/dist`.
- Views: overview, guests, backup coverage, jobs, retention/orphans, hosts,
  sources (with alert status) and tasks/audit.
- Full-screen detail modals for guests and containers, with real
  capability-gated write controls: guest start/shutdown/force stop/backup
  now/verify on PBS, container start/stop/restart. Every control follows the
  server dry-run, one-time token and final action state; disabled controls show
  the capability reason.
- Jobs, retention, orphans and alert status are wired to the real API; no mock
  data. Job creation and the destructive `pbs-forget` remain API-only.
- The contract is schema v2; the UI falls back to snapshot data when a dedicated
  endpoint is older or fails.

| Phase | Estimate |
|---|---|
| 0 | 1Ã¢â‚¬â€œ2 days |
| 1a | 3Ã¢â‚¬â€œ5 days |
| 1b | 3Ã¢â‚¬â€œ5 days |
| 1c | 2Ã¢â‚¬â€œ3 days |
| 1d | 2Ã¢â‚¬â€œ3 days |
| **Total B** | **11Ã¢â‚¬â€œ18 days** |

---

## Acceptance criteria

1. Quickstart with **only** legacy `PVE_*` env: starts and serves inventory in
   5 minutes.
2. Config with 2 PVE + 2 PBS + 1 host: unique uids, complete
   `/api/v1/sources`.
3. Same vmid on two clusters: distinct in uid, overlay and coverage.
4. PBS down and `required: false`: snapshot 200 `partial: true`, previous data
   `stale`, health `degraded`.
5. PBS down and `required: true`: `/health` 503, snapshot still served.
6. Unconfigured source: no findings, no 503.
7. Coverage: two storages in the same failure domain Ã¢â€ â€™ `single`, not
   `redundant`; a copy older than `maxAgeDays` Ã¢â€ â€™ `stale`.
8. Shared storage: copies are not counted twice.
9. Write routes are limited to `POST /api/v1/actions` and
   `POST /api/v1/actions/{id}/confirm`; no PUT/PATCH/DELETE (static check in
   CI).
10. PVE/PBS/agent fixtures + OpenAPI contract tests pass.
11. Docker and systemd start with `127.0.0.1` as the default bind.
12. `probe --json` is green for every configured instance, with the capability
    matrix.
13. Without an rw token, capabilities deny every action and `POST
    /api/v1/actions` returns `403`.
14. A wrong confirmation token returns `403`; a double confirm returns `409`; an
    expired window returns `410`.
15. The resource lock prevents two actions on the same guest/datastore; the lock
    is released on success and failure.
16. A confirmed action returns a UPID, is tracked to `succeeded|failed`, and
    produces `action.request`, `action.confirm` and `action.result` in the
    audit log.
17. A `backup-missing` job targets only `missing`/`stale` guests of the chosen
    link, returns a dry-run and a one-time token, and executes sequentially
    through the normal action path (locks, UPID, audit).
18. With `verify: true`, each successful backup is followed by a `pbs-verify`
    action; a verify failure makes the job `partial` and is visible per target.
19. Orphan detection is read-only: it reports PBS ids missing from the linked
    PVE inventory and never deletes anything.
20. `/api/v1/retention` reports per-guest copies/age, per-source totals,
    datastore usage and orphan count.
21. Restore and prune are explicitly out of scope in `PLAN.md` and are not
    exposed by the API; `pbs-forget` is destructive, lists every snapshot in
    the dry-run and requires the one-time token.
22. Alerts send only findings at or above `minSeverity`; the same finding is
    deduplicated, a changed/reappeared finding sends again, and `repeatHours`
    re-sends an unchanged active one.
23. ntfy, Telegram and Gotify payloads are built correctly; failed deliveries
    retry after `retryMinutes`; state survives a restart; every delivery is
    audited.
24. `GET /api/v1/alerts` exposes targets/thresholds/last run without secrets.
25. The React UI renders jobs, retention, orphan snapshots and alert status
    from the real API, with no mock data; guest and container write controls
    call the real dry-run/confirm API and never fake a write.

The reference instance numbers (19 guests, 4 without a copy, 109/122/130/131)
remain documentation examples, not product criteria.

---

## Migration

- Legacy `PVE_*`/`PBS_*`/`VPS_*` env Ã¢â€ â€™ automatic shim to one instance per type.
- Legacy vmid-keyed overlay: accepted while a single PVE instance is configured.
- `PBS_DATASTORE`: when absent, discover all datastores automatically.
- `PVE_NODE`: nominal fallback only; inventory still comes from
  `/cluster/resources`.
- Enum and API key changes happen now: the only cheap window.

---

## Testing and CI

- Pure unit tests: config, uid, coverage (precedence, freshness, domains), task
  and status mapping, findings.
- Sanitized fixtures: `/cluster/resources`, `/storage`, backup content, PVE
  tasks, PBS snapshots/status/tasks, agent output.
- Contract: snapshot validated against `docs/openapi.yaml` (validator as a
  devDependency, not runtime).
- CI: Node 22, `npm ci`, typecheck, test, build, `docker build`, anti-write
  grep.
- `probe` as the manual integration test, with reusable JSON output.

---

## Deployment

| Target | Content |
|---|---|
| Docker | multi-stage `node:22-alpine` + `openssh-client`, non-root user, read-only rootfs, `/data` volume, env-file |
| systemd | generic unit, `EnvironmentFile`, `UNIDASH_CONFIG`, `ReadWritePaths` limited to data |
| LXC | example, with no dependency on specific names or IPs |
| Network | default `127.0.0.1`; reverse proxy or Tailscale documented as options |

---

## Risks

| Risk | Mitigation |
|---|---|
| Scope creep | defaults + single-instance quickstart; features behind config |
| Ambiguous matching | explicit links; startup error if a datastore is linked twice; `coverage.unlinked` finding |
| PVE/PBS version drift | fixtures + declared support (PVE Ã¢â€°Â¥ 8, PBS Ã¢â€°Â¥ 3) |
| Configuration complexity | validation + redacted `--print-config` + docs |
| Secrets | env/file references only; instance config outside the repo |
| Old data mistaken for live | `stale`/`ageSeconds`/`partial` always in the payload |
| Public repo with real data | instance docs separate and not committed |
| Refactoring too late | do it now, before actions and UI |
| `ssh` missing or agent not installed | optional `ssh-host` instance; everything else keeps working |

---

## Open questions

1. Confirm the proposed defaults: instance JSON + env secrets, first-class
   Docker, `git init` + license + CI, `required: true` only for PVE.
2. PBS retention: expose it as "days covered" or as configuration only?
3. Local job exclusions: per-guest notes or coverage warnings?
4. Guest state history: needed, or is the present enough? If yes, a samples
   table and a dedicated phase.

---

## References

| File | Content |
|---|---|
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | flow, polling, errors, extensions |
| [`docs/API.md`](docs/API.md) | endpoints and payloads (schema v2) |
| [`docs/CONFIG.md`](docs/CONFIG.md) | full configuration reference |
| [`docs/PROVIDERS.md`](docs/PROVIDERS.md) | provider contract and extension guide |
| [`docs/DEPLOY.md`](docs/DEPLOY.md) | generic Docker/systemd/LXC deployment |
| [`docs/INSTANCE.example.md`](docs/INSTANCE.example.md) | how to keep instance data out of the repo |
| `docs/instance/` | real instance runbooks and data (gitignored) |
| `config/unidash.example.json` | example config |
| `docs/openapi.yaml` | machine-readable contract |

- noVNC browser E2E (Chrome headless via CDP): login + TOTP, opened VM 115 Console tab, TOTP reauth, RFB connected (canvas 1280x800), mouse/key input sent, session closed and reauth form restored; screenshot captured. Console logged a secure-context warning because the dashboard is served over HTTP (noVNC recommends HTTPS).
- docker build still blocked locally: Docker Desktop engine is not running and the WSL2 distro VHDX is missing (WSL/Service/CreateInstance/MountDisk/HCS/ERROR_FILE_NOT_FOUND).

- MCP server: Streamable HTTP endpoint /mcp with bearer token (UNIDASH_MCP_TOKEN), read/write gating (UNIDASH_MCP_ALLOW_WRITE), tools covering the whole API plus exec (PVE node/CT via existing SSH config) and console_ticket; custom JSON-RPC/MCP protocol without new dependencies, audit actor mcp, tests and docs.
