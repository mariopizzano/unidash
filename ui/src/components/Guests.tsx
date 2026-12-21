import { useMemo, useState, type CSSProperties } from 'react';
import type { CoverageState, Snapshot } from '../types';
import { COVERAGE, COVERAGE_ORDER, guestList, type DotTone } from '../lib/model';
import { relTime, toMs } from '../lib/format';
import { CoverageChip, Dot, EmptyState, LoadingRows, StaleBadge, StateCell } from './ui';

interface GuestsProps {
  snapshot: Snapshot | null;
  loading: boolean;
  onOpenGuest: (uid: string) => void;
}

interface Filters {
  q: string;
  kind: 'all' | 'ct' | 'vm';
  status: 'all' | 'running' | 'stopped' | 'paused' | 'unknown' | 'error';
  coverage: 'all' | CoverageState;
}

const EMPTY_FILTERS: Filters = { q: '', kind: 'all', status: 'all', coverage: 'all' };

export function Guests({ snapshot, loading, onOpenGuest }: GuestsProps): JSX.Element {
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const guests = useMemo(() => guestList(snapshot), [snapshot]);
  const from = toMs(snapshot?.generatedAt) ?? Date.now();

  const counts = useMemo(() => {
    const base = { redundant: 0, single: 0, stale: 0, missing: 0 };
    for (const guest of guests) base[guest.coverage] += 1;
    return base;
  }, [guests]);

  const list = useMemo(() => {
    const needle = filters.q.trim().toLowerCase();
    return guests.filter((guest) => {
      if (filters.kind !== 'all' && guest.kind !== filters.kind) return false;
      if (filters.status !== 'all' && guest.status !== filters.status) return false;
      if (filters.coverage !== 'all' && guest.coverage !== filters.coverage) return false;
      if (!needle) return true;
      const haystack = [
        guest.name,
        guest.vmid ?? '',
        guest.role ?? '',
        ...guest.addresses.map((a) => `${a.label} ${a.value}`),
        ...guest.tags,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [guests, filters]);

  const reset = () => setFilters(EMPTY_FILTERS);
  const isFiltered =
    filters.q !== '' || filters.kind !== 'all' || filters.status !== 'all' || filters.coverage !== 'all';

  const chips: { key: 'all' | CoverageState; label: string; count: number; tone?: DotTone }[] = [
    { key: 'all', label: 'All', count: guests.length },
    ...COVERAGE_ORDER.map((state) => ({
      key: state,
      label: COVERAGE[state].label,
      count: counts[state],
      tone: COVERAGE[state].dot,
    })),
  ];

  return (
    <>
      <div className="toolbar">
        <div className="field search-field">
          <label className="field-label" htmlFor="guestSearch">
            Search guests
          </label>
          <input
            className="input"
            id="guestSearch"
            name="guest-filter"
            type="search"
            autoComplete="off"
            data-1p-ignore="true"
            data-lpignore="true"
            data-bwignore="true"
            placeholder="Name, VMID, role or address"
            value={filters.q}
            onChange={(e) => setFilters({ ...filters, q: e.target.value })}
          />
        </div>
        <div className="field select-field">
          <label className="field-label" htmlFor="filterKind">
            Type
          </label>
          <select
            className="select"
            id="filterKind"
            value={filters.kind}
            onChange={(e) => setFilters({ ...filters, kind: e.target.value as Filters['kind'] })}
          >
            <option value="all">All</option>
            <option value="ct">CT</option>
            <option value="vm">VM</option>
          </select>
        </div>
        <div className="field select-field">
          <label className="field-label" htmlFor="filterStatus">
            State
          </label>
          <select
            className="select"
            id="filterStatus"
            value={filters.status}
            onChange={(e) => setFilters({ ...filters, status: e.target.value as Filters['status'] })}
          >
            <option value="all">All</option>
            <option value="running">Running</option>
            <option value="stopped">Stopped</option>
            <option value="paused">Paused</option>
            <option value="unknown">Unknown</option>
            <option value="error">Error</option>
          </select>
        </div>
        <span className="result-count" id="guestCount" aria-live="polite">
          {list.length === guests.length ? `${guests.length} guests` : `${list.length} of ${guests.length} guests`}
        </span>
      </div>

      <div className="chip-row" id="guestCoverageChips" aria-label="Filter by backup coverage" style={{ marginBottom: '16px' }}>
        {chips.map((chip) => (
          <button
            type="button"
            className="chip chip-state"
            key={chip.key}
            aria-pressed={filters.coverage === chip.key}
            onClick={() => setFilters({ ...filters, coverage: chip.key })}
          >
            {chip.tone ? <Dot tone={chip.tone} /> : null}
            {chip.label} <span className="chip-count">{chip.count}</span>
          </button>
        ))}
      </div>

      <article className="panel">
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Guests normalized from Proxmox VE, with state and backup coverage</caption>
            <thead>
              <tr>
                <th scope="col">ID</th>
                <th scope="col">Guest</th>
                <th scope="col">Type</th>
                <th scope="col">State</th>
                <th scope="col">Coverage</th>
                <th scope="col">Last copy</th>
                <th scope="col">
                  <span className="sr-only">Card</span>
                </th>
              </tr>
            </thead>
            <tbody id="guestBody">
              {guests.length === 0 && loading ? (
                <LoadingRows colSpan={7} />
              ) : list.length === 0 ? (
                <tr>
                  <td colSpan={7} data-label="">
                    <EmptyState
                      title={guests.length === 0 ? 'No guests in this snapshot' : 'No guests match these filters'}
                      text={
                        guests.length === 0
                          ? snapshot
                            ? 'The configured sources returned no container or VM. Check that the Proxmox VE instance is reachable.'
                            : 'Waiting for the first snapshot from /api/v1/snapshot.'
                          : 'Try another name, or clear the search and filters to get back to the full inventory.'
                      }
                    >
                      {isFiltered ? (
                        <button type="button" className="btn btn-secondary btn-sm" onClick={reset}>
                          Clear filters
                        </button>
                      ) : null}
                    </EmptyState>
                  </td>
                </tr>
              ) : (
                list.map((guest, index) => (
                  <tr
                    key={guest.uid}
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
                    <td className="vmid" data-label="ID">
                      {guest.vmid !== undefined ? `#${guest.vmid}` : '—'}
                    </td>
                    <td data-label="Guest">
                      <span className="cell-title">
                        {guest.name}
                        {guest.stale ? ' ' : null}
                        {guest.stale ? <StaleBadge /> : null}
                      </span>
                      <span className="cell-sub od-truncate" title={guest.role ?? ''}>
                        {guest.role ?? 'No role in the overlay'}
                      </span>
                    </td>
                    <td data-label="Type">
                      <span className="pill-kind">{guest.kind === 'ct' ? 'CT' : 'VM'}</span>
                    </td>
                    <td data-label="State">
                      <StateCell status={guest.status} />
                    </td>
                    <td data-label="Coverage">
                      <CoverageChip state={guest.coverage} />
                    </td>
                    <td className="nowrap" data-label="Last copy">
                      <span className="mono" style={{ fontSize: '11.5px' }}>
                        {relTime(guest.newestAt, from)}
                      </span>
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
                ))
              )}
            </tbody>
          </table>
        </div>
      </article>
      <p className="hint" style={{ marginTop: '12px' }}>
        Role, ports and addresses come from <span className="mono">config/overlay.json</span>; guests without an overlay show the
        placeholders above.
      </p>
    </>
  );
}
