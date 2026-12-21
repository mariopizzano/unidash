# Instance documentation

Product documentation lives in `docs/`. Real instance data — IPs, domains, job
schedules, backup targets, overlay notes, runbooks — must **not** be committed.

Put it in `docs/instance/`, which is gitignored:

```
docs/instance/
  INFRA.md          hosts, versions, IPs, storage, jobs
  DEPLOY.md         runbook for this specific installation
  overlay.json      real overlay (or keep it in /etc/unidash/overlay.json)
```

This keeps the repository safe to publish and the examples free of private
details. The files can still be versioned in a separate private repository.

## What to record

| Topic | Example |
|---|---|
| Hosts | PVE cluster name, PBS hostname, Linux hosts |
| Versions | PVE 9.x, PBS 4.x, distro |
| Networks | LAN, tailnet, public entry points |
| Storage | pool name, size, content |
| Backup jobs | schedule, mode, targets, exclusions |
| Coverage decisions | which PBS datastore belongs to which cluster |
| Failure domains | which storages share a physical disk |
| Overlay | role, ports, addresses, notes per guest |
| Secrets | location only, never the value |

## Sanitized example

```markdown
# Instance example

| Host | Role | Notes |
|---|---|---|
| pve-a.example | PVE 9.x | 2 nodes, ZFS mirror |
| pbs-a.example | PBS 4.x | datastore `local` |
| host-a.example | Linux | Docker workloads |

Backup links:
- pve-a → pbs-a/local
- pve-a → pve-a/hdd2 (local)

Failure domains:
- pbs-a/local → pbs-host-a
- pve-a/hdd2 → pve-host-a

Guest 101: example application, ports 80/22, address 10.0.0.10.
```

## First run

```bash
mkdir -p docs/instance
cp docs/INSTANCE.example.md docs/instance/README.md
# write the real data; it stays out of git
```
