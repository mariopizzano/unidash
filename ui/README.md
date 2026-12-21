# unidash UI

React + TypeScript + Vite frontend for the unidash API v2. It is a same-origin
client: browser requests go to `/api/v1/*` and `/health` on the host that serves
the page. In development Vite proxies those paths to the backend.

The visual layer uses a dark-first, card-based dashboard design system (violet
accent, lime/orange status pills, near-black canvas, rounded cards) with a
coherent light theme, driven by `data-ui-theme` and the `--ui-*` tokens in
`src/css/base.css`. All styles live in `src/css/`; the old `styles.css` and
`proxmox.css` are no longer part of the build.

Main UI features:

- **Resources charts**: SVG CPU/Memory/Storage gauges and a Nodes usage table on
  the PVE Datacenter/Node summaries; the PBS source view has the same gauges
  plus a deduplication chart (logical vs on-disk data, factor, saved bytes) and
  per-datastore dedup/GC data from `/api/v1/pbs/overview`.
- **PBS datastore management** (`UNIDASH_ENABLE_PBS_ADMIN=true`): dedicated
  store pages with Run GC, Verify all, store-wide prune, editable settings,
  create/delete datastore and an S3 endpoint manager (PBS >= 4.2, secret keys
  write-only). Every mutation goes through the dry-run + one-time token flow
  (store actions) or a gated/audited REST call (S3 endpoints).
- **NPM wizards**: structured forms for proxy hosts, redirection hosts, streams,
  certificates (Let's Encrypt or custom) and access lists; the raw JSON editor
  is gone.
- **Tabs**: single-row scrollable tab bar, max 10 open tabs, pinned tabs,
  automatic LRU close of the oldest unpinned tab, overflow menu with close
  others/right/all, restored from `sessionStorage`.
- **Console re-auth**: shared `ReauthForm` includes a hidden username field for
  password managers; resource search inputs opt out of autofill so credentials
  never land in the tree filter.
- **Plugins**: the **Plugins** entry in the tree opens the plugin manager
  (catalog, install/update, health, config forms with write-only secrets,
  uninstall). Installed plugins add their declared tabs to the tree and render
  declarative stats, tables, forms (with confirmation for write tools), text
  and JSON widgets without loading plugin JavaScript in the browser. A plugin
  tab that references a missing plugin shows a shortcut back to the manager.

## Run

```sh
cd ui
npm install
npm run dev
```

- Dev URL: <http://localhost:5173> (Vite picks the next port if busy).
- The proxy target defaults to `http://127.0.0.1:8787`. Override it with
  `UNIDASH_API`:

  ```powershell
  $env:UNIDASH_API = 'http://127.0.0.1:9000'; npm run dev
  ```

  ```sh
  UNIDASH_API=http://127.0.0.1:9000 npm run dev
  ```

- The backend must run separately (`npm run dev` or `npm start` in the repo
  root). Start the backend first: the UI shows an explicit error banner if
  `/api/v1/snapshot` is unreachable, never mock data.

Build and typecheck:

```sh
cd ui
npm run typecheck
npm run build      # static output in ui/dist
npm run preview    # serves ui/dist, no API proxy (see below)
```

`npm run preview` alone cannot reach the API because it does not proxy; use it
only to inspect the static bundle. For a working preview, build `ui/dist` and
run the backend (`npm start`): it serves the UI at `/` on the same origin.

## Production integration

The backend already serves this app same-origin when `ui/dist` exists:

1. `/` and `/assets/*` come from `ui/dist`; hashed assets use
   `Cache-Control: public, max-age=31536000, immutable`, the entry is
   `no-store`;
2. unknown non-API navigation paths fall back to `index.html` (SPA);
3. unknown `/api/*` paths stay JSON `404`, and the SSE route is untouched;
4. CSP allows Google Fonts (`fonts.googleapis.com`, `fonts.gstatic.com`); without
   network access the CSS falls back to `system-ui` / `ui-monospace`.

`UNIDASH_UI_DIR` overrides the build directory (default `<cwd>/ui/dist`). If the
directory is absent, `/` falls back to the small service page.

From the repository root:

```sh
npm run ui:install
npm run ui:build
npm run dev            # http://127.0.0.1:8787 serves the built UI
```

## Files

```
ui/
  index.html            Vite entry (theme bootstrap before paint)
  vite.config.ts        /api and /health dev proxy, base './', dist output
  src/
    main.tsx            React root + CSS entrypoint + early theme init
    App.tsx             shell: nav, topbar, banners, view switch, drawer, toast
    types.ts            DTOs copied from docs/openapi.yaml / src/core/types.ts
    css/
      base.css          design tokens (light/dark), reset, typography, utilities, shared primitives
      shell.css         header, tree, workspace tabs, taskbar, status bar, login, toast
      components.css    pmx-* panels, tables, forms, KPIs and detail views
      overlays.css      modal chrome and shared legacy controls (.btn, .input, .select)
      views.css         legacy view classes: panels, tables, chips, cards, banners, meters
      charts.css        SVG gauges, usage bars, dedup chart and resource summary layout
      pbs.css           PBS source/store management views and S3 forms
      npm.css           Nginx Proxy Manager wizards
      plugins.css       plugin manager, plugin tabs, badges and JSON views
      tabs.css          scrollable tab bar, pin controls and overflow menu
    hooks/
      useTabs.ts          tab state, LRU eviction (max 10), pinning and session persistence
      useSnapshotStore.ts  initial snapshot, SSE with reconnect, 10 s polling fallback
      useEndpoint.ts       lazy per-view endpoint with AbortController
      useTheme.ts          theme state, persistence and system-preference tracking
    lib/
      format.ts         bytes, percentages, relative time, durations
      model.ts          snapshot → view models (guests, coverage, hosts, sources)
      theme.ts          theme resolution (dark default), early bootstrap and localStorage persistence
      tabs.ts           tab types, validation, persistence and reducer (max 10 tabs)
    components/
      Sprite.tsx, ui.tsx, ReauthForm.tsx, TabBar.tsx, Overview.tsx, Guests.tsx,
      BackupCoverage.tsx, Hosts.tsx, Sources.tsx, Jobs.tsx, Retention.tsx,
      TasksAudit.tsx, GuestDrawer.tsx
      charts/           SemiGauge, UsageBar, DedupBars, PveResourceSummary
      pbs/              PbsSourceTab, PbsStoreTab, PbsS3Panel
      npm/              ProxyHostWizard, RedirectionHostWizard, StreamWizard,
                        CertificateWizard, AccessListWizard, WizardModal
      plugins/          PluginsTab (manager), PluginTab (generic renderer),
                        PluginConfigForm, format (path/format/tone helpers)
```

`ui/dist/` is generated by `npm run build`; re-run the build instead of editing
it. `.design/unidash/` is kept as a historical design sketch only; it is not
imported by the application and its old styles are not used.

## Live data

- `GET /api/v1/snapshot` is fetched immediately for the first paint.
- `GET /api/v1/events` (SSE) then supplies a full snapshot per poll. The server
  sends the current snapshot immediately, a `: ping` comment every 15 s, and has
  no `Last-Event-ID`; the client keeps the stream open and lets `EventSource`
  reconnect.
- On stream error the UI switches to polling `GET /api/v1/snapshot` every 10 s
  and says `polling 10s` in the topbar. A 40 s silence watchdog does the same.
  A successful stream event returns the label to `live`. Coming back to the tab
  forces one resync.
- Dedicated endpoints are fetched lazily when their view opens (and on manual
  Refresh). They are used only when their `generatedAt` is at least as new as
  the snapshot; otherwise the equivalent snapshot data is shown, so a failed or
  slow endpoint never blanks a page.

## Endpoint mapping

| UI need | Endpoint | Fallback |
|---|---|---|
| Full snapshot, KPI, guests, findings, tasks, health | `GET /api/v1/snapshot` | — |
| Live updates | `GET /api/v1/events` (SSE) | polling `/api/v1/snapshot` every 10 s |
| Aggregate backend status, 503 | `GET /health` (body parsed on 503 too) | snapshot `partial` + `health` |
| Source table: version, latency, checkedAt, lastOkAt, stale, ageSeconds | `GET /api/v1/sources` | `snapshot.health[source]` |
| Coverage matrix and counters | `GET /api/v1/coverage` | `snapshot.stats.coverage` + guest `backup` |
| Task list | `GET /api/v1/tasks` | `snapshot.tasks` |
| Findings | `GET /api/v1/findings` | `snapshot.findings` |
| Audit list | `GET /api/v1/audit?limit=50` | — (panel shows the error) |
| Backup jobs and per-target state | `GET /api/v1/jobs?limit=50` | — (the snapshot does not carry jobs) |
| Retention report | `GET /api/v1/retention` | — (the snapshot does not carry the aggregate) |
| Orphan snapshots | `snapshot.orphans` | `GET /api/v1/orphans` is available for direct use |
| Alert status | `GET /api/v1/alerts` | — (no secrets are returned) |
| Plugin manager catalog/installed/health/config | `GET /api/v1/plugins` | last local listing, error banner |
| Plugin catalog refresh / install / uninstall / config | `POST /api/v1/plugins/...` | error banner, no optimistic install |
| Plugin tab data and forms | `POST /api/v1/plugins/:id/tools/:tool` | per-widget error state with retry |
| Inventory subset | not called | `snapshot.resources` covers it |

## Design → API mapping

| Sketch element | API v2 field |
|---|---|
| KPI guests / running / stopped / CT / VM | `stats.guests`, `stats.running`, `stats.stopped`, `stats.ct`, `stats.vm` |
| Coverage KPI, bar and legend | `stats.coverage.{redundant,single,stale,missing}` (same in `/api/v1/coverage`) |
| Backup-storage KPI | `stats.backupUsage[]` → highest `pct`, `used`, `total`, `label` |
| Provider health card | `health[sourceId]` → `{source,type,state,configured,required,detail,version,latencyMs,checkedAt,lastOkAt,stale,ageSeconds}` |
| Guest row | `resources[]` with `kind ∈ {ct,vm}`, `template !== true`; `uid`, `vmid`, `name`, `status`, `node`, `stale` |
| Guest role / ports / notes | `overlay.{role,ports,notes}` |
| "Tailscale" column (old sketch) | `overlay.addresses[]` → `{label,value}`; no `tailscale` field exists |
| Coverage chip | `backup.state` (`redundant/single/stale/missing`) |
| Last copy | `backup.newestAt` (epoch ms) |
| Domains column | `backup.domains.length` |
| Per-source copies | `backup.sources[]` → `{key,label,failureDomain,copies,lastAt,fresh}` |
| Guest drawer resources | `cpu`/`mem`/`disk` `{used,max}`, `uptime`, `guestUid` |
| Findings list | `findings[]` → `{id,code,severity,title,text,params,refs}`; `refs` are resource `uid`s |
| Finding severity badge | `severity` ∈ `critical,high,medium,low,info` |
| Recent tasks / task table | `tasks[]` → `{id,provider,sourceType,type,status,startedAt,endedAt,user,vmid,summary}` |
| Audit list | `GET /api/v1/audit` → `{ts,actor,action,target,result,detail}` |
| Hosts cards | `resources[]` `kind ∈ {node,host}` + `health[source]`; PBS card from health + its datastores |
| Datastore table | `resources[]` `kind === 'datastore'` → `name`, `source`, `sourceType`, `content`, `disk` |
| Backup usage panel | `stats.backupUsage[]` |
| Containers table | `resources[]` `kind === 'container'` → `name`, `status`, `node`, `source`, `tags` (image tag is `tags[0]`) |
| Topbar "live" label | stream mode + `generatedAt` + `partial` |
| Banners | `partial`, `health[].stale/state`, `/health` 503, `schemaVersion !== 2`, zero sources, transport error |
| Schema tag | `schemaVersion` (2) |

## Gaps and deliberate removals

The old sketch described an earlier API. These parts were removed or derived,
not faked:

| Old sketch | Now |
|---|---|
| `backup.state` = `both / pbs-only / local-only / none` | v2 already returns `redundant / single / stale / missing`; no client mapping |
| `stats.pbsUsed` / `stats.pbsTotal` | `stats.backupUsage[]` (one entry per backup datastore, N PBS) |
| Health keyed `pve` / `pbs` / `vps` | keyed by source id (`pve-lab`, `pbs-lab`, `host-a`, …), any number of sources |
| "VPS rp" page: NPM proxy hosts, docker CPU/RAM/ports, restart/reboot, "Run probe" | NPM/endpoint data and "Run probe" are not in v2. The page is now "Hosts" (N nodes/hosts) plus a Containers table with name, state, source, host and tags; opening a container shows Start/Stop/Restart when the host grants write capability |
| `overlay.tailscale` | `overlay.addresses[]` |
| Hardcoded IPs, hostnames, disk sizes, sample tasks | all removed; every value comes from the snapshot |
| Freshness thresholds `maxAgeDays` / `minFailureDomains` | backend config only, not in the payload. The UI states this instead of printing "7 days / 2 domains" |
| PBS retention, prune schedule, guest state history | Retention, datastore usage and orphans are rendered from `/api/v1/retention`; prune schedule and guest history are not in schema v2. |
| Per-container CPU, RAM, ports, public endpoints | not in schema v2; containers show name, state, host, tags |

## Runtime states

- **Loading**: skeleton KPI cards and table placeholders while the first
  snapshot is in flight.
- **No provider configured**: info banner and empty states, with the real config
  path `config/unidash.json`.
- **Partial / stale**: warning banner listing affected sources with age, plus a
  `stale` badge on affected rows and source cards.
- **503 from `/health`**: danger banner, but the snapshot keeps rendering
  (`/health` is parsed even on 503).
- **Network error / 500**: explicit "cannot load" banner with the actual error
  and a Retry button; if a snapshot already exists the last one stays visible
  and is labelled with its timestamp.
- **Schema mismatch**: danger banner when `schemaVersion !== 2`.
- **SSE unavailable**: info banner + `polling 10s` indicator; recovery is
  automatic.

## Notes

- No mock data and no simulated actions. Guest and container write controls are
  real: they call `POST /api/v1/actions`, show the server dry-run, require the
  one-time token, then poll the action to its final state.
- Implemented in the UI: guest Start/Shutdown/Force stop, Backup now, Verify on
  PBS; container Start/Stop/Restart. Read-only sources keep the buttons
  disabled with the capability reason as tooltip.
- Phase 3 job creation/confirmation remains API-only: this UI displays jobs but
  has no job-creation form yet. `pbs-forget` is API-only because it is
  destructive. It never fakes a write.
- Phase 4 alert status is read-only in the Sources view; no secret or webhook
  URL is rendered.
- The theme follows the system preference on first visit, remembers the choice
  in `localStorage`, and falls back to in-memory when storage is blocked.
