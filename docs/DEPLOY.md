# Deployment

Supported targets: Docker, systemd on a VM/LXC, or bare metal. Node ≥ 22 is
the only runtime requirement; `ssh` is needed only for `ssh-host` providers.

## 1. Configuration

Create `/etc/unidash/unidash.json` from `config/unidash.example.json` and
`/etc/unidash/overlay.json` from `config/overlay.example.json` (optional).

Secrets go in `/etc/unidash/env`, mode 0600:

```bash
install -d -m 700 -o root -g root /etc/unidash
install -m 600 -o root -g root /dev/stdin /etc/unidash/env <<'EOF'
PVE_LAB_TOKEN_ID=dashboard@pve!ro
PVE_LAB_SECRET=...
PBS_LAB_TOKEN_ID=dashboard@pbs!ro
PBS_LAB_SECRET=...
EOF
```

The config file references these names through `tokenEnv`/`secretEnv`.
`npm run probe -- --print-config` shows the effective config with the secrets
redacted.

## 2. Tokens

### PVE

```bash
pveum user add dashboard@pve --comment "unidash read-only"
pveum user token add dashboard@pve ro --privsep 1
pveum acl modify / --tokens 'dashboard@pve!ro' --roles PVEAuditor
```

With `privsep=1` the role goes to the **token**, not the user: granting it to
the user only is the classic mistake.

`PVEAuditor` covers `/cluster/resources`, `/nodes/*/tasks`, `/storage` and
`/nodes/*/storage/*/content`. If `/cluster/backup` returns 403 (needed in phase
3), add a minimal role:

```bash
pveum role add UnidashAudit -privs "Sys.Audit Datastore.Audit VM.Audit VM.Monitor"
pveum acl modify / --tokens 'dashboard@pve!ro' --roles UnidashAudit
```

### PBS

```bash
proxmox-backup-manager user create dashboard@pbs --comment "unidash read-only"
proxmox-backup-manager user generate-token dashboard@pbs ro
proxmox-backup-manager acl update / --auth-id 'dashboard@pbs!ro' --role Audit
```

`Audit` (Sys.Audit + Datastore.Audit) is enough to read datastore usage and
snapshot metadata; `DatastoreAudit` alone may not cover `/status/datastore-usage`.

> PBS and PVE do not use the same Authorization header:
> - PVE: `Authorization: PVEAPIToken=<user>@<realm>!<token>=<secret>`
> - PBS: `Authorization: PBSAPIToken=<user>@<realm>!<token>:<secret>`
>
> The colon/equals difference is a common cause of a bare `401`.

## 2b. Read-write token for actions (optional)

Actions are disabled without a separate rw token. Keep the read-only token as
the default for inventory.

PVE, least privilege:

```bash
pveum role add UnidashActions -privs "VM.Backup VM.PowerMgmt Datastore.AllocateSpace"
pveum user add dashboard-rw@pve --comment "unidash actions"
pveum user token add dashboard-rw@pve rw --privsep 1
pveum acl modify / --users 'dashboard-rw@pve' --roles UnidashActions
pveum acl modify / --tokens 'dashboard-rw@pve!rw' --roles UnidashActions
```

> With `privsep=1` the token has its own privileges: grant the role to **both**
> the user and the token, otherwise `/access/permissions` returns `{}` and
> every capability stays denied.

PBS, for `pbs-verify` and `pbs-forget`: grant `Datastore.Verify` and, only if
you need deletions, `Datastore.Modify` or `Datastore.Prune` on the target
datastore (use a role that contains them):

```bash
proxmox-backup-manager user generate-token dashboard@pbs rw
proxmox-backup-manager acl update /datastore/local --auth-id 'dashboard@pbs!rw' --role DatastoreAdmin
```

`DatastoreAdmin` is the simple option; a custom role with only
`Datastore.Verify` (and `Datastore.Audit` if desired) is tighter.

Reference the tokens from the instance config:

```json
{
  "rwTokenEnv": "PVE_LAB_RW_TOKEN_ID",
  "rwSecretEnv": "PVE_LAB_RW_SECRET"
}
```

Both values must be present; otherwise the instance stays read-only. Then
verify:

```bash
curl -s http://127.0.0.1:8787/api/v1/capabilities | jq .
```

## 3. Host agent (optional)

Copy `deploy/unidash-agent.sh` to the host, install `jq`, and restrict the key:

```bash
apt install -y jq
install -m 755 unidash-agent.sh /usr/local/bin/unidash-agent
```

`/home/<user>/.ssh/authorized_keys`:

```
restrict,no-pty,no-port-forwarding,no-agent-forwarding,command="/usr/local/bin/unidash-agent" ssh-ed25519 AAAA... unidash
```

That forced command makes the host read-only. To enable
`docker-start`/`docker-stop`/`docker-restart`, the key must also be allowed to
run the `docker` CLI (use a dedicated key or user in the `docker` group, and do
not pin a forced command). The container name is validated and never comes from
arbitrary shell input.

Test:

```bash
ssh -i /etc/unidash/ssh/id_ed25519 user@host /usr/local/bin/unidash-agent | jq .
```

## 4. Docker

```bash
cp config/unidash.example.json config/unidash.json
cp .env.example .env
# edit config/unidash.json and .env
docker compose up -d --build
docker compose logs -f
```

The image builds both the backend and the React UI (`ui/dist`); the UI is
served at `/`.

`docker-compose.yml` binds `127.0.0.1:8787` by default, uses a read-only
rootfs, drops capabilities and persists `/data` in a named volume. The `config/`
directory is mounted read-only; the SSH key directory can be mounted at
`/etc/unidash/ssh`.

Health check:

```bash
curl -s http://127.0.0.1:8787/health | jq .
```

## 5. systemd

```bash
useradd --system --home /opt/unidash --shell /usr/sbin/nologin unidash
install -d -o unidash -g unidash /opt/unidash /var/lib/unidash
install -d -m 700 -o root -g root /etc/unidash

# code: git clone or rsync, then
cd /opt/unidash
npm ci
npm run build

# UI (optional, served at / when present)
npm --prefix ui ci
npm --prefix ui run build

cp deploy/unidash.service /etc/systemd/system/unidash.service
systemctl daemon-reload
systemctl enable --now unidash
systemctl status unidash
journalctl -u unidash -f
```

The unit uses `UNIDASH_CONFIG=/etc/unidash/unidash.json` and
`ReadWritePaths=/var/lib/unidash`. It does not depend on Tailscale.

### Binding to a tailnet IP

If `server.host` is a Tailscale IP, the address must exist before the bind.
Add a drop-in instead of editing the unit:

```ini
# /etc/systemd/system/unidash.service.d/tailscale.conf
[Unit]
After=tailscaled.service
Wants=tailscaled.service

[Service]
ExecStartPre=/bin/sh -c 'for i in $(seq 1 30); do ip -4 addr show tailscale0 2>/dev/null | grep -q "inet 100\\." && exit 0; sleep 2; done; exit 1'
```

## 6. LXC

A minimal Debian/Ubuntu container works:

```bash
pct create <id> local:vztmpl/debian-13-standard_*.tar.zst \
  --hostname unidash --cores 1 --memory 512 \
  --rootfs <storage>:4 --unprivileged 1 --features nesting=1 \
  --net0 name=eth0,bridge=vmbr0,ip=dhcp --onboot 1 --start 1
```

Install Node 22, then follow the systemd section. No ports need to be opened
on the LAN if the bind address is a tailnet IP.

## 7. Network and TLS

- Default bind is `127.0.0.1`: use an SSH tunnel, Tailscale, or a reverse proxy.
- There is no application login. Do not expose unidash directly to the
  Internet; put Cloudflare Access, Authelia or similar in front if needed.
- For self-signed PVE/PBS certificates prefer `caFile` per instance:

```bash
openssl s_client -connect pve.example:8006 -showcerts </dev/null 2>/dev/null \
  | openssl x509 -outform PEM > /etc/unidash/pve-ca.pem
```

Then set `"caFile": "/etc/unidash/pve-ca.pem"` and keep `insecureTls: false`.

## 8. Verification

```bash
curl -s http://127.0.0.1:8787/health | jq .
curl -s http://127.0.0.1:8787/api/v1/sources | jq .
curl -s http://127.0.0.1:8787/api/v1/coverage | jq '{total,redundant,single,stale,missing}'
curl -s http://127.0.0.1:8787/api/v1/snapshot | jq '.stats'
curl -N http://127.0.0.1:8787/api/v1/events
```

Expected with a healthy setup: `health.status = "ok"`,
`partial = false`, every configured source `state = "ok"`.

## 9. Rollback

```bash
systemctl disable --now unidash
# remove /etc/unidash, /var/lib/unidash, /opt/unidash
```

PVE: remove the token and user.
PBS: remove the token and user.
Host: remove the `authorized_keys` line and the agent.

## 10. Backups

Add the unidash host/container to a PBS job **before** it stores useful data
(audit log, configuration). The dashboard that reports missing backups should
not be one of them.
