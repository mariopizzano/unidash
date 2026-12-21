import { randomUUID } from 'node:crypto';
import type { ActionRecord, Capabilities } from './action-types.js';
import type { Config, CoverageLink } from './config.js';
import type {
  CreateJobInput,
  JobActionRunner,
  JobCreation,
  JobRecord,
  JobState,
  JobTarget,
} from './job-types.js';
import type { AuditLog } from './audit.js';
import type { Logger } from './logger.js';
import type { Resource, Snapshot } from './types.js';
import { isGuest } from './types.js';
import { ActionError } from './actions.js';
import { errorMessage } from './errors.js';
import { hashToken, newToken, verifyToken } from './token.js';

const MAX_JOBS = 500;
const MAX_RUNNING_MS = 72 * 3_600_000;

interface InternalJob extends JobRecord {
  confirmTokenHash: string;
  lockKey: string;
}

export interface JobServiceOptions {
  now?: () => number;
  pollIntervalMs?: number;
}

export interface JobSnapshotSource {
  readonly current: Snapshot | null;
}

/**
 * Phase 3 backup orchestration.
 *
 * A job is a dry-run plan with many targets. The job has its own one-time
 * confirmation token; after confirmation it executes each target sequentially
 * through ActionService (capability checks, locks, UPID tracking and audit),
 * then optionally runs a PBS verify for each successful backup.
 */
export class JobService {
  private readonly jobs = new Map<string, InternalJob>();
  private readonly locks = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;
  private polling = false;
  private readonly now: () => number;
  private readonly pollIntervalMs: number;

  constructor(
    private readonly actions: JobActionRunner,
    private readonly snapshotSource: JobSnapshotSource,
    private readonly config: Config,
    private readonly audit: AuditLog,
    private readonly log: Logger,
    options: JobServiceOptions = {},
  ) {
    this.now = options.now ?? (() => Date.now());
    this.pollIntervalMs = options.pollIntervalMs ?? 2_000;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.pollOnce(), this.pollIntervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async create(input: CreateJobInput): Promise<JobCreation> {
    const type = parseType(input.type);
    const pve = parseString(input.pve, 'pve');
    const pbs = parseString(input.pbs, 'pbs');
    const storage = parseString(input.storage, 'storage');
    const verify = input.verify === true;
    const pbsDatastore =
      input.pbsDatastore === undefined ? undefined : parseString(input.pbsDatastore, 'pbsDatastore');
    const now = this.now();

    const snapshot = this.snapshotSource.current;
    if (!snapshot) throw new ActionError(409, 'no snapshot available yet');

    const link = this.config.coverage.links.find((l) => l.pve === pve && l.pbs === pbs);
    if (!link) throw new ActionError(422, `no coverage link ${pve} -> ${pbs}`);

    const store = snapshot.resources.find(
      (r) => r.kind === 'datastore' && r.source === pve && r.name === storage,
    );
    if (!store) throw new ActionError(422, `storage not found: ${storage}`);
    if (!(store.content ?? []).includes('backup')) {
      throw new ActionError(422, `storage ${storage} does not accept backups`);
    }

    let resolvedPbsDatastore: string | undefined;
    if (verify) {
      resolvedPbsDatastore = this.resolvePbsDatastore(link, pbsDatastore);
      const pbsStore = snapshot.resources.find(
        (r) =>
          r.kind === 'datastore' &&
          r.source === pbs &&
          r.name === resolvedPbsDatastore,
      );
      if (!pbsStore) {
        throw new ActionError(409, `PBS datastore ${pbs}/${resolvedPbsDatastore} is not visible in the snapshot`);
      }
    }

    const capabilities = await this.actions.capabilities();
    const pveCap = capabilities.find((c) => c.source === pve);
    const vzdump = pveCap?.actions.find((a) => a.action === 'vzdump');
    if (!vzdump?.allowed) {
      throw new ActionError(403, vzdump?.reason ?? `vzdump is not allowed on ${pve}`);
    }
    if (verify) {
      const pbsCap = capabilities.find((c) => c.source === pbs);
      const verifyCap = pbsCap?.actions.find((a) => a.action === 'pbs-verify');
      if (!verifyCap?.allowed) {
        throw new ActionError(403, verifyCap?.reason ?? `pbs-verify is not allowed on ${pbs}`);
      }
    }

    const targets = snapshot.resources
      .filter(
        (r): r is Resource & { vmid: number } =>
          isGuest(r) &&
          !r.template &&
          r.source === pve &&
          r.vmid !== undefined &&
          (r.backup?.state === 'missing' || r.backup?.state === 'stale'),
      )
      .map(
        (r): JobTarget => ({
          uid: r.uid,
          vmid: r.vmid,
          name: r.name,
          kind: r.kind === 'ct' ? 'ct' : 'vm',
          backupState: r.backup?.state === 'stale' ? 'stale' : 'missing',
          status: 'pending',
        }),
      )
      .sort((a, b) => a.vmid - b.vmid);

    const label = verifiedLabel(targets);
    const dryRun = {
      summary: `back up ${targets.length} guest(s) from ${pve} to ${storage}${verify ? ` and verify on ${pbs}/${resolvedPbsDatastore}` : ''}`,
      link,
      storage,
      ...(resolvedPbsDatastore ? { pbsDatastore: resolvedPbsDatastore } : {}),
      verify,
      targets: targets.map((t) => ({ ...t })),
      effects: [
        `Run vzdump sequentially for ${targets.length} guest(s)${targets.length > 0 ? `: ${label}` : '.'}`,
        ...(verify
          ? [
              `After each successful backup, run a PBS verify on ${pbs}/${resolvedPbsDatastore} for that guest.`,
            ]
          : []),
      ],
      warnings: [
        ...(targets.length === 0
          ? ['No guests with missing or stale copies for this link; the job is a no-op.']
          : []),
        'Per-guest locks apply: a guest with another running action is skipped.',
        ...(verify
          ? ['Verification runs after each backup and is tracked as a separate action.']
          : ['Post-backup verification is disabled.']),
      ],
      willOverwrite: [],
    };

    const id = randomUUID();
    const token = newToken();
    const confirmTtlMs = this.config.actions.confirmTtlSeconds * 1000;
    const dryRunTtlMs = this.config.actions.dryRunTtlSeconds * 1000;
    const job: InternalJob = {
      id,
      type,
      state: 'pending',
      link,
      storage,
      ...(resolvedPbsDatastore ? { pbsDatastore: resolvedPbsDatastore } : {}),
      verify,
      targets,
      dryRun,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + dryRunTtlMs).toISOString(),
      confirmExpiresAt: new Date(now + confirmTtlMs).toISOString(),
      confirmTokenHash: hashToken(token),
      lockKey: `link:${pve}:${pbs}`,
    };

    this.jobs.set(id, job);
    await this.audit.write({
      actor: 'api',
      action: 'job.request',
      target: `${pve}->${pbs}`,
      result: 'ok',
      detail: `${type}: ${dryRun.summary}`,
    });
    this.prune();

    return {
      job: publicJob(job),
      confirmToken: token,
      confirmExpiresAt: job.confirmExpiresAt,
    };
  }

  async confirm(id: string, token: string): Promise<JobRecord> {
    const job = this.jobs.get(id);
    if (!job) throw new ActionError(404, `job not found: ${id}`);

    if (job.state !== 'pending') {
      throw new ActionError(409, `job is ${job.state}`, { job: publicJob(job) });
    }

    const now = this.now();
    if (now > Date.parse(job.expiresAt) || now > Date.parse(job.confirmExpiresAt)) {
      job.state = 'expired';
      job.endedAt = new Date(now).toISOString();
      await this.audit.write({
        actor: 'api',
        action: 'job.expired',
        target: `${job.link.pve}->${job.link.pbs}`,
        result: 'error',
        detail: job.id,
      });
      throw new ActionError(410, 'job confirmation window expired', { job: publicJob(job) });
    }

    if (!verifyToken(token, job.confirmTokenHash)) {
      throw new ActionError(403, 'invalid confirmation token');
    }

    const active = this.locks.get(job.lockKey);
    if (active) {
      throw new ActionError(409, `another job is already running for ${job.lockKey}`, {
        activeJobId: active,
      });
    }

    this.locks.set(job.lockKey, job.id);
    job.state = 'running';
    job.startedAt = new Date(now).toISOString();

    await this.audit.write({
      actor: 'api',
      action: 'job.confirm',
      target: `${job.link.pve}->${job.link.pbs}`,
      result: 'ok',
      detail: job.id,
    });

    await this.startNext(job);
    return publicJob(job);
  }

  get(id: string): JobRecord | null {
    const job = this.jobs.get(id);
    return job ? publicJob(job) : null;
  }

  list(limit = 50): JobRecord[] {
    return Array.from(this.jobs.values())
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, Math.max(1, Math.min(limit, 200)))
      .map(publicJob);
  }

  async pollOnce(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const now = this.now();

      for (const job of this.jobs.values()) {
        if (job.state === 'pending' && now > Date.parse(job.expiresAt)) {
          job.state = 'expired';
          job.endedAt = new Date(now).toISOString();
          await this.audit.write({
            actor: 'system',
            action: 'job.expired',
            target: `${job.link.pve}->${job.link.pbs}`,
            result: 'error',
            detail: job.id,
          });
          continue;
        }
        if (job.state !== 'running') continue;

        if (job.startedAt && now - Date.parse(job.startedAt) > MAX_RUNNING_MS) {
          for (const target of job.targets) {
            if (target.status === 'pending' || target.status === 'backing-up' || target.status === 'verifying') {
              target.status = 'failed';
              target.error = 'job tracking timed out';
            }
          }
          await this.finish(job, now);
          continue;
        }

        for (const target of job.targets) {
          if (target.status === 'backing-up' && target.actionId) {
            const action = this.actions.get(target.actionId);
            if (!action || action.state === 'pending' || action.state === 'running') continue;

            if (action.state === 'succeeded') {
              if (action.upid) target.upid = action.upid;
              if (job.verify) {
                await this.startVerify(job, target);
              } else {
                target.status = 'backed-up';
                await this.audit.write({
                  actor: 'system',
                  action: 'job.target',
                  target: target.uid,
                  result: 'ok',
                  detail: `${job.id} backup ok`,
                });
              }
            } else {
              target.status = 'failed';
              target.error = action.error ?? 'backup failed';
              await this.audit.write({
                actor: 'system',
                action: 'job.target',
                target: target.uid,
                result: 'error',
                detail: `${job.id} ${target.error}`,
              });
            }
            continue;
          }

          if (target.status === 'verifying' && target.verifyActionId) {
            const action = this.actions.get(target.verifyActionId);
            if (!action || action.state === 'pending' || action.state === 'running') continue;
            if (action.state === 'succeeded') {
              target.status = 'verified';
              await this.audit.write({
                actor: 'system',
                action: 'job.target',
                target: target.uid,
                result: 'ok',
                detail: `${job.id} verify ok`,
              });
            } else {
              target.status = 'failed';
              target.error = action.error ?? 'verify failed';
              await this.audit.write({
                actor: 'system',
                action: 'job.target',
                target: target.uid,
                result: 'error',
                detail: `${job.id} verify failed: ${target.error}`,
              });
            }
          }
        }

        const active = job.targets.some(
          (t) => t.status === 'backing-up' || t.status === 'verifying',
        );
        if (!active) {
          if (job.targets.some((t) => t.status === 'pending')) {
            await this.startNext(job);
          } else {
            await this.finish(job, now);
          }
        }
      }

      this.prune();
    } finally {
      this.polling = false;
    }
  }

  private async startNext(job: InternalJob): Promise<void> {
    for (;;) {
      const target = job.targets.find((t) => t.status === 'pending');
      if (!target) {
        await this.finish(job, this.now());
        return;
      }

      target.status = 'backing-up';
      try {
        const action = await this.actions.executeAuthorized({
          type: 'vzdump',
          uid: target.uid,
          params: { storage: job.storage },
        });
        target.actionId = action.id;
        if (action.upid) target.upid = action.upid;
        await this.audit.write({
          actor: 'system',
          action: 'job.target',
          target: target.uid,
          result: 'ok',
          detail: `${job.id} vzdump started${action.upid ? ` ${action.upid}` : ''}`,
        });
        return;
      } catch (e) {
        const skipped = e instanceof ActionError && e.status === 409;
        target.status = skipped ? 'skipped' : 'failed';
        target.error = errorMessage(e);
        await this.audit.write({
          actor: 'system',
          action: 'job.target',
          target: target.uid,
          result: skipped ? 'ok' : 'error',
          detail: `${job.id} ${skipped ? 'skipped: ' : 'failed: '}${target.error}`,
        });
      }
    }
  }

  private async startVerify(job: InternalJob, target: JobTarget): Promise<void> {
    if (!job.pbsDatastore) {
      target.status = 'failed';
      target.error = 'no PBS datastore configured for verification';
      return;
    }

    try {
      const action = await this.actions.executeAuthorized({
        type: 'pbs-verify',
        uid: `pbs:${job.link.pbs}/datastore/${job.pbsDatastore}`,
        params: { vmid: target.vmid, backupType: target.kind },
      });
      target.status = 'verifying';
      target.verifyActionId = action.id;
      if (action.upid) target.upid = action.upid;
      await this.audit.write({
        actor: 'system',
        action: 'job.verify',
        target: target.uid,
        result: 'ok',
        detail: `${job.id} verify started${action.upid ? ` ${action.upid}` : ''}`,
      });
    } catch (e) {
      target.status = 'failed';
      target.error = `verify: ${errorMessage(e)}`;
      await this.audit.write({
        actor: 'system',
        action: 'job.target',
        target: target.uid,
        result: 'error',
        detail: `${job.id} ${target.error}`,
      });
    }
  }

  private async finish(job: InternalJob, now: number): Promise<void> {
    if (job.state !== 'running') return;
    if (job.targets.some((t) => t.status === 'pending' || t.status === 'backing-up' || t.status === 'verifying')) {
      return;
    }

    const verified = job.targets.filter((t) => t.status === 'verified').length;
    const backedUp = job.targets.filter((t) => t.status === 'backed-up').length;
    const failed = job.targets.filter((t) => t.status === 'failed').length;
    const skipped = job.targets.filter((t) => t.status === 'skipped').length;
    const success = verified + backedUp;

    let state: JobState;
    if (job.targets.length === 0) state = 'succeeded';
    else if (success === job.targets.length) state = 'succeeded';
    else if (success > 0) state = 'partial';
    else state = 'failed';

    job.state = state;
    job.endedAt = new Date(now).toISOString();
    job.result = { backedUp, verified, failed, skipped };
    this.locks.delete(job.lockKey);

    await this.audit.write({
      actor: 'system',
      action: 'job.result',
      target: `${job.link.pve}->${job.link.pbs}`,
      result: state === 'succeeded' ? 'ok' : state === 'partial' ? 'ok' : 'error',
      detail: `${job.id} ${state}: backedUp=${backedUp} verified=${verified} failed=${failed} skipped=${skipped}`,
    });
  }

  private resolvePbsDatastore(link: CoverageLink, requested?: string): string {
    const datastores = link.datastores ?? [];
    if (requested) {
      if (datastores.length > 0 && !datastores.includes(requested)) {
        throw new ActionError(422, `pbsDatastore ${requested} is not in the link`);
      }
      return requested;
    }
    if (datastores.length === 1) return datastores[0] as string;
    throw new ActionError(422, 'pbsDatastore is required when the link has zero or multiple datastores');
  }

  private prune(): void {
    if (this.jobs.size <= MAX_JOBS) return;
    const terminal = Array.from(this.jobs.values())
      .filter((j) => j.state !== 'pending' && j.state !== 'running')
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    for (const job of terminal.slice(0, this.jobs.size - MAX_JOBS)) this.jobs.delete(job.id);
  }
}

function parseType(value: unknown): 'backup-missing' {
  if (value !== 'backup-missing') {
    throw new ActionError(422, `unsupported job type: ${String(value)}`);
  }
  return value;
}

function parseString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ActionError(422, `${field} is required`);
  }
  return value.trim();
}

function verifiedLabel(targets: JobTarget[]): string {
  const head = targets.slice(0, 10).map((t) => `${t.vmid} ${t.name}`).join(', ');
  return targets.length > 10 ? `${head}, …` : head;
}

function publicJob(job: InternalJob): JobRecord {
  const { confirmTokenHash: _hash, lockKey: _lock, ...record } = job;
  return record;
}
