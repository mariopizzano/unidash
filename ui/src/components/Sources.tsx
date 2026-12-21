import type { CSSProperties } from 'react';
import type { AlertStatus, SourceRow } from '../types';
import { providerLabel, providerTone } from '../lib/model';
import { ageLabel, fmtClock, fmtDateTime } from '../lib/format';
import { Dot, EmptyState, LoadingRows, StaleBadge } from './ui';

interface SourcesProps {
  rows: SourceRow[];
  generatedAt: string;
  error: string | null;
  loading: boolean;
  healthStatus: number | null;
  alerts: AlertStatus | null;
  alertsError: string | null;
}

export function Sources({
  rows,
  generatedAt,
  error,
  loading,
  healthStatus,
  alerts,
  alertsError,
}: SourcesProps): JSX.Element {
  return (
    <>
      <div className="toolbar">
        <span className="result-count" id="sourceCount" aria-live="polite">
          {rows.length} source{rows.length === 1 ? '' : 's'}
        </span>
        <span className="toolbar-spacer" />
        <span className="hint">
          Data from <span className="mono">GET /api/v1/sources</span>, with <span className="mono">snapshot.health</span> as fallback.
        </span>
      </div>

      {error ? (
        <p className="hint" style={{ marginBottom: '10px' }}>
          {error} — showing <span className="mono">snapshot.health</span>.
        </p>
      ) : null}

      <article className="panel">
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Configured sources with health, version and freshness</caption>
            <thead>
              <tr>
                <th scope="col">Source</th>
                <th scope="col">Type</th>
                <th scope="col">State</th>
                <th scope="col">Version</th>
                <th scope="col" className="right">
                  Latency
                </th>
                <th scope="col">Checked</th>
                <th scope="col">Last good</th>
                <th scope="col" className="right">
                  Age
                </th>
                <th scope="col">Detail</th>
              </tr>
            </thead>
            <tbody id="sourceBody">
              {rows.length === 0 && loading ? (
                <LoadingRows colSpan={9} label="Loading sources…" />
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={9} data-label="">
                    <EmptyState
                      title="No source configured"
                      text="Add at least one Proxmox VE, Proxmox Backup Server or SSH host source to config/unidash.json, then restart the process."
                    />
                  </td>
                </tr>
              ) : (
                rows.map((row, index) => {
                  const state = providerTone(row.state);
                  return (
                    <tr key={row.id} style={{ '--i': index } as CSSProperties}>
                      <td data-label="Source">
                        <span className="cell-title" style={{ fontSize: '12.5px' }}>
                          {row.id}
                        </span>
                        <span className="cell-sub">
                          {row.required ? 'required' : 'optional'}
                          {row.configured === false ? ' · not configured' : ''}
                        </span>
                      </td>
                      <td data-label="Type">
                        <span className="pill-kind">{row.type}</span>{' '}
                        <span className="mono" style={{ fontSize: '10.5px', color: 'var(--muted)' }}>
                          {providerLabel(row.type)}
                        </span>
                      </td>
                      <td data-label="State">
                        <span className="state">
                          <Dot tone={state.tone} />
                          {state.label}
                        </span>
                      </td>
                      <td data-label="Version">
                        <span className="mono" style={{ fontSize: '11.5px' }}>
                          {row.version ?? '—'}
                        </span>
                      </td>
                      <td className="right" data-label="Latency">
                        <span className="mono" style={{ fontSize: '11.5px' }}>
                          {row.latencyMs !== undefined ? `${row.latencyMs} ms` : '—'}
                        </span>
                      </td>
                      <td className="nowrap" data-label="Checked">
                        <span className="mono" style={{ fontSize: '11px' }}>
                          {fmtClock(row.checkedAt)}
                        </span>
                      </td>
                      <td className="nowrap" data-label="Last good">
                        <span className="mono" style={{ fontSize: '11px' }}>
                          {fmtClock(row.lastOkAt)}
                        </span>
                      </td>
                      <td className="right" data-label="Age">
                        <span className="mono" style={{ fontSize: '11px' }}>
                          {ageLabel(row.ageSeconds)}
                        </span>
                      </td>
                      <td data-label="Detail">
                        <span className="cell-sub" style={{ maxWidth: '38ch' }}>
                          {row.detail ?? '—'}
                        </span>
                        {row.stale ? (
                          <>
                            {' '}
                            <StaleBadge ageSeconds={row.ageSeconds} />
                          </>
                        ) : null}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <div className="panel-foot">
          <span>
            {healthStatus === 503
              ? 'GET /health currently returns 503: a required source is down.'
              : 'Required sources: a down required source makes /health return 503.'}
          </span>
          <span className="mono">{generatedAt ? fmtDateTime(generatedAt) : '—'}</span>
        </div>
      </article>

      <p className="hint" style={{ marginTop: '12px' }}>
        Stale means the source did not answer this cycle and the last-known-good data is being shown.{' '}
        <span className="mono">ageSeconds</span> is the age of that data.
      </p>

      <article className="panel" style={{ marginTop: '16px' }}>
        <div className="panel-head">
          <div>
            <p className="panel-title">Alerting</p>
            <p className="panel-sub">
              Critical/high findings delivered to ntfy, Telegram or Gotify. Read-only status; secrets are never exposed.
            </p>
          </div>
        </div>

        {alertsError ? (
          <p className="hint" style={{ padding: '0 var(--space-5)' }}>
            {alertsError}
          </p>
        ) : null}

        {!alerts ? (
          <div className="panel-tight">
            <EmptyState
              title="Alert status unavailable"
              text="GET /api/v1/alerts did not answer yet. The API remains usable without alerting."
            />
          </div>
        ) : (
          <div className="panel-tight">
            <div className="chip-row" style={{ marginBottom: '12px' }}>
              <span className={`pill-kind${alerts.enabled ? '' : ' is-dim'}`}>
                {alerts.enabled ? 'enabled' : 'disabled'}
              </span>
              <span className="pill-kind">min {alerts.minSeverity}</span>
              <span className="pill-kind">repeat {alerts.repeatHours}h</span>
              <span className="pill-kind">retry {alerts.retryMinutes}m</span>
            </div>

            {alerts.targets.length === 0 ? (
              <EmptyState
                title="No alert target"
                text="Add at least one ntfy, Telegram or Gotify target under alerts.targets in the instance config."
              />
            ) : (
              <table className="table">
                <caption className="sr-only">Configured alert targets</caption>
                <thead>
                  <tr>
                    <th scope="col">Target</th>
                    <th scope="col">Type</th>
                  </tr>
                </thead>
                <tbody>
                  {alerts.targets.map((target) => (
                    <tr key={target.id}>
                      <td data-label="Target">
                        <span className="mono" style={{ fontSize: '11.5px' }}>
                          {target.id}
                        </span>
                      </td>
                      <td data-label="Type">{target.type}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            <p className="hint" style={{ marginTop: '10px' }}>
              {alerts.lastRun
                ? `Last run ${fmtClock(alerts.lastRun.at)} · ${alerts.lastRun.sent}/${alerts.lastRun.evaluated} sent · ${alerts.lastRun.skipped} skipped · ${alerts.lastRun.failed} failed.`
                : 'No alert evaluation has run yet.'}
            </p>
          </div>
        )}
      </article>
    </>
  );
}
