# unidash — dashboard sketch notes

A working, navigable sketch of the phase 5 UI described in `PLAN.md`. It is not the final design: layout, columns and open questions are still meant to be challenged.

## What this is

- **Source read-only:** the `unidash` repository was inspected only; nothing in the original project was modified.
- **Entry point:** `index.html`, a single file with no build step or runtime dependency. Open it directly in a browser.
- **Fidelity:** structural sketch. Real sample data, real navigation, real filters and a guest detail drawer, but no final visual polish and no backend connection.
- **Sample data:** taken from the reference instance in `docs/INFRA-FATTI.md` (19 guests, 2 stopped, 4 with no copy, PBS at 46%). It is an example instance, not live data.

## Views

| View | Content |
|---|---|
| Overview | KPI strip (guests, redundant coverage, missing backups, PBS usage), provider health, coverage split, storage meters, findings, recent tasks |
| Guests | Search, type/state filters, coverage chips, guest table, detail drawer with role, ports, Tailscale, resources, backup state and overlay notes |
| Backup coverage | State counters (redundant / single / stale / missing), definitions, per-guest matrix (PBS copies, local copies, last copy, domains), state filter |
| Hosts | PVE, PBS and `rp` cards, PVE storage table, PBS datastore, link to the VPS page |
| VPS rp | Host identity, resource KPIs, container table with gated actions, capability list, public endpoints with live/dead results |
| Tasks & audit | Filterable task table (all / errors / PVE / PBS) and the append-only audit list |

## Sketch decisions

- **Direction:** operational console with light glass panels, cool neutral ground, a single blue accent (`#1856FF` primary, `#4F8CFF` accent) and Plus Jakarta Sans for text, JetBrains Mono for data. Motion is limited to view/row entrances and state feedback (150–280 ms), with `prefers-reduced-motion` support.
- **Dark mode:** a topbar toggle re-themes every surface (panels, tables, chips, drawer, toast), follows the system preference on first visit, remembers the choice in local storage and falls back to in-memory when storage is unavailable.
- **Mobile:** below 1024 px the sidebar becomes a sticky, horizontally scrollable ribbon with just the logo; below 860 px tables become labelled cards, controls use 44 px touch targets, inputs use 16 px to avoid iOS focus zoom, and safe-area insets keep the bar, drawer and toast clear of notches.
- **VPS page:** the host summary, containers and public endpoints are split into read-only information and a capability list. Restart and reboot are shown as locked, because phase 1 has no write path; only "Run probe" is interactive and it is explicitly simulated.
- **Undecided areas** are marked with dashed "To define" blocks instead of being invented: guest state history (PLAN open question 4), PBS retention presentation (open question 2), the remaining VPS container rows (phase 3).
- **Coverage model follows PLAN v2:** `missing → stale → single → redundant`, `maxAgeDays 7`, `minFailureDomains 2`. The current API still returns `both / pbs-only / local-only / none`, so the UI layer will need a mapping (see below).
- **Read-only:** there are no write actions. Buttons switch views or filters, toggle the theme, or show a simulated status message; nothing sends a command to a host.

## Contract mapping to confirm

| PLAN v2 state | Current `BackupState.state` |
|---|---|
| `redundant` | `both` |
| `single` | `pbs-only`, `local-only` |
| `missing` | `none` |
| `stale` | not in the current enum; requires the freshness check in phase 1b |

Other v2 fields the sketch assumes: `source` + `sourceType`, health per instance, `partial`, `stale`, `ageSeconds`, and findings with stable `code` + `params`.

## Data caveats

- The guest count (19) and numbers match the reference instance; the copy counts, last-copy dates, CPU/RAM figures and task/audit rows are plausible sample values, not measured output.
- Five guests appear as `single` because the documented local job on `hdd2` does not include 101, 108, 113, 117 and 120. The report text mentions four; the difference comes from 108, which is in the PBS job but not the local one.
- 102 and 110 are shown as `stale` (last copy 8 November) so the sketch can show that state; the report calls them stopped rather than uncovered.
- On the VPS page, `nginx-proxy-manager` and `uptime-kuma` are documented; the other four container rows are sample entries to show the table layout. CPU, RAM and uptime values there are illustrative.
- The public endpoints table reuses the report's proxy hosts (8 live, 2 dead); reading it live depends on the NPM API planned for phase 2.

## Next steps toward the full design

1. Confirm the coverage enum mapping and add `stale` to the backend.
2. Decide the columns and default sort of the guest table, and whether grouping by role or node helps.
3. Choose how retention is shown (computed days covered vs declared config).
4. Wire the page to `/api/v1/snapshot` with a real SSE connection and replace the sample seed.
5. Only then raise fidelity: final type scale, panel treatment, empty and error states for a disconnected provider.
6. Check the mobile layout on a real phone; the breakpoints sit at 360, 480, 860 and 1024 px, but were not measured on a device here.
