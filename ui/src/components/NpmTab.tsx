import { useCallback, useEffect, useRef, useState } from 'react';
import type { AuthFeatures } from '../lib/auth';
import { apiFetch } from '../lib/api';
import { Dot } from './ui';
import {
  asRecord,
  asRecordArray,
  bool,
  num,
  str,
  strArray,
  type NpmKind,
  type NpmRecord,
  type NpmStatus,
  type RelatedLists,
} from './npm/types';
import { ProxyHostWizard } from './npm/ProxyHostWizard';
import { RedirectionHostWizard } from './npm/RedirectionHostWizard';
import { StreamWizard } from './npm/StreamWizard';
import { CertificateWizard } from './npm/CertificateWizard';
import { AccessListWizard } from './npm/AccessListWizard';
import { WizardLoadingDialog } from './npm/WizardModal';

const KINDS: Array<{ value: NpmKind; label: string; singular: string }> = [
  { value: 'proxy-hosts', label: 'Proxy Hosts', singular: 'Proxy Host' },
  { value: 'redirection-hosts', label: 'Redirections', singular: 'Redirection Host' },
  { value: 'streams', label: 'Streams', singular: 'Stream' },
  { value: 'certificates', label: 'Certificates', singular: 'Certificate' },
  { value: 'access-lists', label: 'Access Lists', singular: 'Access List' },
];

function singularFor(kind: NpmKind): string {
  return KINDS.find((entry) => entry.value === kind)?.singular ?? kind;
}

interface EditorState {
  kind: NpmKind;
  id: number | null;
  initial: NpmRecord | null;
  loading: boolean;
  loadError: string | null;
}

function summary(kind: NpmKind, raw: unknown): string {
  const o = asRecord(raw);
  const domains = strArray(o.domain_names).join(', ');
  if (kind === 'proxy-hosts') {
    return `${domains || '—'} → ${str(o.forward_scheme, 'http')}://${str(o.forward_host)}:${str(o.forward_port)}`;
  }
  if (kind === 'redirection-hosts') {
    return `${domains || '—'} ⇒ ${str(o.forward_scheme, 'https')}://${str(o.forward_domain_name)} (${str(o.forward_http_code, '301')})`;
  }
  if (kind === 'streams') {
    const protocols = [
      bool(o.tcp_forwarding) ? 'TCP' : '',
      bool(o.udp_forwarding) ? 'UDP' : '',
    ]
      .filter(Boolean)
      .join('/');
    return `:${str(o.incoming_port)} → ${str(o.forwarding_host)}:${str(o.forwarding_port)}${
      protocols ? ` · ${protocols}` : ''
    }`;
  }
  if (kind === 'certificates') {
    return `${domains || str(o.nice_name, '—')} · ${str(o.provider, 'certificate')}`;
  }
  const rulesCount = Array.isArray(o.clients)
    ? o.clients.filter((entry) => str(asRecord(entry).address) !== '').length
    : Array.isArray(o.items)
      ? o.items.filter((entry) => str(asRecord(entry).address) !== '').length
      : 0;
  const usersCount = Array.isArray(o.items)
    ? o.items.filter((entry) => str(asRecord(entry).username) !== '').length
    : 0;
  return `${str(o.name, '—')} · ${rulesCount} rule${rulesCount === 1 ? '' : 's'}${
    usersCount > 0 ? ` · ${usersCount} user${usersCount === 1 ? '' : 's'}` : ''
  }`;
}

function cellSub(kind: NpmKind, raw: unknown): string {
  const o = asRecord(raw);
  const base = `${kind}/${str(o.id, '')}`;
  if (kind === 'certificates') {
    const expires = str(o.expires_on).trim();
    return expires ? `${base} · expires ${expires}` : base;
  }
  return base;
}

function isEnabled(raw: unknown): boolean | null {
  const o = asRecord(raw);
  return typeof o.enabled === 'boolean' ? o.enabled : null;
}

export function NpmTab({ features }: { features: AuthFeatures }): JSX.Element {
  const [status, setStatus] = useState<NpmStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [kind, setKind] = useState<NpmKind>('proxy-hosts');
  const [items, setItems] = useState<NpmRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [accessLists, setAccessLists] = useState<NpmRecord[]>([]);
  const [certificates, setCertificates] = useState<NpmRecord[]>([]);
  const editSeq = useRef(0);
  const listSeq = useRef(0);

  const loadStatus = useCallback(async () => {
    try {
      const next = await apiFetch<NpmStatus>('/api/v1/npm/status');
      setStatus(next);
      setStatusError(null);
    } catch (e) {
      setStatusError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const load = useCallback(async (targetKind: NpmKind) => {
    const seq = listSeq.current + 1;
    listSeq.current = seq;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ items?: unknown[] }>(`/api/v1/npm/${targetKind}`);
      if (listSeq.current !== seq) return;
      setItems(Array.isArray(res.items) ? asRecordArray(res.items) : []);
    } catch (e) {
      if (listSeq.current !== seq) return;
      setItems([]);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (listSeq.current === seq) setLoading(false);
    }
  }, []);

  const loadRefs = useCallback(async () => {
    const [listsResult, certsResult] = await Promise.allSettled([
      apiFetch<{ items?: unknown[] }>('/api/v1/npm/access-lists'),
      apiFetch<{ items?: unknown[] }>('/api/v1/npm/certificates'),
    ]);
    if (listsResult.status === 'fulfilled') {
      setAccessLists(asRecordArray(listsResult.value.items));
    }
    if (certsResult.status === 'fulfilled') {
      setCertificates(asRecordArray(certsResult.value.items));
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    void loadRefs();
  }, [loadStatus, loadRefs]);

  useEffect(() => {
    void load(kind);
    editSeq.current += 1;
    setEditor(null);
    setSaveError(null);
    setMessage(null);
  }, [kind, load]);

  const writable = Boolean(features.npmWrite && status?.writeEnabled);
  const kindMeta = KINDS.find((entry) => entry.value === kind) ?? KINDS[0]!;

  const refresh = async (): Promise<void> => {
    await Promise.all([load(kind), loadRefs(), loadStatus()]);
  };

  const closeEditor = useCallback((): void => {
    editSeq.current += 1;
    setEditor(null);
    setSaveError(null);
  }, []);

  const loadEditorItem = useCallback((targetKind: NpmKind, id: number): void => {
    const seq = editSeq.current + 1;
    editSeq.current = seq;
    setEditor((prev) =>
      prev && prev.kind === targetKind && prev.id === id
        ? { ...prev, loading: true, loadError: null, initial: null }
        : prev,
    );
    void apiFetch<{ item?: unknown }>(`/api/v1/npm/${targetKind}/${id}`)
      .then((res) => {
        if (editSeq.current !== seq) return;
        const raw =
          res && typeof res === 'object' && 'item' in res
            ? (res as { item?: unknown }).item
            : res;
        const record = asRecord(raw);
        setEditor((prev) =>
          prev && prev.kind === targetKind && prev.id === id
            ? { ...prev, loading: false, loadError: null, initial: record }
            : prev,
        );
      })
      .catch((e: unknown) => {
        if (editSeq.current !== seq) return;
        setEditor((prev) =>
          prev && prev.kind === targetKind && prev.id === id
            ? {
                ...prev,
                loading: false,
                initial: null,
                loadError: e instanceof Error ? e.message : String(e),
              }
            : prev,
        );
      });
  }, []);

  const openCreate = (): void => {
    if (!writable || busy) return;
    editSeq.current += 1;
    setMessage(null);
    setSaveError(null);
    setEditor({ kind, id: null, initial: {}, loading: false, loadError: null });
    void loadRefs();
  };

  const openEdit = (raw: NpmRecord): void => {
    if (busy) return;
    const id = num(raw.id, 0);
    if (!Number.isInteger(id) || id <= 0) {
      setError('This NPM resource has no valid id.');
      return;
    }
    setMessage(null);
    setSaveError(null);
    if (kind === 'certificates') {
      editSeq.current += 1;
      setEditor({ kind, id, initial: raw, loading: false, loadError: null });
      return;
    }
    setEditor({ kind, id, initial: null, loading: true, loadError: null });
    loadEditorItem(kind, id);
    void loadRefs();
  };

  const save = async (payload: NpmRecord): Promise<void> => {
    if (!editor || busy) return;
    const target = editor;
    setBusy(true);
    setSaveError(null);
    try {
      if (target.id === null) {
        await apiFetch(`/api/v1/npm/${target.kind}`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setMessage(`${singularFor(target.kind)} created`);
      } else {
        await apiFetch(`/api/v1/npm/${target.kind}/${target.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setMessage(`${singularFor(target.kind)} #${target.id} updated`);
      }
      editSeq.current += 1;
      setEditor(null);
      await Promise.all([load(target.kind), loadRefs()]);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (raw: NpmRecord): Promise<void> => {
    const id = num(raw.id, 0);
    if (busy || id <= 0) return;
    const label = summary(kind, raw);
    if (!window.confirm(`Delete NPM ${singularFor(kind)} #${id} (${label})? This cannot be undone.`)) {
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/v1/npm/${kind}/${id}`, { method: 'DELETE' });
      setMessage(`${singularFor(kind)} #${id} deleted`);
      await Promise.all([load(kind), loadRefs()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const renew = async (raw: NpmRecord): Promise<void> => {
    const id = num(raw.id, 0);
    if (busy || id <= 0) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/v1/npm/certificates/${id}/renew`, { method: 'POST' });
      setMessage(`Certificate #${id} renewal requested`);
      await Promise.all([load(kind), loadRefs()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const renderWizard = (): JSX.Element | null => {
    if (!editor) return null;
    if (editor.initial === null) {
      return (
        <WizardLoadingDialog
          title={
            editor.id !== null
              ? `Edit ${singularFor(editor.kind)} #${editor.id}`
              : `New ${singularFor(editor.kind)}`
          }
          loading={editor.loading}
          error={editor.loadError}
          onRetry={() => {
            if (editor.id !== null) loadEditorItem(editor.kind, editor.id);
          }}
          onClose={closeEditor}
        />
      );
    }

    const related: RelatedLists = { accessLists, certificates };
    const initial = editor.id === null ? null : editor.initial;
    const wizardKey = `${editor.kind}-${editor.id ?? 'new'}`;
    const common = {
      related,
      busy,
      error: saveError,
      onCancel: closeEditor,
      onSubmit: (payload: NpmRecord) => {
        void save(payload);
      },
    };

    if (editor.kind === 'proxy-hosts') {
      return <ProxyHostWizard key={wizardKey} initial={initial} {...common} />;
    }
    if (editor.kind === 'redirection-hosts') {
      return <RedirectionHostWizard key={wizardKey} initial={initial} {...common} />;
    }
    if (editor.kind === 'streams') {
      return <StreamWizard key={wizardKey} initial={initial} {...common} />;
    }
    if (editor.kind === 'certificates') {
      return <CertificateWizard key={wizardKey} initial={initial} {...common} />;
    }
    return <AccessListWizard key={wizardKey} initial={initial} {...common} />;
  };

  return (
    <div className="pmx-views npm-tab">
      <div className="pmx-panel">
        <header className="pmx-panel-head">
          <div className="pmx-panel-title">
            <h2>Nginx Proxy Manager</h2>
            <p>
              {status?.configured
                ? `API ${status.url ?? ''} · writes ${writable ? 'enabled' : 'read-only'}`
                : statusError
                  ? `Status error: ${statusError}`
                  : 'Checking NPM configuration…'}
            </p>
          </div>
          <div className="pmx-panel-tools">
            <button
              type="button"
              className="pmx-btn pmx-btn-sm"
              onClick={() => void refresh()}
              disabled={loading}
            >
              Refresh
            </button>
            <button
              type="button"
              className="pmx-btn pmx-btn-primary pmx-btn-sm"
              onClick={openCreate}
              disabled={!writable || busy}
            >
              New {kindMeta.singular}
            </button>
          </div>
        </header>
        <div className="pmx-panel-body">
          {!features.npmWrite ? (
            <div className="pmx-alert pmx-alert-warn">
              NPM writes are disabled (UNIDASH_ENABLE_NPM_WRITE=false). Read-only list is available.
            </div>
          ) : status && !status.writeEnabled ? (
            <div className="pmx-alert pmx-alert-warn">
              NPM API is not configured or writes are disabled.
            </div>
          ) : null}
          {message ? (
            <div className="pmx-alert" role="status">
              {message}
            </div>
          ) : null}
          {error ? (
            <div className="pmx-alert pmx-alert-error" role="alert">
              {error}
            </div>
          ) : null}

          <nav className="pmx-subtabs npm-kind-tabs" aria-label="NPM resources">
            {KINDS.map((entry) => (
              <button
                key={entry.value}
                type="button"
                className={`pmx-subtab${kind === entry.value ? ' is-active' : ''}`}
                aria-pressed={kind === entry.value}
                onClick={() => setKind(entry.value)}
              >
                {entry.label}
              </button>
            ))}
          </nav>

          <div className="pmx-table-wrap npm-table-wrap">
            <table className="pmx-table">
              <thead>
                <tr>
                  <th style={{ width: '60px' }}>ID</th>
                  <th>Resource</th>
                  <th style={{ width: '100px' }}>Enabled</th>
                  <th style={{ width: '190px' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((raw) => {
                  const o = raw;
                  const id = num(o.id, 0);
                  const enabled = isEnabled(raw);
                  const provider = str(o.provider);
                  const isCert = kind === 'certificates';
                  const showEdit = !isCert || provider !== 'letsencrypt';
                  const showRenew = isCert && provider === 'letsencrypt';
                  return (
                    <tr key={`${kind}-${str(o.id, String(id))}`}>
                      <td className="mono">{String(o.id ?? '—')}</td>
                      <td>
                        <div className="pmx-cell-title">{summary(kind, raw)}</div>
                        <div className="pmx-cell-sub mono">{cellSub(kind, raw)}</div>
                      </td>
                      <td>
                        {enabled === null ? (
                          <span className="pmx-muted">—</span>
                        ) : (
                          <span className="pmx-state">
                            <Dot tone={enabled ? 'ok' : 'idle'} />
                            {enabled ? 'enabled' : 'disabled'}
                          </span>
                        )}
                      </td>
                      <td>
                        <div className="npm-actions">
                          {showEdit ? (
                            <button
                              type="button"
                              className="pmx-btn pmx-btn-sm"
                              disabled={!writable || busy}
                              onClick={() => openEdit(raw)}
                            >
                              Edit
                            </button>
                          ) : null}
                          {showRenew ? (
                            <button
                              type="button"
                              className="pmx-btn pmx-btn-sm"
                              disabled={!writable || busy}
                              onClick={() => void renew(raw)}
                            >
                              Renew
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="pmx-btn pmx-btn-sm pmx-btn-danger"
                            disabled={!writable || busy}
                            onClick={() => void remove(raw)}
                          >
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {items.length === 0 && !loading ? (
                  <tr>
                    <td colSpan={4} className="pmx-muted">
                      {error
                        ? 'NPM list unavailable.'
                        : `No NPM ${kindMeta.label.toLowerCase()} found.`}
                    </td>
                  </tr>
                ) : null}
                {loading ? (
                  <tr>
                    <td colSpan={4} className="pmx-muted">
                      Loading NPM {kindMeta.label}…
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      {renderWizard()}
    </div>
  );
}
