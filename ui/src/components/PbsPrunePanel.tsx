import { useState } from 'react';
import type { ActionParams, ActionType, Capabilities, Snapshot } from '../types';
import type { AuthFeatures } from '../lib/auth';

export function PbsPrunePanel({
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
  const stores = (snapshot?.resources ?? []).filter(
    (r) => r.kind === 'datastore' && r.source === sourceId && r.sourceType === 'pbs',
  );
  const [store, setStore] = useState('');
  const selected = stores.some((s) => s.name === store) ? store : (stores[0]?.name ?? '');
  const [backupType, setBackupType] = useState<'ct' | 'vm'>('ct');
  const [vmid, setVmid] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [namespace, setNamespace] = useState('');
  const [maxDepth, setMaxDepth] = useState('');

  const cap = capabilities.find((c) => c.source === sourceId && c.type === 'pbs');
  const allowed = features.guestAdmin !== false && cap?.actions.find((a) => a.action === 'pbs-prune')?.allowed === true;
  const reason =
    cap?.actions.find((a) => a.action === 'pbs-prune')?.reason ?? 'Datastore.Prune is not granted';

  const fields: Array<[string, string]> = [
    ['keepLast', 'keep-last'],
    ['keepHourly', 'keep-hourly'],
    ['keepDaily', 'keep-daily'],
    ['keepWeekly', 'keep-weekly'],
    ['keepMonthly', 'keep-monthly'],
    ['keepYearly', 'keep-yearly'],
  ];
  const params: ActionParams = {};
  for (const [key] of fields) {
    const raw = values[key];
    if (raw !== undefined && raw.trim() !== '') {
      const n = Number(raw);
      if (Number.isInteger(n) && n >= 0) (params as Record<string, unknown>)[key] = n;
    }
  }
  if (maxDepth.trim() !== '' && /^\d+$/.test(maxDepth.trim())) params.maxDepth = Number(maxDepth.trim());
  if (namespace.trim() !== '') params.namespace = namespace.trim();
  const vmidNum = Number(vmid);
  const validVmid = /^\d+$/.test(vmid.trim()) && vmidNum >= 1;
  if (validVmid) {
    params.vmid = vmidNum;
    params.backupType = backupType;
  }
  const hasPolicy = fields.some(([key]) => values[key] !== undefined && values[key] !== '') || maxDepth.trim() !== '';
  const canSubmit = allowed && Boolean(selected) && validVmid && hasPolicy;

  return (
    <div>
      {!allowed ? <div className="pmx-alert pmx-alert-warn">Read-only: {reason}</div> : null}
      <div className="pmx-toolbar" style={{ flexWrap: 'wrap', gap: '10px' }}>
        <label className="pmx-field" style={{ margin: 0, minWidth: '160px' }}>
          <span>Datastore</span>
          <select value={selected} onChange={(e) => setStore(e.target.value)}>
            {stores.length === 0 ? <option value="">No datastore</option> : null}
            {stores.map((s) => (
              <option key={s.uid} value={s.name}>{s.name}</option>
            ))}
          </select>
        </label>
        <label className="pmx-field" style={{ margin: 0, width: '90px' }}>
          <span>Backup type</span>
          <select value={backupType} onChange={(e) => setBackupType(e.target.value as 'ct' | 'vm')}>
            <option value="ct">CT</option>
            <option value="vm">VM</option>
          </select>
        </label>
        <label className="pmx-field" style={{ margin: 0, width: '90px' }}>
          <span>VMID</span>
          <input
            type="number"
            min={1}
            value={vmid}
            placeholder="101"
            onChange={(e) => setVmid(e.target.value)}
          />
        </label>
        {fields.map(([key, label]) => (
          <label key={key} className="pmx-field" style={{ margin: 0, width: '90px' }}>
            <span>{label}</span>
            <input
              type="number"
              min={0}
              value={values[key] ?? ''}
              placeholder="—"
              onChange={(e) => setValues((prev) => ({ ...prev, [key]: e.target.value }))}
            />
          </label>
        ))}
        <label className="pmx-field" style={{ margin: 0, width: '90px' }}>
          <span>max-depth</span>
          <input type="number" min={0} value={maxDepth} placeholder="—" onChange={(e) => setMaxDepth(e.target.value)} />
        </label>
        <label className="pmx-field" style={{ margin: 0, width: '130px' }}>
          <span>Namespace (optional)</span>
          <input value={namespace} onChange={(e) => setNamespace(e.target.value)} />
        </label>
        <button
          type="button"
          className="pmx-btn pmx-btn-danger"
          style={{ alignSelf: 'flex-end' }}
          disabled={!canSubmit}
          title={allowed ? 'Run PBS prune with this retention policy' : reason}
          onClick={() =>
            onAction(
              { type: 'pbs-prune', uid: `pbs:${sourceId}/datastore/${selected}`, params },
              `Prune ${selected}`,
            )
          }
        >
          Prune datastore
        </button>
      </div>
      <p className="pmx-muted" style={{ margin: '8px 0 0' }}>
        Prune removes snapshots outside the retention policy; the dry-run preview lists the policy and warns before the
        one-time confirmation.
      </p>
    </div>
  );
}
