import type { CSSProperties } from 'react';
import type { JobRecord, JobState, JobTargetStatus, JobsResponse } from '../types';
import type { DotTone } from '../lib/model';
import { fmtDateTime, relTime } from '../lib/format';
import { Dot, EmptyState, LoadingRows } from './ui';

interface JobsProps {
  data: JobsResponse | null;
  error: string | null;
  loading: boolean;
}

const JOB_TONE: Record<JobState, DotTone> = {
  pending: 'idle',
  running: 'idle',
  succeeded: 'ok',
  partial: 'warn',
  failed: 'danger',
  expired: 'idle',
};

const TARGET_TONE: Record<JobTargetStatus, DotTone> = {
  pending: 'idle',
  'backing-up': 'idle',
  verifying: 'idle',
  'backed-up': 'ok',
  verified: 'ok',
  failed: 'danger',
  skipped: 'warn',
};

export function Jobs({ data, error, loading }: JobsProps): JSX.Element {
  const jobs = data?.jobs ?? [];
  const now = Date.now();
  const counts = {
    running: jobs.filter((j) => j.state === 'running').length,
    succeeded: jobs.filter((j) => j.state === 'succeeded').length,
    partial: jobs.filter((j) => j.state === 'partial').length,
    failed: jobs.filter((j) => j.state === 'failed').length,
  };

  return (
    <>
      <div className="kpi-grid" style={{ marginBottom: '16px' }}>
        <JobKpi label="Jobs" value={jobs.length} note="last 50" />
        <JobKpi label="Running" value={counts.running} note="sequential targets" />
        <JobKpi label="Succeeded" value={counts.succeeded} note="all targets ok" />
        <JobKpi label="Partial / failed" value={`${counts.partial} / ${counts.failed}`} note="needs attention" />
      </div>

      <div className="toolbar">
        <span className="result-count">
          {jobs.length} job{jobs.length === 1 ? '' : 's'}
        </span>
        <span className="toolbar-spacer" />
        <span className="hint">
          Read-only view of <span className="mono">GET /api/v1/jobs</span>. Jobs are created and confirmed through the API.
        </span>
      </div>

      {error ? (
        <p className="hint" style={{ marginBottom: '10px' }}>
          {error}
        </p>
      ) : null}

      <article className="panel">
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Backup orchestration jobs and per-target state</caption>
            <thead>
              <tr>
                <th scope="col">Job</th>
                <th scope="col">Link</th>
                <th scope="col">Storage</th>
                <th scope="col">Verify</th>
                <th scope="col">State</th>
                <th scope="col">Targets</th>
                <th scope="col">Result</th>
                <th scope="col">Created</th>
                <th scope="col">Ended</th>
              </tr>
            </thead>
            <tbody>
              {jobs.length === 0 && loading ? (
                <LoadingRows colSpan={9} label="Loading jobs…" />
              ) : jobs.length === 0 ? (
                <tr>
                  <td colSpan={9}>
                    <EmptyState
                      title="No backup jobs yet"
                      text="POST /api/v1/jobs with type backup-missing creates a dry-run and a one-time token. This UI is read-only."
                    />
                  </td>
                </tr>
              ) : (
                jobs.map((job, index) => <JobRow key={job.id} job={job} index={index} now={now} />)
              )}
            </tbody>
          </table>
        </div>
        <div className="panel-foot">
          <span>Targets run sequentially; a locked guest is skipped, never forced.</span>
          <span className="mono">{data ? fmtDateTime(data.jobs[0]?.createdAt) : '—'}</span>
        </div>
      </article>

      <p className="hint" style={{ marginTop: '12px' }}>
        <span className="mono">partial</span> means some targets failed or were skipped; the job result counts backed up,
        verified, failed and skipped targets.
      </p>
    </>
  );
}

function JobRow({ job, index, now }: { job: JobRecord; index: number; now: number }): JSX.Element {
  const completed = job.targets.filter((t) => t.status === 'verified' || t.status === 'backed-up').length;
  return (
    <tr style={{ '--i': index } as CSSProperties}>
      <td data-label="Job">
        <span className="cell-title mono" style={{ fontSize: '11.5px' }}>
          {job.id.slice(0, 8)}
        </span>
        <span className="cell-sub">{job.type}</span>
      </td>
      <td data-label="Link">
        <span className="mono" style={{ fontSize: '11.5px' }}>
          {job.link.pve} → {job.link.pbs}
        </span>
        {job.pbsDatastore ? <span className="cell-sub">datastore {job.pbsDatastore}</span> : null}
      </td>
      <td data-label="Storage">
        <span className="mono" style={{ fontSize: '11.5px' }}>
          {job.storage}
        </span>
      </td>
      <td data-label="Verify">
        <span className="pill-kind">{job.verify ? 'on' : 'off'}</span>
      </td>
      <td data-label="State">
        <span className="state">
          <Dot tone={JOB_TONE[job.state]} />
          {job.state}
        </span>
      </td>
      <td data-label="Targets">
        <span className="cell-sub">
          {completed}/{job.targets.length} completed
        </span>
        <span className="src-copies">
          {job.targets.map((target) => (
            <span
              key={target.uid}
              className={`src-copy${target.status === 'failed' ? ' is-dim' : ''}`}
              title={target.error ?? `${target.uid} · ${target.status}`}
            >
              <Dot tone={TARGET_TONE[target.status]} /> {target.vmid} {target.status}
            </span>
          ))}
        </span>
      </td>
      <td data-label="Result">
        {job.result ? (
          <span className="cell-sub mono">
            {job.result.backedUp} backed up · {job.result.verified} verified · {job.result.failed} failed ·{' '}
            {job.result.skipped} skipped
          </span>
        ) : (
          <span className="muted">—</span>
        )}
      </td>
      <td data-label="Created" className="nowrap">
        <span className="mono" style={{ fontSize: '11px' }}>
          {relTime(job.createdAt, now)}
        </span>
      </td>
      <td data-label="Ended" className="nowrap">
        <span className="mono" style={{ fontSize: '11px' }}>
          {job.endedAt ? relTime(job.endedAt, now) : '—'}
        </span>
      </td>
    </tr>
  );
}

function JobKpi({ label, value, note }: { label: string; value: number | string; note: string }): JSX.Element {
  return (
    <article className="kpi">
      <p className="kpi-label">{label}</p>
      <p className="kpi-value num">{value}</p>
      <p className="kpi-note">{note}</p>
    </article>
  );
}
