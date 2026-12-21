import { useEffect, useMemo, useState } from 'react';
import type { ActionParams, ActionType, Capabilities, Snapshot } from '../types';
import type { AuthFeatures } from '../lib/auth';
import { apiFetch } from '../lib/api';

const HOSTNAME = /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

export function CreateCtTab({
  snapshot,
  sourceId,
  capabilities,
  features,
  onAction,
}: {
  snapshot: Snapshot | null;
  sourceId: string;
  capabilities: Capabilities[];
  features: AuthFeatures;
  onAction: (request: { type: ActionType; uid: string; params?: ActionParams }, title: string) => void;
}): JSX.Element {
  const nodeRes = snapshot?.resources.find((r) => r.source === sourceId && r.kind === 'node');
  const node = nodeRes?.node ?? nodeRes?.name ?? sourceId;

  const storages = useMemo(
    () =>
      (snapshot?.resources ?? []).filter(
        (r) => r.kind === 'datastore' && r.source === sourceId && r.sourceType === 'pve',
      ),
    [snapshot, sourceId],
  );
  const preferredStorages = useMemo(() => {
    const rootdir = storages.filter((s) => (s.content ?? []).includes('rootdir'));
    return rootdir.length > 0 ? rootdir : storages;
  }, [storages]);

  const [templates, setTemplates] = useState<string[]>([]);
  const [templatesError, setTemplatesError] = useState<string | null>(null);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [hostname, setHostname] = useState('');
  const [ostemplate, setOstemplate] = useState('');
  const [storage, setStorage] = useState('');
  const [rootfsGb, setRootfsGb] = useState(4);
  const [cores, setCores] = useState(1);
  const [memoryMb, setMemoryMb] = useState(512);
  const [swapMb, setSwapMb] = useState(512);
  const [bridge, setBridge] = useState('vmbr0');
  const [ipv4, setIpv4] = useState('dhcp');
  const [gateway, setGateway] = useState('');
  const [dns, setDns] = useState('');
  const [sshKeys, setSshKeys] = useState('');
  const [unprivileged, setUnprivileged] = useState(true);
  const [start, setStart] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setTemplatesLoading(true);
    setTemplatesError(null);
    void apiFetch<{ templates: string[] }>(
      `/api/v1/pve/templates?source=${encodeURIComponent(sourceId)}&node=${encodeURIComponent(node)}`,
    )
      .then((res) => {
        if (cancelled) return;
        setTemplates(res.templates);
        setOstemplate((current) =>
          current && res.templates.includes(current) ? current : (res.templates[0] ?? ''),
        );
      })
      .catch((e: unknown) => {
        if (!cancelled) setTemplatesError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setTemplatesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sourceId, node]);

  useEffect(() => {
    setStorage((current) =>
      current && preferredStorages.some((s) => s.name === current)
        ? current
        : (preferredStorages[0]?.name ?? ''),
    );
  }, [preferredStorages]);

  const pveCap = capabilities.find((c) => c.source === sourceId && c.type === 'pve');
  const canCreate = features.guestAdmin && pveCap?.actions.find((a) => a.action === 'ct-create')?.allowed === true;
  const createReason =
    pveCap?.actions.find((a) => a.action === 'ct-create')?.reason ??
    'guest admin is disabled (UNIDASH_ENABLE_GUEST_ADMIN)';

  const hostnameValid = HOSTNAME.test(hostname);
  const ipValid = ipv4 === 'dhcp' || /^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(ipv4);
  const gatewayValid = gateway.trim() === '' || /^\d{1,3}(\.\d{1,3}){3}$/.test(gateway.trim());
  const canSubmit =
    canCreate &&
    hostnameValid &&
    Boolean(ostemplate) &&
    Boolean(storage) &&
    ipValid &&
    gatewayValid &&
    rootfsGb >= 1 &&
    cores >= 1 &&
    memoryMb >= 16;

  const submit = (): void => {
    if (!canSubmit) return;
    onAction(
      {
        type: 'ct-create',
        uid: `pve:${sourceId}/ct/new`,
        params: {
          node,
          hostname: hostname.trim(),
          ostemplate,
          storage,
          rootfsGb,
          cores,
          memoryMb,
          swapMb,
          bridge: bridge.trim() || 'vmbr0',
          ipv4: ipv4.trim(),
          ...(gateway.trim() ? { gateway: gateway.trim() } : {}),
          ...(dns.trim() ? { dns: dns.trim() } : {}),
          ...(sshKeys.trim() ? { sshKeys: sshKeys.trim() } : {}),
          unprivileged,
          start,
        },
      },
      `Create CT ${hostname.trim()}`,
    );
  };

  return (
    <div className="pmx-views">
      <section className="pmx-panel">
        <header className="pmx-panel-head">
          <div className="pmx-panel-title">
            <h2>Create LXC container</h2>
            <p>
              Node <strong>{node}</strong> · source <strong>{sourceId}</strong> · the next free VMID is
              allocated by PVE
            </p>
          </div>
        </header>
        <div className="pmx-panel-body">
          {!canCreate ? <div className="pmx-alert pmx-alert-warn">Read-only: {createReason}</div> : null}
          {templatesError ? (
            <div className="pmx-alert pmx-alert-error">Cannot list templates: {templatesError}</div>
          ) : null}

          <div className="pmx-form-grid">
            <div>
              <h3 className="pmx-form-title">General</h3>
              <label className="pmx-field">
                <span>Hostname</span>
                <input
                  value={hostname}
                  placeholder="e.g. test-ct"
                  onChange={(event) => setHostname(event.target.value)}
                />
              </label>
              {hostname && !hostnameValid ? (
                <p className="pmx-field-error">Use letters, digits and hyphens; max 63 chars.</p>
              ) : null}
              <label className="pmx-field">
                <span>OS template</span>
                <select
                  value={ostemplate}
                  onChange={(event) => setOstemplate(event.target.value)}
                  disabled={templatesLoading || templates.length === 0}
                >
                  {templates.length === 0 ? (
                    <option value="">{templatesLoading ? 'Loading…' : 'No template found'}</option>
                  ) : null}
                  {templates.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
              <label className="pmx-field">
                <span>Root storage</span>
                <select value={storage} onChange={(event) => setStorage(event.target.value)}>
                  {preferredStorages.length === 0 ? <option value="">No storage</option> : null}
                  {preferredStorages.map((s) => (
                    <option key={s.uid} value={s.name}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="pmx-field">
                <span>Root disk (GB)</span>
                <input
                  type="number"
                  min={1}
                  max={512}
                  value={rootfsGb}
                  onChange={(event) => setRootfsGb(Number(event.target.value))}
                />
              </label>
              <label className="pmx-field-inline">
                <input
                  type="checkbox"
                  checked={unprivileged}
                  onChange={(event) => setUnprivileged(event.target.checked)}
                />
                <span>Unprivileged container</span>
              </label>
              <label className="pmx-field-inline">
                <input
                  type="checkbox"
                  checked={start}
                  onChange={(event) => setStart(event.target.checked)}
                />
                <span>Start after creation</span>
              </label>
            </div>

            <div>
              <h3 className="pmx-form-title">Compute & network</h3>
              <div className="pmx-form-grid pmx-form-grid-3">
                <label className="pmx-field">
                  <span>Cores</span>
                  <input
                    type="number"
                    min={1}
                    max={8192}
                    value={cores}
                    onChange={(event) => setCores(Number(event.target.value))}
                  />
                </label>
                <label className="pmx-field">
                  <span>RAM (MB)</span>
                  <input
                    type="number"
                    min={16}
                    value={memoryMb}
                    onChange={(event) => setMemoryMb(Number(event.target.value))}
                  />
                </label>
                <label className="pmx-field">
                  <span>Swap (MB)</span>
                  <input
                    type="number"
                    min={0}
                    value={swapMb}
                    onChange={(event) => setSwapMb(Number(event.target.value))}
                  />
                </label>
              </div>
              <label className="pmx-field">
                <span>Bridge</span>
                <input value={bridge} onChange={(event) => setBridge(event.target.value)} />
              </label>
              <label className="pmx-field">
                <span>IPv4 (dhcp or CIDR)</span>
                <input
                  value={ipv4}
                  placeholder="dhcp or 192.168.1.50/24"
                  onChange={(event) => setIpv4(event.target.value)}
                />
              </label>
              {!ipValid ? <p className="pmx-field-error">Use dhcp or a CIDR such as 192.168.1.50/24.</p> : null}
              <label className="pmx-field">
                <span>Gateway (optional)</span>
                <input
                  value={gateway}
                  placeholder="192.168.1.1"
                  onChange={(event) => setGateway(event.target.value)}
                />
              </label>
              {!gatewayValid ? <p className="pmx-field-error">Gateway must be an IPv4 address.</p> : null}
              <label className="pmx-field">
                <span>DNS server (optional)</span>
                <input
                  value={dns}
                  placeholder="1.1.1.1"
                  onChange={(event) => setDns(event.target.value)}
                />
              </label>
              <label className="pmx-field">
                <span>SSH public key(s), one per line (optional)</span>
                <textarea
                  rows={3}
                  value={sshKeys}
                  onChange={(event) => setSshKeys(event.target.value)}
                  className="pmx-textarea"
                />
              </label>
            </div>
          </div>

          <div className="pmx-toolbar" style={{ marginTop: '14px' }}>
            <button
              type="button"
              className="pmx-btn pmx-btn-primary"
              disabled={!canSubmit}
              title={canCreate ? 'Create the container' : createReason}
              onClick={submit}
            >
              Create CT
            </button>
            <span className="pmx-muted">
              The dry-run will show the exact allocation before the one-time confirmation.
            </span>
          </div>
        </div>
      </section>
    </div>
  );
}
