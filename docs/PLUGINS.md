# Plugin standard (plugin API v1)

unidash plugins add service-specific dashboard tabs, API tools and MCP tools
without changing the unidash core. A plugin is a small, self-contained package
consisting of a JSON manifest and one JavaScript module (ESM), distributed
through a JSON registry and installed from the dashboard (**Plugins** in the
navigation tree) or from MCP.

This document is the complete standard for plugin authors. It applies to the
first-party plugins in [`plugins/`](../plugins) and to third-party plugins.

## Official plugins

The catalog at
[`plugins/registry.json`](../plugins/registry.json) ships seven first-party
plugins for this lab's stack:

| Plugin | What it does | Required config | Optional config |
|---|---|---|---|
| `uptime-kuma` | Public status page overview, monitor status, ping, 24h/30d uptime | `url`, `slug` | - |
| `cloudflare` | Zones, DNS records, Cloudflare Tunnels | `apiToken` (secret) | `accountId`, `apiBase` |
| `home-assistant` | Entity overview, entity search, service calls (write) | `url`, `token` (secret) | `insecureTls` |
| `jellyfin` | Server info, counts, sessions, libraries; write: create/delete users, set password, enable/disable user, refresh library | `url`, `apiKey` (secret admin key) | `insecureTls` |
| `immich` | Overview, storage, users; write: create/update/delete users, pause/resume queues, run manual jobs | `url`, `apiKey` (secret admin key) | `insecureTls` |
| `garage` | Cluster health, nodes, buckets, keys; write: create/delete buckets and keys, update website access and quotas (Admin API v2) | `url`, `adminToken` (secret) | `insecureTls` |
| `vaultwarden` | Liveness, version, client config, optional admin user list (read-only by design) | `url` | `adminToken` (secret), `insecureTls` |

Nginx Proxy Manager, Proxmox VE and Proxmox Backup Server are core
integrations, not plugins.

Plugins are not bundled into the application. Install them from the dashboard
or with `plugin_install` / `POST /api/v1/plugins/install`. The service
downloads the manifest and every file, verifies each SHA-256 checksum, writes
the package under `<dataDir>/plugins/<id>/<version>/`, activates it and
optionally stores configuration under `<dataDir>/plugins/config.json` (mode
`0600`).

## Trust model and security

> **Plugins execute arbitrary JavaScript inside the unidash process with the
> same OS permissions as unidash itself.** The registry URL and the SHA-256
> checksums in a manifest are the trust boundary. Install only plugins whose
> registry and source you trust. Do not expose plugin installation endpoints to
> untrusted users: protect the dashboard with authentication and keep the MCP
> token private.

Built-in protections:

- every manifest, file path and file digest is validated before anything runs;
- paths must be relative, with no `..`, backslashes or absolute paths;
- only `http://` and `https://` URLs are accepted for the registry, manifests
  and files;
- size limits: manifest 256 KiB, each file 1 MiB, package 4 MiB, at most 64
  files;
- downloads and health checks have timeouts (file 10 s, health 4 s, tool 30 s
  by default, max 120 s);
- installing a plugin with a broken `activate()` rolls back to the previous
  version; uninstalling removes files, stored config and plugin state;
- `secret` configuration fields are never returned by REST or MCP, never
  written to the audit log and never included in listings; leave a secret input
  empty when saving to keep the stored value;
- all plugin management actions and tool calls are written to the audit log
  (`plugin.*` / `plugin.tool.call`, actor `web`, a session username, `mcp` or
  `system`).

## Plugin package

### Registry format

A registry is a JSON document served over HTTP(S):

```json
{
  "schemaVersion": 1,
  "updatedAt": "2026-12-21",
  "plugins": [
    {
      "id": "uptime-kuma",
      "name": "Uptime Kuma",
      "version": "1.0.0",
      "description": "Read a public Uptime Kuma status page...",
      "author": "Mario Pizzano",
      "categories": ["monitoring"],
      "manifestUrl": "uptime-kuma/unidash-plugin.json"
    }
  ]
}
```

- `id` matches `^[a-z0-9][a-z0-9-]*$` and is unique in the registry.
- `version` is semver (`MAJOR.MINOR.PATCH`, optional `-prerelease`).
- `manifestUrl` may be relative to the registry URL or an absolute http(s)
  URL. Relative URLs let a registry and its plugins live in one repository or
  directory.
- The official registry is
  `https://raw.githubusercontent.com/mariopizzano/unidash/main/plugins/registry.json`.
  Override it with `plugins.registryUrl` in the instance config or
  `UNIDASH_PLUGIN_REGISTRY` in the environment.

The catalog is cached in `<dataDir>/plugins/registry-cache.json`. The dashboard
**Refresh catalog** button and `POST /api/v1/plugins/registry/refresh` re-fetch
it. If a refresh fails, the cached catalog stays available and the error is
reported.

### Manifest: `unidash-plugin.json`

```json
{
  "schemaVersion": 1,
  "id": "hello-service",
  "name": "Hello Service",
  "version": "1.0.0",
  "description": "Example service plugin.",
  "author": "Your Name",
  "license": "MIT",
  "homepage": "https://github.com/you/hello-service",
  "categories": ["example"],
  "keywords": ["hello"],
  "compatibility": { "pluginApi": 1, "unidash": ">=0.4.0" },
  "entry": "index.mjs",
  "files": [
    { "path": "index.mjs", "sha256": "<64 lowercase hex characters>" }
  ],
  "config": [
    {
      "key": "url",
      "label": "Service URL",
      "type": "url",
      "required": true,
      "default": "http://localhost:9000",
      "help": "Base URL reachable from the unidash server."
    },
    {
      "key": "apiToken",
      "label": "API token",
      "type": "secret",
      "required": true,
      "env": "HELLO_SERVICE_TOKEN",
      "help": "Stored server-side and never returned by the API."
    }
  ],
  "tools": [],
  "ui": { "tabs": [] }
}
```

| Field | Required | Notes |
|---|---|---|
| `schemaVersion` | yes | must be `1` |
| `id` | yes | must match the registry entry and filename-safe kebab-case |
| `name`, `description`, `author` | yes | displayed in the dashboard and MCP |
| `version` | yes | semver; must match the registry entry |
| `license`, `homepage`, `icon`, `categories`, `keywords` | no | metadata only; `homepage` must be http(s) |
| `compatibility.pluginApi` | yes | must be `1` |
| `compatibility.unidash` | no | minimum version as `>=x.y.z` (for example `>=0.4.0`) |
| `entry` | yes | `.mjs` or `.js` file listed in `files` |
| `files` | yes | non-empty array of `{ "path", "sha256" }`; every file is downloaded and verified |
| `config` | no | configuration fields, rendered as a form in the dashboard |
| `tools` | no | tools exposed through MCP and the plugin's UI forms |
| `ui` | no | declarative dashboard tabs (no plugin JavaScript runs in the browser) |

Configuration field types:

| Type | JSON value | Notes |
|---|---|---|
| `string` | string | trimmed |
| `url` | string | must be http(s); trailing slashes are removed |
| `secret` | string | write-only; can fall back to the `env` variable |
| `number` | number | finite; numeric strings are converted |
| `boolean` | boolean | UI renders a checkbox |
| `select` | string | requires `options: [{ "label", "value" }]`; value must match an option |

Any field can set `required: true`, `default`, `help`, `placeholder`; fields
can also declare `env: "ENV_VAR"` as a fallback when nothing is stored in the
dashboard. Stored values win over `env`, which wins over `default`.

A plugin with missing required fields is installed but **not activated**: its
health is `disabled`, no tools are exposed and its tabs show a configuration
prompt. Saving a complete configuration reloads and activates it.

### Files and checksums

Every file in `files` is resolved relative to the manifest URL, downloaded,
and hashed. A mismatch aborts the install. The manifest itself is copied into
`<dataDir>/plugins/<id>/<version>/unidash-plugin.json` for diagnostics.

For the first-party plugins in this repository, manifests and checksums are
generated by:

```bash
npm run plugins:manifests
```

The source of truth for those manifests is
[`src/scripts/plugin-manifests.ts`](../src/scripts/plugin-manifests.ts). Edit
the plugin metadata, code or UI there and run the command again before
committing. For third-party plugins, compute the digest yourself and update the
manifest:

```bash
node -e "const c=require('node:crypto'),f=require('node:fs');console.log(c.createHash('sha256').update(f.readFileSync('index.mjs')).digest('hex'))"
```

### Entry module contract

`entry` must be an ES module with a default export containing `activate`:

```js
export default {
  async activate(ctx) {
    return {
      tools: {
        async overview(args) {
          return await ctx.http.json({ url: `${ctx.config.url}/api/status` });
        },
      },
      async health() {
        return { state: 'ok', detail: 'Service reachable' };
      },
      async deactivate() {
        // optional cleanup
      },
    };
  },
};
```

`activate(ctx)` receives a `PluginContext` and returns a `PluginActivation`:

```ts
interface PluginActivation {
  tools?: Record<string, (args: Record<string, unknown>) => unknown | Promise<unknown>>;
  health?: () => PluginHealthResult | Promise<PluginHealthResult>;
  deactivate?: () => void | Promise<void>;
}

interface PluginHealthResult {
  state: 'ok' | 'degraded' | 'down';
  detail?: string;
}
```

Rules:

- `activate` must be fast and must **not** make network calls; use lazy calls
  from tools and `health()` instead. A rejected activation is shown as a load
  error and installation is rolled back.
- Every tool declared in the manifest must have a handler in the returned
  `tools` object, and every handler must be declared in the manifest.
- `health()` is called in the background roughly every 30 seconds (with a 4 s
  timeout). Omit it and a loaded plugin reports `ok`. Use it to reflect service
  state in the tree and plugin manager.
- `activate` runs again on configuration changes; `deactivate` runs before
  reload, uninstall and shutdown. Tools are never called concurrently by the
  runtime on your behalf; implement your own safety if needed.
- Tools return JSON-serializable values. A thrown error is reported as a tool
  failure (MCP `isError: true`, HTTP 502) and audited.

### Plugin context API

`ctx` contains:

| Member | Description |
|---|---|
| `ctx.plugin` | `{ id, version, dataDir }`; `dataDir` is the installed plugin directory |
| `ctx.config` | Effective configuration object with stored values, env fallbacks, defaults and secrets applied |
| `ctx.http.raw(options)` | HTTP request with `{ url, method?, headers?, query?, body?, json?, timeoutMs?, maxBytes?, insecureTls? }`; resolves `{ status, headers, body }` and never throws on 4xx/5xx |
| `ctx.http.json<T>(options)` | Same options, parses JSON and throws on non-2xx or invalid JSON |
| `ctx.http.text(options)` | Same options, returns text and throws on non-2xx |
| `ctx.log` | Scoped logger with `debug/info/warn/error(message, fields?)`; messages are tagged with the plugin id |
| `ctx.state.read<T>()` | Reads the plugin's JSON state file (`<dataDir>/plugins/state/<id>.json`) or `null` |
| `ctx.state.write(value)` | Atomically replaces the state file (mode `0600`) |
| `ctx.audit(action, target, result, detail?)` | Writes an audit event with actor `plugin:<id>` |

The HTTP helper uses the same hardened client as the core (response size cap,
timeout, no redirect following unless you handle 3xx yourself). Prefer
`ctx.http.*` over raw `fetch` so timeouts and limits stay consistent. The
client accepts `insecureTls: true` per request; the first-party plugins pass
`insecureTls` from their config. Never put secrets in URLs, logs, error
messages, state files or return values.

Example config usage:

```js
const base = String(ctx.config.url).replace(/\/+$/, '');
const headers = { Authorization: `Bearer ${ctx.config.apiToken}` };
const data = await ctx.http.json({
  url: `${base}/api/items`,
  headers,
  query: { limit: 50 },
  timeoutMs: 10_000,
  insecureTls: ctx.config.insecureTls === true,
});
```

### Tools and input schemas

A tool manifest entry:

```json
{
  "name": "dns_records",
  "title": "DNS records",
  "description": "List DNS records for a zone.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "zone": { "type": "string", "minLength": 1 },
      "limit": { "type": "integer", "minimum": 1, "maximum": 500 }
    },
    "required": ["zone"],
    "additionalProperties": false
  },
  "write": false,
  "timeoutMs": 30000
}
```

- `name` matches `^[a-z][a-z0-9_]{0,40}$` and is unique within the plugin.
- `write: true` marks a state-changing tool. Write tools are hidden from MCP
  clients unless `UNIDASH_MCP_ALLOW_WRITE=true`; on the dashboard they are
  available to authenticated users and forms should set `confirm` text.
- `timeoutMs` is optional, between 1000 and 120000; default 30000.
- `inputSchema` is a JSON Schema object with `type: "object"`. The runtime
  validates arguments before calling the handler using this supported subset:
  `type` (`object`, `array`, `string`, `number`, `integer`, `boolean`,
  `null`), `properties`, `required`, `additionalProperties: false`, `items`,
  `enum`, `minLength`, `maxLength`, `pattern`, `minimum`, `maximum`. Unknown
  keywords are ignored. Validate anything more complex inside the handler.

## Declarative dashboard UI

Plugin tabs are described in the manifest under `ui.tabs`; the dashboard
renders them with its own React components, so plugin code never runs in the
browser and the page keeps unidash's CSP.

```json
{
  "ui": {
    "tabs": [
      {
        "id": "overview",
        "title": "Overview",
        "description": "Service state and recent items.",
        "sources": [{ "id": "overview", "tool": "overview" }],
        "widgets": [
          {
            "type": "stats",
            "title": "Summary",
            "source": "overview",
            "items": [
              { "label": "Items", "path": "summary.total", "format": "number" },
              { "label": "Status", "path": "summary.status", "toneMap": { "up": "ok", "down": "danger" } }
            ]
          },
          {
            "type": "table",
            "title": "Items",
            "source": "overview",
            "path": "items",
            "columns": [
              { "key": "name", "label": "Name" },
              { "key": "state", "label": "State", "format": "badge", "toneMap": { "ok": "ok", "failed": "danger" } },
              { "key": "size", "label": "Size", "format": "bytes" }
            ]
          },
          {
            "type": "form",
            "title": "Run action",
            "description": "Calls a write tool.",
            "tool": "do_action",
            "submitLabel": "Run",
            "confirm": "Perform this action?",
            "fields": [
              { "key": "target", "label": "Target", "type": "string", "required": true, "placeholder": "item-id" }
            ]
          }
        ]
      }
    ]
  }
}
```

- `sources`: read/data tools called when the tab opens. Each source has an
  `id`, a `tool` name declared in `tools`, and optional static `args`.
- `widgets`: one or more of:
  - `stats`: cards with `label`, dotted `path`, optional `format`, static
    `tone` (`ok|warn|danger|idle`) or `toneMap` mapping the stringified value to
    a tone.
  - `table`: renders an array at dotted `path` (or the whole result) with
    `columns` (`key`, `label`, `format`, `toneMap`).
  - `form`: calls any declared tool (read or write) with field values. Field
    types are `string`, `password`, `number`, `boolean`, `select` (with
    `options`); optional `required`, `placeholder`, `help`, `default`. If
    `confirm` is set
    the dashboard asks before submitting. The result is shown as JSON and the
    tab's sources reload.
  - `text`: static help text.
  - `json`: raw JSON view of a source/path, useful during development.
- Formats: `text`, `number`, `bytes`, `percent` (ratio 0..1), `datetime`
  (ISO string or epoch seconds), `duration` (seconds), `code`, `badge`.
- Dotted paths traverse objects and arrays (`summary.items.0.name`). Arrays
  rendered with the default `text` format are joined with commas; objects are
  shown as JSON in tables.

Manifest validation checks that every source, widget and form references a
declared tool and a declared source. Unknown widget types or formats are
rejected before installation.

## MCP integration

Installed and active plugins automatically extend `tools/list` on `/mcp`:

- Tool naming: `plugin_<plugin_id_with_underscores>_<tool_name>`, for example
  `plugin_uptime_kuma_overview` or `plugin_home_assistant_call_service`.
- Descriptions are prefixed with `[Plugin Name plugin]`.
- Read plugin tools are always listed. Write plugin tools and management tools
  are listed only when `UNIDASH_MCP_ALLOW_WRITE=true` and the dashboard **MCP
  safe mode** switch is off; calling a hidden tool returns an unknown-tool
  error. Safe mode is a persisted, dashboard-only read-only override for all
  MCP write tools.
- Until a plugin has its required configuration it exposes no MCP tools.
- Tool calls are audited with actor `mcp` (`plugin.tool.call`).

Plugin management MCP tools:

| Tool | Write | Purpose |
|---|---|---|
| `plugins_list` | no | Installed plugins, health, redacted config, and registry catalog; `refresh: true` re-fetches the catalog |
| `plugin_config` | no | Config schema, redacted values, `secretsSet`, `missing`, active state, health and tool/MCP names |
| `plugin_install` | yes | Download, verify and install/update a plugin by registry `id` |
| `plugin_uninstall` | yes | Remove plugin files, config and state |
| `plugin_config_set` | yes | Update config values (empty/missing secrets keep existing values) and reload |

`tools/list` reflects changes immediately after install, uninstall or config
update; no server restart is required.

## REST API

All `/api/v1/plugins*` endpoints use the normal session authentication and CSRF
rules when auth is enabled.

| Method | Path | Body | Result |
|---|---|---|---|
| GET | `/api/v1/plugins` | - | `PluginsListing` (installed + registry catalog) |
| POST | `/api/v1/plugins/registry/refresh` | - | refreshed `PluginsListing` (errors reported in `registry.error`) |
| POST | `/api/v1/plugins/install` | `{ "id": "uptime-kuma" }` | `PluginsListing` |
| POST | `/api/v1/plugins/uninstall` | `{ "id": "uptime-kuma" }` | `PluginsListing` |
| POST | `/api/v1/plugins/:id/config` | `{ "config": { ... } }` | `PluginsListing`; secret values are never returned |
| POST | `/api/v1/plugins/:id/tools/:tool` | tool arguments object | `{ "ok": true, "result": ... }` |

`PluginsListing`:

```ts
interface PluginsListing {
  apiVersion: 1;
  unidashVersion: string;
  registry: {
    url: string;
    fetchedAt?: string;
    error?: string;
    plugins: Array<{
      id: string; name: string; version: string; description: string;
      author: string; categories?: string[]; manifestUrl: string;
      installedVersion?: string; updateAvailable?: boolean;
    }>;
  };
  installed: Array<{
    id: string; version: string; name: string; description: string;
    author: string; installedAt: string; manifestUrl: string;
    manifest: PluginManifest;
    active: boolean;
    error?: string;
    health: { state: 'ok' | 'degraded' | 'down' | 'disabled'; detail: string; checkedAt: string } | null;
    config: {
      values: Record<string, unknown>;       // non-secret values only
      secretsSet: Record<string, boolean>;   // presence flags for secret fields
      missing: string[];                     // required fields still missing
      configured: boolean;
    };
  }>;
}
```

Errors use `{ "error": "message" }`: `400` invalid config/arguments, `404`
unknown plugin/tool, `409` plugin not configured, `413` package too large,
`422` invalid manifest/incompatible plugin API, `500` activation failure,
`502` registry/download/checksum/tool failure, `504` timeout.

## Versioning and compatibility

- The manifest `schemaVersion` and `compatibility.pluginApi` are both `1` for
  this standard. unidash rejects any other plugin API version.
- `compatibility.unidash` accepts a minimum version (`>=0.4.0`). Keep it at or
  below the first unidash version that supports every feature you use.
- Plugin versions follow semver. Changing tool names, config keys or required
  manifest fields is a breaking change: bump the major version and keep the
  old tool/config where practical.
- The registry entry version and the manifest version must match.

## Authoring a third-party plugin

1. Create a folder with `index.mjs` and `unidash-plugin.json` (suggested
   layout: one repository or folder per plugin).
2. Implement `activate(ctx)`, tools and `health()`; avoid top-level network
   calls and never return secrets.
3. Add the `tools` entries to the manifest with strict `inputSchema`s and mark
   state-changing tools `write: true`.
4. Optionally add `config` fields and declarative `ui.tabs`.
5. Hash every file in `files` and update the checksums.
6. Publish the files over HTTP(S) (for example `raw.githubusercontent.com`) and
   create a registry JSON with their `manifestUrl`s.
7. Point unidash at the registry with `UNIDASH_PLUGIN_REGISTRY` (or
   `plugins.registryUrl` in the instance config) and restart. Open
   **Plugins** in the dashboard, refresh the catalog, install the plugin and
   fill in its configuration (secrets can also come from env fallback).
8. Verify tools through the dashboard tab and through `/mcp`:

```bash
curl -s http://127.0.0.1:8787/mcp \
  -H "Authorization: Bearer $UNIDASH_MCP_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

curl -s http://127.0.0.1:8787/mcp \
  -H "Authorization: Bearer $UNIDASH_MCP_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"plugin_hello_service_overview","arguments":{}}}'
```

To add a plugin to the official registry, add its directory under `plugins/`,
add a definition to `src/scripts/plugin-manifests.ts`, run
`npm run plugins:manifests`, add tests under `src/core/plugins/`, and open a
pull request.

## Testing checklist

- `npm run typecheck`, `npm test`, `npm run build` and `npm run ui:typecheck`,
  `npm run ui:build` pass.
- `npm run plugins:manifests` updates `plugins/registry.json` and manifests
  with current checksums.
- Installation from a local HTTP registry works, uninstall removes all files
  and config, and a restart re-activates the plugin.
- Missing required config disables the plugin; saving config activates it;
  leaving a secret blank keeps it; secret values never appear in listings,
  audit events or errors.
- Invalid arguments are rejected by `inputSchema`; HTTP failures surface as
  tool errors without crashing unidash.
- MCP `tools/list` hides write tools without `UNIDASH_MCP_ALLOW_WRITE=true` and
  exposes dynamic `plugin_*` tools after install/config.
- The dashboard tab renders stats/tables/forms without console errors.
