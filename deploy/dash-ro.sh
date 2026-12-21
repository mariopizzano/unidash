#!/usr/bin/env bash
# /usr/local/bin/dash-ro
#
# LEGACY entry point kept for existing forced-command installations.
# New installations should use deploy/unidash-agent.sh instead.
#
# Read-only endpoint for unidash on a Linux host.
# The only command accepted by authorized_keys (restrict,no-pty,...).
# No user input: only an internal command name.
#
# Output: JSON on stdout, stable shape.
# Dependencies: bash, jq, coreutils; docker and systemd optional.
set -euo pipefail

if ! command -v jq >/dev/null 2>&1; then
  echo '{"error":"jq is not installed: install it with your package manager"}' >&2
  exit 70
fi

hostname_value=$(hostname 2>/dev/null || echo unknown)
uptime_seconds=$(cut -d. -f1 /proc/uptime 2>/dev/null || echo 0)
load_csv=$(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null | tr ' ' ',' || true)
load_csv=${load_csv:-0,0,0}

mem_total=0
mem_available=0
if [ -r /proc/meminfo ]; then
  mem_total=$(( $(awk '/^MemTotal:/{print $2}' /proc/meminfo) * 1024 ))
  mem_available=$(( $(awk '/^MemAvailable:/{print $2}' /proc/meminfo) * 1024 ))
fi

disk_total=$(df -B1 --output=size / 2>/dev/null | tail -1 | tr -d ' ' || true)
disk_used=$(df -B1 --output=used / 2>/dev/null | tail -1 | tr -d ' ' || true)
disk_total=${disk_total:-0}
disk_used=${disk_used:-0}

failed_units=0
if command -v systemctl >/dev/null 2>&1; then
  failed_units=$(systemctl --failed --no-legend --plain 2>/dev/null | wc -l | tr -d ' ' || true)
  failed_units=${failed_units:-0}
fi

containers='[]'
if command -v docker >/dev/null 2>&1; then
  containers=$(docker ps -a --format '{{json .}}' 2>/dev/null \
    | jq -s '[.[] | {name: .Names, image: .Image, state: .State, status: .Status}]' 2>/dev/null \
    || echo '[]')
fi

jq -n \
  --arg hostname "$hostname_value" \
  --argjson uptimeSeconds "${uptime_seconds:-0}" \
  --argjson load "[$load_csv]" \
  --argjson memTotal "$mem_total" \
  --argjson memAvailable "$mem_available" \
  --argjson diskTotal "$disk_total" \
  --argjson diskUsed "$disk_used" \
  --argjson failedUnits "$failed_units" \
  --argjson containers "$containers" \
  '{
    hostname: $hostname,
    uptimeSeconds: $uptimeSeconds,
    load: $load,
    mem: { total: $memTotal, available: $memAvailable },
    disk: { total: $diskTotal, used: $diskUsed },
    failedUnits: $failedUnits,
    systemd: { failed: $failedUnits },
    containers: $containers
  }'
