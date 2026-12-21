import { useMemo, useState } from 'react';
import type { ActionParams, ActionType, Capabilities, Snapshot } from '../types';
import type { AuthFeatures } from '../lib/auth';

export function RestoreTab({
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
  const [kind, setKind] = useState<'ct' | 'vm'>('ct');
  const [backupVolume, setBackupVolume] = useState('');
  const [storage, setStorage] = useState('');
  const [name, setName] = useState('');
  const [vmid, setVmid] = useState('');
  const [force, setForce] = useState(false);

  const stores = useMemo(
    () =>
      (snapshot?.resources ?? []).filter(
        (r) =>
          r.kind === 'datastore' &&
          r.source === sourceId &&
          r.sourceType === 'pve' &&
          (r.content ?? []).includes(kind === 'ct' ? 'rootdir' : 'images'),
      ),
    [snapshot, sourceId, kind],
  );
  const selectedStorage = stores.some((s) => s.name === storage) ? storage : (stores[0]?.name ?? '');

  const pveCap = capabilities.find((c) => c.source === sourceId && c.type === 'pve');
  const actionType: ActionType = kind === 'ct' ? 'restore-ct' : 'restore-vm';
  const cap = pveCap?.actions.find((a) => a.action === actionType);
  const allowed = features.guestAdmin && cap?.allowed === true;
  const reason = cap?.reason ?? 'guest admin is disabled (UNIDASH_ENABLE_GUEST_ADMIN)';
  const vmidNum = vmid.trim() === '' ? undefined : Number(vmid);
  const validVmid = vmidNum === undefined || (Number.isInteger(vmidNum) && vmidNum >= 100 && vmidNum <= 999999999);
  const validName = name.trim() === '' || /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(name.trim());
  const canSubmit =
    allowed && backupVolume.trim().length > 0 && Boolean(selectedStorage) && validVmid && validName;

  const submit = (): void => {
    if (!canSubmit) return;
    onAction(
      {
        type: actionType,
        uid: `pve:${sourceId}/${kind}/restore`,
        params: {
          node,
          backupVolume: backupVolume.trim(),
          storage: selectedStorage,
          ...(vmidNum !== undefined ? { vmid: vmidNum } : {}),
          ...(name.trim() ? (kind === 'ct' ? { hostname: name.trim() } : { name: name.trim() }) : {}),
          force,
        },
      },
      `Restore ${kind === 'ct' ? 'CT' : 'VM'} from backup`,
    );
  };

  return (
    <div className="pmx-views">
      <section className="pmx-panel">
        <header className="pmx-panel-head">
          <div className="pmx-panel-title">
            <h2>Restore {kind === 'ct' ? 'container' : 'virtual machine'}</h2>
            <p>Node <strong>{node}</strong> · restore a PVE backup volume into a new guest</p>
          </div>
        </header>
        <div className="pmx-panel-body">
          {!allowed ? <div className="pmx-alert pmx-alert-warn">Read-only: {reason}</div> : null}
          <div className="pmx-form-grid">
            <div>
              <label className="pmx-field">
                <span>Guest type</span>
                <select value={kind} onChange={(e) => setKind(e.target.value as 'ct' | 'vm')}>
                  <option value="ct">CT (LXC)</option>
                  <option value="vm">VM (QEMU)</option>
                </select>
              </label>
              <label className="pmx-field">
                <span>Backup volume</span>
                <input
                  value={backupVolume}
                  placeholder={kind === 'ct' ? 'hdd2:backup/vzdump-lxc-101-....tar.zst' : 'hdd2:backup/vzdump-qemu-115-....vma.zst'}
                  onChange={(e) => setBackupVolume(e.target.value)}
                />
              </label>
              <label className="pmx-field">
                <span>Target storage</span>
                <select value={selectedStorage} onChange={(e) => setStorage(e.target.value)}>
                  {stores.length === 0 ? <option value="">No storage</option> : null}
                  {stores.map((s) => (
                    <option key={s.uid} value={s.name}>{s.name}</option>
                  ))}
                </select>
              </label>
            </div>
            <div>
              <label className="pmx-field">
                <span>{kind === 'ct' ? 'Hostname (optional)' : 'Name (optional)'}</span>
                <input value={name} placeholder="restored-guest" onChange={(e) => setName(e.target.value)} />
              </label>
              {!validName ? <p className="pmx-field-error">Use letters, digits and hyphens.</p> : null}
              <label className="pmx-field">
                <span>VMID (optional, default next free)</span>
                <input
                  type="number"
                  min={100}
                  value={vmid}
                  placeholder="auto"
                  onChange={(e) => setVmid(e.target.value)}
                />
              </label>
              {!validVmid ? <p className="pmx-field-error">VMID must be an integer ≥ 100.</p> : null}
              <label className="pmx-field-inline">
                <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />
                <span>Overwrite an existing guest with the same VMID (force)</span>
              </label>
            </div>
          </div>
          <div className="pmx-toolbar" style={{ marginTop: '14px' }}>
            <button
              type="button"
              className="pmx-btn pmx-btn-danger"
              disabled={!canSubmit}
              title={allowed ? 'Restore from backup' : reason}
              onClick={submit}
            >
              Restore {kind === 'ct' ? 'CT' : 'VM'}
            </button>
            <span className="pmx-muted">
              Dry-run + one-time confirmation apply. Restore overwrites guest configuration and disks.
            </span>
          </div>
        </div>
      </section>
    </div>
  );
}
