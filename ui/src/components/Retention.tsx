import type { CSSProperties } from 'react';
import type { OrphanSnapshot, RetentionGuest, RetentionReport } from '../types';
import { fmtBytes, fmtDateTime, relTime } from '../lib/format';
import { CoverageChip, EmptyState, Meter, SourceCopyChips } from './ui';

interface RetentionProps {
  report: RetentionReport | null;
  orphans: OrphanSnapshot[];
  error: string | null;
  loading: boolean;
}

export function Retention({ report, orphans, error, loading }: RetentionProps): JSX.Element {
  if (!report) {
    return (
      <article className="panel">
        <EmptyState
          title={loading ? 'Loading retention…' : 'Retention report unavailable'}
          text={error ?? 'The API did not return /api/v1/retention yet.'}
        />
      </article>
    );
  }

  const now = Date.now();
  const summary = report.summary;

  return (
    <>
      <div className="kpi-grid" style={{ marginBottom: '16px' }}>
        <RetentionKpi label="Guests" value={summary.guests} note={`${summary.redundant} redundant`} />
        <RetentionKpi label="Single" value={summary.single} note="one failure domain" />
        <RetentionKpi label="Stale" value={summary.stale} note="no fresh copy" />
        <RetentionKpi label="Missing" value={summary.missing} note="no copy at all" />
        <RetentionKpi label="Oldest copy" value={summary.oldestAgeDays === null ? '—' : `${summary.oldestAgeDays} d`} note="newest copy per guest" />
        <RetentionKpi label="Orphans" value={summary.orphans} note="PBS ids without a guest" />
      </div>

      <div className="definition-line">
        <span>
          Freshness window <strong className="mono">{report.policy.maxAgeDays} d</strong>
        </span>
        <span>
          Minimum failure domains <strong className="mono">{report.policy.minFailureDomains}</strong>
        </span>
        <span>Report from <span className="mono">{fmtDateTime(report.generatedAt)}</span></span>
      </div>

      {error ? (
        <p className="hint" style={{ marginBottom: '10px' }}>
          {error}
        </p>
      ) : null}

      <article className="panel" style={{ marginBottom: '16px' }}>
        <div className="panel-head">
          <div>
            <p className="panel-title">Guest retention</p>
            <p className="panel-sub">Copies, freshness and verification per guest.</p>
          </div>
        </div>
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Retention per guest</caption>
            <thead>
              <tr>
                <th scope="col">ID</th>
                <th scope="col">Name</th>
                <th scope="col">Source</th>
                <th scope="col">State</th>
                <th scope="col">Newest</th>
                <th scope="col" className="right">
                  Age
                </th>
                <th scope="col" className="right">
                  Copies
                </th>
                <th scope="col">Per source</th>
                <th scope="col">Verify</th>
              </tr>
            </thead>
            <tbody>
              {report.guests.length === 0 ? (
                <tr>
                  <td colSpan={9}>
                    <EmptyState title="No guests" text="No non-template guests in the current snapshot." />
                  </td>
                </tr>
              ) : (
                report.guests.map((guest, index) => (
                  <GuestRow key={guest.uid} guest={guest} index={index} now={now} />
                ))
              )}
            </tbody>
          </table>
        </div>
      </article>

      <div className="two-col" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '16px' }}>
        <article className="panel">
          <div className="panel-head">
            <div>
              <p className="panel-title">Sources</p>
              <p className="panel-sub">Aggregated copies per backup destination.</p>
            </div>
          </div>
          <div className="table-wrap">
            <table className="table">
              <caption className="sr-only">Copies per backup source</caption>
              <thead>
                <tr>
                  <th scope="col">Source</th>
                  <th scope="col">Domain</th>
                  <th scope="col" className="right">
                    Guests
                  </th>
                  <th scope="col" className="right">
                    Copies
                  </th>
                  <th scope="col">Newest</th>
                </tr>
              </thead>
              <tbody>
                {report.sources.length === 0 ? (
                  <tr>
                    <td colSpan={5}>
                      <EmptyState title="No sources" text="No backup source has copies for these guests." />
                    </td>
                  </tr>
                ) : (
                  report.sources.map((source, index) => (
                    <tr key={source.key} style={{ '--i': index } as CSSProperties}>
                      <td data-label="Source">
                        <span className="cell-title mono" style={{ fontSize: '11.5px' }}>
                          {source.key}
                        </span>
                        <span className="cell-sub">{source.label}</span>
                      </td>
                      <td data-label="Domain">
                        <span className="mono" style={{ fontSize: '11.5px' }}>
                          {source.failureDomain}
                        </span>
                      </td>
                      <td className="right" data-label="Guests">
                        {source.guests}
                      </td>
                      <td className="right" data-label="Copies">
                        {source.copies}
                      </td>
                      <td className="nowrap" data-label="Newest">
                        <span className="mono" style={{ fontSize: '11px' }}>
                          {relTime(source.lastAt, now)}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </article>

        <article className="panel">
          <div className="panel-head">
            <div>
              <p className="panel-title">Datastores</p>
              <p className="panel-sub">Backup usage reported by PVE and PBS.</p>
            </div>
          </div>
          <div className="table-wrap">
            <table className="table">
              <caption className="sr-only">Backup datastore usage</caption>
              <thead>
                <tr>
                  <th scope="col">Source</th>
                  <th scope="col">Used</th>
                  <th scope="col" className="right">
                    %
                  </th>
                </tr>
              </thead>
              <tbody>
                {report.datastores.length === 0 ? (
                  <tr>
                    <td colSpan={3}>
                      <EmptyState title="No datastore usage" text="The snapshot has no backup-capable datastore." />
                    </td>
                  </tr>
                ) : (
                  report.datastores.map((store, index) => (
                    <tr key={`${store.source}/${store.label}`} style={{ '--i': index } as CSSProperties}>
                      <td data-label="Source">
                        <span className="cell-title">{store.label}</span>
                        <span className="cell-sub">{store.source}</span>
                      </td>
                      <td data-label="Used">
                        <span className="mono" style={{ fontSize: '11.5px' }}>
                          {fmtBytes(store.used)} / {fmtBytes(store.total)}
                        </span>
                        <Meter percent={store.pct} />
                      </td>
                      <td className="right" data-label="%">
                        {store.pct}%
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </article>
      </div>

      <article className="panel" style={{ marginTop: '16px' }}>
        <div className="panel-head">
          <div>
            <p className="panel-title">Orphan snapshots</p>
            <p className="panel-sub">PBS backup ids without a matching guest on the linked PVE. Read-only proposal.</p>
          </div>
        </div>
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Orphan PBS snapshots</caption>
            <thead>
              <tr>
                <th scope="col">Source</th>
                <th scope="col">Datastore</th>
                <th scope="col">VMID</th>
                <th scope="col" className="right">
                  Copies
                </th>
                <th scope="col">Last copy</th>
              </tr>
            </thead>
            <tbody>
              {orphans.length === 0 ? (
                <tr>
                  <td colSpan={5}>
                    <EmptyState title="No orphan snapshots" text="Every linked PBS backup id matches a guest." />
                  </td>
                </tr>
              ) : (
                orphans.map((orphan, index) => (
                  <tr key={`${orphan.sourceKey}/${orphan.vmid}`} style={{ '--i': index } as CSSProperties}>
                    <td data-label="Source">
                      <span className="mono" style={{ fontSize: '11.5px' }}>
                        {orphan.sourceKey}
                      </span>
                    </td>
                    <td data-label="Datastore">{orphan.datastore}</td>
                    <td data-label="VMID">
                      <span className="mono">{orphan.vmid}</span>
                    </td>
                    <td className="right" data-label="Copies">
                      {orphan.copies}
                    </td>
                    <td className="nowrap" data-label="Last copy">
                      <span className="mono" style={{ fontSize: '11px' }}>
                        {relTime(orphan.lastAt, now)}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="panel-foot">
          <span>Nothing is deleted. forget/prune are explicitly out of scope.</span>
          <span className="mono">GET /api/v1/orphans</span>
        </div>
      </article>
    </>
  );
}

function GuestRow({ guest, index, now }: { guest: RetentionGuest; index: number; now: number }): JSX.Element {
  return (
    <tr style={{ '--i': index } as CSSProperties}>
      <td data-label="ID">
        <span className="mono">{guest.vmid ?? '—'}</span>
      </td>
      <td data-label="Name">
        <span className="cell-title">{guest.name}</span>
        <span className="cell-sub">{guest.kind}</span>
      </td>
      <td data-label="Source">
        <span className="mono" style={{ fontSize: '11.5px' }}>
          {guest.source}
        </span>
      </td>
      <td data-label="State">
        <CoverageChip state={guest.state} />
      </td>
      <td className="nowrap" data-label="Newest">
        <span className="mono" style={{ fontSize: '11px' }}>
          {relTime(guest.newestAt, now)}
        </span>
      </td>
      <td className="right" data-label="Age">
        {guest.ageDays === null ? '—' : `${guest.ageDays} d`}
      </td>
      <td className="right" data-label="Copies">
        <span className="mono">
          {guest.copies.fresh}/{guest.copies.total}
        </span>
      </td>
      <td data-label="Per source">
        <SourceCopyChips sources={guest.sources} />
      </td>
      <td data-label="Verify">
        <span className={`pill-kind${guest.verifyState === 'failed' ? ' is-bad' : ''}`}>{guest.verifyState ?? '—'}</span>
      </td>
    </tr>
  );
}

function RetentionKpi({ label, value, note }: { label: string; value: number | string; note: string }): JSX.Element {
  return (
    <article className="kpi">
      <p className="kpi-label">{label}</p>
      <p className="kpi-value num">{value}</p>
      <p className="kpi-note">{note}</p>
    </article>
  );
}
