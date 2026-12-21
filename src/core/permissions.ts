/** Map of ACL path => privilege => propagate flag, as returned by Proxmox. */
export type PermissionMap = Record<string, Record<string, number | boolean>>;

function normalize(path: string): string {
  const trimmed = path.replace(/\/+$/, '');
  return trimmed.length === 0 ? '/' : trimmed;
}

function candidates(path: string): string[] {
  const normalized = normalize(path);
  if (normalized === '/') return ['/'];
  const segments = normalized.split('/').filter(Boolean);
  const out = ['/'];
  for (let i = 1; i <= segments.length; i += 1) {
    out.push(`/${segments.slice(0, i).join('/')}`);
  }
  return out;
}

/**
 * Checks an effective Proxmox permission at a path.
 *
 * A privilege granted on a parent path applies to children only when its
 * propagate flag is truthy. An exact grant applies regardless of propagate.
 * An exact zero is not a grant.
 */
export function hasPrivilege(perms: PermissionMap, path: string, privilege: string): boolean {
  const normalized = normalize(path);
  for (const candidate of candidates(normalized)) {
    const entry = perms[candidate];
    if (!entry) continue;
    const value = entry[privilege];
    if (value === undefined || value === null) continue;
    if (candidate === normalized) return Boolean(value);
    if (value) return true;
  }
  return false;
}

/** True if the privilege is granted anywhere under the prefix (included). */
export function hasAnyPrivilege(perms: PermissionMap, prefix: string, privilege: string): boolean {
  const normalized = normalize(prefix);
  if (hasPrivilege(perms, normalized, privilege)) return true;
  return Object.keys(perms).some(
    (path) => path.startsWith(`${normalized}/`) && hasPrivilege(perms, path, privilege),
  );
}
