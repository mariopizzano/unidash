import { join } from 'node:path';
import { ConfigError, describeConfig, loadConfig, loadDotEnv, redactedConfig } from './core/config.js';
import { createLogger, parseLevel } from './core/logger.js';
import { Aggregator } from './core/aggregator.js';
import { Poller } from './core/poller.js';
import { Bus } from './core/bus.js';
import { AuditLog } from './core/audit.js';
import { ActionService } from './core/actions.js';
import { AlertService } from './core/alerts.js';
import { JobService } from './core/jobs.js';
import { loadOverlay } from './core/overlay.js';
import { errorMessage } from './core/errors.js';
import { PluginService } from './core/plugins/service.js';
import { createProviders } from './providers/registry.js';
import { createServer } from './http/server.js';

async function main(): Promise<void> {
  loadDotEnv(join(process.cwd(), '.env'));
  const cfg = loadConfig();

  if (process.argv.includes('--print-config')) {
    console.log(JSON.stringify(redactedConfig(cfg), null, 2));
    return;
  }

  const log = createLogger(parseLevel(cfg.server.logLevel));
  describeConfig(cfg, log);

  const providers = createProviders(cfg);
  const pveInstances = cfg.providers.filter((p) => p.type === 'pve').length;
  const overlay = loadOverlay(cfg.overlayFile, log, { acceptBareVmid: pveInstances <= 1 });
  const audit = new AuditLog(cfg.server.dataDir);
  const bus = new Bus();
  const aggregator = new Aggregator(providers, overlay, cfg, log);
  const alerts = new AlertService(cfg, audit, log);
  const poller = new Poller(aggregator, bus, audit, log, cfg.server.pollMs, alerts);
  const actions = new ActionService(providers, aggregator, audit, cfg, log);
  const jobs = new JobService(actions, aggregator, cfg, audit, log);
  const plugins = new PluginService({
    dataDir: cfg.server.dataDir,
    ...(cfg.plugins?.registryUrl ? { registryUrl: cfg.plugins.registryUrl } : {}),
    audit,
    log,
    env: process.env,
  });
  await plugins.init();
  plugins.start();

  const server = createServer({
    config: cfg,
    log,
    aggregator,
    actions,
    jobs,
    alerts,
    bus,
    audit,
    plugins,
    startedAt: Date.now(),
    uiDir: process.env.UNIDASH_UI_DIR ?? join(process.cwd(), 'ui', 'dist'),
  });

  server.on('error', (e) => {
    log.error('server error', { error: e });
    process.exit(1);
  });

  server.listen(cfg.server.port, cfg.server.host, () => {
    log.info('unidash listening', {
      url: `http://${cfg.server.host}:${cfg.server.port}`,
      pollMs: cfg.server.pollMs,
      providers: providers.length,
      node: process.version,
    });
    void audit.write({
      actor: 'system',
      action: 'server.start',
      result: 'ok',
      detail: `${cfg.server.host}:${cfg.server.port}`,
    });
  });

  poller.start();
  actions.start();
  jobs.start();
  // Refresh the plugin catalog in the background; startup never depends on the network.
  void plugins.refreshRegistry('system');

  const shutdown = (signal: string): void => {
    log.info('shutdown', { signal });
    poller.stop();
    actions.stop();
    jobs.stop();
    void plugins.stop();
    server.close(() => {
      log.info('closed');
      process.exit(0);
    });
    // do not wait forever for open SSE connections
    setTimeout(() => process.exit(0), 3000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((e: unknown) => {
  if (e instanceof ConfigError) {
    console.error(`unidash: invalid configuration — ${e.message}`);
    process.exit(2);
  }
  console.error(`unidash: startup failed — ${errorMessage(e)}`);
  process.exit(1);
});
