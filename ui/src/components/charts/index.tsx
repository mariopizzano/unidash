import { useId } from 'react';
import type { PbsDedupRaw } from '../../types';
import { fmtBytes, fmtStamp } from '../../lib/format';

export type GaugeTone = 'accent' | 'ok' | 'warn' | 'danger' | 'muted';

function clampPct(value: number | null | undefined): number {
  if (value === null || value === undefined || !Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

function polar(cx: number, cy: number, r: number, angleDeg: number): [number, number] {
  const rad = (angleDeg * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy - r * Math.sin(rad)];
}

function tickPath(cx: number, cy: number, r: number, from: number, to: number): string {
  const [x1, y1] = polar(cx, cy, r, from);
  const [x2, y2] = polar(cx, cy, r, to);
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

/**
 * Semicircular gauge (smooth arc or image-2 style segmented ticks).
 * `percent` drives the arc; `value` is the big label in the middle.
 */
export function SemiGauge({
  label,
  percent,
  value,
  caption,
  tone = 'accent',
  segmented = false,
  size = 'md',
}: {
  label: string;
  percent: number | null | undefined;
  value?: string;
  caption?: string;
  tone?: GaugeTone;
  segmented?: boolean;
  size?: 'sm' | 'md' | 'lg';
}): JSX.Element {
  const clamped = clampPct(percent);
  const hasValue = percent !== null && percent !== undefined && Number.isFinite(percent);
  const display = value ?? (hasValue ? `${Math.round(clamped)}%` : '—');
  const ticks = 28;
  const active = hasValue && clamped > 0 ? Math.max(1, Math.round((clamped / 100) * ticks)) : 0;
  const sweep = 176;
  const gap = 3.4;
  const seg = sweep / ticks;

  return (
    <figure
      className={`chart-gauge chart-gauge-${size} tone-${tone}${segmented ? ' is-segmented' : ''}`}
      role="img"
      aria-label={`${label}: ${display}${caption ? `, ${caption}` : ''}`}
    >
      <figcaption className="chart-gauge-label">{label}</figcaption>
      <div className="chart-gauge-visual">
        <svg viewBox="0 0 240 138" aria-hidden="true" focusable="false">
          {segmented ? (
            Array.from({ length: ticks }, (_, i) => {
              const start = 180 - i * seg - gap / 2;
              const end = 180 - (i + 1) * seg + gap / 2;
              return (
                <path
                  key={i}
                  d={tickPath(120, 122, 92, start + 0.3, end - 0.3)}
                  className={`chart-tick${i < active ? ' is-active' : ''}`}
                  pathLength={1}
                />
              );
            })
          ) : (
            <>
              <path
                d="M 28 122 A 92 92 0 0 1 212 122"
                className="chart-gauge-track"
                pathLength={100}
              />
              {hasValue ? (
                <path
                  d="M 28 122 A 92 92 0 0 1 212 122"
                  className="chart-gauge-progress"
                  pathLength={100}
                  strokeDasharray={`${clamped} 100`}
                />
              ) : null}
            </>
          )}
        </svg>
        <div className="chart-gauge-center">
          <span className="chart-gauge-value">{display}</span>
        </div>
      </div>
      {caption ? <div className="chart-gauge-caption">{caption}</div> : null}
    </figure>
  );
}

/** Inline usage bar used in the Nodes table and store lists. */
export function UsageBar({
  percent,
  tone = 'auto',
  label,
}: {
  percent: number | null | undefined;
  tone?: GaugeTone | 'auto' | 'pbs';
  label?: string;
}): JSX.Element {
  const clamped = clampPct(percent);
  const resolved: string =
    tone === 'auto' || tone === 'accent'
      ? percent !== null && percent !== undefined
        ? clamped >= 90
          ? 'danger'
          : clamped >= 80
            ? 'warn'
            : 'accent'
        : 'muted'
      : tone;
  return (
    <div
      className={`chart-usage tone-${resolved}`}
      role="img"
      aria-label={label ?? (percent === null || percent === undefined ? 'not available' : `${Math.round(clamped)}% used`)}
    >
      <span className="chart-usage-fill" style={{ width: `${clamped}%` }} />
      <span className="chart-usage-text">
        {percent === null || percent === undefined ? '—' : `${Math.round(clamped)}%`}
      </span>
    </div>
  );
}

/**
 * Graphical deduplication summary: factor, saved bytes and logical-vs-on-disk
 * comparison bars. Data only exists after a PBS garbage collection run.
 */
export function DedupBars({
  dedup,
  compact = false,
}: {
  dedup: PbsDedupRaw | null | undefined;
  compact?: boolean;
}): JSX.Element {
  const logical = dedup?.indexDataBytes ?? 0;
  const stored = dedup?.diskBytes ?? 0;
  const usable = Boolean(dedup) && stored > 0;
  const factor = usable ? logical / stored : 0;
  const saved = usable ? Math.max(0, logical - stored) : 0;
  const savedPct = logical > 0 ? Math.round((saved / logical) * 100) : 0;
  const storedWidth = usable && logical > 0 ? Math.max(2, Math.round((stored / logical) * 100)) : 0;

  return (
    <div className={`dedup-chart${compact ? ' is-compact' : ''}${usable ? '' : ' is-empty'}`}>
      <div className="dedup-summary">
        <div className="dedup-metric">
          <span className="dedup-kicker">Deduplication factor</span>
          <strong className="dedup-factor">{usable ? `×${factor.toFixed(2)}` : '—'}</strong>
        </div>
        <div className="dedup-metric">
          <span className="dedup-kicker">Saved vs logical</span>
          <strong className="dedup-saved">{usable ? fmtBytes(saved) : '—'}</strong>
          {usable ? <span className="dedup-zero">{savedPct}% saved</span> : null}
        </div>
      </div>

      {usable ? (
        <div className="dedup-bars" aria-label="Logical data compared to on-disk storage">
          <div className="dedup-row">
            <div className="dedup-row-head">
              <span>Logical data</span>
              <span className="mono">{fmtBytes(logical)}</span>
            </div>
            <div className="dedup-track">
              <span className="dedup-fill is-logical" style={{ width: '100%' }} />
            </div>
          </div>
          <div className="dedup-row">
            <div className="dedup-row-head">
              <span>On disk</span>
              <span className="mono">{fmtBytes(stored)}</span>
            </div>
            <div className="dedup-track">
              <span className="dedup-fill is-stored" style={{ width: `${storedWidth}%` }} />
            </div>
          </div>
        </div>
      ) : (
        <p className="dedup-empty-note">
          No garbage collection statistics yet. Run GC on this datastore to populate deduplication
          data.
        </p>
      )}

      {!compact ? (
        <div className="dedup-foot">
          <span>
            Last GC: {dedup?.gcAt ? fmtStamp(dedup.gcAt) : 'never'}
            {dedup?.gcState ? ` · ${dedup.gcState}` : ''}
          </span>
          {dedup?.diskChunks !== undefined ? (
            <span className="mono">{dedup.diskChunks.toLocaleString('en-GB')} chunks</span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Small KPI tile used on resource summary pages. */
export function KpiCard({
  label,
  value,
  note,
  tone = 'accent',
}: {
  label: string;
  value: string;
  note?: string;
  tone?: GaugeTone;
}): JSX.Element {
  return (
    <div className={`chart-kpi tone-${tone}`}>
      <span className="chart-kpi-label">{label}</span>
      <strong className="chart-kpi-value">{value}</strong>
      {note ? <span className="chart-kpi-note">{note}</span> : null}
    </div>
  );
}

/** Re-export useId-based gradient helper not needed; kept for tree-shaking clarity. */
export function useChartId(prefix: string): string {
  return `${prefix}-${useId().replace(/:/g, '')}`;
}
