import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type {
  ActionParams,
  ActionType,
  Capabilities,
  PbsDedupRaw,
  PbsOverviewResponse,
  PbsS3ListResponse,
  PbsStoreInfo,
  Snapshot,
} from '../../types';
import type { AuthFeatures } from '../../lib/auth';
import { apiFetch } from '../../lib/api';
import { useEndpoint } from '../../hooks/useEndpoint';
import { fmtBytes, fmtStamp, usagePct } from '../../lib/format';
import { DedupBars, SemiGauge, UsageBar } from '../charts';
import { PbsS3Panel } from './PbsS3Panel';

export interface PbsActionRequest {
  type: ActionType;
  uid: string;
  params?: ActionParams;
}

export interface PbsTabProps {
  sourceId: string;
  snapshot: Snapshot | null;
  capabilities: Capabilities[];
  features: AuthFeatures;
  refreshNonce: number;
  onAction: (request: PbsActionRequest, title: string) => void;
}

export function capabilityFor(
  capabilities: Capabilities[],
  sourceId: string,
  action: ActionType,
): { allowed: boolean; reason?: string } {
  const cap = capabilities.find((c) => c.source === sourceId && c.type === 'pbs');
  const entry = cap?.actions.find((a) => a.action === action);
  if (!entry) return { allowed: false, reason: 'Capability information is not available.' };
  return { allowed: entry.allowed, reason: entry.reason };
}

export function storeDedupFactor(store: PbsStoreInfo): number | null {
  if (!store.dedup || store.dedup.diskBytes <= 0) return null;
  return store.dedup.indexDataBytes / store.dedup.diskBytes;
}

function aggregateDedup(stores: PbsStoreInfo[]): PbsDedupRaw | null {
  let found = false;
  const out: PbsDedupRaw = {
    indexDataBytes: 0,
    diskBytes: 0,
    diskChunks: 0,
    gcAt: null,
  };
  let latestGc = -1;
  for (const store of stores) {
    if (!store.dedup) continue;
    found = true;
    out.indexDataBytes += store.dedup.indexDataBytes;
    out.diskBytes += store.dedup.diskBytes;
    out.diskChunks = (out.diskChunks ?? 0) + (store.dedup.diskChunks ?? 0);
    if (store.dedup.gcAt && store.dedup.gcAt > latestGc) {
      latestGc = store.dedup.gcAt;
      out.gcAt = store.dedup.gcAt;
      if (store.dedup.gcState) out.gcState = store.dedup.gcState;
    }
  }
  return found ? out : null;
}

function CreateStoreForm({
  sourceId,
  onAction,
  onClose,
}: {
  sourceId: string;
  onAction: PbsTabProps['onAction'];
  onClose: () => void;
}): JSX.Element {
  const [name, setName] = useState('');
  const [path, setPath] = useState('');
  const [backendType, setBackendType] = useState<'local' | 's3'>('local');
  const [endpoints, setEndpoints] = useState<Array<{ id: string; endpoint: string }>>([]);
  const [s3Endpoint, setS3Endpoint] = useState('');
  const [s3Bucket, setS3Bucket] = useState('');
  const [buckets, setBuckets] = useState<string[]>([]);
  const [comment, setComment] = useState('');
  const [gcSchedule, setGcSchedule] = useState('');
  const [pruneSchedule, setPruneSchedule] = useState('');
  const [verifyNew, setVerifyNew] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadingBuckets, setLoadingBuckets] = useState(false);

  useEffect(() => {
    if (backendType !== 's3') return;
    let cancelled = false;
    void apiFetch<PbsS3ListResponse>(`/api/v1/pbs/s3?source=${encodeURIComponent(sourceId)}`)
      .then((res) => {
        if (cancelled) return;
        setEndpoints(res.endpoints.map((e) => ({ id: e.id, endpoint: e.endpoint })));
        if (res.endpoints.length > 0 && !s3Endpoint) setS3Endpoint(res.endpoints[0]!.id);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [backendType, sourceId, s3Endpoint]);

  const loadBuckets = async (): Promise<void> => {
    if (!s3Endpoint) return;
    setLoadingBuckets(true);
    setError(null);
    try {
      const res = await apiFetch<{ buckets: string[] }>(
        `/api/v1/pbs/s3/${encodeURIComponent(s3Endpoint)}/buckets?source=${encodeURIComponent(sourceId)}`,
      );
      setBuckets(res.buckets);
      if (res.buckets.length > 0 && !res.buckets.includes(s3Bucket)) setS3Bucket(res.buckets[0]!);
      if (res.buckets.length === 0) setError('No buckets are accessible with this endpoint.');
    } catch (e) {
      setBuckets([]);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingBuckets(false);
    }
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setError(null);
    const cleanName = name.trim();
    if (!/^[a-z][a-z0-9._-]{0,63}$/.test(cleanName)) {
      setError('Name must match [a-z][a-z0-9._-]{0,63}.');
      return;
    }
    const cleanPath = path.trim();
    if (!cleanPath.startsWith('/')) {
      setError('Path must be an absolute path (starting with /).');
      return;
    }
    if (backendType === 's3' && (!s3Endpoint || !s3Bucket.trim())) {
      setError('Choose an S3 endpoint and bucket for an S3-backed datastore.');
      return;
    }
    const params: ActionParams = {
      name: cleanName,
      path: cleanPath,
      backendType,
      ...(backendType === 's3'
        ? { s3Endpoint, s3Bucket: s3Bucket.trim() }
        : {}),
      ...(comment.trim() ? { comment: comment.trim() } : {}),
      ...(gcSchedule.trim() ? { gcSchedule: gcSchedule.trim() } : {}),
      ...(pruneSchedule.trim() ? { pruneSchedule: pruneSchedule.trim() } : {}),
      ...(verifyNew ? { verifyNew: true } : {}),
    };
    onAction(
      { type: 'pbs-store-create', uid: `pbs:${sourceId}/datastore/new`, params },
      `Create datastore ${cleanName}`,
    );
    onClose();
  };

  return (
    <form className="pbs-form-card" onSubmit={submit}>
      <header className="pbs-form-head">
        <div>
          <h4>Add datastore</h4>
          <p>Create a local or S3-backed PBS datastore. The dry-run preview will show every effect before confirmation.</p>
        </div>
      </header>
      {error ? <div className="pmx-alert pmx-alert-error">{error}</div> : null}
      <div className="pbs-form-grid">
        <label className="pmx-field">
          <span>Name</span>
          <input
            className="pmx-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="backup-store"
            pattern="[a-z][a-z0-9._-]{0,63}"
            required
          />
        </label>
        <label className="pmx-field">
          <span>Backend</span>
          <select
            className="pmx-select"
            value={backendType}
            onChange={(e) => setBackendType(e.target.value as 'local' | 's3')}
          >
            <option value="local">Local filesystem</option>
            <option value="s3">S3 compatible (local cache)</option>
          </select>
        </label>
        <label className="pmx-field pbs-field-wide">
          <span>{backendType === 's3' ? 'Local cache path (absolute)' : 'Backing path (absolute)'}</span>
          <input
            className="pmx-input"
            value={path}
            onChange={(e) => setPath(e.target.value)}
            placeholder={backendType === 's3' ? '/mnt/datastore/cache/store' : '/mnt/datastore/store'}
            required
          />
        </label>
        {backendType === 's3' ? (
          <>
            <label className="pmx-field">
              <span>S3 endpoint</span>
              <select
                className="pmx-select"
                value={s3Endpoint}
                onChange={(e) => {
                  setS3Endpoint(e.target.value);
                  setBuckets([]);
                }}
                required
              >
                <option value="">Select endpoint…</option>
                {endpoints.map((ep) => (
                  <option key={ep.id} value={ep.id}>
                    {ep.id} · {ep.endpoint}
                  </option>
                ))}
              </select>
            </label>
            <label className="pmx-field">
              <span>Bucket</span>
              <div className="pbs-inline-field">
                <input
                  className="pmx-input"
                  value={s3Bucket}
                  onChange={(e) => setS3Bucket(e.target.value)}
                  list="pbs-bucket-options"
                  placeholder="pbs-backups"
                  required
                />
                <datalist id="pbs-bucket-options">
                  {buckets.map((b) => (
                    <option key={b} value={b} />
                  ))}
                </datalist>
                <button
                  type="button"
                  className="pmx-btn pmx-btn-sm"
                  onClick={() => void loadBuckets()}
                  disabled={!s3Endpoint || loadingBuckets}
                >
                  {loadingBuckets ? 'Loading…' : 'List buckets'}
                </button>
              </div>
            </label>
          </>
        ) : null}
        <label className="pmx-field">
          <span>GC schedule (optional)</span>
          <input
            className="pmx-input"
            value={gcSchedule}
            onChange={(e) => setGcSchedule(e.target.value)}
            placeholder="daily"
          />
        </label>
        <label className="pmx-field">
          <span>Prune schedule (optional)</span>
          <input
            className="pmx-input"
            value={pruneSchedule}
            onChange={(e) => setPruneSchedule(e.target.value)}
            placeholder="daily"
          />
        </label>
        <label className="pmx-field pbs-field-wide">
          <span>Comment (optional)</span>
          <input
            className="pmx-input"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="Short description"
          />
        </label>
      </div>
      <div className="pbs-checks">
        <label className="pbs-check">
          <input type="checkbox" checked={verifyNew} onChange={(e) => setVerifyNew(e.target.checked)} />
          <span>Verify new backups immediately (verify-new)</span>
        </label>
      </div>
      <div className="pbs-form-actions">
        <button type="submit" className="pmx-btn pmx-btn-primary">
          Review and create…
        </button>
        <button type="button" className="pmx-btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function PbsSourceTab({
  sourceId,
  capabilities,
  features,
  refreshNonce,
  onAction,
  onOpenStore,
}: PbsTabProps & { onOpenStore: (sourceId: string, store: string) => void }): JSX.Element {
  const [localNonce, setLocalNonce] = useState(0);
  const [wizardOpen, setWizardOpen] = useState(false);
  const overview = useEndpoint<PbsOverviewResponse>(
    `/api/v1/pbs/overview?source=${encodeURIComponent(sourceId)}`,
    true,
    refreshNonce + localNonce,
  );

  const data = overview.data?.sources.find((s) => s.source === sourceId) ?? null;
  const node = data?.node;
  const stores = data?.stores ?? [];

  const aggregate = useMemo(() => {
    let used = 0;
    let max = 0;
    let any = false;
    for (const s of stores) {
      if (!s.usage) continue;
      any = true;
      used += s.usage.used;
      max += s.usage.max;
    }
    return any && max > 0 ? { used, max } : null;
  }, [stores]);
  const dedup = useMemo(() => aggregateDedup(stores), [stores]);

  const createCap = capabilityFor(capabilities, sourceId, 'pbs-store-create');
  const canCreate = features.pbsAdmin === true && createCap.allowed;
  const denyCreate = !features.pbsAdmin
    ? 'PBS admin is disabled (UNIDASH_ENABLE_PBS_ADMIN=false).'
    : (createCap.reason ?? 'Datastore.Allocate is not granted.');

  return (
    <div className="pbs-view">
      {overview.error ? (
        <div className="pmx-alert pmx-alert-error">Cannot load PBS overview: {overview.error}</div>
      ) : null}
      {data?.errors && data.errors.length > 0 ? (
        <div className="pmx-alert pmx-alert-warn">
          Partial PBS data: {data.errors.slice(0, 3).join(' · ')}
          {data.errors.length > 3 ? ` (+${data.errors.length - 3} more)` : ''}
        </div>
      ) : null}

      <div className="pbs-panel-head">
        <div>
          <h2>Resources</h2>
          <p>
            {node?.name ? `Node ${node.name}` : 'PBS node'}
            {node?.version ? ` · PBS ${node.version}` : ''}
            {node?.uptime !== undefined ? ` · uptime ${Math.round(node.uptime / 86400)} d` : ''}
            {stores.length > 0 ? ` · ${stores.length} datastore(s)` : ''}
          </p>
        </div>
        <div className="pbs-card-tools">
          <button
            type="button"
            className="pmx-btn pmx-btn-sm"
            onClick={() => setLocalNonce((n) => n + 1)}
            disabled={overview.loading}
          >
            {overview.loading ? 'Refreshing…' : 'Refresh PBS data'}
          </button>
          <button
            type="button"
            className="pmx-btn pmx-btn-primary pmx-btn-sm"
            onClick={() => setWizardOpen(true)}
            disabled={!canCreate}
            title={canCreate ? 'Create a datastore' : denyCreate}
          >
            + Add datastore
          </button>
        </div>
      </div>

      {overview.loading && !data ? <p className="pbs-muted">Loading PBS node and datastore data…</p> : null}

      <div className="pbs-grid-2">
        <section className="pbs-card">
          <header className="pbs-card-head">
            <div>
              <h3>Node resources</h3>
              <p>CPU, memory and total datastore capacity.</p>
            </div>
          </header>
          <div className="pbs-card-body">
            {node && !node.available ? (
              <div className="pmx-alert pmx-alert-warn">
                Node metrics unavailable: {node.reason ?? 'Sys.Audit permission not granted'}
              </div>
            ) : null}
            <div className="resource-gauges">
              <SemiGauge
                label="CPU"
                percent={node?.cpu ? usagePct(node.cpu) : null}
                caption={
                  node?.cpu
                    ? `of ${Math.round(node.cpu.max)} CPU(s) · ${node.cpu.used.toFixed(1)} used`
                    : node?.available === false
                      ? 'Requires Sys.Audit'
                      : node
                        ? 'No CPU data'
                        : 'Loading…'
                }
                segmented
              />
              <SemiGauge
                label="Memory"
                percent={node?.mem ? usagePct(node.mem) : null}
                caption={
                  node?.mem
                    ? `${fmtBytes(node.mem.used)} of ${fmtBytes(node.mem.max)}`
                    : node?.available === false
                      ? 'Requires Sys.Audit'
                      : node
                        ? 'No memory data'
                        : 'Loading…'
                }
                segmented
              />
              <SemiGauge
                label="Datastore storage"
                percent={aggregate ? usagePct(aggregate) : null}
                caption={aggregate ? `${fmtBytes(aggregate.used)} of ${fmtBytes(aggregate.max)}` : 'No datastore usage'}
                segmented
                tone={aggregate && usagePct(aggregate) >= 85 ? 'warn' : 'accent'}
              />
            </div>
          </div>
        </section>

        <section className="pbs-card">
          <header className="pbs-card-head">
            <div>
              <h3>Deduplication</h3>
              <p>Aggregated across all datastores · based on the last GC.</p>
            </div>
          </header>
          <div className="pbs-card-body">
            <DedupBars dedup={dedup} />
          </div>
        </section>
      </div>

      {wizardOpen ? (
        <section className="pbs-card">
          <div className="pbs-card-body">
            <CreateStoreForm
              sourceId={sourceId}
              onAction={onAction}
              onClose={() => setWizardOpen(false)}
            />
          </div>
        </section>
      ) : null}

      <section className="pbs-card">
        <header className="pbs-card-head">
          <div>
            <h3>Datastores</h3>
            <p>Usage, deduplication, backend and schedules. Open a store to manage it.</p>
          </div>
        </header>
        <div className="pbs-card-body">
          <div className="pmx-table-wrap">
            <table className="pmx-table pbs-table pbs-store-table">
              <thead>
                <tr>
                  <th>Store</th>
                  <th>Backend</th>
                  <th style={{ width: '150px' }}>Usage</th>
                  <th style={{ width: '130px' }}>Dedup factor</th>
                  <th style={{ width: '150px' }}>Last GC</th>
                  <th style={{ width: '110px' }}>GC schedule</th>
                  <th style={{ width: '100px' }}>Status</th>
                  <th style={{ width: '84px' }}></th>
                </tr>
              </thead>
              <tbody>
                {stores.map((store) => {
                  const factor = storeDedupFactor(store);
                  const pct = store.usage ? usagePct(store.usage) : null;
                  return (
                    <tr
                      key={store.uid}
                      className="pmx-table-click"
                      onClick={() => onOpenStore(sourceId, store.store)}
                    >
                      <td>
                        <div className="pmx-cell-title">{store.store}</div>
                        {store.comment ? <div className="pmx-cell-sub">{store.comment}</div> : null}
                        {store.maintenanceMode ? (
                          <div className="pmx-cell-sub">maintenance: {store.maintenanceMode}</div>
                        ) : null}
                      </td>
                      <td>
                        {store.backend.type === 's3' ? (
                          <>
                            <span className="pbs-pill">S3</span>
                            <div className="pmx-cell-sub mono">
                              {store.backend.endpoint}/{store.backend.bucket}
                            </div>
                          </>
                        ) : (
                          <span className="pbs-pill">local</span>
                        )}
                      </td>
                      <td>
                        <UsageBar percent={pct} tone="pbs" />
                        {store.usage ? (
                          <div className="pmx-cell-sub mono">
                            {fmtBytes(store.usage.used)} / {fmtBytes(store.usage.max)}
                          </div>
                        ) : null}
                      </td>
                      <td>
                        {factor !== null ? (
                          <strong className="pbs-dedup-factor">×{factor.toFixed(2)}</strong>
                        ) : (
                          <span className="pmx-muted">—</span>
                        )}
                        {store.dedup && store.dedup.diskBytes > 0 ? (
                          <div className="pmx-cell-sub">
                            saved {fmtBytes(Math.max(0, store.dedup.indexDataBytes - store.dedup.diskBytes))}
                          </div>
                        ) : null}
                      </td>
                      <td className="mono pmx-muted">{fmtStamp(store.dedup?.gcAt ?? null)}</td>
                      <td className="mono pmx-muted">{store.gcSchedule || '—'}</td>
                      <td>
                        <span className="pmx-state">
                          <span
                            className={`dot ${store.status === 'running' ? 'dot-ok' : 'dot-danger'}`}
                            aria-hidden="true"
                          />
                          {store.mountStatus ?? store.status}
                        </span>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="pmx-btn pmx-btn-sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenStore(sourceId, store.store);
                          }}
                        >
                          Manage
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {stores.length === 0 && !overview.loading ? (
                  <tr>
                    <td colSpan={8} className="pmx-muted">
                      No datastore reported by this PBS.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <PbsS3Panel
        sourceId={sourceId}
        features={features}
        capabilities={capabilities}
        onChanged={() => setLocalNonce((n) => n + 1)}
      />
    </div>
  );
}
