import { useEffect, useMemo, useState } from 'react';
import type { ActionRecord, Capabilities, JobRecord, Snapshot, Task } from '../types';
import { apiFetch } from '../lib/api';
import { fmtDateTime } from '../lib/format';
import { Dot } from './ui';

type TaskKind = 'provider' | 'action' | 'job';
type Tone = 'ok' | 'warn' | 'danger' | 'idle';

interface UnifiedTask {
  key: string;
  kind: TaskKind;
  title: string;
  source: string;
  node?: string;
  taskId: string;
  status: string;
  tone: Tone;
  running: boolean;
  startedAt: number;
  detail: string;
  providerTask?: Task;
  action?: ActionRecord;
  job?: JobRecord;
}

function toneForStatus(status: string): Tone {
  if (status === 'ok' || status === 'succeeded') return 'ok';
  if (status === 'running' || status === 'pending') return 'warn';
  if (status === 'error' || status === 'failed') return 'danger';
  if (status === 'partial') return 'warn';
  return 'idle';
}

function isRunning(status: string): boolean {
  return status === 'running' || status === 'pending';
}

export function Taskbar({
  snapshot,
  actions,
  jobs,
  capabilities,
  refreshNonce,
  onChanged,
  focusTaskKey,
}: {
  snapshot: Snapshot | null;
  actions: ActionRecord[];
  jobs: JobRecord[];
  capabilities: Capabilities[];
  refreshNonce: number;
  onChanged: () => void;
  focusTaskKey?: string | null;
}): JSX.Element {
  const [collapsed, setCollapsed] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [logLines, setLogLines] = useState<string[] | null>(null);
  const [logError, setLogError] = useState<string | null>(null);
  const [logLoading, setLogLoading] = useState(false);
  const [stopConfirm, setStopConfirm] = useState(false);
  const [stopBusy, setStopBusy] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);

  const items = useMemo<UnifiedTask[]>(() => {
    const out: UnifiedTask[] = [];
    for (const t of snapshot?.tasks ?? []) {
      out.push({
        key: `provider|${t.provider}|${t.id}`,
        kind: 'provider',
        title: t.type,
        source: t.provider,
        ...(t.node ? { node: t.node } : {}),
        taskId: t.id,
        status: t.status,
        tone: toneForStatus(t.status),
        running: t.status === 'running',
        startedAt: t.startedAt ?? 0,
        detail: t.summary ?? '',
        providerTask: t,
      });
    }
    for (const a of actions) {
      out.push({
        key: `action|${a.id}`,
        kind: 'action',
        title: `${a.type} · ${a.target.name}`,
        source: 'action',
        ...(a.node ? { node: a.node } : {}),
        taskId: a.id,
        status: a.state,
        tone: toneForStatus(a.state),
        running: isRunning(a.state),
        startedAt: Date.parse(a.createdAt) || 0,
        detail: a.dryRun.summary,
        action: a,
      });
    }
    for (const j of jobs) {
      out.push({
        key: `job|${j.id}`,
        kind: 'job',
        title: `job ${j.type} · ${j.link.pve} → ${j.link.pbs}`,
        source: 'job',
        taskId: j.id,
        status: j.state,
        tone: toneForStatus(j.state),
        running: isRunning(j.state),
        startedAt: Date.parse(j.createdAt) || 0,
        detail: j.dryRun.summary,
        job: j,
      });
    }
    out.sort((a, b) => {
      if (a.running !== b.running) return a.running ? -1 : 1;
      return b.startedAt - a.startedAt;
    });
    return out.slice(0, 80);
  }, [snapshot, actions, jobs]);

  const selected = items.find((i) => i.key === selectedKey) ?? null;
  const runningCount = items.filter((i) => i.running).length;

  useEffect(() => {
    if (!focusTaskKey) return;
    setCollapsed(false);
    setSelectedKey(focusTaskKey);
  }, [focusTaskKey]);

  useEffect(() => {
    setStopConfirm(false);
    setStopError(null);
    if (!selected) {
      setLogLines(null);
      setLogError(null);
      return;
    }
    if (selected.kind !== 'provider') {
      setLogLines(null);
      setLogError(null);
      return;
    }
    let cancelled = false;
    setLogLoading(true);
    setLogError(null);
    const params = new URLSearchParams({ source: selected.source });
    if (selected.node) params.set('node', selected.node);
    void apiFetch<{ lines: string[] }>(
      `/api/v1/tasks/${encodeURIComponent(selected.taskId)}/log?${params.toString()}`,
    )
      .then((res) => {
        if (!cancelled) setLogLines(res.lines);
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setLogLines(null);
          setLogError(e instanceof Error ? e.message : String(e));
        }
      })
      .finally(() => {
        if (!cancelled) setLogLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedKey, refreshNonce, selected]);

  const stopTask = async (): Promise<void> => {
    if (!selected || selected.kind !== 'provider') return;
    if (!stopConfirm) {
      setStopConfirm(true);
      return;
    }
    setStopBusy(true);
    setStopError(null);
    try {
      const params = new URLSearchParams({ source: selected.source });
      if (selected.node) params.set('node', selected.node);
      await apiFetch<{ ok: boolean }>(
        `/api/v1/tasks/${encodeURIComponent(selected.taskId)}/stop?${params.toString()}`,
        { method: 'POST' },
      );
      setStopConfirm(false);
      onChanged();
    } catch (e) {
      setStopError(e instanceof Error ? e.message : String(e));
    } finally {
      setStopBusy(false);
    }
  };

  const canStop =
    selected?.kind === 'provider' &&
    selected.running &&
    capabilities.some((c) =>
      c.actions.some((a) => a.action === 'task-stop' && a.allowed && (c.source === selected.source || c.source === selected.node)),
    );

  const latest = items[0];

  return (
    <section className={`pmx-taskbar${collapsed ? ' is-collapsed' : ''}`} aria-label="Task viewer">
      <header className="pmx-taskbar-head">
        <button
          type="button"
          className="pmx-taskbar-toggle"
          onClick={() => setCollapsed((v) => !v)}
          title={collapsed ? 'Expand task viewer' : 'Collapse task viewer'}
        >
          <svg width="9" height="9" viewBox="0 0 9 9" aria-hidden="true" focusable="false">
            <path d={collapsed ? 'M4.5 1 8.5 7.5H.5Z' : 'M4.5 8 .5 1.5h8Z'} fill="currentColor" />
          </svg>
        </button>
        <strong>Tasks</strong>
        {runningCount > 0 ? <span className="pmx-badge pmx-badge-warn">{runningCount} running</span> : null}
        {collapsed && latest ? (
          <span className="pmx-taskbar-latest">
            <Dot tone={latest.tone} /> {latest.title} · {latest.status}
            {latest.detail ? ` — ${latest.detail}` : ''}
          </span>
        ) : (
          <span className="pmx-muted pmx-taskbar-count">{items.length} task(s) in this snapshot</span>
        )}
        <span className="pmx-toolbar-spacer" />
      </header>

      {!collapsed ? (
        <div className="pmx-taskbar-body">
          <div className="pmx-taskbar-list">
            {items.length === 0 ? (
              <p className="pmx-muted pmx-taskbar-empty">No task recorded.</p>
            ) : (
              items.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={`pmx-task-row${selectedKey === item.key ? ' is-selected' : ''}`}
                  onClick={() => setSelectedKey(item.key)}
                >
                  <Dot tone={item.tone} />
                  <span className="pmx-task-time mono">{fmtDateTime(item.startedAt)}</span>
                  <span className="pmx-task-source">{item.source}</span>
                  <span className="pmx-task-title">{item.title}</span>
                  <span className="pmx-task-status">{item.status}</span>
                </button>
              ))
            )}
          </div>
          <div className="pmx-taskbar-detail">
            {!selected ? (
              <p className="pmx-muted">Select a task to view details{items.some((i) => i.kind === 'provider') ? ' and log' : ''}.</p>
            ) : (
              <>
                <div className="pmx-task-detail-head">
                  <div>
                    <strong>{selected.title}</strong>
                    <span className="mono pmx-muted"> · {selected.source}</span>
                    {selected.kind === 'provider' ? (
                      <div className="mono pmx-muted pmx-task-upid">{selected.taskId}</div>
                    ) : null}
                  </div>
                  <div className="pmx-task-detail-actions">
                    {canStop ? (
                      <button
                        type="button"
                        className={`pmx-btn pmx-btn-sm${stopConfirm ? ' pmx-btn-danger' : ''}`}
                        disabled={stopBusy}
                        onClick={() => void stopTask()}
                      >
                        {stopBusy ? 'Stopping…' : stopConfirm ? 'Confirm stop task' : 'Stop task'}
                      </button>
                    ) : null}
                  </div>
                </div>

                {stopError ? <div className="pmx-alert pmx-alert-error">{stopError}</div> : null}
                {selected.detail ? <p className="pmx-task-summary">{selected.detail}</p> : null}

                {selected.kind === 'provider' ? (
                  <pre className="pmx-log">
                    {logLoading
                      ? 'Loading log…'
                      : logError
                        ? `Log unavailable: ${logError}`
                        : (logLines ?? []).join('\n') || 'No log lines returned.'}
                  </pre>
                ) : null}

                {selected.kind === 'action' && selected.action ? (
                  <div className="pmx-task-meta">
                    <dl className="pmx-kv">
                      <dt>State</dt><dd>{selected.action.state}</dd>
                      <dt>UPID</dt><dd className="mono">{selected.action.upid ?? '—'}</dd>
                      <dt>Token expires</dt><dd className="mono">{fmtDateTime(selected.action.confirmExpiresAt)}</dd>
                      <dt>Warnings</dt><dd>{selected.action.dryRun.warnings.join(' · ') || '—'}</dd>
                      <dt>Error</dt><dd>{selected.action.error ?? '—'}</dd>
                      <dt>Effects</dt><dd>{selected.action.dryRun.effects.join(' · ') || '—'}</dd>
                    </dl>
                  </div>
                ) : null}

                {selected.kind === 'job' && selected.job ? (
                  <div className="pmx-task-meta">
                    <dl className="pmx-kv">
                      <dt>State</dt><dd>{selected.job.state}</dd>
                      <dt>Storage</dt><dd>{selected.job.storage}</dd>
                      <dt>Targets</dt><dd>{selected.job.targets.length}</dd>
                      <dt>Result</dt>
                      <dd>
                        {selected.job.result
                          ? `${selected.job.result.backedUp} backed up · ${selected.job.result.verified} verified · ${selected.job.result.failed} failed · ${selected.job.result.skipped} skipped`
                          : '—'}
                      </dd>
                      <dt>Target state</dt>
                      <dd>
                        {selected.job.targets
                          .slice(0, 8)
                          .map((t) => `${t.name}: ${t.status}${t.error ? ` (${t.error})` : ''}`)
                          .join(' · ') || '—'}
                      </dd>
                    </dl>
                  </div>
                ) : null}
              </>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}
