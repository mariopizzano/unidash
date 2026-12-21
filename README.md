# unidash

Unified self-hosted infrastructure **dashboard, aggregation API and MCP
server** for **any number of Proxmox VE clusters, Proxmox Backup Server
instances and Linux hosts**, extensible with downloadable service plugins. It
normalizes the infrastructure into one stable JSON snapshot with inventory,
backup coverage, tasks, findings, health and an audit trail. Read-only by
default; optional write actions exist only when a separate read-write token is
configured.

The backend is a single Node process with zero runtime dependencies beyond
`ws`. The UI is a React app in `ui/`; when built, the backend serves it at `/`
from the same origin as the API. Without a build, `/` falls back to a small
service page.

Status: **phase 1** read-only core, **phase 2** capability-based actions,
**phase 3** backup orchestration (per-link jobs, post-backup verify, orphan
detection, retention report), **phase 4** alerts (ntfy/Telegram/Gotify,
deduplicated), **phase 5** UI with full-screen detail modals and real write
controls for guests and Docker containers, and the **plugin platform** (plugin
API v1) with a dashboard/MCP plugin manager and seven first-party service
plugins: Uptime Kuma, Cloudflare, Home Assistant, Jellyfin, Immich, Garage S3
and Vaultwarden. Without a read-write token there is no usable write endpoint;
with it, actions and jobs are dry-run first, token-confirmed, locked per
resource and audited.

- Any deployment: LXC, VM, Docker or bare metal.
- Any number of instances, including one.
- Any backup destination: PBS datastores, local PVE storages, multiple PBS.
- Tailscale is one networking option, not a requirement.

---

## Quickstart

### Option A — instance config (recommended)

```bash
npm install
cp config/unidash.example.json config/unidash.json
cp config/overlay.example.json config/overlay.json

export PVE_LAB_TOKEN_ID='dashboard@pve!ro'
export PVE_LAB_SECRET='...'
export PBS_LAB_TOKEN_ID='dashboard@pbs!ro'
export PBS_LAB_SECRET='...'

npm run probe            # read-only: tokens, permissions, inventory
npm run dev              # http://127.0.0.1:8787

# UI (optional for API work)
npm run ui:install
npm run ui:build         # build into ui/dist; the backend serves it at /
npm run ui:dev           # Vite on :5173, proxy to :8787
```

`config/unidash.json` and `config/overlay.json` are instance files: they are
gitignored. Secrets stay in the environment.

### Option B — legacy environment (5 minutes, one instance per type)

```bash
npm install
export PVE_URL='https://pve.example:8006'
export PVE_TOKEN_ID='dashboard@pve!ro'
export PVE_SECRET='...'
npm run dev
```

When no config file exists, `PVE_*`, `PBS_*` and `VPS_*` are translated into one
instance per type. This is also the migration path from the first version.

### Commands

| Command | What it does |
|---|---|
| `npm run probe` | read-only check of every instance: health, permissions, counts |
| `npm run probe -- --json` | the same, machine-readable |
| `npm run probe -- --print-config` | effective config with secrets redacted |
| `npm run plugins:manifests` | regenerate first-party plugin manifests, checksums and `plugins/registry.json` |
| `npm run dev` | server with watch (tsx) |
| `npm run build` | compile to `dist/` (tests excluded) |
| `npm start` | run `dist/main.js` |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | unit, mapping, fixture, HTTP and OpenAPI contract tests |
| `npm run ui:install` | install the React UI dependencies inside `ui/` |
| `npm run ui:dev` | Vite dev server on `:5173` with proxy to `:8787` |
| `npm run ui:build` | build the UI into `ui/dist` |
| `npm run ui:typecheck` | typecheck the UI |

Requirements: Node ≥ 22, `ssh` in `PATH` only if you use `ssh-host` providers.

---

## What it produces

- **Inventory** of nodes, containers, VMs, datastores and hosts across every
  configured instance, with a globally unique `uid`.
- **Backup coverage** computed over sources and failure domains:
  `redundant` / `single` / `stale` / `missing`. Freshness is configurable, and
  two copies on the same disk are not called redundant.
- **Tasks** from PVE and PBS with a normalized outcome.
- **Findings** with stable codes: missing/single/stale backups, source down,
  failed tasks, storage thresholds, stopped guests, unlinked backup sources.
- **Health per source** with `ok` / `degraded` / `down`, last-known-good data
  and an explicit `stale` marker.
- **Audit log** (JSONL, rotated) and **SSE** on `/api/v1/events`.

Coverage example:

```json
{
  "state": "redundant",
  "domains": ["pve-lab/hdd2", "pbs-lab/local"],
  "newestAt": 1796900000000
}
```

---

## Endpoints

| Method | Path | Content |
|---|---|---|
| GET | `/health` | aggregate + per-source health (503 only if a required source is down) |
| GET | `/api/v1/snapshot` | full snapshot (`schemaVersion: 2`) |
| GET | `/api/v1/sources` | configured instances, health, versions, staleness |
| GET | `/api/v1/inventory` | resources + stats |
| GET | `/api/v1/coverage` | per-guest coverage matrix |
| GET | `/api/v1/tasks` | recent tasks (max 50) |
| GET | `/api/v1/findings` | findings by severity |
| GET | `/api/v1/audit?limit=50` | audit events |
| GET | `/api/v1/capabilities` | per-source actions allowed by the rw token |
| GET | `/api/v1/actions?limit=50` | recent actions |
| POST | `/api/v1/actions` | create a pending action with a mandatory dry-run |
| GET | `/api/v1/actions/{id}` | action state and UPID |
| POST | `/api/v1/actions/{id}/confirm` | execute with the one-time token |
| GET | `/api/v1/jobs?limit=50` | recent backup jobs |
| POST | `/api/v1/jobs` | create a pending per-link backup job with dry-run |
| GET | `/api/v1/jobs/{id}` | job and per-target state |
| POST | `/api/v1/jobs/{id}/confirm` | execute the job with the one-time token |
| GET | `/api/v1/orphans` | PBS snapshots without a matching PVE guest |
| GET | `/api/v1/retention` | copies, age, sources and datastore usage |
| GET | `/api/v1/alerts` | alert targets, thresholds and last delivery summary |
| GET | `/api/v1/events` | SSE; the first event is the current snapshot |
| GET | `/api/v1/pbs/overview?source=` | PBS node metrics, datastore usage, dedup/GC stats and config summary |
| GET/POST | `/api/v1/pbs/s3` | PBS S3 endpoints list (secrets redacted) / create (requires `UNIDASH_ENABLE_PBS_ADMIN`) |
| PUT/DELETE | `/api/v1/pbs/s3/{id}` | Update/delete a PBS S3 endpoint |
| GET | `/api/v1/pbs/s3/{id}/list-buckets` | List buckets accessible by a PBS S3 endpoint |
| GET/POST/PUT/DELETE | `/api/v1/npm/*` | Nginx Proxy Manager resources; writes gated by `UNIDASH_ENABLE_NPM_WRITE` |
| GET | `/api/v1/plugins` | installed plugins with health/redacted config plus the downloadable registry catalog |
| POST | `/api/v1/plugins/registry/refresh` | re-fetch the plugin catalog |
| POST | `/api/v1/plugins/install` | download, verify (SHA-256) and install/update a plugin by id |
| POST | `/api/v1/plugins/uninstall` | deactivate and remove a plugin, its config and state |
| POST | `/api/v1/plugins/:id/config` | save plugin configuration and reload it |
| POST | `/api/v1/plugins/:id/tools/:tool` | call one plugin tool (used by dashboard tabs/forms) |
| POST | `/mcp` | MCP Streamable HTTP endpoint (JSON-RPC 2.0, bearer `UNIDASH_MCP_TOKEN`) |
| GET | `/` | React UI from `ui/dist` when built, otherwise the service page |
| GET | `/assets/*` | static UI assets (immutable cache) |

Any other method on a known path returns `405`. Write routes exist only in
phase 2 and require an rw token; without it `/api/v1/actions` returns `403`.

Full contract: [`docs/API.md`](docs/API.md) and
[`docs/openapi.yaml`](docs/openapi.yaml).

---

## Plugins

Service integrations are distributed as plugins and managed from the
dashboard: open **Plugins** in the navigation tree to browse the catalog,
install, configure, update or uninstall. Installation, configuration and
removal never require copying files into the repository or restarting unidash.
Installed plugins add dashboard tabs and automatically expose their tools
through MCP as `plugin_<id>_<tool>`.

The default catalog is
`https://raw.githubusercontent.com/mariopizzano/unidash/main/plugins/registry.json`
(configurable with `plugins.registryUrl` or `UNIDASH_PLUGIN_REGISTRY`). It
currently ships:

- **Uptime Kuma** - public status page monitors, pings and uptime
- **Cloudflare** - zones, DNS records and Cloudflare Tunnels
- **Home Assistant** - entity overview, search and service calls (write)
- **Jellyfin** - server info, library counts, sessions and libraries; write
  tools to create/delete users, set passwords, enable/disable users and
  refresh the library
- **Immich** - server version, asset counts, storage and per-user usage; write
  tools for user administration, queue pause/resume and manual jobs
- **Garage S3** - cluster health, nodes, buckets and bucket details; write
  tools to create/delete buckets and access keys, configure static website
  access and bucket quotas
- **Vaultwarden** - liveness, version, client config and optional admin users
  (read-only by design)

Write tools are marked in each manifest, require confirmation in dashboard
forms, are audited, need `UNIDASH_MCP_ALLOW_WRITE=true` for MCP calls and are
hidden/denied while **MCP safe mode** is on.

Plugin configuration fields marked `secret` are write-only, stored server-side
(mode `0600`) and never returned by REST or MCP; an `env` fallback is supported
for each field. Third parties can write their own plugins against the
declarative manifest + ESM standard and host their own registry. Full
specification: [`docs/PLUGINS.md`](docs/PLUGINS.md). The `home-assistant`
plugin's `call_service` and any other tool marked `write` require
`UNIDASH_MCP_ALLOW_WRITE=true` when called through MCP.

---

## MCP server

unidash exposes an MCP (Model Context Protocol) server on `/mcp` using the
Streamable HTTP transport (JSON-RPC 2.0: `initialize`, `tools/list`,
`tools/call`, `ping`). It authenticates with a dedicated bearer token instead
of the web session:

```bash
export UNIDASH_MCP_TOKEN="$(openssl rand -hex 32)"   # server side, >= 16 chars
export UNIDASH_MCP_ALLOW_WRITE=true                  # enable state-changing tools
```

Without `UNIDASH_MCP_TOKEN`, `/mcp` does not exist. Read tools are always
available; write tools are listed and callable only with
`UNIDASH_MCP_ALLOW_WRITE=true`. Existing feature flags (`UNIDASH_ENABLE_SHELL`,
`UNIDASH_ENABLE_HOST_SHELL`, `UNIDASH_ENABLE_GUEST_ADMIN`,
`UNIDASH_ENABLE_NPM_WRITE`, `UNIDASH_ENABLE_PBS_ADMIN`) and per-instance rw
tokens still apply, and write calls are audited with actor `mcp`.

Tools cover the whole API:

- **Read**: `health`, `sources`, `snapshot`, `inventory`, `coverage`, `findings`,
  `tasks`, `task_log`, `guest_snapshots`, `pve_templates`, `retention`,
  `orphans`, `alerts`, `audit`, `capabilities`, `actions_list`, `action_get`,
  `jobs_list`, `job_get`, `pbs_overview`, `pbs_s3_list`, `pbs_s3_buckets`,
  `npm_status`, `npm_list`, `npm_get`.
- **Write**: `action_create`/`action_confirm` (all action types, dry-run +
  one-time token), `job_create`/`job_confirm` (`backup-missing`),
  `task_stop`, `npm_create`/`npm_update`/`npm_delete`/`npm_renew_certificate`,
  `pbs_s3_create`/`pbs_s3_update`/`pbs_s3_delete`,
  `plugin_install`/`plugin_uninstall`/`plugin_config_set`.
- **Plugins**: `plugins_list`, `plugin_config` (read); installed plugins add
  dynamic tools named `plugin_<id>_<tool>` to `tools/list`; write plugin tools
  (for example `plugin_home_assistant_call_service`) and plugin management
  tools require `UNIDASH_MCP_ALLOW_WRITE=true`. Changes take effect without a
  restart.
- **Shell**: `exec` runs a one-shot command on the PVE node or inside a CT via
  `pct exec` using the SSH key already configured on the unidash server (no
  SSH keys needed on the client); `console_ticket` opens an interactive
  node/CT console or VM VNC ticket.

### MCP safe mode

The dashboard header has an **MCP safe: ON/off** switch. When safe mode is on,
every MCP write tool (actions, jobs, NPM/PBS writes, plugin management, write
plugin tools such as `plugin_home_assistant_call_service`, `exec`,
`console_ticket`) is hidden from `tools/list` and denied on `tools/call`; read
tools stay available. It overrides `UNIDASH_MCP_ALLOW_WRITE=true`, is persisted
in `<dataDir>/mcp-safe-mode.json`, survives restarts and can only be toggled
from the authenticated dashboard (not from MCP). `GET /api/v1/mcp/status`
returns `{ enabled, allowWrite, safeMode, writeEnabled }`;
`POST /api/v1/mcp/safe-mode` with `{ "enabled": true|false }` toggles it and
writes an `mcp.safe_mode` audit event.

Example OpenCode client configuration:

```jsonc
{
  "mcp": {
    "servers": {
      "unidash": {
        "type": "remote",
        "url": "http://server.tail0f3a1e.ts.net:8787/mcp",
        "oauth": false,
        "protocol": "legacy",
        "headers": { "Authorization": "Bearer <UNIDASH_MCP_TOKEN>" }
      }
    }
  }
}
```

---

## Configuration

The instance file is described in [`docs/CONFIG.md`](docs/CONFIG.md). Minimal
shape:

```json
{
  "providers": [
    {
      "id": "pve-lab",
      "type": "pve",
      "url": "https://pve.example:8006",
      "tokenEnv": "PVE_LAB_TOKEN_ID",
      "secretEnv": "PVE_LAB_SECRET"
    }
  ],
  "coverage": {
    "maxAgeDays": 7,
    "minFailureDomains": 2
  }
}
```

Secrets are never read from the JSON file: use `secretEnv` or `secretFile`.
Backup coverage across clusters requires an explicit `coverage.links` entry
between a PVE and a PBS instance.

### Actions (optional)

Add a read-write token to an instance to enable actions:

```json
{
  "id": "pve-lab",
  "type": "pve",
  "url": "https://pve.example:8006",
  "tokenEnv": "PVE_LAB_TOKEN_ID",
  "secretEnv": "PVE_LAB_SECRET",
  "rwTokenEnv": "PVE_LAB_RW_TOKEN_ID",
  "rwSecretEnv": "PVE_LAB_RW_SECRET"
}
```

Then check what is allowed:

```bash
curl -s localhost:8787/api/v1/capabilities | jq .
```

The flow is always: `POST /api/v1/actions` (dry-run, returns a one-time token)
→ `POST /api/v1/actions/{id}/confirm` (token, lock, execute) → poll the action
for the UPID result. Without an rw token every action is denied with `403`.

Implemented actions: `vzdump`, `start`, `shutdown`, `stop`, `reboot`,
`pbs-verify`, `pbs-forget`, `docker-start`, `docker-stop`, `docker-restart`.

Backup orchestration is `POST /api/v1/jobs` with `type: backup-missing`: it
selects guests with `missing`/`stale` coverage on a PVE↔PBS link, backs them up
sequentially and optionally verifies each one on PBS. Orphans and retention are
read-only reports. `pbs-forget` is the only deletion path and always requires a
dry-run listing every snapshot. Restore and prune are **explicitly out of
scope** (see `PLAN.md`).

Critical/high findings can be sent to ntfy, Telegram or Gotify. Configure
`alerts.targets` in the instance file; secrets stay in env/file references.
Deduplication and retry state live in `data/alerts-state.json`.
`GET /api/v1/alerts` shows the effective configuration and last run without
secrets.

---

## Security

- Default bind is `127.0.0.1`. There is no application login: the network is
  the authentication boundary.
- For remote access use Tailscale, an SSH tunnel or a reverse proxy with
  authentication. Do not expose it directly to the Internet.
- Use dedicated read-only tokens (`privsep=1`; `PVEAuditor` / PBS `Audit`).
  Actions use a separate read-write token per instance, only if configured.
- Action confirmation tokens are one-time, hashed at rest, valid for 60s; each
  resource is locked while an action runs.
- Secrets live in `/etc/unidash/env` (0600) or an env file, never in the repo.
- SSH hosts should allow only the configured command in `authorized_keys`
  (`restrict,no-pty,no-port-forwarding,no-agent-forwarding,command=...`).
- TLS: prefer `caFile`; `insecureTls` only on a private network.

---

## Structure

```
src/
  main.ts                    bootstrap, listen, shutdown
  core/
    config.ts                config file + legacy env shim + validation
    types.ts                 normalized DTOs (the only vocabulary)
    aggregator.ts            merge, isolate, last-known-good, stats
    coverage.ts              sources, failure domains, freshness, matching
    findings.ts              rule engine with stable codes
    action-types.ts         action DTOs and capabilities
    permissions.ts          Proxmox effective-permission checks
    actions.ts              dry-run, one-time token, locks, UPID tracking, audit
    job-types.ts            backup job DTOs
    jobs.ts                 per-link backup orchestration and post-backup verify
    orphans.ts              PBS orphan detection (read-only)
    retention.ts            retention report
    token.ts                one-time token hashing
    alerts.ts               ntfy/Telegram/Gotify delivery, dedup, retry, audit
    plugins/types.ts        plugin manifest, registry, runtime and context types
    plugins/manifest.ts     manifest/registry validation and tool argument checks
    plugins/service.ts      download, checksum, install, config, runtime, health
    poller.ts                one timer, one snapshot per cycle
    cache.ts                 TTL + single-flight
    bus.ts                   internal events -> SSE
    audit.ts                 append-only JSONL with rotation
    overlay.ts               manual enrichment keyed by uid
    http.ts                  HTTP(S) client with TLS and size limits
    logger.ts                one-line JSON logs
  providers/
    provider.ts              common contract
    registry.ts              instance construction
    proxmox/client.ts        shared PVE/PBS client
    pve/adapter.ts           /cluster/resources, /storage, tasks, local backups
    pbs/adapter.ts           datastore discovery, namespaces, snapshots, tasks
    host/adapter.ts          SSH host agent payload -> resources
    host/ssh.ts              execFile, no shell, no user input
  http/
    server.ts                router, gzip, SSE, service page
    context.ts               injected dependencies
  scripts/probe.ts           step 0
  scripts/plugin-manifests.ts  generates plugin manifests, checksums and registry
plugins/
  registry.json              official downloadable plugin catalog
  uptime-kuma/ cloudflare/ home-assistant/ jellyfin/ immich/ garage/ vaultwarden/
config/unidash.example.json  instance config example
config/overlay.example.json  overlay example
deploy/unidash.service       generic systemd unit
deploy/unidash-agent.sh      read-only host agent
ui/                          React UI (Vite + TypeScript)
docs/                        product docs (instance docs are not committed)
```

---

## Documentation

| File | Content |
|---|---|
| [`PLAN.md`](PLAN.md) | phases, decisions, acceptance criteria, risks |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | flow, identity, coverage, failure isolation |
| [`docs/API.md`](docs/API.md) | endpoints and payloads |
| [`docs/CONFIG.md`](docs/CONFIG.md) | full configuration reference |
| [`docs/PROVIDERS.md`](docs/PROVIDERS.md) | provider contract and extension guide |
| [`docs/PLUGINS.md`](docs/PLUGINS.md) | plugin standard (plugin API v1): manifest, runtime API, dashboard UI DSL, MCP and authoring guide |
| [`docs/DEPLOY.md`](docs/DEPLOY.md) | Docker, systemd and LXC deployment |
| [`docs/INSTANCE.example.md`](docs/INSTANCE.example.md) | how to keep instance notes out of the repo |
| [`docs/openapi.yaml`](docs/openapi.yaml) | machine-readable contract |
| [`ui/README.md`](ui/README.md) | UI preview, integration and design→API mapping |

Instance-specific data (real IPs, domains, jobs, overlay notes, runbooks) lives
in `docs/instance/`, which is gitignored. The repository only ships sanitized
examples.
