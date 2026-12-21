import type { ActionService } from '../core/actions.js';
import type { Aggregator } from '../core/aggregator.js';
import type { AlertService } from '../core/alerts.js';
import type { JobService } from '../core/jobs.js';
import type { AuditLog } from '../core/audit.js';
import type { Bus } from '../core/bus.js';
import type { Config } from '../core/config.js';
import type { Logger } from '../core/logger.js';
import type { PluginService } from '../core/plugins/service.js';

export interface AppContext {
  config: Config;
  log: Logger;
  aggregator: Aggregator;
  actions: ActionService;
  jobs: JobService;
  alerts: AlertService;
  bus: Bus;
  audit: AuditLog;
  /** installed plugin runtime; createServer builds one from dataDir when omitted */
  plugins?: PluginService;
  startedAt: number;
  /** built frontend directory; defaults to <cwd>/ui/dist */
  uiDir?: string;
}
