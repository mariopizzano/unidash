import { useEffect, useState, type FormEvent } from 'react';
import type { ActionParams, PbsOverviewResponse } from '../../types';
import { useEndpoint } from '../../hooks/useEndpoint';
import { fmtBytes, fmtStamp, usagePct } from '../../lib/format';
import { DedupBars, SemiGauge } from '../charts';
import {
  capabilityFor,
  storeDedupFactor,
  type PbsTabProps,
} from './PbsSourceTab';

function StoreSettingsForm({
  sourceId,
  storeName,
  canEdit,
  denyReason,
  initial,
  onAction,
}: {
  sourceId: string;
  storeName: string;
  canEdit: boolean;
  denyReason: string;
  initial: {
    comment?: string;
    gcSchedule?: string;
    verifyNew?: boolean;
    notificationMode?: string;
    notifyUser?: string;
    tuning?: string;
    maintenanceMode?: string | null;
  };
  onAction: PbsTabProps['onAction'];
}): JSX.Element {
  const [comment, setComment] = useState(initial.comment ?? '');
  const [gcSchedule, setGcSchedule] = useState(initial.gcSchedule ?? '');
  const [verifyNew, setVerifyNew] = useState(initial.verifyNew === true);
  const [notificationMode, setNotificationMode] = useState(initial.notificationMode ?? '');
  const [notifyUser, setNotifyUser] = useState(initial.notifyUser ?? '');
  const [tuning, setTuning] = useState(initial.tuning ?? '');
  const [maintenanceMode, setMaintenanceMode] = useState(
    initial.maintenanceMode === 'read-only' || initial.maintenanceMode === 'offline'
      ? initial.maintenanceMode
      : '',
  );
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setError(null);
    const params: ActionParams = {};
    const clear: string[] = [];

    const textChange = (
      key: 'comment' | 'gcSchedule' | 'notifyUser' | 'tuning',
      value: string,
      original: string | undefined,
      clearName: string,
    ): void => {
      const trimmed = value.trim();
      if (trimmed !== '') {
        if (trimmed !== (original ?? '')) (params as Record<string, unknown>)[key] = trimmed;
      } else if (original) {
        clear.push(clearName);
      }
    };
    textChange('comment', comment, initial.comment, 'comment');
    textChange('gcSchedule', gcSchedule, initial.gcSchedule, 'gc-schedule');
    textChange('notifyUser', notifyUser, initial.notifyUser, 'notify-user');
    textChange('tuning', tuning, initial.tuning, 'tuning');

    if (verifyNew !== (initial.verifyNew === true)) params.verifyNew = verifyNew;

    const origNotify = initial.notificationMode ?? '';
    if (notificationMode !== origNotify) {
      if (notificationMode) params.notificationMode = notificationMode;
      else clear.push('notification-mode');
    }
    const origMaint =
      initial.maintenanceMode === 'read-only' || initial.maintenanceMode === 'offline'
        ? initial.maintenanceMode
        : '';
    if (maintenanceMode !== origMaint) {
      if (maintenanceMode) params.maintenanceMode = maintenanceMode;
      else clear.push('maintenance-mode');
    }
    if (clear.length > 0) params.clear = clear;

    if (Object.keys(params).length === 0) {
      setError('No changes to apply.');
      return;
    }
    onAction(
      { type: 'pbs-store-update', uid: `pbs:${sourceId}/datastore/${storeName}`, params },
      `Update datastore ${storeName}`,
    );
  };

  return (
    <form className="pbs-form-card" onSubmit={submit}>
      <header className="pbs-form-head">
        <div>
          <h4>Datastore settings</h4>
          <p>
            Comment, schedules, notifications, tuning and maintenance mode. In PBS 4.2 prune
            retention is managed by prune jobs, not datastore fields.
          </p>
        </div>
      </header>
      {!canEdit ? <div className="pmx-alert pmx-alert-warn">Read-only: {denyReason}</div> : null}
      {error ? <div className="pmx-alert pmx-alert-error">{error}</div> : null}
      <div className="pbs-form-grid">
        <label className="pmx-field pbs-field-wide">
          <span>Comment</span>
          <input
            className="pmx-input"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            disabled={!canEdit}
            placeholder="Short description"
          />
        </label>
        <label className="pmx-field">
          <span>GC schedule</span>
          <input
            className="pmx-input"
            value={gcSchedule}
            onChange={(e) => setGcSchedule(e.target.value)}
            disabled={!canEdit}
            placeholder="daily / Tue 04:27"
          />
        </label>
        <label className="pmx-field">
          <span>Notification mode</span>
          <select
            className="pmx-select"
            value={notificationMode}
            onChange={(e) => setNotificationMode(e.target.value)}
            disabled={!canEdit}
          >
            <option value="">Not set</option>
            <option value="legacy-sendmail">legacy-sendmail</option>
            <option value="notification-system">notification-system</option>
          </select>
        </label>
        <label className="pmx-field">
          <span>Notify user (optional)</span>
          <input
            className="pmx-input"
            value={notifyUser}
            onChange={(e) => setNotifyUser(e.target.value)}
            disabled={!canEdit}
            placeholder="root@pam"
          />
        </label>
        <label className="pmx-field">
          <span>Maintenance mode</span>
          <select
            className="pmx-select"
            value={maintenanceMode}
            onChange={(e) => setMaintenanceMode(e.target.value)}
            disabled={!canEdit}
          >
            <option value="">None</option>
            <option value="read-only">read-only</option>
            <option value="offline">offline</option>
          </select>
        </label>
        <label className="pmx-field pbs-field-wide">
          <span>Tuning (optional)</span>
          <input
            className="pmx-input"
            value={tuning}
            onChange={(e) => setTuning(e.target.value)}
            disabled={!canEdit}
            placeholder="sync-level=filesystem,chunk-order=inode"
          />
        </label>
      </div>
      <div className="pbs-checks">
        <label className="pbs-check">
          <input
            type="checkbox"
            checked={verifyNew}
            onChange={(e) => setVerifyNew(e.target.checked)}
            disabled={!canEdit}
          />
          <span>Verify new backups immediately (verify-new)</span>
        </label>
      </div>
      <div className="pbs-form-actions">
        <button type="submit" className="pmx-btn pmx-btn-primary" disabled={!canEdit}>
          Review and save…
        </button>
      </div>
    </form>
  );
}

export function PbsStoreTab({
  sourceId,
  storeName,
  capabilities,
  features,
  refreshNonce,
  onAction,
  onBack,
}: PbsTabProps & { storeName: string; onBack?: () => void }): JSX.Element {
  const [localNonce, setLocalNonce] = useState(0);
  const overview = useEndpoint<PbsOverviewResponse>(
    `/api/v1/pbs/overview?source=${encodeURIComponent(sourceId)}`,
    true,
    refreshNonce + localNonce,
  );
  const source = overview.data?.sources.find((s) => s.source === sourceId) ?? null;
  const store = source?.stores.find((s) => s.store === storeName) ?? null;

  const [policy, setPolicy] = useState<Record<string, string>>({});
  const [maxDepth, setMaxDepth] = useState('');
  const [namespace, setNamespace] = useState('');
  const [pruneError, setPruneError] = useState<string | null>(null);

  const [deleteName, setDeleteName] = useState('');
  const [destroyData, setDestroyData] = useState(false);
  const [keepJobConfigs, setKeepJobConfigs] = useState(false);

  useEffect(() => {
    setPolicy({});
    setMaxDepth('');
    setNamespace('');
    setDeleteName('');
    setDestroyData(false);
    setKeepJobConfigs(false);
    setPruneError(null);
  }, [sourceId, storeName]);

  const capGc = capabilityFor(capabilities, sourceId, 'pbs-gc');
  const capPruneStore = capabilityFor(capabilities, sourceId, 'pbs-prune-store');
  const capUpdate = capabilityFor(capabilities, sourceId, 'pbs-store-update');
  const capDelete = capabilityFor(capabilities, sourceId, 'pbs-store-delete');
  const capVerify = capabilityFor(capabilities, sourceId, 'pbs-verify');
  const adminOn = features.pbsAdmin === true;

  const canGc = adminOn && capGc.allowed;
  const canPruneStore = adminOn && capPruneStore.allowed;
  const canUpdate = adminOn && capUpdate.allowed;
  const canDelete = adminOn && capDelete.allowed && store !== null;
  const canVerify = capVerify.allowed;

  const uid = `pbs:${sourceId}/datastore/${storeName}`;
  const factor = store ? storeDedupFactor(store) : null;

  const policyFields: Array<[string, string, string]> = [
    ['keepLast', 'keep-last', 'Keep last'],
    ['keepHourly', 'keep-hourly', 'Keep hourly'],
    ['keepDaily', 'keep-daily', 'Keep daily'],
    ['keepWeekly', 'keep-weekly', 'Keep weekly'],
    ['keepMonthly', 'keep-monthly', 'Keep monthly'],
    ['keepYearly', 'keep-yearly', 'Keep yearly'],
  ];

  const submitPrune = (event: FormEvent): void => {
    event.preventDefault();
    setPruneError(null);
    const params: ActionParams = {};
    let any = false;
    for (const [key] of policyFields) {
      const raw = policy[key];
      if (raw === undefined || raw.trim() === '') continue;
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 0) {
        setPruneError('Retention values must be non-negative integers.');
        return;
      }
      (params as Record<string, unknown>)[key] = n;
      any = true;
    }
    if (maxDepth.trim() !== '') {
      const n = Number(maxDepth);
      if (!Number.isInteger(n) || n < 0) {
        setPruneError('max-depth must be a non-negative integer.');
        return;
      }
      params.maxDepth = n;
      any = true;
    }
    if (namespace.trim() !== '') params.namespace = namespace.trim();
    if (!any) {
      setPruneError('Set at least one keep-* option or max-depth.');
      return;
    }
    onAction({ type: 'pbs-prune-store', uid, params }, `Prune datastore ${storeName}`);
  };

  const submitDelete = (): void => {
    if (deleteName.trim() !== storeName) return;
    const params: ActionParams = {
      ...(destroyData ? { destroyData: true } : {}),
      ...(keepJobConfigs ? { keepJobConfigs: true } : {}),
    };
    onAction(
      { type: 'pbs-store-delete', uid, params },
      destroyData ? `DELETE datastore ${storeName} AND ITS DATA` : `Delete datastore ${storeName}`,
    );
  };

  if (overview.error) {
    return (
      <div className="pbs-view">
        <div className="pmx-alert pmx-alert-error">Cannot load PBS overview: {overview.error}</div>
      </div>
    );
  }
  if (overview.loading && !overview.data) {
    return <p className="pbs-muted">Loading datastore {storeName}…</p>;
  }
  if (!store) {
    return (
      <div className="pbs-view">
        <div className="pmx-alert pmx-alert-warn">
          Datastore {storeName} was not found on PBS source {sourceId}.
        </div>
      </div>
    );
  }

  const usage = store.usage;
  return (
    <div className="pbs-view">
      <div className="pbs-panel-head">
        <div>
          <div className="pbs-breadcrumb">
            {onBack ? (
              <button type="button" className="pbs-link" onClick={onBack}>
                {sourceId}
              </button>
            ) : (
              <span>{sourceId}</span>
            )}
            <span>/</span>
            <span>datastore</span>
          </div>
          <h2>{store.store}</h2>
          <p>
            {store.comment || 'PBS datastore'}
            {store.path ? ` · ${store.path}` : ''}
            {store.backend.type === 's3'
              ? ` · S3 ${store.backend.endpoint}/${store.backend.bucket}`
              : ' · local backend'}
          </p>
        </div>
        <div className="pbs-card-tools">
          <button
            type="button"
            className="pmx-btn pmx-btn-sm"
            onClick={() => setLocalNonce((n) => n + 1)}
            disabled={overview.loading}
          >
            {overview.loading ? 'Refreshing…' : 'Refresh'}
          </button>
          <button
            type="button"
            className="pmx-btn pmx-btn-sm"
            onClick={() =>
              onAction(
                { type: 'pbs-verify', uid, params: { datastore: store.store } },
                `Verify all snapshots on ${store.store}`,
              )
            }
            disabled={!canVerify}
            title={
              canVerify
                ? 'Verify every snapshot in this datastore'
                : (capVerify.reason ?? 'Datastore.Verify is not granted')
            }
          >
            Verify all
          </button>
          <button
            type="button"
            className="pmx-btn pmx-btn-primary pmx-btn-sm"
            onClick={() => onAction({ type: 'pbs-gc', uid }, `Run GC on ${store.store}`)}
            disabled={!canGc}
            title={
              canGc
                ? 'Run garbage collection now'
                : adminOn
                  ? (capGc.reason ?? 'Datastore.Modify is not granted')
                  : 'PBS admin is disabled (UNIDASH_ENABLE_PBS_ADMIN=false)'
            }
          >
            Run GC now
          </button>
        </div>
      </div>

      <div className="pbs-grid-2">
        <section className="pbs-card">
          <header className="pbs-card-head">
            <div>
              <h3>Storage usage</h3>
              <p>
                {usage
                  ? `${fmtBytes(usage.used)} used of ${fmtBytes(usage.max)}`
                  : 'Usage data unavailable'}
              </p>
            </div>
          </header>
          <div className="pbs-card-body pbs-usage-body">
            <SemiGauge
              label="Usage"
              percent={usage ? usagePct(usage) : null}
              caption={usage ? `${fmtBytes(usage.max - usage.used)} free` : 'No usage reported'}
              tone={usage && usagePct(usage) >= 90 ? 'danger' : usage && usagePct(usage) >= 85 ? 'warn' : 'accent'}
            />
            <div className="pbs-facts">
              <div>
                <span>Status</span>
                <strong>{store.mountStatus ?? store.status}</strong>
              </div>
              <div>
                <span>Backend</span>
                <strong>
                  {store.backend.type === 's3'
                    ? `S3 · ${store.backend.endpoint}`
                    : 'Local filesystem'}
                </strong>
                {store.backend.type === 's3' ? <small>{store.backend.bucket}</small> : null}
              </div>
              <div>
                <span>GC schedule</span>
                <strong>{store.gcSchedule || '—'}</strong>
              </div>
              <div>
                <span>Last GC</span>
                <strong>{fmtStamp(store.dedup?.gcAt ?? null)}</strong>
                {store.dedup?.gcState ? <small>{store.dedup.gcState}</small> : null}
              </div>
              <div>
                <span>Chunks on disk</span>
                <strong>{store.dedup?.diskChunks?.toLocaleString('en-GB') ?? '—'}</strong>
              </div>
              <div>
                <span>Maintenance</span>
                <strong>{store.maintenanceMode || 'none'}</strong>
              </div>
            </div>
          </div>
        </section>

        <section className="pbs-card">
          <header className="pbs-card-head">
            <div>
              <h3>Deduplication</h3>
              <p>
                {factor !== null
                  ? `×${factor.toFixed(2)} volume ratio from the last garbage collection`
                  : 'Statistics become available after garbage collection'}
              </p>
            </div>
          </header>
          <div className="pbs-card-body">
            <DedupBars dedup={store.dedup} />
          </div>
        </section>
      </div>

      <section className="pbs-card">
        <header className="pbs-card-head">
          <div>
            <h3>Prune datastore</h3>
            <p>Store-wide retention policy with dry-run preview in the confirmation dialog.</p>
          </div>
        </header>
        <div className="pbs-card-body">
          {!canPruneStore ? (
            <div className="pmx-alert pmx-alert-warn">
              Read-only:{' '}
              {adminOn
                ? (capPruneStore.reason ?? 'Datastore.Modify or Datastore.Prune is not granted')
                : 'PBS admin is disabled (UNIDASH_ENABLE_PBS_ADMIN=false).'}
            </div>
          ) : null}
          {pruneError ? <div className="pmx-alert pmx-alert-error">{pruneError}</div> : null}
          <form className="pbs-prune-form" onSubmit={submitPrune}>
            <div className="pbs-form-grid pbs-prune-grid">
              {policyFields.map(([key, label, title]) => (
                <label key={key} className="pmx-field">
                  <span>{title}</span>
                  <input
                    className="pmx-input"
                    type="number"
                    min={0}
                    value={policy[key] ?? ''}
                    disabled={!canPruneStore}
                    placeholder="—"
                    onChange={(e) => setPolicy((prev) => ({ ...prev, [key]: e.target.value }))}
                    title={label}
                  />
                </label>
              ))}
              <label className="pmx-field">
                <span>max-depth</span>
                <input
                  className="pmx-input"
                  type="number"
                  min={0}
                  value={maxDepth}
                  disabled={!canPruneStore}
                  placeholder="—"
                  onChange={(e) => setMaxDepth(e.target.value)}
                />
              </label>
              <label className="pmx-field">
                <span>Namespace (optional)</span>
                <input
                  className="pmx-input"
                  value={namespace}
                  disabled={!canPruneStore}
                  onChange={(e) => setNamespace(e.target.value)}
                />
              </label>
            </div>
            <div className="pbs-form-actions">
              <button type="submit" className="pmx-btn pmx-btn-danger" disabled={!canPruneStore}>
                Prune datastore…
              </button>
            </div>
          </form>
        </div>
      </section>

      <section className="pbs-card">
        <header className="pbs-card-head">
          <div>
            <h3>Settings</h3>
            <p>Editable datastore configuration (PBS 4.2).</p>
          </div>
        </header>
        <div className="pbs-card-body">
          <StoreSettingsForm
            key={`${sourceId}:${store.store}:${store.comment ?? ''}:${store.gcSchedule ?? ''}:${String(store.verifyNew)}:${store.notificationMode ?? ''}:${store.notifyUser ?? ''}:${store.tuning ?? ''}:${store.maintenanceMode ?? ''}`}
            sourceId={sourceId}
            storeName={store.store}
            canEdit={canUpdate}
            denyReason={
              adminOn
                ? (capUpdate.reason ?? 'Datastore.Modify is not granted')
                : 'PBS admin is disabled (UNIDASH_ENABLE_PBS_ADMIN=false).'
            }
            initial={{
              ...(store.comment !== undefined ? { comment: store.comment } : {}),
              ...(store.gcSchedule !== undefined ? { gcSchedule: store.gcSchedule } : {}),
              ...(store.verifyNew !== undefined ? { verifyNew: store.verifyNew } : {}),
              ...(store.notificationMode !== undefined
                ? { notificationMode: store.notificationMode }
                : {}),
              ...(store.notifyUser !== undefined ? { notifyUser: store.notifyUser } : {}),
              ...(store.tuning !== undefined ? { tuning: store.tuning } : {}),
              ...(store.maintenanceMode !== undefined
                ? { maintenanceMode: store.maintenanceMode }
                : {}),
            }}
            onAction={onAction}
          />
        </div>
      </section>

      <section className="pbs-card pbs-danger-card">
        <header className="pbs-card-head">
          <div>
            <h3>Danger zone</h3>
            <p>Remove this datastore configuration from PBS.</p>
          </div>
        </header>
        <div className="pbs-card-body">
          {!canDelete ? (
            <div className="pmx-alert pmx-alert-warn">
              Read-only:{' '}
              {adminOn
                ? (capDelete.reason ?? 'Datastore.Allocate is not granted')
                : 'PBS admin is disabled (UNIDASH_ENABLE_PBS_ADMIN=false).'}
            </div>
          ) : null}
          <p className="pbs-muted">
            Deleting a datastore removes its configuration and related job/ACL entries. By default
            the data on disk is left untouched. Destroying data is irreversible and requires an
            additional confirmation in the dry-run dialog.
          </p>
          <div className="pbs-checks">
            <label className="pbs-check">
              <input
                type="checkbox"
                checked={destroyData}
                disabled={!canDelete}
                onChange={(e) => setDestroyData(e.target.checked)}
              />
              <span className="pbs-danger-text">
                Also destroy the underlying backup data (destroy-data) — irreversible
              </span>
            </label>
            <label className="pbs-check">
              <input
                type="checkbox"
                checked={keepJobConfigs}
                disabled={!canDelete}
                onChange={(e) => setKeepJobConfigs(e.target.checked)}
              />
              <span>Keep related job configurations</span>
            </label>
          </div>
          <div className="pbs-delete-row">
            <label className="pmx-field">
              <span>
                Type <strong className="mono">{store.store}</strong> to confirm
              </span>
              <input
                className="pmx-input"
                value={deleteName}
                disabled={!canDelete}
                onChange={(e) => setDeleteName(e.target.value)}
                placeholder={store.store}
              />
            </label>
            <button
              type="button"
              className="pmx-btn pmx-btn-danger"
              disabled={!canDelete || deleteName.trim() !== store.store}
              onClick={submitDelete}
            >
              {destroyData ? 'Delete datastore and destroy data…' : 'Delete datastore…'}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
