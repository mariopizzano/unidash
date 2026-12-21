import type { Aggregator } from './aggregator.js';
import type { Bus } from './bus.js';
import type { AuditLog } from './audit.js';
import type { Logger } from './logger.js';
import type { AlertService } from './alerts.js';
import { errorMessage } from './errors.js';

/**
 * One timer, one snapshot per cycle. If a cycle is still running (slow API),
 * the next one is skipped: no queue buildup.
 */
export class Poller {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private readonly lastHealth = new Map<string, boolean>();

  constructor(
    private readonly aggregator: Aggregator,
    private readonly bus: Bus,
    private readonly audit: AuditLog,
    private readonly log: Logger,
    private readonly intervalMs: number,
    private readonly alerts?: AlertService,
  ) {}

  start(): void {
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(): Promise<void> {
    if (this.running) {
      this.log.debug('poll skipped: previous cycle still running');
      return;
    }
    this.running = true;
    const started = Date.now();
    try {
      const snapshot = await this.aggregator.refresh();
      this.bus.emitSnapshot(snapshot);

      if (this.alerts) {
        // Never block the poll on webhook latency: AlertService has its own
        // single-flight guard and the next cycle sees the latest snapshot.
        void this.alerts
          .evaluate(snapshot)
          .then((result) => {
            if (result.sent > 0 || result.failed > 0) {
              this.log.info('alerts evaluated', {
                sent: result.sent,
                failed: result.failed,
                skipped: result.skipped,
              });
            }
          })
          .catch((e: unknown) => {
            this.log.error('alert evaluation failed', { error: e });
          });
      }

      for (const id of Object.keys(snapshot.health)) {
        const health = snapshot.health[id];
        if (!health) continue;
        const healthy = health.state === 'ok';
        const prev = this.lastHealth.get(id);
        if (prev !== undefined && prev !== healthy) {
          this.log.warn('health changed', { provider: id, state: health.state, detail: health.detail });
          void this.audit.write({
            actor: 'system',
            action: `health.${healthy ? 'up' : 'down'}`,
            target: id,
            result: 'ok',
            detail: health.detail,
          });
        }
        this.lastHealth.set(id, healthy);
      }

      this.log.debug('poll completed', {
        ms: Date.now() - started,
        findings: snapshot.findings.length,
        partial: snapshot.partial,
      });
    } catch (e) {
      this.log.error('poll failed', { error: e });
      void this.audit.write({
        actor: 'system',
        action: 'poll.error',
        result: 'error',
        detail: errorMessage(e),
      });
    } finally {
      this.running = false;
    }
  }
}
