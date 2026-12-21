import { useEffect, useMemo, useState } from 'react';
import type { ActionParams, ActionType, Capabilities, GuestSnapshot, Snapshot } from '../types';
import type { AuthFeatures } from '../lib/auth';
import type { GuestView } from '../lib/model';
import { apiFetch } from '../lib/api';
import { ConsoleSession } from './ConsoleSession';
import { VmConsole } from './VmConsole';
import { fmtBytes, fmtClock, fmtDateTime, fmtStamp, relTime, uptimeLabel, usagePct } from '../lib/format';
import { CoverageChip, Dot, Meter, StaleBadge, StateCell } from './ui';

type SubTab = 'summary' | 'resources' | 'network' | 'backup' | 'snapshots' | 'console' | 'tasks' | 'notes';

export function GuestTab({
  guest,
  snapshot,
  capabilities,
  features,
  onAction,
}: {
  guest: GuestView;
  snapshot: Snapshot | null;
  capabilities: Capabilities[];
  features: AuthFeatures;
  onAction: (request: { type: ActionType; uid: string; params?: ActionParams }, title: string) => void;
}): JSX.Element {
  const [tab, setTab] = useState<SubTab>('summary');
  const [storage, setStorage] = useState('');
  const [snaps, setSnaps] = useState<GuestSnapshot[]>([]);
  const [snapsLoading, setSnapsLoading] = useState(false);
  const [snapsError, setSnapsError] = useState<string | null>(null);
  const [snapName, setSnapName] = useState('');
  const [snapDesc, setSnapDesc] = useState('');

  const pveCap = capabilities.find((c) => c.source === guest.source && c.type === 'pve');
  const pveStorages = useMemo(
    () =>
      (snapshot?.resources ?? []).filter(
        (s) =>
          s.kind === 'datastore' &&
          s.source === guest.source &&
          s.sourceType === 'pve' &&
          (s.content ?? []).includes('backup'),
      ),
    [snapshot, guest.source],
  );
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
  const canSnapCreate = features.guestAdmin && allowed('snapshot-create', pveCap);
  const canSnapDelete = features.guestAdmin && allowed('snapshot-delete', pveCap);
  const canSnapRollback = features.guestAdmin && allowed('snapshot-rollback', pveCap);
  const canCtDelete =
    features.guestAdmin && guest.kind === 'ct' && guest.status !== 'running' && allowed('ct-delete', pveCap);
  const canVmDelete =
    features.guestAdmin && guest.kind === 'vm' && guest.status !== 'running' && allowed('vm-delete', pveCap);
  const canGuestDelete = guest.kind === 'ct' ? canCtDelete : canVmDelete;
  const anyAction = canStart || canShutdown || canReboot || canStop || canBackup || canVerify;
  const from = Date.parse(snapshot?.generatedAt ?? '') || Date.now();

  const guestTasks = (snapshot?.tasks ?? []).filter(
    (t) => t.provider === guest.source && (t.vmid === guest.vmid || (t.summary ?? '').includes(guest.name)),
  );

  useEffect(() => {
    if (tab !== 'snapshots') return;
    let cancelled = false;
    setSnapsLoading(true);
    setSnapsError(null);
    void apiFetch<{ snapshots: GuestSnapshot[] }>(
      `/api/v1/snapshots?uid=${encodeURIComponent(guest.uid)}`,
    )
      .then((res) => {
        if (!cancelled) setSnaps(res.snapshots);
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setSnaps([]);
          setSnapsError(e instanceof Error ? e.message : String(e));
        }
      })
      .finally(() => {
        if (!cancelled) setSnapsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tab, guest.uid, snapshot?.generatedAt]);

  const cpuPct = guest.cpu ? Math.round((guest.cpu.used / (guest.cpu.max || 1)) * 100) : 0;

  return (
    <div className="pmx-guest-tab">
      <div className="pmx-object-head">
        <div className="pmx-object-title">
          <span className="pmx-object-icon">{guest.kind === 'ct' ? '▣' : '▤'}</span>
          <div>
            <h2>
              {guest.name} <span className="pmx-vmid">({guest.vmid ?? '—'})</span>
            </h2>
            <p>
              <StateCell status={guest.status} />
              <span className="pmx-sep">·</span>
              {guest.kind === 'ct' ? 'LXC Container' : 'Virtual Machine'}
              <span className="pmx-sep">·</span>
              node <strong>{guest.node ?? '—'}</strong>
              <span className="pmx-sep">·</span>
              source <strong>{guest.source}</strong>
              {guest.stale ? <> <StaleBadge /></> : null}
            </p>
          </div>
        </div>
        <div className="pmx-object-meta">
          <span className="mono">{guest.uid}</span>
        </div>
      </div>

      <div className="pmx-toolbar pmx-toolbar-actions">
        <button
          type="button"
          className="pmx-btn"
          disabled={!canStart}
          title={canStart ? 'Start guest' : reason('start', pveCap)}
          onClick={() => onAction({ type: 'start', uid: guest.uid }, `Start ${guest.name}`)}
        >
          Start
        </button>
        <button
          type="button"
          className="pmx-btn"
          disabled={!canShutdown}
          title={canShutdown ? 'Clean shutdown' : reason('shutdown', pveCap)}
          onClick={() => onAction({ type: 'shutdown', uid: guest.uid }, `Shutdown ${guest.name}`)}
        >
          Shutdown
        </button>
        <button
          type="button"
          className="pmx-btn"
          disabled={!canReboot}
          title={canReboot ? 'Clean reboot' : reason('reboot', pveCap)}
          onClick={() => onAction({ type: 'reboot', uid: guest.uid }, `Reboot ${guest.name}`)}
        >
          Reboot
        </button>
        <button
          type="button"
          className="pmx-btn pmx-btn-danger"
          disabled={!canStop}
          title={canStop ? 'Force stop' : reason('stop', pveCap)}
          onClick={() =>
            onAction({ type: 'stop', uid: guest.uid, params: { force: true } }, `Force stop ${guest.name}`)
          }
        >
          Stop
        </button>
        <span className="pmx-toolbar-sep" />
        <select
          className="pmx-select"
          value={selectedStorage}
          onChange={(event) => setStorage(event.target.value)}
          disabled={pveStorages.length === 0 || !allowed('vzdump', pveCap)}
          title="Backup storage"
        >
          {pveStorages.length === 0 ? <option value="">No backup storage</option> : null}
          {pveStorages.map((store) => (
            <option key={store.uid} value={store.name}>
              {store.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="pmx-btn pmx-btn-primary"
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
        <button
          type="button"
          className="pmx-btn"
          disabled={!canVerify}
          title={canVerify ? 'Verify on PBS' : reason('pbs-verify', pbsCap) ?? 'No PBS backup source'}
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
          Verify
        </button>
        {features.guestAdmin ? (
          <button
            type="button"
            className="pmx-btn pmx-btn-danger"
            disabled={!canGuestDelete}
            title={
              guest.status === 'running'
                ? `Stop the ${guest.kind === 'ct' ? 'CT' : 'VM'} before deleting it`
                : canGuestDelete
                  ? `Delete this ${guest.kind === 'ct' ? 'container' : 'VM'}`
                  : reason(guest.kind === 'ct' ? 'ct-delete' : 'vm-delete', pveCap) ?? 'No delete capability'
            }
            onClick={() =>
              onAction(
                {
                  type: guest.kind === 'ct' ? 'ct-delete' : 'vm-delete',
                  uid: guest.uid,
                  params: { purge: false },
                },
                `Delete ${guest.kind === 'ct' ? 'CT' : 'VM'} ${guest.name}`,
              )
            }
          >
            Delete {guest.kind === 'ct' ? 'CT' : 'VM'}
          </button>
        ) : null}
        {!anyAction && !features.guestAdmin ? (
          <span className="pmx-muted pmx-toolbar-note">
            Read-only: {reason('start', pveCap) ?? reason('vzdump', pveCap) ?? 'no write capability'}
          </span>
        ) : null}
      </div>

      <nav className="pmx-subtabs" aria-label="Guest sections">
        {(
          [
            ['summary', 'Summary'],
            ['resources', 'Resources'],
            ['network', 'Network'],
            ['backup', 'Backup'],
            ['snapshots', 'Snapshots'],
            ['console', 'Console'],
            ['tasks', 'Tasks'],
            ['notes', 'Notes'],
          ] as Array<[SubTab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`pmx-subtab${tab === key ? ' is-active' : ''}`}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </nav>

      <div className="pmx-tab-body">
        {tab === 'summary' ? (
          <div className="pmx-grid-2">
            <div className="pmx-panel">
              <header className="pmx-panel-head"><div className="pmx-panel-title"><h2>Status</h2></div></header>
              <div className="pmx-panel-body">
                <dl className="pmx-kv">
                  <dt>Node</dt><dd>{guest.node ?? '—'}</dd>
                  <dt>Source</dt><dd>{guest.source}</dd>
                  <dt>State</dt><dd><StateCell status={guest.status} /></dd>
                  <dt>Uptime</dt><dd>{guest.status === 'running' ? uptimeLabel(guest.uptime) : guest.status}</dd>
                  <dt>Guest UID</dt><dd className="mono">{guest.guestUid ?? '—'}</dd>
                  <dt>Tags</dt><dd>{guest.tags.length ? guest.tags.join(', ') : '—'}</dd>
                </dl>
              </div>
            </div>
            <div className="pmx-panel">
              <header className="pmx-panel-head"><div className="pmx-panel-title"><h2>Role & coverage</h2></div></header>
              <div className="pmx-panel-body">
                <dl className="pmx-kv">
                  <dt>Role</dt><dd>{guest.role ?? 'No role in the overlay'}</dd>
                  <dt>Coverage</dt><dd><CoverageChip state={guest.coverage} /></dd>
                  <dt>Domains</dt><dd>{guest.domains}</dd>
                  <dt>Last copy</dt><dd>{relTime(guest.newestAt, from)}</dd>
                  <dt>Newest</dt><dd className="mono">{guest.newestAt ? fmtClock(guest.newestAt) : '—'}</dd>
                </dl>
              </div>
            </div>
          </div>
        ) : null}

        {tab === 'resources' ? (
          <div className="pmx-panel">
            <header className="pmx-panel-head"><div className="pmx-panel-title"><h2>Resource usage</h2></div></header>
            <div className="pmx-panel-body">
              <UsageBar
                label="CPU"
                value={guest.cpu ? `${guest.cpu.used.toFixed(1)} / ${guest.cpu.max} cores` : '—'}
                percent={cpuPct}
                showPercent={Boolean(guest.cpu)}
              />
              <UsageBar
                label="RAM"
                value={guest.mem ? `${fmtBytes(guest.mem.used)} / ${fmtBytes(guest.mem.max)}` : '—'}
                percent={usagePct(guest.mem)}
                showPercent={Boolean(guest.mem)}
              />
              <UsageBar
                label="Disk"
                value={guest.disk ? `${fmtBytes(guest.disk.used)} / ${fmtBytes(guest.disk.max)}` : '—'}
                percent={usagePct(guest.disk)}
                showPercent={Boolean(guest.disk)}
              />
              <dl className="pmx-kv" style={{ marginTop: '12px' }}>
                <dt>Uptime</dt><dd>{uptimeLabel(guest.uptime)}</dd>
                <dt>Stale data</dt><dd>{guest.stale ? 'yes' : 'no'}</dd>
              </dl>
            </div>
          </div>
        ) : null}

        {tab === 'network' ? (
          <div className="pmx-grid-2">
            <div className="pmx-panel">
              <header className="pmx-panel-head"><div className="pmx-panel-title"><h2>Addresses</h2></div></header>
              <div className="pmx-panel-body">
                {guest.addresses.length === 0 ? (
                  <p className="pmx-muted">No address in the overlay.</p>
                ) : (
                  <dl className="pmx-kv">
                    {guest.addresses.map((a) => (
                      <FragmentRow key={`${a.label}-${a.value}`} label={a.label} value={a.value} />
                    ))}
                  </dl>
                )}
              </div>
            </div>
            <div className="pmx-panel">
              <header className="pmx-panel-head"><div className="pmx-panel-title"><h2>Ports</h2></div></header>
              <div className="pmx-panel-body">
                {guest.ports.length === 0 ? (
                  <p className="pmx-muted">No documented port in the overlay.</p>
                ) : (
                  <ul className="pmx-list">
                    {guest.ports.map((p) => <li key={p} className="mono">{p}</li>)}
                  </ul>
                )}
              </div>
            </div>
          </div>
        ) : null}

        {tab === 'backup' ? (
          <div className="pmx-panel">
            <header className="pmx-panel-head">
              <div className="pmx-panel-title">
                <h2>Backup</h2>
                <p>Copies, failure domains and verification state</p>
              </div>
            </header>
            <div className="pmx-panel-body">
              <dl className="pmx-kv">
                <dt>Coverage</dt><dd><CoverageChip state={guest.coverage} /></dd>
                <dt>Failure domains</dt><dd>{guest.domains}</dd>
                <dt>Last copy</dt><dd>{relTime(guest.newestAt, from)}</dd>
                <dt>Newest</dt><dd className="mono">{guest.newestAt ? fmtStamp(guest.newestAt) : '—'}</dd>
              </dl>
              <table className="pmx-table" style={{ marginTop: '12px' }}>
                <thead>
                  <tr>
                    <th>Source</th>
                    <th>Failure domain</th>
                    <th className="num">Copies</th>
                    <th>Last copy</th>
                    <th>Fresh</th>
                    <th>Verify</th>
                  </tr>
                </thead>
                <tbody>
                  {guest.backupSources.map((source) => (
                    <tr key={source.key}>
                      <td><strong>{source.label}</strong><div className="pmx-cell-sub mono">{source.key}</div></td>
                      <td>{source.failureDomain}</td>
                      <td className="num mono">{source.copies}</td>
                      <td className="mono">{source.lastAt ? fmtStamp(source.lastAt) : 'unknown'}</td>
                      <td>
                        <span className="pmx-state">
                          <Dot tone={source.fresh ? 'ok' : 'warn'} />
                          {source.fresh ? 'fresh' : 'stale'}
                        </span>
                      </td>
                      <td>
                        <span className="pmx-state">
                          <Dot tone={source.verifyState === 'ok' ? 'ok' : source.verifyState === 'failed' ? 'danger' : 'idle'} />
                          {source.verifyState ?? 'unknown'}
                        </span>
                      </td>
                    </tr>
                  ))}
                  {guest.backupSources.length === 0 ? (
                    <tr><td colSpan={6} className="pmx-muted">No backup source returned a copy for this guest.</td></tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}

        {tab === 'snapshots' ? (
          <div className="pmx-panel">
            <header className="pmx-panel-head">
              <div className="pmx-panel-title">
                <h2>Snapshots</h2>
                <p>Provider snapshots of {guest.name} ({guest.vmid ?? '—'})</p>
              </div>
            </header>
            <div className="pmx-panel-body">
              {!features.guestAdmin ? (
                <p className="pmx-muted">
                  Snapshot management is disabled. Set UNIDASH_ENABLE_GUEST_ADMIN=true (requires login) to enable it.
                </p>
              ) : (
                <>
                  <div className="pmx-toolbar" style={{ marginBottom: '8px' }}>
                    <input
                      className="pmx-input"
                      placeholder="Snapshot name"
                      value={snapName}
                      onChange={(event) => setSnapName(event.target.value)}
                    />
                    <input
                      className="pmx-input"
                      placeholder="Description (optional)"
                      value={snapDesc}
                      style={{ flex: '1 1 220px' }}
                      onChange={(event) => setSnapDesc(event.target.value)}
                    />
                    <button
                      type="button"
                      className="pmx-btn pmx-btn-primary"
                      disabled={!canSnapCreate || !/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(snapName)}
                      title={
                        canSnapCreate
                          ? 'Create snapshot'
                          : reason('snapshot-create', pveCap) ?? 'No snapshot capability'
                      }
                      onClick={() => {
                        onAction(
                          {
                            type: 'snapshot-create',
                            uid: guest.uid,
                            params: {
                              snapshotName: snapName,
                              ...(snapDesc.trim() ? { description: snapDesc.trim() } : {}),
                            },
                          },
                          `Create snapshot ${snapName}`,
                        );
                        setSnapName('');
                        setSnapDesc('');
                      }}
                    >
                      Create snapshot
                    </button>
                  </div>
                  {snapsError ? <div className="pmx-alert pmx-alert-error">{snapsError}</div> : null}
                  <table className="pmx-table">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Description</th>
                        <th style={{ width: '150px' }}>Created</th>
                        <th>Parent</th>
                        <th style={{ width: '170px' }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {snaps.map((s) => (
                        <tr key={s.name}>
                          <td><strong>{s.name}</strong></td>
                          <td>{s.description || '—'}</td>
                          <td className="mono">
                            {s.snaptime ? fmtDateTime(s.snaptime * 1000) : '—'}
                          </td>
                          <td className="mono">{s.parent ?? '—'}</td>
                          <td>
                            <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="pmx-btn pmx-btn-sm"
                                disabled={!canSnapRollback}
                                title={
                                  canSnapRollback
                                    ? 'Rollback to this snapshot'
                                    : reason('snapshot-rollback', pveCap) ?? 'No rollback capability'
                                }
                                onClick={() =>
                                  onAction(
                                    {
                                      type: 'snapshot-rollback',
                                      uid: guest.uid,
                                      params: { snapshotName: s.name },
                                    },
                                    `Rollback ${guest.name} to ${s.name}`,
                                  )
                                }
                              >
                                Rollback
                              </button>
                              <button
                                type="button"
                                className="pmx-btn pmx-btn-sm pmx-btn-danger"
                                disabled={!canSnapDelete}
                                title={
                                  canSnapDelete
                                    ? 'Delete this snapshot'
                                    : reason('snapshot-delete', pveCap) ?? 'No snapshot capability'
                                }
                                onClick={() =>
                                  onAction(
                                    {
                                      type: 'snapshot-delete',
                                      uid: guest.uid,
                                      params: { snapshotName: s.name },
                                    },
                                    `Delete snapshot ${s.name}`,
                                  )
                                }
                              >
                                Delete
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                      {snaps.length === 0 && !snapsLoading ? (
                        <tr><td colSpan={5} className="pmx-muted">No snapshot.</td></tr>
                      ) : null}
                      {snapsLoading ? (
                        <tr><td colSpan={5} className="pmx-muted">Loading snapshots…</td></tr>
                      ) : null}
                    </tbody>
                  </table>
                </>
              )}
            </div>
          </div>
        ) : null}

        {tab === 'console' ? (
          <div className="pmx-panel">
            <header className="pmx-panel-head"><div className="pmx-panel-title"><h2>Console</h2></div></header>
            <div className="pmx-panel-body">
              {guest.kind === 'vm' ? (
                <VmConsole
                  sourceId={guest.source}
                  vmid={guest.vmid}
                  node={guest.node}
                  label={`${guest.name} (VM ${guest.vmid ?? '—'})`}
                  enabled={features.shell}
                />
              ) : (
                <ConsoleSession
                  kind="ct"
                  sourceId={guest.source}
                  vmid={guest.vmid}
                  label={`${guest.name} console`}
                  enabled={features.shell}
                  disabledReason="Console and shell are disabled. Set UNIDASH_ENABLE_SHELL=true and configure TOTP to enable them."
                />
              )}
            </div>
          </div>
        ) : null}

        {tab === 'tasks' ? (
          <div className="pmx-panel">
            <header className="pmx-panel-head"><div className="pmx-panel-title"><h2>Tasks</h2><p>Recent tasks for this guest</p></div></header>
            <div className="pmx-panel-body">
              <table className="pmx-table">
                <thead>
                  <tr><th>Started</th><th>Type</th><th>Status</th><th>Summary</th></tr>
                </thead>
                <tbody>
                  {guestTasks.map((t) => (
                    <tr key={t.id}>
                      <td className="mono">{t.startedAt ? fmtDateTime(t.startedAt) : '—'}</td>
                      <td>{t.type}</td>
                      <td><span className="pmx-state"><Dot tone={t.status === 'ok' ? 'ok' : t.status === 'error' ? 'danger' : 'warn'} />{t.status}</span></td>
                      <td>{t.summary ?? '—'}</td>
                    </tr>
                  ))}
                  {guestTasks.length === 0 ? (
                    <tr><td colSpan={4} className="pmx-muted">No recent task for this guest.</td></tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}

        {tab === 'notes' ? (
          <div className="pmx-panel">
            <header className="pmx-panel-head"><div className="pmx-panel-title"><h2>Notes</h2></div></header>
            <div className="pmx-panel-body">
              {guest.notes ? <pre className="pmx-notes">{guest.notes}</pre> : <p className="pmx-muted">No note in the overlay.</p>}
              <dl className="pmx-kv" style={{ marginTop: '12px' }}>
                <dt>Role</dt><dd>{guest.role ?? '—'}</dd>
                <dt>UID</dt><dd className="mono">{guest.uid}</dd>
              </dl>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function UsageBar({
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
    <div className="pmx-usage-row">
      <div className="pmx-usage-head">
        <span>{label}</span>
        <span className="mono">{value}{showPercent ? ` · ${percent}%` : ''}</span>
      </div>
      <Meter percent={showPercent ? percent : 0} />
    </div>
  );
}

function FragmentRow({ label, value }: { label: string; value: string }): JSX.Element {
  return (
    <>
      <dt>{label}</dt>
      <dd className="mono">{value}</dd>
    </>
  );
}
