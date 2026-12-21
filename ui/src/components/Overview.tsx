import type { CSSProperties } from 'react';
import type { Finding, Health, Snapshot, ViewName } from '../types';
import {
  COVERAGE,
  COVERAGE_ORDER,
  datastoreList,
  findingRefLabel,
  guestList,
  healthSorted,
  providerTone,
  taskTarget,
} from '../lib/model';
import { durationOf, fmtBytes, fmtClock, pct, usagePct } from '../lib/format';
import { Dot, EmptyState, Icon, Meter, SeverityBadge, StaleBadge } from './ui';

interface OverviewProps {
  snapshot: Snapshot | null;
  findings: Finding[];
  findingsError: string | null;
  loading: boolean;
  onOpenGuest: (uid: string) => void;
  onGo: (view: ViewName) => void;
}

function KpiSkeleton({ index }: { index: number }): JSX.Element {
  return (
    <article className="kpi" style={{ '--i': index } as CSSProperties}>
      <span className="skeleton w-40" />
      <span className="skeleton w-60" style={{ height: '28px', marginTop: '10px' }} />
      <span className="skeleton w-80" style={{ marginTop: '10px' }} />
    </article>
  );
}

export function Overview({
  snapshot,
  findings,
  findingsError,
  loading,
  onOpenGuest,
  onGo,
}: OverviewProps): JSX.Element {
  const stats = snapshot?.stats;
  const guests = guestList(snapshot);
  const stores = datastoreList(snapshot);
  const health = healthSorted(snapshot?.health);
  const total = stats?.guests ?? 0;
  const counts = stats?.coverage ?? { redundant: 0, single: 0, stale: 0, missing: 0 };
  const maxUsage = (stats?.backupUsage ?? [])[0];

  const missingGuests = guests.filter((g) => g.coverage === 'missing');
  const kpis = stats
    ? [
        {
          label: 'Guests',
          value: String(stats.guests),
          note: `${stats.running} running · ${stats.stopped} stopped`,
          foot: `${stats.ct} CT · ${stats.vm} VM`,
          alert: false,
        },
        {
          label: 'Redundant coverage',
          value: `${counts.redundant}/${stats.guests}`,
          note: `${pct(counts.redundant, stats.guests)}% with copies in 2+ domains`,
          foot: `${counts.single} single · ${counts.stale} stale · ${counts.missing} no copy`,
          alert: false,
        },
        {
          label: 'No backup',
          value: String(counts.missing),
          note: 'Guests in no linked source',
          foot:
            missingGuests
              .slice(0, 6)
              .map((g) => (g.vmid !== undefined ? `#${g.vmid}` : g.name))
              .join(' · ') || (stats.guests === 0 ? 'No guest in this snapshot' : 'Every guest has a copy'),
          alert: counts.missing > 0,
        },
        {
          label: 'Backup storage',
          value: maxUsage ? `${maxUsage.pct}%` : '—',
          note: maxUsage ? `${fmtBytes(maxUsage.used)} of ${fmtBytes(maxUsage.total)} · ${maxUsage.label}` : 'No backup datastore in this snapshot',
          foot: maxUsage
            ? `${(stats.backupUsage ?? []).length} datastore${(stats.backupUsage ?? []).length === 1 ? '' : 's'} reporting`
            : 'stats.backupUsage is empty',
          alert: maxUsage ? maxUsage.pct >= 85 : false,
        },
      ]
    : [];

  return (
    <>
      <div className="overview-top">
        <div className="kpi-grid">
          {stats
            ? kpis.map((k, i) => (
                <article className="kpi" key={k.label} style={{ '--i': i } as CSSProperties}>
                  <p className="kpi-label">{k.label}</p>
                  <p className="kpi-value num">{k.value}</p>
                  <p className="kpi-note">{k.note}</p>
                  {k.alert ? (
                    <p className="kpi-flag">
                      <Dot tone="danger" /> high priority
                    </p>
                  ) : null}
                  <p className="kpi-foot">{k.foot}</p>
                </article>
              ))
            : loading || !snapshot
              ? [0, 1, 2, 3].map((i) => <KpiSkeleton key={i} index={i} />)
              : null}
        </div>

        <div className="health-grid" aria-label="Source health">
          {health.length === 0 ? (
            <article className="health-card" style={{ gridColumn: '1 / -1' }}>
              <div className="health-head">
                <Dot tone="idle" />
                <span className="health-name">sources</span>
                <span className="health-state">none</span>
              </div>
              <p className="health-detail">
                {snapshot
                  ? 'No provider is configured. Add sources to config/unidash.json and restart the process.'
                  : 'Waiting for the first snapshot from /api/v1/snapshot.'}
              </p>
            </article>
          ) : (
            health.map((h) => <HealthCard key={h.source} health={h} />)
          )}
        </div>
      </div>

      <div className="overview-split" style={{ marginTop: '16px' }}>
        <div className="overview-main">
          <article className="panel" aria-labelledby="covTitle">
            <div className="panel-head">
              <div>
                <h2 className="panel-title" id="covTitle">
                  Backup coverage
                </h2>
                <p className="panel-sub">Precedence: missing → stale → single → redundant.</p>
              </div>
              <span className="pill-kind">{total} guests</span>
            </div>

            {total === 0 ? (
              <EmptyState title="No guest to evaluate" text="Coverage needs at least one container or VM from a Proxmox VE source." />
            ) : (
              <>
                <div
                  className="cov-bar"
                  role="img"
                  aria-label={`Coverage split: ${COVERAGE_ORDER.map((s) => `${counts[s]} ${COVERAGE[s].label.toLowerCase()}`).join(', ')}`}
                >
                  {COVERAGE_ORDER.map((state) => (
                    <span
                      key={state}
                      className={`cov-seg ${COVERAGE[state].bg}`}
                      style={{ flexGrow: counts[state] }}
                    />
                  ))}
                </div>
                <div className="cov-legend">
                  {COVERAGE_ORDER.map((state) => (
                    <div className="cov-row" key={state}>
                      <Dot tone={COVERAGE[state].dot} />
                      <span className="cov-name">
                        {COVERAGE[state].label}
                        <span className="cov-hint">{COVERAGE[state].hint}</span>
                      </span>
                      <span className="cov-count">{counts[state]}</span>
                      <span className="cov-pct">{pct(counts[state], total)}%</span>
                    </div>
                  ))}
                </div>
              </>
            )}

            <div className="panel-foot">
              <span>States computed by the backend from copies, domains and freshness</span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => onGo('backup')}>
                Coverage detail
              </button>
            </div>
          </article>

          <article className="panel" aria-labelledby="findTitle">
            <div className="panel-head">
              <div>
                <h2 className="panel-title" id="findTitle">
                  Findings
                </h2>
                <p className="panel-sub">Stable codes, ordered by severity.</p>
              </div>
              <span className="pill-kind">{snapshot ? findings.length : '—'}</span>
            </div>
            {findingsError ? <p className="hint" style={{ marginBottom: '8px' }}>{findingsError}</p> : null}
            {findings.length === 0 ? (
              <EmptyState
                title={snapshot ? 'No finding is open' : 'Waiting for the snapshot'}
                text={snapshot ? 'Every rule in this cycle passed: no coverage, health, storage or task issue.' : undefined}
              />
            ) : (
              <div className="finding-list">
                {findings.map((finding) => (
                  <div className="finding" key={finding.id}>
                    <SeverityBadge severity={finding.severity} />
                    <div>
                      <p className="finding-title">{finding.title}</p>
                      <p className="finding-text">{finding.text}</p>
                      {finding.refs.length > 0 ? (
                        <div className="ref-chips">
                          {finding.refs.map((ref) => (
                            <button
                              type="button"
                              className="ref-chip"
                              key={ref}
                              onClick={() => onOpenGuest(ref)}
                              title={ref}
                            >
                              {findingRefLabel(ref, guests)}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </article>
        </div>

        <div className="overview-side">
          <article className="panel" aria-labelledby="storTitle">
            <div className="panel-head">
              <div>
                <h2 className="panel-title" id="storTitle">
                  Datastores
                </h2>
                <p className="panel-sub">PVE storage and PBS datastores.</p>
              </div>
            </div>
            {stores.length === 0 ? (
              <p className="hint">{snapshot ? 'No datastore reported by this snapshot.' : 'Waiting for the first snapshot.'}</p>
            ) : (
              <div className="storage-list">
                {stores.map((store) => {
                  const percent = usagePct(store.disk);
                  const content = (store.content ?? []).join(', ');
                  return (
                    <div className="storage-row" key={store.uid}>
                      <div className="storage-head">
                        <span className="storage-name">{store.name}</span>
                        <span className="storage-type">
                          {store.sourceType}
                          {content ? ` · ${content}` : ''}
                        </span>
                        <span className="storage-val num">
                          {store.disk ? `${fmtBytes(store.disk.used)} · ${percent}%` : '—'}
                        </span>
                      </div>
                      <Meter percent={percent} extra={percent >= 85 ? 'meter-warn' : store.sourceType === 'pbs' ? 'meter-pbs' : ''} />
                    </div>
                  );
                })}
              </div>
            )}
            <div className="panel-foot">
              <span>{stores.length} datastore{stores.length === 1 ? '' : 's'}</span>
              <span>{stores.some((s) => usagePct(s.disk) >= 85) ? 'A datastore is above 85%' : 'None above the 85% threshold'}</span>
            </div>
          </article>

          <article className="panel" aria-labelledby="taskTitle">
            <div className="panel-head">
              <div>
                <h2 className="panel-title" id="taskTitle">
                  Recent tasks
                </h2>
                <p className="panel-sub">Latest normalized outcomes.</p>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => onGo('tasks')}>
                All
              </button>
            </div>
            {!snapshot || snapshot.tasks.length === 0 ? (
              <p className="hint">{snapshot ? 'No task reported by the sources.' : 'Waiting for the first snapshot.'}</p>
            ) : (
              <div>
                {snapshot.tasks.slice(0, 5).map((task) => {
                  const tone = task.status === 'ok' ? 'ok' : task.status === 'error' ? 'danger' : task.status === 'running' ? 'warn' : 'idle';
                  return (
                    <div
                      className="spec"
                      key={task.id}
                      style={{ borderBottom: '1px solid var(--border-soft)' }}
                    >
                      <span className="spec-label" style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
                        <Dot tone={tone} />
                        <span className="mono" style={{ fontSize: '11px', color: 'var(--fg-2)' }}>
                          {task.type}
                        </span>
                        <span style={{ fontSize: '12px' }}>{taskTarget(task, guests)}</span>
                      </span>
                      <span className="spec-value">
                        {fmtClock(task.startedAt)} · {durationOf(task.startedAt, task.endedAt)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
            <div className="panel-foot">
              <span>
                {stats ? `${stats.tasksFailed24h} failure${stats.tasksFailed24h === 1 ? '' : 's'} in the last 24 hours` : '—'}
              </span>
              <span className="mono">pve + pbs + hosts</span>
            </div>
          </article>

          <article className="draft">
            <p className="draft-label">
              <Icon name="i-clock" size={13} /> Not wired in this view
            </p>
            <p className="draft-title">History and retention</p>
            <p className="draft-text">
              Guest state history and per-job schedules are not part of the snapshot contract. Retention and orphans are available
              at <span className="mono">/api/v1/retention</span> and <span className="mono">/api/v1/orphans</span>; this dashboard
              shows the current state only.
            </p>
          </article>
        </div>
      </div>
    </>
  );
}

function HealthCard({ health }: { health: Health }): JSX.Element {
  const state = providerTone(health.state);
  const meta = [health.version, health.latencyMs !== undefined ? `${health.latencyMs} ms` : null]
    .filter(Boolean)
    .join(' · ');
  return (
    <article className="health-card">
      <div className="health-head">
        <Dot tone={state.tone} />
        <span className="health-name">{health.source}</span>
        <span className="health-state" style={{ color: state.tone === 'ok' ? 'var(--ok-ink)' : state.tone === 'danger' ? 'var(--red-ink)' : 'var(--amber-ink)' }}>
          {state.label}
        </span>
      </div>
      <p className="health-meta">
        {meta || health.type}
        {health.stale ? ' · stale' : ''}
      </p>
      <p className="health-detail">{health.detail}</p>
      <div className="health-meta" style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
        {health.required ? <span className="pill-kind">required</span> : <span className="pill-kind">optional</span>}
        {health.configured ? null : <span className="pill-kind">not configured</span>}
        {health.stale ? <StaleBadge ageSeconds={health.ageSeconds} /> : null}
      </div>
    </article>
  );
}
