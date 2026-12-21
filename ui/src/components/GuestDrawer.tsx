import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { GuestView } from '../lib/model';
import type { ActionParams, ActionType, Capabilities, Resource } from '../types';
import { fmtBytes, fmtClock, relTime, uptimeLabel, usagePct } from '../lib/format';
import { CoverageChip, Dot, Icon, Meter, StaleBadge, StateCell } from './ui';

interface GuestDrawerProps {
  guest: GuestView | null;
  from: number;
  capabilities: Capabilities[];
  storages: Resource[];
  onAction: (request: { type: ActionType; uid: string; params?: ActionParams }, title: string) => void;
  onClose: () => void;
}

export function GuestDrawer({
  guest,
  from,
  capabilities,
  storages,
  onAction,
  onClose,
}: GuestDrawerProps): JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (guest && !dialog.open) dialog.showModal();
    if (!guest && dialog.open) dialog.close();
  }, [guest]);

  return (
    <dialog
      className="modal-screen"
      id="guest-detail"
      ref={dialogRef}
      aria-labelledby="guestDetailTitle"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialogRef.current) onClose();
      }}
    >
      <div className="modal-shell">
        <header className="modal-head">
          <div className="modal-head-copy od-fill">
            <p className="modal-id">{guest?.uid ?? '—'}</p>
            <h2 className="modal-title" id="guestDetailTitle">
              {guest?.name ?? 'Guest'}
            </h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close guest details">
            <Icon name="i-close" size={18} />
          </button>
        </header>

        <div className="modal-body">
          {guest ? (
            <div className="modal-grid guest-modal-grid">
              <GuestBody
                guest={guest}
                from={from}
                capabilities={capabilities}
                storages={storages}
                onAction={onAction}
              />
            </div>
          ) : null}
        </div>
      </div>
    </dialog>
  );
}

function GuestBody({
  guest,
  from,
  capabilities,
  storages,
  onAction,
}: {
  guest: GuestView;
  from: number;
  capabilities: Capabilities[];
  storages: Resource[];
  onAction: (request: { type: ActionType; uid: string; params?: ActionParams }, title: string) => void;
}): JSX.Element {
  const cpuPct = guest.cpu ? Math.round((guest.cpu.used / (guest.cpu.max || 1)) * 100) : 0;
  const pveCap = capabilities.find((c) => c.source === guest.source && c.type === 'pve');
  const pveStorages = storages.filter(
    (s) => s.kind === 'datastore' && s.source === guest.source && (s.content ?? []).includes('backup'),
  );
  const [storage, setStorage] = useState(pveStorages[0]?.name ?? '');
  const selectedStorage = pveStorages.some((s) => s.name === storage)
    ? storage
    : (pveStorages[0]?.name ?? '');

  const pbsSource = guest.backupSources.find((source) => {
    const id = source.key.split('/')[0];
    return capabilities.some((c) => c.source === id && c.type === 'pbs');
  });
  const pbsId = pbsSource?.key.split('/')[0];
  const pbsStore = pbsSource?.key.slice(pbsSource.key.indexOf('/') + 1);
  const pbsCap = pbsId ? capabilities.find((c) => c.source === pbsId && c.type === 'pbs') : undefined;

  const allowed = (action: ActionType, cap?: Capabilities): boolean =>
    cap?.actions.find((a) => a.action === action)?.allowed === true;
  const reason = (action: ActionType, cap?: Capabilities): string | undefined =>
    cap?.actions.find((a) => a.action === action)?.reason;

  const canStart = allowed('start', pveCap);
  const canShutdown = allowed('shutdown', pveCap);
  const canReboot = allowed('reboot', pveCap);
  const canStop = allowed('stop', pveCap);
  const canBackup = allowed('vzdump', pveCap) && Boolean(selectedStorage);
  const canVerify = Boolean(pbsId && pbsStore) && allowed('pbs-verify', pbsCap);
  const anyAction = canStart || canShutdown || canReboot || canStop || canBackup || canVerify;
  const readOnlyReason =
    reason('start', pveCap) ??
    reason('vzdump', pveCap) ??
    pveCap?.actions[0]?.reason ??
    'read-write token not configured for this source';

  return (
    <>
      <div className="modal-section">
        <div className="od-row" style={{ '--od-gap': '8px', flexWrap: 'wrap' } as CSSProperties}>
          <StateCell status={guest.status} />
          <span className="pill-kind">{guest.kind === 'ct' ? 'CT' : 'VM'}</span>
          <CoverageChip state={guest.coverage} />
          {guest.stale ? <StaleBadge /> : null}
        </div>
        <p className="hint">{guest.role ?? 'No role in the overlay for this guest.'}</p>
      </div>

      <div className="modal-section">
        <p className="modal-section-title">Identity</p>
        <dl className="kv">
          <dt>Source</dt>
          <dd>{guest.source}</dd>
          <dt>Host</dt>
          <dd>{guest.node ?? '—'}</dd>
          <dt>VMID</dt>
          <dd className="mono">{guest.vmid ?? '—'}</dd>
          <dt>Guest UID</dt>
          <dd className="mono" style={{ overflowWrap: 'anywhere' }}>
            {guest.guestUid ?? '—'}
          </dd>
          <dt>Uptime</dt>
          <dd>{guest.status === 'running' ? uptimeLabel(guest.uptime) : guest.status}</dd>
        </dl>
      </div>

      <div className="modal-section">
        <p className="modal-section-title">Addresses</p>
        {guest.addresses.length === 0 ? (
          <p className="hint">No address in the overlay.</p>
        ) : (
          <div className="port-chips">
            {guest.addresses.map((address) => (
              <span className="port-chip" key={`${address.label}-${address.value}`}>
                {address.label}: {address.value}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="modal-section">
        <p className="modal-section-title">Ports</p>
        {guest.ports.length === 0 ? (
          <p className="hint">No documented port in the overlay.</p>
        ) : (
          <div className="port-chips">
            {guest.ports.map((port) => (
              <span className="port-chip" key={port}>
                {port}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="modal-section">
        <p className="modal-section-title">Resources</p>
        <div className="usages">
          <UsageRow
            label="CPU"
            value={guest.cpu ? `${guest.cpu.used.toFixed(1)} / ${guest.cpu.max} cores` : '—'}
            percent={cpuPct}
            showPercent={Boolean(guest.cpu)}
          />
          <UsageRow
            label="RAM"
            value={guest.mem ? `${fmtBytes(guest.mem.used)} / ${fmtBytes(guest.mem.max)}` : '—'}
            percent={usagePct(guest.mem)}
            showPercent={Boolean(guest.mem)}
          />
          <UsageRow
            label="Disk"
            value={guest.disk ? `${fmtBytes(guest.disk.used)} / ${fmtBytes(guest.disk.max)}` : '—'}
            percent={usagePct(guest.disk)}
            showPercent={Boolean(guest.disk)}
          />
        </div>
      </div>

      <div className="modal-section">
        <p className="modal-section-title">Backup</p>
        <dl className="kv">
          <dt>State</dt>
          <dd>
            <CoverageChip state={guest.coverage} />
          </dd>
          <dt>Domains</dt>
          <dd>{guest.domains}</dd>
          <dt>Last copy</dt>
          <dd>{relTime(guest.newestAt, from)}</dd>
          <dt>Newest</dt>
          <dd className="mono">{guest.newestAt !== null ? fmtClock(guest.newestAt) : '—'}</dd>
        </dl>

        <div className="port-chips" style={{ marginTop: '4px' }}>
          {guest.backupSources.length === 0 ? (
            <span className="hint">No backup source returned a copy for this guest.</span>
          ) : (
            guest.backupSources.map((source) => (
              <span
                className={`src-copy${source.fresh ? '' : ' is-dim'}`}
                key={source.key}
                title={`${source.key} · last ${source.lastAt ?? 'unknown'}`}
              >
                <Dot tone={source.fresh ? 'ok' : 'warn'} />
                {source.label} <b>×{source.copies}</b> · {source.failureDomain}
              </span>
            ))
          )}
        </div>
      </div>

      <div className="modal-section">
        <p className="modal-section-title">Actions</p>
        <div className="od-row" style={{ '--od-gap': '8px', flexWrap: 'wrap' } as CSSProperties}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={!canStart}
            title={canStart ? 'Start this guest' : reason('start', pveCap)}
            onClick={() => onAction({ type: 'start', uid: guest.uid }, `Start ${guest.name}`)}
          >
            Start
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={!canShutdown}
            title={canShutdown ? 'Clean shutdown' : reason('shutdown', pveCap)}
            onClick={() => onAction({ type: 'shutdown', uid: guest.uid }, `Shutdown ${guest.name}`)}
          >
            Shutdown
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={!canReboot}
            title={canReboot ? 'Clean reboot' : reason('reboot', pveCap)}
            onClick={() => onAction({ type: 'reboot', uid: guest.uid }, `Reboot ${guest.name}`)}
          >
            Reboot
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={!canStop}
            title={canStop ? 'Force stop (explicit second factor)' : reason('stop', pveCap)}
            onClick={() =>
              onAction({ type: 'stop', uid: guest.uid, params: { force: true } }, `Force stop ${guest.name}`)
            }
          >
            Force stop
          </button>
          {canVerify ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() =>
                onAction(
                  {
                    type: 'pbs-verify',
                    uid: `pbs:${pbsId}/datastore/${pbsStore}`,
                    params: { vmid: guest.vmid, backupType: guest.kind },
                  },
                  `Verify ${guest.name} on PBS`,
                )
              }
            >
              Verify on PBS
            </button>
          ) : null}
        </div>

        {pveStorages.length > 0 ? (
          <div className="od-row" style={{ '--od-gap': '8px', flexWrap: 'wrap' } as CSSProperties}>
            <label className="field select-field">
              <span className="field-label">Backup storage</span>
              <select
                className="select"
                value={selectedStorage}
                onChange={(event) => setStorage(event.target.value)}
                disabled={!allowed('vzdump', pveCap)}
              >
                {pveStorages.map((store) => (
                  <option key={store.uid} value={store.name}>
                    {store.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!canBackup}
              title={canBackup ? 'Run vzdump now' : reason('vzdump', pveCap) ?? 'No backup storage'}
              onClick={() =>
                onAction(
                  { type: 'vzdump', uid: guest.uid, params: { storage: selectedStorage } },
                  `Backup ${guest.name}`,
                )
              }
            >
              Backup now
            </button>
          </div>
        ) : null}

        {!anyAction ? <p className="hint">Read-only for this source: {readOnlyReason}.</p> : null}
      </div>

      <div className="modal-section">
        <p className="modal-section-title">Overlay notes</p>
        {guest.notes ? <div className="note-box">{guest.notes}</div> : <p className="hint">No note in the overlay.</p>}
      </div>

      <p className="readonly-line">
        <Icon name="i-lock" size={14} />
        {anyAction
          ? 'Write actions are capability-gated: dry-run → one-time confirmation → UPID tracking.'
          : `Read-only: ${readOnlyReason}.`}
      </p>
    </>
  );
}

function UsageRow({
  label,
  value,
  percent,
  showPercent,
}: {
  label: string;
  value: string;
  percent: number;
  showPercent: boolean;
}): JSX.Element {
  return (
    <div>
      <div className="usage-head">
        <span className="usage-label">{label}</span>
        <span className="usage-val">
          {value}
          {showPercent ? ` · ${percent}%` : ''}
        </span>
      </div>
      <Meter percent={showPercent ? percent : 0} />
    </div>
  );
}
