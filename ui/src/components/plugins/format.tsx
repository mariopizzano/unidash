import type { PluginUiFormat } from '../../types';

export type PluginTone = 'ok' | 'warn' | 'danger' | 'idle';

const TONES: readonly PluginTone[] = ['ok', 'warn', 'danger', 'idle'];

export function pluginPath(value: unknown, path: string | undefined): unknown {
  if (!path || path.trim() === '') return value;
  let current: unknown = value;
  for (const part of path.split('.')) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const index = Number(part);
      if (!Number.isInteger(index)) return undefined;
      current = current[index];
      continue;
    }
    if (typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function toneFrom(value: unknown, toneMap: Record<string, string> | undefined): PluginTone | undefined {
  if (!toneMap) return undefined;
  const mapped = toneMap[String(value)] ?? toneMap[String(value).toLowerCase()];
  return mapped && (TONES as readonly string[]).includes(mapped) ? (mapped as PluginTone) : undefined;
}

export function valueTone(
  value: unknown,
  toneMap?: Record<string, string>,
  fallback?: PluginTone,
): PluginTone | undefined {
  return toneFrom(value, toneMap) ?? fallback;
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let n = Math.abs(value);
  let unit = 0;
  while (n >= 1024 && unit < units.length - 1) {
    n /= 1024;
    unit += 1;
  }
  const sign = value < 0 ? '-' : '';
  const digits = unit === 0 ? 0 : n >= 100 ? 0 : n >= 10 ? 1 : 2;
  return `${sign}${n.toFixed(digits)} ${units[unit]}`;
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return '—';
  const total = Math.max(0, Math.round(seconds));
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m`;
  return `${total}s`;
}

export function formatPluginValue(value: unknown, format?: PluginUiFormat): string {
  if (value === null || value === undefined || value === '') return '—';
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (item === null || item === undefined) return '';
        if (typeof item === 'object') {
          const rec = item as Record<string, unknown>;
          return String(rec.alias ?? rec.name ?? rec.email ?? JSON.stringify(rec));
        }
        return String(item);
      })
      .filter((item) => item.length > 0)
      .join(', ') || '—';
  }
  if (typeof value === 'object') return JSON.stringify(value);
  if (format === 'badge' || format === 'text' || format === 'code' || format === undefined) {
    return String(value);
  }
  const numeric = typeof value === 'number' ? value : Number(value);
  switch (format) {
    case 'number':
      return Number.isFinite(numeric) ? numeric.toLocaleString(undefined, { maximumFractionDigits: 2 }) : String(value);
    case 'bytes':
      return Number.isFinite(numeric) ? formatBytes(numeric) : String(value);
    case 'percent':
      return Number.isFinite(numeric) ? `${(numeric * 100).toFixed(1)}%` : String(value);
    case 'duration':
      return Number.isFinite(numeric) ? formatDuration(numeric) : String(value);
    case 'datetime': {
      const date = typeof numeric === 'number' && String(value).length < 12 ? new Date(numeric * 1000) : new Date(String(value));
      return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
    }
    default:
      return String(value);
  }
}

export function PluginBadge({
  value,
  toneMap,
  tone,
  format = 'badge',
}: {
  value: unknown;
  toneMap?: Record<string, string>;
  tone?: PluginTone;
  format?: PluginUiFormat;
}): JSX.Element {
  const resolved = valueTone(value, toneMap, tone);
  return (
    <span className={`plugin-badge${resolved ? ` is-${resolved}` : ''}`}>
      {formatPluginValue(value, format)}
    </span>
  );
}
