import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AlertTarget, AlertsConfig, Config } from './config.js';
import { defaultAlertsConfig } from './config.js';
import type { AuditLog } from './audit.js';
import type { Logger } from './logger.js';
import type { Finding, Severity, Snapshot } from './types.js';
import { errorMessage } from './errors.js';

const SEVERITY_RANK: Record<Severity, number> = {
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

export interface AlertHttpResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

export interface AlertHttpInit {
  method: string;
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
}

export type AlertFetch = (url: string, init: AlertHttpInit) => Promise<AlertHttpResponse>;

const defaultFetch: AlertFetch = async (url, init) => {
  const response = await fetch(url, init);
  return {
    ok: response.ok,
    status: response.status,
    text: () => response.text(),
  };
};

interface AlertStateEntry {
  fingerprint?: string;
  severity: Severity;
  firstSeen: string;
  lastSent?: string;
  lastAttempt?: string;
}

interface AlertState {
  version: 1;
  findings: Record<string, AlertStateEntry>;
}

export interface AlertDelivery {
  target: string;
  finding: string;
  ok: boolean;
  status?: number;
  error?: string;
}

export interface AlertRunResult {
  at: string;
  evaluated: number;
  sent: number;
  skipped: number;
  failed: number;
  deliveries: AlertDelivery[];
}

export interface AlertStatus {
  enabled: boolean;
  minSeverity: Severity;
  repeatHours: number;
  retryMinutes: number;
  targets: { id: string; type: string }[];
  lastRun?: AlertRunResult;
}

export interface AlertServiceOptions {
  now?: () => number;
  fetchImpl?: AlertFetch;
}

/**
 * Sends critical/high findings to ntfy, Telegram or Gotify.
 *
 * Deduplication is based on a fingerprint of the finding: the same finding is
 * not sent again until it changes, disappears and reappears, or the optional
 * repeat window expires. State is persisted so a restart does not resend
 * everything immediately.
 */
export class AlertService {
  private readonly cfg: AlertsConfig;
  private readonly stateFile: string;
  private readonly now: () => number;
  private readonly fetchImpl: AlertFetch;
  private state: AlertState = { version: 1, findings: {} };
  private loaded = false;
  private evaluating = false;
  private lastRun: AlertRunResult | undefined;

  constructor(
    config: Config,
    private readonly audit: AuditLog,
    private readonly log: Logger,
    options: AlertServiceOptions = {},
  ) {
    this.cfg = config.alerts ?? defaultAlertsConfig();
    this.stateFile = join(config.server.dataDir, 'alerts-state.json');
    this.now = options.now ?? (() => Date.now());
    this.fetchImpl = options.fetchImpl ?? defaultFetch;
  }

  status(): AlertStatus {
    return {
      enabled: this.cfg.enabled,
      minSeverity: this.cfg.minSeverity,
      repeatHours: this.cfg.repeatHours,
      retryMinutes: this.cfg.retryMinutes,
      targets: this.cfg.targets.map((t) => ({ id: t.id, type: t.type })),
      ...(this.lastRun ? { lastRun: this.lastRun } : {}),
    };
  }

  async evaluate(snapshot: Snapshot): Promise<AlertRunResult> {
    return this.evaluateFindings(snapshot.findings);
  }

  async evaluateFindings(findings: Finding[]): Promise<AlertRunResult> {
    const empty = (): AlertRunResult => ({
      at: new Date(this.now()).toISOString(),
      evaluated: 0,
      sent: 0,
      skipped: 0,
      failed: 0,
      deliveries: [],
    });

    if (!this.cfg.enabled || this.cfg.targets.length === 0) return empty();
    if (this.evaluating) return this.lastRun ?? empty();

    this.evaluating = true;
    try {
      await this.loadState();
      const nowMs = this.now();
      const nowIso = new Date(nowMs).toISOString();
      const minRank = SEVERITY_RANK[this.cfg.minSeverity];
      const unique = new Map<string, Finding>();
      for (const finding of findings) {
        if (SEVERITY_RANK[finding.severity] >= minRank) unique.set(finding.id, finding);
      }
      const eligible = Array.from(unique.values()).sort(
        (a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity],
      );

      const next: Record<string, AlertStateEntry> = {};
      let sent = 0;
      let skipped = 0;
      let failed = 0;
      const deliveries: AlertDelivery[] = [];

      for (const finding of eligible) {
        const fingerprint = fingerprintOf(finding);
        const previous = this.state.findings[finding.id];
        const firstSeen = previous?.firstSeen ?? nowIso;
        const changed = !previous || previous.fingerprint !== fingerprint;
        const neverSent = !previous?.lastSent;
        const dueRepeat =
          previous?.lastSent !== undefined &&
          this.cfg.repeatHours > 0 &&
          nowMs - Date.parse(previous.lastSent) >= this.cfg.repeatHours * 3_600_000;

        if (!changed && !neverSent && !dueRepeat) {
          next[finding.id] = previous;
          skipped += 1;
          continue;
        }

        // A previously delivered finding may be sent immediately when it
        // changes or the repeat window expires. Only an unresolved delivery
        // (no lastSent) waits for retryMinutes.
        const awaitingRetry = !previous?.lastSent;
        const retryReady =
          !awaitingRetry ||
          !previous?.lastAttempt ||
          nowMs - Date.parse(previous.lastAttempt) >= this.cfg.retryMinutes * 60_000;
        if (!retryReady) {
          next[finding.id] = previous;
          skipped += 1;
          continue;
        }

        const results = await Promise.all(
          this.cfg.targets.map((target) => this.send(target, finding)),
        );
        deliveries.push(...results);
        const success = results.some((r) => r.ok);

        for (const result of results) {
          await this.audit.write({
            actor: 'system',
            action: 'alert.sent',
            target: `${result.target}/${finding.id}`,
            result: result.ok ? 'ok' : 'error',
            detail: result.ok
              ? `${finding.severity}: ${finding.title}`
              : `${finding.severity}: ${finding.title} — ${result.error ?? 'delivery failed'}`,
          });
        }

        if (success) {
          next[finding.id] = {
            fingerprint,
            severity: finding.severity,
            firstSeen,
            lastSent: nowIso,
            lastAttempt: nowIso,
          };
          sent += 1;
        } else {
          // Keep the previous fingerprint so the next evaluation retries,
          // and clear lastSent so it is treated as an unresolved delivery.
          next[finding.id] = {
            ...(previous ?? { firstSeen }),
            severity: previous?.severity ?? finding.severity,
            lastAttempt: nowIso,
            lastSent: undefined,
          };
          failed += 1;
        }
      }

      this.state = { version: 1, findings: next };
      await this.saveState();
      this.lastRun = {
        at: nowIso,
        evaluated: eligible.length,
        sent,
        skipped,
        failed,
        deliveries,
      };
      if (sent > 0 || failed > 0) {
        this.log.info('alerts evaluated', {
          sent,
          failed,
          skipped,
          targets: this.cfg.targets.length,
        });
      }
      return this.lastRun;
    } finally {
      this.evaluating = false;
    }
  }

  private async send(target: AlertTarget, finding: Finding): Promise<AlertDelivery> {
    const title = `[${finding.severity}] ${finding.title}`;
    const message = `${finding.text}\n\nid: ${finding.id}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.cfg.timeoutMs);

    try {
      const request = buildRequest(target, finding, title, message);
      const response = await this.fetchImpl(request.url, {
        ...request.init,
        signal: controller.signal,
      });
      const body = await response.text().catch(() => '');
      if (!response.ok) {
        return {
          target: target.id,
          finding: finding.id,
          ok: false,
          status: response.status,
          error: `HTTP ${response.status}${body ? `: ${body.slice(0, 200)}` : ''}`,
        };
      }
      return { target: target.id, finding: finding.id, ok: true, status: response.status };
    } catch (e) {
      return {
        target: target.id,
        finding: finding.id,
        ok: false,
        error: errorMessage(e),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private async loadState(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const parsed = JSON.parse(await readFile(this.stateFile, 'utf8')) as unknown;
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        (parsed as { version?: unknown }).version === 1 &&
        typeof (parsed as { findings?: unknown }).findings === 'object' &&
        (parsed as { findings?: unknown }).findings !== null
      ) {
        this.state = parsed as AlertState;
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.log.warn('alerts state unreadable, starting fresh', { error: e });
      }
    }
  }

  private async saveState(): Promise<void> {
    try {
      await mkdir(dirname(this.stateFile), { recursive: true });
      const tmp = `${this.stateFile}.tmp`;
      await writeFile(tmp, `${JSON.stringify(this.state, null, 2)}\n`, 'utf8');
      await rename(tmp, this.stateFile);
    } catch (e) {
      this.log.warn('alerts state write failed', { error: e });
    }
  }
}

const VOLATILE_PARAM_KEYS = new Set([
  'stale',
  'ageSeconds',
  'checkedAt',
  'firstSeen',
  'lastSent',
  'lastAttempt',
]);

function stableParams(params: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params)) {
    if (!VOLATILE_PARAM_KEYS.has(key)) out[key] = value;
  }
  return out;
}

function fingerprintOf(finding: Finding): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        id: finding.id,
        severity: finding.severity,
        title: finding.title,
        text: finding.text,
        refs: finding.refs,
        params: stableParams(finding.params),
      }),
    )
    .digest('hex');
}

function buildRequest(
  target: AlertTarget,
  finding: Finding,
  title: string,
  message: string,
): { url: string; init: { method: string; headers: Record<string, string>; body: string } } {
  if (target.type === 'ntfy') {
    const priority = target.priority ?? targetPriority(finding.severity);
    return {
      url: target.url,
      init: {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          Title: title,
          Priority: priority,
          Tags: finding.severity === 'critical' ? 'rotating_light' : 'warning',
          ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}),
        },
        body: message,
      },
    };
  }

  if (target.type === 'telegram') {
    return {
      url: `${target.apiBase.replace(/\/+$/, '')}/bot${target.botToken}/sendMessage`,
      init: {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: target.chatId,
          text: `${title}\n\n${message}`,
          disable_web_page_preview: true,
        }),
      },
    };
  }

  return {
    url: `${target.url.replace(/\/+$/, '')}/message?token=${encodeURIComponent(target.token)}`,
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        message,
        priority: finding.severity === 'critical' ? 10 : target.priority,
      }),
    },
  };
}

function targetPriority(severity: Severity): string {
  if (severity === 'critical') return 'urgent';
  if (severity === 'high') return 'high';
  if (severity === 'medium') return 'default';
  if (severity === 'low') return 'low';
  return 'min';
}
