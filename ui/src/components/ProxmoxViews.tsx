import { useMemo, useState, type ReactNode } from 'react';
import type { ActionParams, ActionType, AuditEvent, Capabilities, Finding, Resource, Snapshot, Task } from '../types';
import type { AuthFeatures } from '../lib/auth';
import {
  COVERAGE,
  coverageCounts,
  datastoreList,
  guestList,
  healthSorted,
  providerLabel,
  providerTone,
} from '../lib/model';
import { durationOf, fmtBytes, fmtDateTime, fmtStamp, relTime, usagePct } from '../lib/format';
import { CoverageChip, Dot, Meter, SeverityBadge, StateCell, StaleBadge } from './ui';
import { ConsoleSession } from './ConsoleSession';
import { PbsPrunePanel } from './PbsPrunePanel';
import { PveResourceSummary } from './charts/ResourceOverview';

export function Panel({
  title,
  sub,
  tools,
  children,
  className = '',
}: {
  title: string;
  sub?: string;
  tools?: ReactNode;
  children: ReactNode;
  className?: string;
}): JSX.Element {
  return (
    <section className={`pmx-panel ${className}`}>
      <header className="pmx-panel-head">
        <div className="pmx-panel-title">
          <h2>{title}</h2>
          {sub ? <p>{sub}</p> : null}
        </div>
        {tools ? <div className="pmx-panel-tools">{tools}</div> : null}
      </header>
      <div className="pmx-panel-body">{children}</div>
    </section>
  );
}

export function DatacenterSummary({
  snapshot,
  findings,
  audit,
}: {
  snapshot: Snapshot | null;
  findings: Finding[];
  audit: AuditEvent[];
}): JSX.Element {
  if (!snapshot) {
    return (
      <div className="pmx-empty">
        <h2>Waiting for the first snapshot</h2>
        <p>The API has not returned data yet.</p>
      </div>
    );
  }
  const counts = coverageCounts(snapshot);
  const health = healthSorted(snapshot.health);
  const stores = datastoreList(snapshot);
  const guests = guestList(snapshot);
  const running = guests.filter((g) => g.status === 'running').length;

  return (
    <div className="pmx-views">
      {snapshot.partial ? (
        <div className="pmx-alert pmx-alert-warn">
          Partial snapshot: at least one source is degraded or stale. Last-known-good data is marked stale.
        </div>
      ) : null}

      <Panel
        title="Resources"
        sub={`PVE nodes · snapshot at ${fmtStamp(snapshot.generatedAt)}`}
      >
        <PveResourceSummary snapshot={snapshot} />
      </Panel>

      <div className="pmx-grid-2">
        <Panel title="Health" sub="Providers and connection state">
          <table className="pmx-table">
            <thead>
              <tr>
                <th>Source</th>
                <th>Type</th>
                <th>State</th>
                <th>Version</th>
                <th className="num">Latency</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {health.map((h) => {
                const tone = providerTone(h.state);
                return (
                  <tr key={h.source}>
                    <td>
                      <strong>{h.source}</strong>
                      {h.stale ? <> <StaleBadge ageSeconds={h.ageSeconds} /></> : null}
                    </td>
                    <td>{providerLabel(h.type)}</td>
                    <td>
                      <span className="pmx-state">
                        <Dot tone={tone.tone} />
                        {tone.label}
                      </span>
                    </td>
                    <td className="mono">{h.version ?? '—'}</td>
                    <td className="num mono">{h.latencyMs !== undefined ? `${h.latencyMs} ms` : '—'}</td>
                    <td className="pmx-detail-cell" title={h.detail}>{h.detail || '—'}</td>
                  </tr>
                );
              })}
              {health.length === 0 ? (
                <tr>
                  <td colSpan={6} className="pmx-muted">No provider configured.</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </Panel>

        <Panel title="Summary" sub="Guests and backup coverage">
          <div className="pmx-kpi-row">
            <div className="pmx-kpi">
              <span className="pmx-kpi-label">Guests</span>
              <span className="pmx-kpi-value">{guests.length}</span>
              <span className="pmx-kpi-sub">{running} running · {guests.length - running} stopped</span>
            </div>
            <div className="pmx-kpi">
              <span className="pmx-kpi-label">CT / VM</span>
              <span className="pmx-kpi-value">{snapshot.stats.ct} / {snapshot.stats.vm}</span>
              <span className="pmx-kpi-sub">containers / virtual machines</span>
            </div>
            <div className="pmx-kpi">
              <span className="pmx-kpi-label">Datastores</span>
              <span className="pmx-kpi-value">{stores.length}</span>
              <span className="pmx-kpi-sub">PVE storage + PBS stores</span>
            </div>
            <div className="pmx-kpi">
              <span className="pmx-kpi-label">Failed tasks 24h</span>
              <span className={`pmx-kpi-value${snapshot.stats.tasksFailed24h > 0 ? ' is-bad' : ''}`}>
                {snapshot.stats.tasksFailed24h}
              </span>
              <span className="pmx-kpi-sub">last snapshot · {fmtStamp(snapshot.generatedAt)}</span>
            </div>
          </div>
          <div className="pmx-coverage-row">
            {(['redundant', 'single', 'stale', 'missing'] as const).map((state) => (
              <div key={state} className={`pmx-coverage-box cov-${state}`}>
                <span className="pmx-coverage-label">{COVERAGE[state].label}</span>
                <span className="pmx-coverage-value">{counts[state]}</span>
              </div>
            ))}
          </div>
        </Panel>
      </div>

      <div className="pmx-grid-2">
        <Panel title="Findings" sub={`${findings.length} active finding(s)`}>
          <div className="pmx-scroll-list">
            {findings.length === 0 ? (
              <p className="pmx-muted">No findings.</p>
            ) : (
              findings.slice(0, 30).map((f) => (
                <div className="pmx-finding" key={f.id}>
                  <SeverityBadge severity={f.severity} />
                  <div>
                    <div className="pmx-finding-title">
                      {f.title} <span className="mono pmx-muted">{f.code}</span>
                    </div>
                    <div className="pmx-finding-text">{f.text}</div>
                    {f.refs.length > 0 ? (
                      <div className="pmx-finding-refs mono">{f.refs.slice(0, 4).join(' · ')}</div>
                    ) : null}
                  </div>
                </div>
              ))
            )}
          </div>
        </Panel>

        <Panel title="Recent audit" sub="Append-only audit log">
          <div className="pmx-scroll-list">
            {audit.length === 0 ? (
              <p className="pmx-muted">No audit events yet.</p>
            ) : (
              audit.slice(0, 30).map((e, index) => (
                <div className="pmx-audit-row" key={`${e.ts}-${index}`}>
                  <span className={`pmx-dot ${e.result === 'ok' ? 'dot-ok' : 'dot-danger'}`} />
                  <span className="mono pmx-muted">{fmtDateTime(e.ts)}</span>
                  <strong>{e.action}</strong>
                  <span className="pmx-muted">{e.actor}</span>
                  <span className="pmx-detail-cell">{e.target ?? e.detail ?? ''}</span>
                </div>
              ))
            )}
          </div>
        </Panel>
      </div>

      <Panel title="Storage" sub={`${stores.length} datastore(s) · snapshot at ${fmtStamp(snapshot.generatedAt)}`}>
        <StorageTable resources={stores} />
      </Panel>
    </div>
  );
}

export function NodePanel({
  snapshot,
  sourceId,
  shell,
  hostShell,
  capabilities,
  features,
  onAction,
}: {
  snapshot: Snapshot | null;
  sourceId: string;
  shell: boolean;
  hostShell: boolean;
  capabilities: Capabilities[];
  features: AuthFeatures;
  onAction: (request: { type: ActionType; uid: string; params?: ActionParams }, title: string) => void;
}): JSX.Element {
  if (!snapshot) return <div className="pmx-empty">Waiting for snapshot.</div>;
  const health = snapshot.health[sourceId];
  const resources = snapshot.resources.filter((r) => r.source === sourceId);
  const guests = guestList(snapshot).filter((g) => g.source === sourceId);
  const containers = resources.filter((r) => r.kind === 'container');
  const stores = resources.filter((r) => r.kind === 'datastore');
  const tone = health ? providerTone(health.state) : { label: 'unknown', tone: 'idle' as const };
  return (
    <div className="pmx-views">
      <Panel title={sourceId} sub={health ? `${providerLabel(health.type)}${health.version ? ` · ${health.version}` : ''}` : 'Node'}>
        <div className="pmx-kpi-row">
          <div className="pmx-kpi">
            <span className="pmx-kpi-label">State</span>
            <span className="pmx-kpi-value pmx-kpi-state">
              <Dot tone={tone.tone} /> {tone.label}
            </span>
            <span className="pmx-kpi-sub">{health?.detail ?? 'No health detail'}</span>
          </div>
          <div className="pmx-kpi">
            <span className="pmx-kpi-label">Guests</span>
            <span className="pmx-kpi-value">{guests.length}</span>
            <span className="pmx-kpi-sub">
              {guests.filter((g) => g.status === 'running').length} running
            </span>
          </div>
          <div className="pmx-kpi">
            <span className="pmx-kpi-label">Containers</span>
            <span className="pmx-kpi-value">{containers.length}</span>
            <span className="pmx-kpi-sub">Docker containers via agent</span>
          </div>
          <div className="pmx-kpi">
            <span className="pmx-kpi-label">Datastores</span>
            <span className="pmx-kpi-value">{stores.length}</span>
            <span className="pmx-kpi-sub">{health?.latencyMs !== undefined ? `${health.latencyMs} ms` : '—'}</span>
          </div>
        </div>
      </Panel>
      {health?.type === 'pve' ? (
        <Panel title="Resources" sub={`CPU, memory and root storage on ${sourceId}`}>
          <PveResourceSummary snapshot={snapshot} sourceId={sourceId} />
        </Panel>
      ) : null}
      {stores.length > 0 ? (
        <Panel title="Storage" sub={`${stores.length} storage(s) on ${sourceId}`}>
          <StorageTable resources={stores} />
        </Panel>
      ) : null}
      {health?.type === 'pbs' ? (
        <Panel title="Prune" sub="PBS retention policy (keep-* options)">
          <PbsPrunePanel
            snapshot={snapshot}
            sourceId={sourceId}
            capabilities={capabilities}
            features={features}
            onAction={onAction}
          />
        </Panel>
      ) : null}
      {health?.type === 'pve' ? (
        <Panel title="Node shell" sub="Root shell on the PVE host (TOTP re-authentication required)">
          <ConsoleSession
            kind="node"
            sourceId={sourceId}
            label={`${sourceId} node shell`}
            enabled={shell && hostShell}
            disabledReason="Node shell is disabled. Set UNIDASH_ENABLE_SHELL=true and UNIDASH_ENABLE_HOST_SHELL=true (with login/TOTP) to enable it."
          />
        </Panel>
      ) : null}
    </div>
  );
}

export function StorageTable({ resources }: { resources: Resource[] }): JSX.Element {
  return (
    <div className="pmx-table-wrap">
      <table className="pmx-table">
        <thead>
          <tr>
            <th>Name</th>
            <th>Source</th>
            <th>Node</th>
            <th>Content</th>
            <th className="num">Size</th>
            <th className="num">Used</th>
            <th style={{ width: '160px' }}>Fill</th>
          </tr>
        </thead>
        <tbody>
          {resources.map((s) => {
            const percent = usagePct(s.disk);
            return (
              <tr key={s.uid}>
                <td>
                  <strong>{s.name}</strong>
                  {s.stale ? <> <StaleBadge /></> : null}
                </td>
                <td>{s.source}</td>
                <td className="mono">{s.node ?? '—'}</td>
                <td>
                  <span className="pmx-tag">{s.sourceType}</span>{' '}
                  <span className="pmx-muted mono">{(s.content ?? []).join(', ') || '—'}</span>
                </td>
                <td className="num mono">{s.disk ? fmtBytes(s.disk.max) : '—'}</td>
                <td className="num mono">{s.disk ? `${fmtBytes(s.disk.used)} · ${percent}%` : '—'}</td>
                <td>
                  <Meter percent={percent} extra={percent >= 85 ? 'meter-warn' : s.sourceType === 'pbs' ? 'meter-pbs' : ''} />
                </td>
              </tr>
            );
          })}
          {resources.length === 0 ? (
            <tr>
              <td colSpan={7} className="pmx-muted">No datastore reported.</td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

export function GuestsTable({
  snapshot,
  onOpenGuest,
  sourceFilter,
}: {
  snapshot: Snapshot | null;
  onOpenGuest: (uid: string) => void;
  sourceFilter?: string;
}): JSX.Element {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<'all' | 'ct' | 'vm'>('all');
  const [state, setState] = useState<'all' | 'running' | 'stopped'>('all');
  const all = useMemo(() => guestList(snapshot), [snapshot]);
  const from = Date.parse(snapshot?.generatedAt ?? '') || Date.now();
  const list = all.filter((g) => {
    if (sourceFilter && g.source !== sourceFilter) return false;
    if (kind !== 'all' && g.kind !== kind) return false;
    if (state !== 'all' && (state === 'running' ? g.status !== 'running' : g.status === 'running')) return false;
    if (!query.trim()) return true;
    const q = query.trim().toLowerCase();
    return (
      g.name.toLowerCase().includes(q) ||
      String(g.vmid ?? '').includes(q) ||
      g.source.toLowerCase().includes(q) ||
      (g.node ?? '').toLowerCase().includes(q) ||
      (g.role ?? '').toLowerCase().includes(q)
    );
  });

  const open = (uid: string) => onOpenGuest(uid);
  return (
    <div className="pmx-views">
      <div className="pmx-toolbar">
        <input
          className="pmx-input pmx-search"
          name="guest-list-filter"
          type="search"
          placeholder="Search name, VMID, node, role…"
          autoComplete="off"
          spellCheck={false}
          data-1p-ignore="true"
          data-lpignore="true"
          data-bwignore="true"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <select className="pmx-select" value={kind} onChange={(event) => setKind(event.target.value as 'all' | 'ct' | 'vm')}>
          <option value="all">All types</option>
          <option value="ct">CT</option>
          <option value="vm">VM</option>
        </select>
        <select
          className="pmx-select"
          value={state}
          onChange={(event) => setState(event.target.value as 'all' | 'running' | 'stopped')}
        >
          <option value="all">All states</option>
          <option value="running">Running</option>
          <option value="stopped">Stopped</option>
        </select>
        <span className="pmx-toolbar-spacer" />
        <span className="pmx-muted">{list.length} of {all.length} guest(s)</span>
      </div>

      <div className="pmx-table-wrap">
        <table className="pmx-table pmx-table-click">
          <thead>
            <tr>
              <th style={{ width: '72px' }}>VMID</th>
              <th>Name</th>
              <th style={{ width: '56px' }}>Type</th>
              <th style={{ width: '110px' }}>Status</th>
              <th>Node / Source</th>
              <th style={{ width: '120px' }}>Coverage</th>
              <th style={{ width: '130px' }}>Last backup</th>
            </tr>
          </thead>
          <tbody>
            {list.map((g) => (
              <tr
                key={g.uid}
                tabIndex={0}
                onClick={() => open(g.uid)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    open(g.uid);
                  }
                }}
              >
                <td className="mono">{g.vmid ?? '—'}</td>
                <td>
                  <div className="pmx-cell-title">
                    {g.name}
                    {g.stale ? <> <StaleBadge /></> : null}
                  </div>
                  <div className="pmx-cell-sub">{g.role ?? 'No role in overlay'}</div>
                </td>
                <td><span className="pmx-tag">{g.kind === 'ct' ? 'CT' : 'VM'}</span></td>
                <td><StateCell status={g.status} /></td>
                <td>
                  <span className="mono">{g.node ?? '—'}</span>
                  <div className="pmx-cell-sub">{g.source}</div>
                </td>
                <td><CoverageChip state={g.coverage} /></td>
                <td className="mono">{g.newestAt ? relTime(g.newestAt, from) : '—'}</td>
              </tr>
            ))}
            {list.length === 0 ? (
              <tr>
                <td colSpan={7} className="pmx-empty-cell">
                  {snapshot ? 'No guest matches the current filters.' : 'Waiting for snapshot.'}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ContainersTable({
  snapshot,
  sourceFilter,
  onOpenContainer,
}: {
  snapshot: Snapshot | null;
  sourceFilter?: string;
  onOpenContainer: (uid: string) => void;
}): JSX.Element {
  const list = (snapshot?.resources ?? []).filter(
    (r) => r.kind === 'container' && (!sourceFilter || r.source === sourceFilter),
  );
  return (
    <div className="pmx-views">
      <div className="pmx-table-wrap">
        <table className="pmx-table pmx-table-click">
          <thead>
            <tr>
              <th>Container</th>
              <th style={{ width: '110px' }}>State</th>
              <th>Host</th>
              <th>Source</th>
              <th>Image</th>
            </tr>
          </thead>
          <tbody>
            {list.map((c) => (
              <tr
                key={c.uid}
                tabIndex={0}
                onClick={() => onOpenContainer(c.uid)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onOpenContainer(c.uid);
                  }
                }}
              >
                <td>
                  <div className="pmx-cell-title">{c.name}</div>
                  <div className="pmx-cell-sub mono">{c.uid}</div>
                </td>
                <td><StateCell status={c.status} /></td>
                <td className="mono">{c.node ?? '—'}</td>
                <td>{c.source}</td>
                <td className="mono pmx-muted">{c.tags[0] ?? '—'}</td>
              </tr>
            ))}
            {list.length === 0 ? (
              <tr>
                <td colSpan={5} className="pmx-empty-cell">No container reported.</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function TasksTable({
  tasks,
  sourceFilter,
  onOpenTask,
}: {
  tasks: Task[];
  sourceFilter?: string;
  onOpenTask: (task: Task) => void;
}): JSX.Element {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<'all' | 'running' | 'ok' | 'error'>('all');
  const list = tasks.filter((t) => {
    if (sourceFilter && t.provider !== sourceFilter) return false;
    if (status !== 'all' && t.status !== status) return false;
    if (!query.trim()) return true;
    const q = query.trim().toLowerCase();
    return (
      t.type.toLowerCase().includes(q) ||
      t.provider.toLowerCase().includes(q) ||
      (t.node ?? '').toLowerCase().includes(q) ||
      String(t.vmid ?? '').includes(q) ||
      (t.summary ?? '').toLowerCase().includes(q)
    );
  });
  return (
    <div className="pmx-views">
      <div className="pmx-toolbar">
        <input
          className="pmx-input pmx-search"
          name="task-filter"
          type="search"
          placeholder="Filter tasks…"
          autoComplete="off"
          spellCheck={false}
          data-1p-ignore="true"
          data-lpignore="true"
          data-bwignore="true"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <select className="pmx-select" value={status} onChange={(event) => setStatus(event.target.value as typeof status)}>
          <option value="all">All states</option>
          <option value="running">Running</option>
          <option value="ok">OK</option>
          <option value="error">Error</option>
        </select>
        <span className="pmx-toolbar-spacer" />
        <span className="pmx-muted">{list.length} task(s)</span>
      </div>
      <div className="pmx-table-wrap">
        <table className="pmx-table pmx-table-click">
          <thead>
            <tr>
              <th style={{ width: '170px' }}>Started</th>
              <th>Type</th>
              <th>Source</th>
              <th>Node</th>
              <th className="num" style={{ width: '72px' }}>VMID</th>
              <th style={{ width: '100px' }}>Status</th>
              <th style={{ width: '90px' }}>Duration</th>
              <th>Summary</th>
            </tr>
          </thead>
          <tbody>
            {list.map((t) => (
              <tr
                key={`${t.provider}-${t.id}`}
                tabIndex={0}
                onClick={() => onOpenTask(t)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onOpenTask(t);
                  }
                }}
              >
                <td className="mono">{t.startedAt ? fmtDateTime(t.startedAt) : '—'}</td>
                <td><strong>{t.type}</strong></td>
                <td>{t.provider}</td>
                <td className="mono">{t.node ?? '—'}</td>
                <td className="num mono">{t.vmid ?? '—'}</td>
                <td>
                  <span className="pmx-state">
                    <Dot tone={t.status === 'ok' ? 'ok' : t.status === 'error' ? 'danger' : t.status === 'running' ? 'warn' : 'idle'} />
                    {t.status}
                  </span>
                </td>
                <td className="mono">{durationOf(t.startedAt, t.endedAt)}</td>
                <td className="pmx-detail-cell" title={t.summary ?? ''}>{t.summary ?? '—'}</td>
              </tr>
            ))}
            {list.length === 0 ? (
              <tr>
                <td colSpan={8} className="pmx-empty-cell">No task found.</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function AuditTable({ events }: { events: AuditEvent[] }): JSX.Element {
  return (
    <div className="pmx-views">
      <div className="pmx-table-wrap">
        <table className="pmx-table">
          <thead>
            <tr>
              <th style={{ width: '170px' }}>Time</th>
              <th style={{ width: '130px' }}>Actor</th>
              <th>Action</th>
              <th>Target</th>
              <th style={{ width: '80px' }}>Result</th>
              <th>Detail</th>
            </tr>
          </thead>
          <tbody>
            {events.map((e, index) => (
              <tr key={`${e.ts}-${index}`}>
                <td className="mono">{fmtDateTime(e.ts)}</td>
                <td>{e.actor}</td>
                <td><strong>{e.action}</strong></td>
                <td className="mono">{e.target ?? '—'}</td>
                <td>
                  <span className="pmx-state">
                    <Dot tone={e.result === 'ok' ? 'ok' : 'danger'} />
                    {e.result}
                  </span>
                </td>
                <td className="pmx-detail-cell" title={e.detail ?? ''}>{e.detail ?? '—'}</td>
              </tr>
            ))}
            {events.length === 0 ? (
              <tr>
                <td colSpan={6} className="pmx-empty-cell">No audit events.</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
