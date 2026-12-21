import { useMemo, useState } from 'react';
import type { ActionParams, ActionType, Capabilities, Snapshot } from '../types';
import type { AuthFeatures } from '../lib/auth';

const NAME = /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

export function CreateVmTab({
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
        (r) =>
          r.kind === 'datastore' &&
          r.source === sourceId &&
          r.sourceType === 'pve' &&
          (r.content ?? []).includes('images'),
      ),
    [snapshot, sourceId],
  );
  const [name, setName] = useState('');
  const [storage, setStorage] = useState(storages[0]?.name ?? '');
  const [diskGb, setDiskGb] = useState(8);
  const [cores, setCores] = useState(1);
  const [memoryMb, setMemoryMb] = useState(512);
  const [bridge, setBridge] = useState('vmbr0');
  const [iso, setIso] = useState('');
  const [start, setStart] = useState(false);

  const pveCap = capabilities.find((c) => c.source === sourceId && c.type === 'pve');
  const canCreate =
    features.guestAdmin && pveCap?.actions.find((a) => a.action === 'vm-create')?.allowed === true;
  const reason =
    pveCap?.actions.find((a) => a.action === 'vm-create')?.reason ??
    'guest admin is disabled (UNIDASH_ENABLE_GUEST_ADMIN)';
  const canSubmit =
    canCreate &&
    NAME.test(name.trim()) &&
    Boolean(storage) &&
    diskGb >= 1 &&
    cores >= 1 &&
    memoryMb >= 16 &&
    Boolean(bridge.trim());

  const submit = (): void => {
    if (!canSubmit) return;
    onAction(
      {
        type: 'vm-create',
        uid: `pve:${sourceId}/vm/new`,
        params: {
          node,
          name: name.trim(),
          storage,
          diskGb,
          cores,
          memoryMb,
          bridge: bridge.trim(),
          ...(iso.trim() ? { iso: iso.trim() } : {}),
          start,
        },
      },
      `Create VM ${name.trim()}`,
    );
  };

  return (
    <div className="pmx-views">
      <section className="pmx-panel">
        <header className="pmx-panel-head">
          <div className="pmx-panel-title">
            <h2>Create virtual machine</h2>
            <p>Node <strong>{node}</strong> · source <strong>{sourceId}</strong> · next free VMID</p>
          </div>
        </header>
        <div className="pmx-panel-body">
          {!canCreate ? <div className="pmx-alert pmx-alert-warn">Read-only: {reason}</div> : null}
          <div className="pmx-form-grid">
            <div>
              <h3 className="pmx-form-title">General</h3>
              <label className="pmx-field">
                <span>Name</span>
                <input value={name} placeholder="e.g. test-vm" onChange={(e) => setName(e.target.value)} />
              </label>
              <label className="pmx-field">
                <span>Disk storage</span>
                <select value={storage} onChange={(e) => setStorage(e.target.value)}>
                  {storages.length === 0 ? <option value="">No image storage</option> : null}
                  {storages.map((s) => (
                    <option key={s.uid} value={s.name}>{s.name}</option>
                  ))}
                </select>
              </label>
              <label className="pmx-field">
                <span>Disk size (GB)</span>
                <input type="number" min={1} max={512} value={diskGb} onChange={(e) => setDiskGb(Number(e.target.value))} />
              </label>
              <label className="pmx-field-inline">
                <input type="checkbox" checked={start} onChange={(e) => setStart(e.target.checked)} />
                <span>Start after creation</span>
              </label>
            </div>
            <div>
              <h3 className="pmx-form-title">Compute & network</h3>
              <div className="pmx-form-grid pmx-form-grid-2">
                <label className="pmx-field">
                  <span>Cores</span>
                  <input type="number" min={1} value={cores} onChange={(e) => setCores(Number(e.target.value))} />
                </label>
                <label className="pmx-field">
                  <span>RAM (MB)</span>
                  <input type="number" min={16} value={memoryMb} onChange={(e) => setMemoryMb(Number(e.target.value))} />
                </label>
              </div>
              <label className="pmx-field">
                <span>Bridge</span>
                <input value={bridge} onChange={(e) => setBridge(e.target.value)} />
              </label>
              <label className="pmx-field">
                <span>ISO/CD-ROM volume (optional)</span>
                <input value={iso} placeholder="local:iso/debian.iso" onChange={(e) => setIso(e.target.value)} />
              </label>
            </div>
          </div>
          <div className="pmx-toolbar" style={{ marginTop: '14px' }}>
            <button type="button" className="pmx-btn pmx-btn-primary" disabled={!canSubmit} title={canCreate ? 'Create the VM' : reason} onClick={submit}>
              Create VM
            </button>
            <span className="pmx-muted">A blank VM needs an ISO or cloud image to boot. Dry-run and one-time confirmation apply.</span>
          </div>
        </div>
      </section>
    </div>
  );
}
