import { useMemo, useState, type CSSProperties } from 'react';
import type { CoverageGuest, CoverageState, Snapshot } from '../types';
import { COVERAGE, COVERAGE_ORDER, type CoverageModel } from '../lib/model';
import { pct, relTime, toMs } from '../lib/format';
import { CoverageChip, Dot, EmptyState, LoadingRows, SourceCopyChips } from './ui';

interface BackupCoverageProps {
  snapshot: Snapshot | null;
  model: CoverageModel;
  endpointError: string | null;
  loading: boolean;
  onOpenGuest: (uid: string) => void;
}

export function BackupCoverage({
  snapshot,
  model,
  endpointError,
  loading,
  onOpenGuest,
}: BackupCoverageProps): JSX.Element {
  const [filter, setFilter] = useState<'all' | CoverageState>('all');
  const from = toMs(snapshot?.generatedAt) ?? toMs(model.generatedAt) ?? Date.now();

  const rows = useMemo(
    () => (filter === 'all' ? model.guests : model.guests.filter((g) => g.backup.state === filter)),
    [model.guests, filter],
  );

  const candidates: { key: 'all' | CoverageState; label: string; count: number; tone?: 'ok' | 'warn' | 'danger' | 'idle' }[] = [
    { key: 'all', label: 'All', count: model.total },
    ...COVERAGE_ORDER.map((state) => ({
      key: state,
      label: COVERAGE[state].label,
      count: model.counts[state],
      tone: COVERAGE[state].dot,
    })),
  ];

  return (
    <>
      <div className="state-cards">
        {COVERAGE_ORDER.map((state, index) => (
          <article className="state-card" key={state} style={{ '--i': index } as CSSProperties}>
            <div className="state-card-top">
              <Dot tone={COVERAGE[state].dot} />
              <span className="state-card-label">{COVERAGE[state].label}</span>
            </div>
            <p className="state-card-value num">{model.counts[state]}</p>
            <p className="state-card-def">
              {COVERAGE[state].hint} · {pct(model.counts[state], model.total)}%
            </p>
          </article>
        ))}
      </div>

      <div className="definition-line">
        <span>
          <strong className="mono">redundant</strong> fresh copies in 2+ failure domains
        </span>
        <span>
          <strong className="mono">single</strong> one failure domain
        </span>
        <span>
          <strong className="mono">stale</strong> copies exist, none within the freshness window
        </span>
        <span>
          <strong className="mono">missing</strong> no copy in any linked source
        </span>
        <span>Thresholds are backend config and are not exposed by schema v2.</span>
      </div>

      <div className="toolbar">
        <div className="chip-row" id="backupChips" aria-label="Filter by coverage state">
          {candidates.map((chip) => (
            <button
              type="button"
              className="chip chip-state"
              key={chip.key}
              aria-pressed={filter === chip.key}
              onClick={() => setFilter(chip.key)}
            >
              {chip.tone ? <Dot tone={chip.tone} /> : null}
              {chip.label} <span className="chip-count">{chip.count}</span>
            </button>
          ))}
        </div>
        <span className="result-count" id="backupCount" aria-live="polite">
          {filter === 'all' ? `${model.total} guests` : `${rows.length} of ${model.total} guests`}
        </span>
        <span className="toolbar-spacer" />
        <span className="hint">Domains count distinct failure domains with a copy inside the threshold.</span>
      </div>

      {endpointError ? (
        <p className="hint" style={{ marginBottom: '10px' }}>
          {endpointError} — showing the coverage embedded in the snapshot.
        </p>
      ) : null}

      <article className="panel">
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Backup coverage matrix per guest and failure domain</caption>
            <thead>
              <tr>
                <th scope="col">Guest</th>
                <th scope="col">Sources</th>
                <th scope="col" className="right">
                  Domains
                </th>
                <th scope="col">Last copy</th>
                <th scope="col">State</th>
                <th scope="col">
                  <span className="sr-only">Card</span>
                </th>
              </tr>
            </thead>
            <tbody id="backupBody">
              {model.total === 0 && loading ? (
                <LoadingRows colSpan={6} />
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={6} data-label="">
                    <EmptyState
                      title={model.total === 0 ? 'No guest to evaluate' : 'No guest in this state'}
                      text={
                        model.total === 0
                          ? 'Coverage needs at least one container or VM from a Proxmox VE source.'
                          : 'Every guest in this instance falls under another coverage state.'
                      }
                    />
                  </td>
                </tr>
              ) : (
                rows.map((guest, index) => (
                  <BackupRow
                    key={guest.uid}
                    guest={guest}
                    index={index}
                    from={from}
                    onOpenGuest={onOpenGuest}
                  />
                ))
              )}
            </tbody>
          </table>
        </div>
      </article>

      <div className="draft" style={{ marginTop: '16px' }}>
        <p className="draft-label">Not wired in this view</p>
        <p className="draft-title">PBS retention</p>
        <p className="draft-text">
          Retention is available at <span className="mono">/api/v1/retention</span>; this view does not render it yet. The matrix
          shows copies per source and the newest copy per guest.
        </p>
      </div>
    </>
  );
}

function BackupRow({
  guest,
  index,
  from,
  onOpenGuest,
}: {
  guest: CoverageGuest;
  index: number;
  from: number;
  onOpenGuest: (uid: string) => void;
}): JSX.Element {
  return (
    <tr
      data-row-guest={guest.uid}
      style={{ '--i': index } as CSSProperties}
      tabIndex={0}
      onClick={() => onOpenGuest(guest.uid)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onOpenGuest(guest.uid);
        }
      }}
    >
      <td data-label="Guest">
        <span className="cell-title">
          {guest.vmid !== undefined ? `#${guest.vmid} · ` : ''}
          {guest.name}
        </span>
        <span className="cell-sub od-truncate" title={guest.role ?? ''}>
          {guest.role ?? 'No role in the overlay'}
        </span>
      </td>
      <td data-label="Sources">
        <SourceCopyChips sources={guest.backup.sources} />
      </td>
      <td className="right" data-label="Domains">
        <span className="mono">{guest.backup.domains.length}</span>
      </td>
      <td className="nowrap" data-label="Last copy">
        <span className="mono" style={{ fontSize: '11.5px' }}>
          {relTime(guest.backup.newestAt, from)}
        </span>
      </td>
      <td data-label="State">
        <CoverageChip state={guest.backup.state} />
      </td>
      <td data-label="Card">
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={(event) => {
            event.stopPropagation();
            onOpenGuest(guest.uid);
          }}
          aria-label={`Open the card for guest ${guest.name}`}
        >
          Open
        </button>
      </td>
    </tr>
  );
}
