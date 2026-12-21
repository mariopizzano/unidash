/** Formatting helpers. All timestamps from the API are epoch milliseconds. */

export function toMs(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

export function fmtBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = value >= 100 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

export function usagePct(usage: { used: number; max: number } | null | undefined): number {
  if (!usage || !usage.max || usage.max <= 0) return 0;
  return Math.round((usage.used / usage.max) * 100);
}

export function pct(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 100) : 0;
}

export function relTime(at: number | string | null | undefined, from: number): string {
  const ms = toMs(at);
  if (ms === null) return '—';
  const diffMin = Math.round((from - ms) / 60_000);
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin} min ago`;
  const diffH = Math.round(diffMin / 60);
  if (diffH < 24) return `${diffH} h ago`;
  return `${Math.round(diffH / 24)} d ago`;
}

export function fmtClock(value: number | string | null | undefined): string {
  const ms = toMs(value);
  if (ms === null) return '—';
  return new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

export function fmtStamp(value: number | string | null | undefined): string {
  const ms = toMs(value);
  if (ms === null) return '—';
  return new Date(ms).toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function fmtDateTime(value: number | string | null | undefined): string {
  const ms = toMs(value);
  if (ms === null) return '—';
  return new Date(ms).toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function durationOf(start: number | null, end: number | null): string {
  if (start === null) return '—';
  if (end === null) return 'running';
  const minutes = Math.round((end - start) / 60_000);
  if (minutes < 1) return `${Math.max(0, Math.round((end - start) / 1000))} s`;
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${minutes % 60} min`;
}

export function uptimeLabel(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds)) return '—';
  const days = Math.floor(seconds / 86_400);
  if (days >= 1) return `${days} d`;
  const hours = Math.floor(seconds / 3_600);
  if (hours >= 1) return `${hours} h`;
  return `${Math.max(0, Math.round(seconds / 60))} min`;
}

export function ageLabel(seconds: number | undefined): string {
  if (seconds === undefined) return '—';
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3_600) return `${Math.round(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.round(seconds / 3_600)}h`;
  return `${Math.round(seconds / 86_400)}d`;
}

export function shortUid(uid: string): string {
  const parts = uid.split('/');
  return parts[parts.length - 1] || uid;
}
