# Configuration reference

unidash reads either an **instance config file** or, when the file is absent,
the legacy environment. The file wins.

Default path: `config/unidash.json` relative to the working directory.
Override with `UNIDASH_CONFIG=/path/to/unidash.json`.

```bash
npm run probe -- --print-config   # effective config, secrets redacted
```

The repository ships `config/unidash.example.json`. Copy it outside the
repository on a real host (`/etc/unidash/unidash.json`, mode 0600).

## Top level

```json
{
  "server": {},
  "providers": [],
  "coverage": {},
  "rules": {},
  "plugins": {},
  "overlayFile": "/etc/unidash/overlay.json"
}
```

Unknown keys are ignored. `_comment` fields are allowed.

## server

| Key | Default | Notes |
|---|---|---|
| `host` | `127.0.0.1` | bind address |
| `port` | `8787` | 1..65535 |
| `pollMs` | `10000` | ≥ 1000 |
| `dataDir` | `./data` | audit log directory |
| `logLevel` | `info` | `debug`, `info`, `warn`, `error` |
| `gzip` | `true` | compress JSON responses > 1 KiB |

Server values can also come from `UNIDASH_HOST`, `UNIDASH_PORT`,
`UNIDASH_POLL_MS`, `UNIDASH_DATA_DIR`, `UNIDASH_LOG_LEVEL`; the file wins.

The built UI is served from `UNIDASH_UI_DIR` (default `<cwd>/ui/dist`). This is
an environment-only setting: build it with `npm run ui:build`. When the
directory is absent, `/` falls back to the service page.

## providers

An array; each entry has:

| Key | Required | Notes |
|---|---|---|
| `id` | yes | unique, `^[a-z0-9][a-z0-9-]*$`, used in uids and source keys |
| `type` | yes | `pve`, `pbs` or `ssh-host` |
| `required` | no | default `true` for PVE, `false` for PBS/hosts |

### type: pve

```json
{
  "id": "pve-lab",
  "type": "pve",
  "url": "https://pve.example:8006",
  "tokenEnv": "PVE_LAB_TOKEN_ID",
  "secretEnv": "PVE_LAB_SECRET",
  "insecureTls": false,
  "caFile": "/etc/unidash/pve-ca.pem",
  "node": "pve",
  "required": true
}
```

- `url`: `http://` or `https://`, no trailing slash needed.
- `token`: the PVE token id (`user@realm!name`). Use `token` inline (it is not a
  secret), or `tokenEnv` / `tokenFile`.
- `secret`: only via `secretEnv` or `secretFile`. An inline `secret` is
  rejected.
- `rwToken` / `rwTokenEnv` / `rwTokenFile` and `rwSecretEnv` / `rwSecretFile`:
  optional read-write token used **only** for actions and capability discovery.
  Both must be set together; an inline `rwSecret` is rejected. Without them the
  instance is read-only and all actions are denied.
- `insecureTls`: accept a self-signed certificate. Use only on a private
  network; `caFile` is preferred.
- `node`: fallback name when `/cluster/resources` omits the node.

### type: pbs

```json
{
  "id": "pbs-lab",
  "type": "pbs",
  "url": "https://pbs.example:8007",
  "tokenEnv": "PBS_LAB_TOKEN_ID",
  "secretEnv": "PBS_LAB_SECRET",
  "node": "localhost",
  "datastores": ["local"],
  "required": false
}
```

- `node`: PBS node name, usually `localhost`.
- `datastores`: optional allow-list. When omitted or empty, every datastore
  from `/status/datastore-usage` is used.
- `rwToken`/`rwSecret*`: same optional read-write token as PVE, required for
  `pbs-verify` and `pbs-forget`.

### type: ssh-host

```json
{
  "id": "host-a",
  "type": "ssh-host",
  "host": "host.example",
  "user": "unidash-ro",
  "keyFile": "/etc/unidash/ssh/id_ed25519",
  "knownHostsFile": "/etc/unidash/ssh/known_hosts",
  "port": 22,
  "command": "/usr/local/bin/unidash-agent",
  "hostKeyPolicy": "strict",
  "required": false
}
```

- `command`: the command used for the read-only inventory. The remote
  `authorized_keys` can force it if the same key is **not** used for container
  actions.
- `hostKeyPolicy`: `strict` (default) or `accept-new`. Use `strict` with a
  pinned `knownHostsFile`.
- Container actions run `docker start|stop|restart <name>` over the same key.
  That requires an unrestricted command on that key (or a dedicated key/user in
  the `docker` group); a forced command limits the host to read-only.
- The agent payload is documented in [`PROVIDERS.md`](PROVIDERS.md).

## coverage

```json
{
  "maxAgeDays": 7,
  "minFailureDomains": 2,
  "links": [
    { "pve": "pve-lab", "pbs": "pbs-lab", "datastores": ["local"] }
  ],
  "failureDomains": {
    "pbs-lab/local": "pbs-host-a",
    "pve-lab/hdd2": "pve-host-a"
  }
}
```

| Key | Default | Notes |
|---|---|---|
| `maxAgeDays` | `7` | a copy older than this is stale; `0` disables freshness |
| `minFailureDomains` | `2` | fresh domains needed for `redundant` |
| `links` | `[]` | explicit PVE↔PBS attribution |
| `failureDomains` | `{}` | source key → domain name |

Rules:

- a PBS instance can be linked to **one** cluster only; reuse is a configuration
  error;
- `datastores` empty/omitted means every datastore of that PBS;
- a PBS source without a link is reported as `coverage.unlinked` and does not
  count;
- failure domains default to the source key. Two storages on the same disk
  should share a domain, otherwise coverage claims false redundancy.

## rules

```json
{
  "storageWarnPct": 85,
  "storageCritPct": 95,
  "taskFailWindowHours": 24,
  "requireOverlay": false
}
```

| Key | Default | Notes |
|---|---|---|
| `storageWarnPct` | `85` | medium finding at or above this usage |
| `storageCritPct` | `95` | critical finding; must be ≥ warn |
| `taskFailWindowHours` | `24` | failed-task window |
| `requireOverlay` | `false` | emit `overlay.missing` when true |

## actions

```json
{
  "actions": {
    "confirmTtlSeconds": 60,
    "dryRunTtlSeconds": 300
  }
}
```

| Key | Default | Notes |
|---|---|---|
| `confirmTtlSeconds` | `60` | lifetime of the one-time confirmation token; minimum 5 |
| `dryRunTtlSeconds` | `300` | lifetime of a pending dry-run; must be ≥ confirm TTL |

Actions exist only when an instance has a read-write token. Capabilities are
discovered with that token from `/access/permissions`; a missing or invalid rw
token makes every action denied, never silently read-only.

Phase 3 backup jobs reuse the same rw token, `coverage.links`, and the
`actions.confirmTtlSeconds` / `actions.dryRunTtlSeconds` values above.

## alerts

Phase 4 sends `critical`/`high` findings to configurable webhook targets.

```json
{
  "alerts": {
    "enabled": true,
    "minSeverity": "high",
    "repeatHours": 0,
    "retryMinutes": 5,
    "timeoutMs": 5000,
    "targets": [
      {
        "id": "ntfy-home",
        "type": "ntfy",
        "url": "https://ntfy.sh/my-topic",
        "tokenEnv": "NTFY_TOKEN",
        "priority": "high"
      },
      {
        "id": "telegram-ops",
        "type": "telegram",
        "botTokenEnv": "TELEGRAM_BOT_TOKEN",
        "chatId": "123456789"
      },
      {
        "id": "gotify",
        "type": "gotify",
        "url": "https://gotify.example",
        "tokenEnv": "GOTIFY_TOKEN",
        "priority": 8
      }
    ]
  }
}
```

| Key | Default | Notes |
|---|---|---|
| `enabled` | `true` | false disables all deliveries |
| `minSeverity` | `high` | `critical`, `high`, `medium`, `low`, `info` |
| `repeatHours` | `0` | re-send an unchanged active finding after N hours; 0 = never |
| `retryMinutes` | `5` | retry cooldown after a failed delivery |
| `timeoutMs` | `5000` | per-delivery timeout |
| `targets` | `[]` | ntfy, Telegram, Gotify |

Target fields:

- **ntfy**: `url` is the full topic URL; optional `tokenEnv`/`tokenFile`
  (`Authorization: Bearer`), optional `priority`
  (`min|low|default|high|urgent`).
- **telegram**: `botTokenEnv`/`botTokenFile` required, `chatId` required,
  optional `apiBase` (default `https://api.telegram.org`).
- **gotify**: base `url`, `tokenEnv`/`tokenFile` required, optional `priority`
  (0–10).

Secrets are never read inline: an inline `token`, `botToken` is rejected.
`probe --print-config` and `/api/v1/alerts` never expose them.

Deduplication: a SHA-256 fingerprint of severity, title, text, refs and params
is stored per finding id in `data/alerts-state.json`. The same finding is not
sent again until it changes, disappears and reappears, or `repeatHours`
expires. Failed deliveries stay unresolved and are retried after
`retryMinutes`. Lower-severity findings are not sent.

## overlay

`overlayFile` defaults to `config/overlay.json`. It is a JSON object keyed by:

1. full uid: `pve:pve-lab/ct/101`;
2. PVE guest uid: `guest:<pve-guest-uid>`;
3. instance + vmid: `pve-lab:101`;
4. bare vmid: `101`, only with a single PVE instance.

Values:

```json
{
  "role": "Application role",
  "ports": ["80 http", "22 ssh"],
  "addresses": [{ "label": "lan", "value": "10.0.0.10" }],
  "notes": "Free text",
  "managed": true
}
```

Legacy `"tailscale": "100.x.y.z"` is accepted and converted to
`addresses: [{ label: "tailscale", value: "..." }]`.

Keep the real overlay outside the repository. `config/overlay.json` is
gitignored; `config/overlay.example.json` is the sample.

## Features and NPM

Privileged features are disabled by default and require authentication
(`auth` password hash). They can be set in the JSON `features` object or via
environment variables:

| Feature | Env | What it enables |
|---|---|---|
| `shell` | `UNIDASH_ENABLE_SHELL` | Guest shell/console tickets |
| `hostShell` | `UNIDASH_ENABLE_HOST_SHELL` | PVE node shell (requires `shell` + `shellAllowCidrs`) |
| `guestAdmin` | `UNIDASH_ENABLE_GUEST_ADMIN` | CT/VM create/delete, snapshots, restore |
| `npmWrite` | `UNIDASH_ENABLE_NPM_WRITE` | NPM resource create/edit/delete/renew |
| `pbsAdmin` | `UNIDASH_ENABLE_PBS_ADMIN` | PBS GC, store prune/create/update/delete, S3 endpoint CRUD |

```json
{
  "features": {
    "shell": false,
    "hostShell": false,
    "guestAdmin": false,
    "npmWrite": false,
    "pbsAdmin": false
  }
}
```

PBS admin actions use the PVE/PBS `rwTokenEnv`/`rwSecretEnv` pair and the
corresponding PBS privileges: `Datastore.Modify` (GC, settings update),
`Datastore.Prune`/`Modify` (store prune), `Datastore.Allocate` (create/delete
stores) and `Sys.Modify` on `/system/s3-endpoint` (S3 CRUD). Reading node CPU /
memory gauges requires `Sys.Audit` on `/system/status`; dedup/GC statistics
require `Datastore.Audit` on the datastores. S3 management requires PBS >= 4.2.

Nginx Proxy Manager integration is configured with `npm.url` / `NPM_URL`,
`npm.token` / `NPM_TOKEN` and optional `NPM_INSECURE_TLS`.

## Plugins

Plugins are downloaded from a JSON registry and installed from the dashboard
or MCP; no plugin needs to be listed in the instance config. The only config
option is the registry URL:

```json
{
  "plugins": {
    "registryUrl": "https://raw.githubusercontent.com/mariopizzano/unidash/main/plugins/registry.json"
  }
}
```

| Key / env | Default | Notes |
|---|---|---|
| `plugins.registryUrl` / `UNIDASH_PLUGIN_REGISTRY` | official GitHub raw registry | must be http(s); relative `manifestUrl` entries resolve against this URL |

Installed plugin packages live in `<dataDir>/plugins/<id>/<version>/`, with
`installed.json`, `config.json` (contains stored plugin secrets, mode `0600`),
`registry-cache.json` and per-plugin `state/<id>.json`. Plugin secrets can be
set in the dashboard/MCP configuration or supplied through each field's `env`
fallback; they are never returned by the API. See [`PLUGINS.md`](PLUGINS.md)
for the plugin standard.

## MCP server

The MCP endpoint `/mcp` is enabled by setting `UNIDASH_MCP_TOKEN` (at least 16
characters; generate with `openssl rand -hex 32`). The token can also be set
as `mcp.token` in the JSON file. `UNIDASH_MCP_ALLOW_WRITE=true` (or
`mcp.allowWrite: true`) enables the state-changing tools; it requires a token.
The token is never printed by `--print-config` or `redactedConfig`. Even with
`allowWrite=true`, the dashboard **MCP safe** header switch can force all MCP
tools to read-only at runtime; that state is stored in
`<dataDir>/mcp-safe-mode.json` and survives restarts. See
[`API.md`](API.md#mcp-endpoint-mcp) for the tool list and protocol details.

## Secrets

Never put a secret in the JSON file. Supported forms:

- `secretEnv`: name of an environment variable;
- `secretFile`: path to a file containing only the secret;
- `tokenEnv` / `tokenFile`: same for the token id (not secret, but convenient).

`secret` inline is rejected by validation. On a host, put secrets in
`/etc/unidash/env`, mode 0600, read by systemd.

## Legacy environment

Used only when no config file exists.

| Legacy | New equivalent |
|---|---|
| `PVE_URL`, `PVE_TOKEN_ID`, `PVE_SECRET`, `PVE_INSECURE_TLS`, `PVE_NODE` | one `pve` instance, id `pve`, required |
| `PVE_RW_TOKEN_ID`, `PVE_RW_SECRET` | optional read-write token for actions |
| `PBS_URL`, `PBS_TOKEN_ID`, `PBS_SECRET`, `PBS_INSECURE_TLS`, `PBS_DATASTORE`, `PBS_NODE` | one `pbs` instance, id `pbs`, optional |
| `PBS_RW_TOKEN_ID`, `PBS_RW_SECRET` | optional read-write token for `pbs-verify`/`pbs-forget` |
| `VPS_SSH_HOST`, `VPS_SSH_USER`, `VPS_SSH_KEY`, `VPS_SSH_PORT`, `VPS_SSH_KNOWN_HOSTS`, `VPS_SSH_COMMAND` | one `ssh-host` instance, id `vps`, command defaults to `status` |
| `UNIDASH_*` | server values |

If both PVE and PBS are present, the legacy shim creates the
`pve → pbs` coverage link automatically.

## Validation

Startup fails with exit code 2 and a clear message when:

- a provider id is missing, duplicated or malformed;
- a PVE/PBS URL is missing or not http(s);
- a secret is inline instead of `secretEnv`/`secretFile`;
- the same PBS is linked to more than one cluster;
- a link references a non-existent instance or the wrong type;
- numeric ranges are invalid (`pollMs`, `maxAgeDays`, percentages).

The config file path set by `UNIDASH_CONFIG` must exist; the default
`config/unidash.json` may be absent (legacy mode is then used).
