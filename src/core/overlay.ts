import { readFileSync } from 'node:fs';
import type { Address, GuestOverlay, Resource } from './types.js';
import type { Logger } from './logger.js';

export interface OverlayResolver {
  resolve(resource: Resource): GuestOverlay | undefined;
}

export interface OverlayOptions {
  /** bare vmid keys are only safe with a single PVE instance */
  acceptBareVmid?: boolean;
}

const INSTANCE_VMID = /^[a-z0-9][a-z0-9-]*:(\d+)$/;

class EmptyOverlay implements OverlayResolver {
  resolve(): undefined {
    return undefined;
  }
}

/**
 * The PVE API does not know roles, application ports or notes. The overlay is a
 * JSON file outside the repository that enriches the inventory.
 *
 * Accepted keys, in priority order:
 * - full uid:   "pve:pve-lab/ct/101"
 * - guest uid:  "guest:<pve-guest-uid>" (stable across restores)
 * - instance:   "pve-lab:101"
 * - bare vmid:  "101" (only with a single PVE instance)
 */
export function loadOverlay(
  path: string,
  log: Logger,
  options: OverlayOptions = {},
): OverlayResolver {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    log.warn('overlay missing, inventory stays unenriched', { path });
    return new EmptyOverlay();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    log.error('overlay is not valid JSON, ignored', { path, error: e });
    return new EmptyOverlay();
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    log.error('overlay must be an object { "<key>": {...} }', { path });
    return new EmptyOverlay();
  }

  const byUid = new Map<string, GuestOverlay>();
  const byGuestUid = new Map<string, GuestOverlay>();
  const byInstanceVmid = new Map<string, GuestOverlay>();
  const byVmid = new Map<number, GuestOverlay>();

  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue;
    const overlay = normalizeOverlay(value as Record<string, unknown>);

    if (key.startsWith('guest:')) {
      byGuestUid.set(key.slice('guest:'.length), overlay);
      continue;
    }
    if (key.includes('/')) {
      byUid.set(key, overlay);
      continue;
    }

    const instanceMatch = INSTANCE_VMID.exec(key);
    if (instanceMatch) {
      byInstanceVmid.set(key, overlay);
      continue;
    }

    if (/^\d+$/.test(key)) {
      if (options.acceptBareVmid === false) {
        log.warn('overlay: bare vmid key ignored with multiple PVE instances', { key });
        continue;
      }
      byVmid.set(Number(key), overlay);
      continue;
    }

    log.warn('overlay: unsupported key ignored', { key });
  }

  log.info('overlay loaded', {
    path,
    byUid: byUid.size,
    byGuestUid: byGuestUid.size,
    byInstanceVmid: byInstanceVmid.size,
    byVmid: byVmid.size,
  });

  return {
    resolve(resource: Resource): GuestOverlay | undefined {
      const uid = byUid.get(resource.uid);
      if (uid) return uid;

      if (resource.guestUid) {
        const guest = byGuestUid.get(resource.guestUid);
        if (guest) return guest;
      }

      if (resource.vmid !== undefined) {
        const instance = byInstanceVmid.get(`${resource.source}:${resource.vmid}`);
        if (instance) return instance;
        return byVmid.get(resource.vmid);
      }

      return undefined;
    },
  };
}

function normalizeOverlay(raw: Record<string, unknown>): GuestOverlay {
  const out: GuestOverlay = {};

  if (typeof raw.role === 'string' && raw.role.trim()) out.role = raw.role.trim();
  if (typeof raw.notes === 'string' && raw.notes.trim()) out.notes = raw.notes.trim();
  if (typeof raw.managed === 'boolean') out.managed = raw.managed;

  if (Array.isArray(raw.ports)) {
    out.ports = raw.ports.filter((p): p is string => typeof p === 'string' && p.length > 0);
  }

  const addresses = normalizeAddresses(raw.addresses);
  if (addresses.length > 0) out.addresses = addresses;

  // Legacy compatibility: overlay.tailscale became a generic address.
  if (typeof raw.tailscale === 'string' && raw.tailscale.trim()) {
    out.addresses = [...(out.addresses ?? []), { label: 'tailscale', value: raw.tailscale.trim() }];
  }

  return out;
}

function normalizeAddresses(value: unknown): Address[] {
  if (!Array.isArray(value)) return [];
  const out: Address[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.length > 0) {
      out.push({ label: 'address', value: item });
      continue;
    }
    if (typeof item !== 'object' || item === null) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.value !== 'string' || record.value.length === 0) continue;
    out.push({
      label: typeof record.label === 'string' && record.label ? record.label : 'address',
      value: record.value,
    });
  }
  return out;
}
