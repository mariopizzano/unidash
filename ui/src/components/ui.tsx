import type { CSSProperties, ReactNode } from 'react';
import type { BackupStateSource, CoverageState, ResourceStatus, Severity } from '../types';
import { COVERAGE, DOT_CLASS, statusMeta, type DotTone } from '../lib/model';

export function Icon({ name, size = 17 }: { name: string; size?: number }): JSX.Element {
  return (
    <svg
      className="od-icon"
      style={{ '--od-icon-size': `${size}px` } as CSSProperties}
      aria-hidden="true"
      focusable="false"
    >
      <use href={`#${name}`} />
    </svg>
  );
}

export function Dot({ tone, className = '' }: { tone: DotTone; className?: string }): JSX.Element {
  return <span className={`dot ${DOT_CLASS[tone]} ${className}`} aria-hidden="true" />;
}

export function StateCell({ status }: { status: ResourceStatus }): JSX.Element {
  const meta = statusMeta(status);
  return (
    <span className="state">
      <Dot tone={meta.tone} />
      {meta.label}
    </span>
  );
}

export function CoverageChip({ state }: { state: CoverageState }): JSX.Element {
  const meta = COVERAGE[state] ?? COVERAGE.missing;
  return (
    <span className={`cov-chip ${meta.cls}`}>
      <Dot tone={meta.dot} />
      {meta.label}
    </span>
  );
}

export function Meter({ percent, extra = '' }: { percent: number; extra?: string }): JSX.Element {
  const clamped = Math.min(100, Math.max(0, Math.round(percent)));
  return (
    <div className={`meter ${extra}`} role="img" aria-label={`${clamped}% used`}>
      <span style={{ width: `${clamped}%` }} />
    </div>
  );
}

export function SeverityBadge({ severity }: { severity: Severity }): JSX.Element {
  return <span className={`sev sev-${severity}`}>{severity.toUpperCase()}</span>;
}

export function StaleBadge({ ageSeconds }: { ageSeconds?: number }): JSX.Element {
  return (
    <span className="badge-stale" title="Last-known-good data">
      stale{ageSeconds !== undefined ? ` · ${Math.round(ageSeconds / 60)}m` : ''}
    </span>
  );
}

export function EmptyState({
  title,
  text,
  children,
}: {
  title: string;
  text?: string;
  children?: ReactNode;
}): JSX.Element {
  return (
    <div className="empty">
      <p className="empty-title">{title}</p>
      {text ? <p className="empty-text">{text}</p> : null}
      {children}
    </div>
  );
}

export function LoadingRows({ colSpan, label = 'Loading snapshot…' }: { colSpan: number; label?: string }): JSX.Element {
  return (
    <tr>
      <td colSpan={colSpan}>
        <div className="empty">
          <p className="empty-title">{label}</p>
          <span className="skeleton w-60" />
          <span className="skeleton w-40" />
        </div>
      </td>
    </tr>
  );
}

export function Banner({
  tone,
  title,
  text,
  children,
}: {
  tone: 'info' | 'warn' | 'danger';
  title: string;
  text?: string;
  children?: ReactNode;
}): JSX.Element {
  const dot: DotTone = tone === 'danger' ? 'danger' : tone === 'warn' ? 'warn' : 'idle';
  return (
    <div className="banner" data-tone={tone} role={tone === 'danger' ? 'alert' : 'status'}>
      <Dot tone={dot} />
      <div>
        <p className="banner-title">{title}</p>
        {text ? <p className="banner-text">{text}</p> : null}
        {children ? <div className="banner-actions">{children}</div> : null}
      </div>
    </div>
  );
}

export function SourceCopyChips({ sources }: { sources: BackupStateSource[] }): JSX.Element {
  if (sources.length === 0) return <span className="muted">—</span>;
  return (
    <span className="src-copies">
      {sources.map((source) => (
        <span
          key={source.key}
          className={`src-copy${source.fresh ? '' : ' is-dim'}`}
          title={`${source.key} · ${source.failureDomain} · last ${source.lastAt ?? 'unknown'}`}
        >
          {source.label} <b>×{source.copies}</b>
        </span>
      ))}
    </span>
  );
}
