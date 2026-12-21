import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { Capabilities, PbsS3Endpoint, PbsS3ListResponse } from '../../types';
import type { AuthFeatures } from '../../lib/auth';
import { apiFetch } from '../../lib/api';

interface S3FormState {
  editingId: string | null;
  id: string;
  endpoint: string;
  accessKey: string;
  secretKey: string;
  region: string;
  port: string;
  fingerprint: string;
  pathStyle: boolean;
  useNodeProxy: boolean;
}

const EMPTY_FORM: S3FormState = {
  editingId: null,
  id: '',
  endpoint: '',
  accessKey: '',
  secretKey: '',
  region: '',
  port: '',
  fingerprint: '',
  pathStyle: false,
  useNodeProxy: false,
};

export function PbsS3Panel({
  sourceId,
  features,
  capabilities,
  onChanged,
}: {
  sourceId: string;
  features: AuthFeatures;
  capabilities: Capabilities[];
  onChanged?: () => void;
}): JSX.Element {
  const [endpoints, setEndpoints] = useState<PbsS3Endpoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [form, setForm] = useState<S3FormState | null>(null);
  const [busy, setBusy] = useState(false);
  const [bucketResult, setBucketResult] = useState<Record<string, string>>({});

  const cap = capabilities.find((c) => c.source === sourceId && c.type === 'pbs');
  const s3Cap = cap?.s3Manage;
  const writable = features.pbsAdmin === true && s3Cap?.allowed === true;
  const denyReason = !features.pbsAdmin
    ? 'PBS admin is disabled (UNIDASH_ENABLE_PBS_ADMIN=false).'
    : (s3Cap?.reason ?? 'Sys.Modify is not granted on /system/s3-endpoint.');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<PbsS3ListResponse>(
        `/api/v1/pbs/s3?source=${encodeURIComponent(sourceId)}`,
      );
      setEndpoints(Array.isArray(res.endpoints) ? res.endpoints : []);
    } catch (e) {
      setEndpoints([]);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [sourceId]);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = (): void => {
    setForm({ ...EMPTY_FORM });
    setMessage(null);
    setError(null);
  };

  const openEdit = (ep: PbsS3Endpoint): void => {
    setForm({
      editingId: ep.id,
      id: ep.id,
      endpoint: ep.endpoint,
      accessKey: ep.accessKey ?? '',
      secretKey: '',
      region: ep.region ?? '',
      port: ep.port !== undefined ? String(ep.port) : '',
      fingerprint: ep.fingerprint ?? '',
      pathStyle: ep.pathStyle === true,
      useNodeProxy: ep.useNodeProxy === true,
    });
    setMessage(null);
    setError(null);
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!form || busy) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const body: Record<string, unknown> = {
        endpoint: form.endpoint.trim(),
        accessKey: form.accessKey.trim(),
        pathStyle: form.pathStyle,
        useNodeProxy: form.useNodeProxy,
      };
      if (form.region.trim()) body.region = form.region.trim();
      if (form.fingerprint.trim()) body.fingerprint = form.fingerprint.trim();
      if (form.port.trim()) {
        const port = Number(form.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          throw new Error('Port must be an integer between 1 and 65535');
        }
        body.port = port;
      }
      if (form.secretKey) body.secretKey = form.secretKey;
      if (form.editingId === null) {
        body.id = form.id.trim();
        if (!body.id) throw new Error('Endpoint ID is required');
        if (!form.secretKey) throw new Error('Secret key is required for a new endpoint');
        await apiFetch(`/api/v1/pbs/s3?source=${encodeURIComponent(sourceId)}`, {
          method: 'POST',
          body: JSON.stringify(body),
        });
        setMessage(`S3 endpoint ${form.id} created`);
      } else {
        await apiFetch(
          `/api/v1/pbs/s3/${encodeURIComponent(form.editingId)}?source=${encodeURIComponent(sourceId)}`,
          { method: 'PUT', body: JSON.stringify(body) },
        );
        setMessage(`S3 endpoint ${form.editingId} updated`);
      }
      setForm(null);
      await load();
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (ep: PbsS3Endpoint): Promise<void> => {
    if (busy) return;
    if (!window.confirm(`Delete S3 endpoint "${ep.id}"? PBS refuses if a datastore still uses it.`)) {
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await apiFetch(
        `/api/v1/pbs/s3/${encodeURIComponent(ep.id)}?source=${encodeURIComponent(sourceId)}`,
        { method: 'DELETE' },
      );
      setMessage(`S3 endpoint ${ep.id} deleted`);
      await load();
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const listBuckets = async (ep: PbsS3Endpoint): Promise<void> => {
    setBucketResult((prev) => ({ ...prev, [ep.id]: 'Loading buckets…' }));
    try {
      const res = await apiFetch<{ buckets: string[] }>(
        `/api/v1/pbs/s3/${encodeURIComponent(ep.id)}/buckets?source=${encodeURIComponent(sourceId)}`,
      );
      setBucketResult((prev) => ({
        ...prev,
        [ep.id]:
          res.buckets.length > 0
            ? `${res.buckets.length} bucket(s): ${res.buckets.join(', ')}`
            : 'No buckets found',
      }));
    } catch (e) {
      setBucketResult((prev) => ({
        ...prev,
        [ep.id]: `Error: ${e instanceof Error ? e.message : String(e)}`,
      }));
    }
  };

  return (
    <section className="pbs-card">
      <header className="pbs-card-head">
        <div>
          <h3>S3 endpoints</h3>
          <p>Remote object stores available to PBS datastores (requires PBS 4.2+).</p>
        </div>
        <div className="pbs-card-tools">
          <button type="button" className="pmx-btn pmx-btn-sm" onClick={() => void load()} disabled={loading}>
            Refresh
          </button>
          <button
            type="button"
            className="pmx-btn pmx-btn-primary pmx-btn-sm"
            onClick={openCreate}
            disabled={!writable || busy || loading}
            title={writable ? 'Create an S3 endpoint' : denyReason}
          >
            + Add S3 endpoint
          </button>
        </div>
      </header>

      <div className="pbs-card-body">
        {!writable ? <div className="pmx-alert pmx-alert-warn">Read-only: {denyReason}</div> : null}
        {message ? <div className="pmx-alert">{message}</div> : null}
        {error ? <div className="pmx-alert pmx-alert-error">{error}</div> : null}

        {form ? (
          <form className="pbs-form-card" onSubmit={(event) => void submit(event)}>
            <header className="pbs-form-head">
              <div>
                <h4>{form.editingId === null ? 'New S3 endpoint' : `Edit S3 endpoint ${form.editingId}`}</h4>
                <p>The secret key is write-only and is never returned by the API.</p>
              </div>
            </header>
            <div className="pbs-form-grid">
              <label className="pmx-field">
                <span>Endpoint ID</span>
                <input
                  className="pmx-input"
                  value={form.id}
                  disabled={form.editingId !== null || busy}
                  placeholder="garage"
                  pattern="[a-z0-9][a-z0-9_-]{0,63}"
                  onChange={(e) => setForm({ ...form, id: e.target.value })}
                  required
                />
              </label>
              <label className="pmx-field">
                <span>Endpoint (host or template)</span>
                <input
                  className="pmx-input"
                  value={form.endpoint}
                  disabled={busy}
                  placeholder="{{bucket}}.s3.{{region}}.example.com or garage.local:3900"
                  onChange={(e) => setForm({ ...form, endpoint: e.target.value })}
                  required
                />
              </label>
              <label className="pmx-field">
                <span>Access key</span>
                <input
                  className="pmx-input"
                  value={form.accessKey}
                  disabled={busy}
                  autoComplete="off"
                  onChange={(e) => setForm({ ...form, accessKey: e.target.value })}
                  required
                />
              </label>
              <label className="pmx-field">
                <span>Secret key {form.editingId !== null ? '(leave blank to keep)' : ''}</span>
                <input
                  className="pmx-input"
                  type="password"
                  value={form.secretKey}
                  disabled={busy}
                  autoComplete="new-password"
                  onChange={(e) => setForm({ ...form, secretKey: e.target.value })}
                  required={form.editingId === null}
                />
              </label>
              <label className="pmx-field">
                <span>Region (optional)</span>
                <input
                  className="pmx-input"
                  value={form.region}
                  disabled={busy}
                  placeholder="us-east-1 or auto"
                  onChange={(e) => setForm({ ...form, region: e.target.value })}
                />
              </label>
              <label className="pmx-field">
                <span>Port (optional)</span>
                <input
                  className="pmx-input"
                  type="number"
                  min={1}
                  max={65535}
                  value={form.port}
                  disabled={busy}
                  placeholder="443 / 3900"
                  onChange={(e) => setForm({ ...form, port: e.target.value })}
                />
              </label>
              <label className="pmx-field pbs-field-wide">
                <span>TLS certificate fingerprint (optional)</span>
                <input
                  className="pmx-input"
                  value={form.fingerprint}
                  disabled={busy}
                  placeholder="AA:BB:CC:…"
                  onChange={(e) => setForm({ ...form, fingerprint: e.target.value })}
                />
              </label>
            </div>
            <div className="pbs-checks">
              <label className="pbs-check">
                <input
                  type="checkbox"
                  checked={form.pathStyle}
                  disabled={busy}
                  onChange={(e) => setForm({ ...form, pathStyle: e.target.checked })}
                />
                <span>Path-style bucket addressing</span>
              </label>
              <label className="pbs-check">
                <input
                  type="checkbox"
                  checked={form.useNodeProxy}
                  disabled={busy}
                  onChange={(e) => setForm({ ...form, useNodeProxy: e.target.checked })}
                />
                <span>Use PBS node HTTP proxy</span>
              </label>
            </div>
            <div className="pbs-form-actions">
              <button type="submit" className="pmx-btn pmx-btn-primary" disabled={busy}>
                {busy ? 'Saving…' : form.editingId === null ? 'Create endpoint' : 'Save changes'}
              </button>
              <button type="button" className="pmx-btn" onClick={() => setForm(null)} disabled={busy}>
                Cancel
              </button>
            </div>
          </form>
        ) : null}

        {loading ? (
          <p className="pbs-muted">Loading S3 endpoints…</p>
        ) : endpoints.length === 0 && !error ? (
          <p className="pbs-muted">
            No S3 endpoint configured on this PBS (or the PBS version does not expose /config/s3).
          </p>
        ) : (
          <div className="pmx-table-wrap">
            <table className="pmx-table pbs-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Endpoint</th>
                  <th>Region / port</th>
                  <th>Options</th>
                  <th style={{ width: '250px' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {endpoints.map((ep) => (
                  <tr key={ep.id}>
                    <td>
                      <strong className="mono">{ep.id}</strong>
                    </td>
                    <td className="mono">{ep.endpoint}</td>
                    <td className="mono pmx-muted">
                      {[ep.region, ep.port].filter((v) => v !== undefined && v !== '').join(' · ') || '—'}
                    </td>
                    <td>
                      <span className="pbs-pill">{ep.pathStyle ? 'path-style' : 'vhost-style'}</span>{' '}
                      {ep.useNodeProxy ? <span className="pbs-pill">node proxy</span> : null}
                    </td>
                    <td>
                      <div className="pbs-btn-row">
                        <button
                          type="button"
                          className="pmx-btn pmx-btn-sm"
                          onClick={() => void listBuckets(ep)}
                        >
                          Buckets
                        </button>
                        <button
                          type="button"
                          className="pmx-btn pmx-btn-sm"
                          disabled={!writable || busy}
                          onClick={() => openEdit(ep)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="pmx-btn pmx-btn-sm pmx-btn-danger"
                          disabled={!writable || busy}
                          onClick={() => void remove(ep)}
                        >
                          Delete
                        </button>
                      </div>
                      {bucketResult[ep.id] ? (
                        <div className="pbs-bucket-result">{bucketResult[ep.id]}</div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
