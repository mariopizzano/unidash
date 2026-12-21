import { useMemo, useState, type CSSProperties } from 'react';
import type { AuditEvent, ProviderType, Snapshot, Task } from '../types';
import { guestList, taskTarget } from '../lib/model';
import { durationOf, fmtClock, fmtDateTime } from '../lib/format';
import { Dot, EmptyState, LoadingRows } from './ui';

type TaskFilter = 'all' | 'error' | ProviderType;

interface TasksAuditProps {
  snapshot: Snapshot | null;
  tasks: Task[];
  tasksError: string | null;
  audit: AuditEvent[] | null;
  auditError: string | null;
  loading: boolean;
}

const OUTCOME: Record<Task['status'], { label: string; tone: 'ok' | 'danger' | 'warn' | 'idle' }> = {
  ok: { label: 'ok', tone: 'ok' },
  error: { label: 'error', tone: 'danger' },
  running: { label: 'running', tone: 'warn' },
  unknown: { label: 'unknown', tone: 'idle' },
};

export function TasksAudit({ snapshot, tasks, tasksError, audit, auditError, loading }: TasksAuditProps): JSX.Element {
  const [filter, setFilter] = useState<TaskFilter>('all');
  const guests = useMemo(() => guestList(snapshot), [snapshot]);

  const types = useMemo(() => {
    const present = new Set<ProviderType>(tasks.map((task) => task.sourceType));
    return (['pve', 'pbs', 'ssh-host'] as ProviderType[]).filter((type) => present.has(type));
  }, [tasks]);

  const list = useMemo(() => {
    if (filter === 'all') return tasks;
    if (filter === 'error') return tasks.filter((task) => task.status === 'error');
    return tasks.filter((task) => task.sourceType === filter);
  }, [tasks, filter]);

  const chips: { key: TaskFilter; label: string; count: number }[] = [
    { key: 'all', label: 'All', count: tasks.length },
    { key: 'error', label: 'Errors only', count: tasks.filter((task) => task.status === 'error').length },
    ...types.map((type) => ({
      key: type,
      label: type === 'ssh-host' ? 'Hosts' : type.toUpperCase(),
      count: tasks.filter((task) => task.sourceType === type).length,
    })),
  ];

  return (
    <>
      <div className="toolbar">
        <div className="chip-row" id="taskChips" aria-label="Filter tasks">
          {chips.map((chip) => (
            <button
              type="button"
              className="chip"
              key={chip.key}
              aria-pressed={filter === chip.key}
              onClick={() => setFilter(chip.key)}
            >
              {chip.label} <span className="chip-count">{chip.count}</span>
            </button>
          ))}
        </div>
        <span className="result-count" id="taskCount" aria-live="polite">
          {list.length} of {tasks.length} tasks
        </span>
      </div>

      {tasksError ? (
        <p className="hint" style={{ marginBottom: '10px' }}>
          {tasksError} — showing <span className="mono">snapshot.tasks</span>.
        </p>
      ) : null}

      <article className="panel" aria-labelledby="taskListTitle">
        <div className="panel-head">
          <div>
            <h2 className="panel-title" id="taskListTitle">
              Normalized tasks
            </h2>
            <p className="panel-sub">All sources merged, newest start first, max 50.</p>
          </div>
          <span className="pill-kind">max 50</span>
        </div>
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Recent tasks with outcome</caption>
            <thead>
              <tr>
                <th scope="col">Type</th>
                <th scope="col">Target</th>
                <th scope="col">Source</th>
                <th scope="col">Started</th>
                <th scope="col" className="right">
                  Duration
                </th>
                <th scope="col">Outcome</th>
              </tr>
            </thead>
            <tbody id="taskBody">
              {tasks.length === 0 && loading ? (
                <LoadingRows colSpan={6} label="Loading tasks…" />
              ) : list.length === 0 ? (
                <tr>
                  <td colSpan={6} data-label="">
                    <EmptyState
                      title={tasks.length === 0 ? 'No task reported' : 'No task matches this filter'}
                      text={
                        tasks.length === 0
                          ? snapshot
                            ? 'The sources returned no recent task. Empty is a valid answer, not an error.'
                            : 'Waiting for the first snapshot.'
                          : 'Try another filter, or show all tasks.'
                      }
                    >
                      {filter !== 'all' ? (
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setFilter('all')}>
                          Show all tasks
                        </button>
                      ) : null}
                    </EmptyState>
                  </td>
                </tr>
              ) : (
                list.map((task, index) => {
                  const outcome = OUTCOME[task.status];
                  return (
                    <tr key={task.id} style={{ '--i': index } as CSSProperties}>
                      <td data-label="Type">
                        <span className="mono" style={{ fontSize: '11.5px', fontWeight: 600 }}>
                          {task.type}
                        </span>
                      </td>
                      <td data-label="Target">
                        <span className="cell-title" style={{ fontSize: '12.5px' }}>
                          {taskTarget(task, guests)}
                        </span>
                        <span className="cell-sub">
                          {task.user ? `${task.user} · ` : ''}
                          {task.node ?? task.provider}
                        </span>
                      </td>
                      <td data-label="Source">
                        <span className="pill-kind">{task.sourceType}</span>{' '}
                        <span className="mono" style={{ fontSize: '10.5px', color: 'var(--muted)' }}>
                          {task.provider}
                        </span>
                      </td>
                      <td className="nowrap" data-label="Started">
                        <span className="mono" style={{ fontSize: '11.5px' }} title={fmtDateTime(task.startedAt)}>
                          {fmtClock(task.startedAt)}
                        </span>
                      </td>
                      <td className="right" data-label="Duration">
                        <span className="mono" style={{ fontSize: '11.5px' }}>
                          {durationOf(task.startedAt, task.endedAt)}
                        </span>
                      </td>
                      <td data-label="Outcome">
                        <span className="state">
                          <Dot tone={outcome.tone} />
                          {outcome.label}
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </article>

      <article className="panel" aria-labelledby="auditTitle" style={{ marginTop: '16px' }}>
        <div className="panel-head">
          <div>
            <h2 className="panel-title" id="auditTitle">
              Audit append-only
            </h2>
            <p className="panel-sub">
              System events from <span className="mono">GET /api/v1/audit?limit=50</span>.
            </p>
          </div>
          <span className="mono tiny muted">JSONL</span>
        </div>

        {auditError ? (
          <p className="hint" style={{ marginBottom: '8px' }}>
            {auditError}
          </p>
        ) : null}

        {!audit ? (
          <p className="hint">{auditError ? 'The audit log is unavailable.' : 'Loading the audit log…'}</p>
        ) : audit.length === 0 ? (
          <EmptyState title="No audit event" text="The log is empty or has not been written yet." />
        ) : (
          <div className="audit-list" id="auditList">
            {audit.map((event, index) => (
              <div className="audit-item" key={`${event.ts}-${event.action}-${index}`}>
                <span className="audit-time">{fmtClock(event.ts)}</span>
                <div>
                  <p className="audit-action">
                    {event.action}
                    {event.target ? ` · ${event.target}` : ''}{' '}
                    <span className={`res ${event.result === 'ok' ? 'res-ok' : 'res-dead'}`}>{event.result}</span>
                  </p>
                  {event.detail ? <p className="audit-detail">{event.detail}</p> : null}
                  <p className="audit-actor">{event.actor}</p>
                </div>
              </div>
            ))}
          </div>
        )}
      </article>
    </>
  );
}
