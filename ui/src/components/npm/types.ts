export type NpmKind =
  | 'proxy-hosts'
  | 'redirection-hosts'
  | 'streams'
  | 'certificates'
  | 'access-lists';

export interface NpmStatus {
  configured: boolean;
  writeEnabled: boolean;
  url: string | null;
}

export type NpmRecord = Record<string, unknown>;

export interface RelatedLists {
  accessLists: NpmRecord[];
  certificates: NpmRecord[];
}

export interface NpmWizardProps {
  initial: NpmRecord | null;
  related: RelatedLists;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (payload: NpmRecord) => void;
}

export interface NewCertState {
  email: string;
  agree: boolean;
  dnsChallenge: boolean;
  dnsProvider: string;
  dnsCredentials: string;
}

export interface NewCertErrors {
  email?: string;
  agree?: string;
  dnsChallenge?: string;
  dnsProvider?: string;
}

export function asRecord(value: unknown): NpmRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as NpmRecord)
    : {};
}

export function asRecordArray(value: unknown): NpmRecord[] {
  return Array.isArray(value)
    ? value.map(asRecord).filter((record) => Object.keys(record).length > 0)
    : [];
}

export function str(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return fallback;
}

export function num(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

export function bool(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export function strArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

export function emptyNewCert(): NewCertState {
  return {
    email: '',
    agree: false,
    dnsChallenge: false,
    dnsProvider: '',
    dnsCredentials: '',
  };
}

const SERVER_MANAGED_KEYS = new Set([
  'id',
  'created_on',
  'modified_on',
  'owner_user_id',
  'owner',
  'is_deleted',
  'certificate',
  'access_list',
  'proxy_hosts',
  'redirection_hosts',
  'streams',
  'dead_hosts',
  'proxy_host_count',
  'expires_on',
  'hint',
  'items',
  'clients',
]);

/**
 * Keep every writable field from a fetched object (locations, trust_forwarded_proto,
 * meta, custom fields...) while dropping NPM's server-managed / read-only properties.
 * This lets PUT requests merge edits onto the full object without losing hidden fields,
 * without tripping NPM's additionalProperties: false request schemas.
 */
export function cleanBase(raw: NpmRecord): NpmRecord {
  const out: NpmRecord = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!SERVER_MANAGED_KEYS.has(key)) out[key] = value;
  }
  return out;
}

export function certificateIdValue(value: unknown): number | 'new' {
  if (value === 'new') return 'new';
  const id = num(value, 0);
  return id > 0 ? id : 0;
}

export function certificateLabel(raw: unknown): string {
  const record = asRecord(raw);
  const niceName = str(record.nice_name).trim();
  const domains = strArray(record.domain_names).join(', ');
  const base = niceName || domains || `Certificate #${str(record.id, '?')}`;
  const provider = str(record.provider).trim();
  return provider ? `${base} (${provider})` : base;
}

export function accessListLabel(raw: unknown): string {
  const record = asRecord(raw);
  const name = str(record.name).trim();
  return name || `Access List #${str(record.id, '?')}`;
}

export function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

const DOMAIN_RE = /^[^&| @!#%^();:/\\}{=+?<>,~`'"\s]+$/;

export function domainError(value: string): string | null {
  const domain = value.trim();
  if (!domain) return 'Domain name is required.';
  if (!DOMAIN_RE.test(domain)) {
    return 'Use a hostname only (no scheme, path, spaces or special characters).';
  }
  if (domain.startsWith('.') || domain.endsWith('.') || domain.includes('..')) {
    return 'Enter a valid hostname.';
  }
  return null;
}

export function domainsError(domains: string[]): string | undefined {
  const trimmed = domains.map((domain) => domain.trim());
  if (trimmed.every((domain) => domain === '')) return 'Add at least one domain name.';
  if (trimmed.some((domain) => domain === '')) return 'Fill in or remove empty domain rows.';
  const seen = new Set<string>();
  for (const domain of trimmed) {
    const error = domainError(domain);
    if (error) return error;
    const key = domain.toLowerCase();
    if (seen.has(key)) return 'Domain names must be unique.';
    seen.add(key);
  }
  return undefined;
}

export function cleanDomains(domains: string[]): string[] {
  return domains.map((domain) => domain.trim()).filter(Boolean);
}

export function portError(value: string, label = 'Port'): string | null {
  const trimmed = value.trim();
  if (!trimmed) return `${label} is required.`;
  if (!/^\d+$/.test(trimmed)) return `${label} must be a whole number between 1 and 65535.`;
  const port = Number(trimmed);
  if (port < 1 || port > 65535) return `${label} must be between 1 and 65535.`;
  return null;
}

const FORWARD_HOST_RE = /^[^\s;{}"'#\\$]+(?:\/[^\s;{}"'#\\]*)?$/;

export function forwardHostError(value: string): string | null {
  const host = value.trim();
  if (!host) return 'Forward hostname or IP address is required.';
  if (!FORWARD_HOST_RE.test(host)) {
    return 'Enter a hostname or IP address without spaces or special characters.';
  }
  return null;
}

const STREAM_HOST_RE = /^[^\s;{}"'#\\/]+$/;

export function streamHostError(value: string): string | null {
  const host = value.trim();
  if (!host) return 'Forwarding hostname or IP address is required.';
  if (!STREAM_HOST_RE.test(host)) {
    return 'Enter a hostname or IP address without spaces or slashes.';
  }
  return null;
}

const FORWARD_DOMAIN_RE = /^[^\s;{}"'#\\/]+$/;

export function forwardDomainError(value: string): string | null {
  const domain = value.trim();
  if (!domain) return 'Forward domain name is required.';
  if (!FORWARD_DOMAIN_RE.test(domain)) {
    return 'Enter a domain name only (no scheme, path or spaces).';
  }
  return null;
}

export function validateNewCertificate(
  state: NewCertState,
  domains: string[],
): NewCertErrors {
  const errors: NewCertErrors = {};
  const email = state.email.trim();
  if (!email) errors.email = "Let's Encrypt email is required.";
  else if (!isValidEmail(email)) errors.email = 'Enter a valid email address.';
  if (!state.agree) errors.agree = "You must agree to Let's Encrypt's Terms of Service.";
  if (!state.dnsChallenge && domains.some((domain) => domain.trim().startsWith('*.'))) {
    errors.dnsChallenge = 'Wildcard domains require a DNS challenge.';
  }
  if (state.dnsChallenge && !state.dnsProvider.trim()) {
    errors.dnsProvider = 'DNS provider is required when DNS challenge is enabled.';
  }
  return errors;
}

export function applyNewCertMeta(base: NpmRecord, state: NewCertState): NpmRecord {
  const meta: NpmRecord = {
    ...asRecord(base.meta),
    letsencrypt_email: state.email.trim(),
    letsencrypt_agree: state.agree,
    dns_challenge: state.dnsChallenge,
  };
  if (state.dnsChallenge) {
    if (state.dnsProvider.trim()) meta.dns_provider = state.dnsProvider.trim();
    if (state.dnsCredentials.trim()) meta.dns_provider_credentials = state.dnsCredentials;
  } else {
    delete meta.dns_provider;
    delete meta.dns_provider_credentials;
  }
  return meta;
}
