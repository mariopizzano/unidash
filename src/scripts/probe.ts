/**
 * Step 0 of the project: verify what the configured tokens can actually do.
 * Read-only. It can run from any machine that reaches the instances.
 *
 *   npm run probe
 *   npm run probe -- --json
 *   npm run probe -- --print-config
 *   npm run probe -- --config /etc/unidash/unidash.json
 *
 * Exit codes: 0 all required instances healthy, 1 a required instance is not,
 * 2 invalid configuration.
 */
import { join } from 'node:path';
import { loadConfig, loadDotEnv, redactedConfig } from '../core/config.js';
import type { Config } from '../core/config.js';
import { createProviders } from '../providers/registry.js';
import { ProxmoxClient } from '../providers/proxmox/client.js';
import { errorMessage } from '../core/errors.js';
import type { BackupSource, Health, ProviderType, Resource } from '../core/types.js';

interface Check {
  path: string;
  ok: boolean;
  detail: string;
}

interface ProviderReport {
  id: string;
  type: ProviderType;
  required: boolean;
  health: Health;
  resources: Record<string, number>;
  tasks: number;
  sources: { key: string; copies: number; errors: string[] }[];
  checks: Check[];
}

function line(label: string, ok: boolean | null, text: string): void {
  const mark = ok === null ? '·' : ok ? 'OK ' : 'KO ';
  console.log(`[${mark}] ${label.padEnd(8)} ${text}`);
}

function count(resources: Resource[], kind: Resource['kind']): number {
  return resources.filter((r) => r.kind === kind).length;
}

function parseArgs(argv: string[]): { json: boolean; printConfig: boolean; configPath?: string } {
  const out: { json: boolean; printConfig: boolean; configPath?: string } = {
    json: false,
    printConfig: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') out.json = true;
    else if (arg === '--print-config') out.printConfig = true;
    else if (arg === '--config') {
      const next = argv[i + 1];
      if (!next) throw new Error('--config requires a path');
      out.configPath = next;
      i += 1;
    }
  }
  return out;
}

function buildClients(cfg: Config): Map<string, ProxmoxClient> {
  const out = new Map<string, ProxmoxClient>();
  for (const instance of cfg.providers) {
    if (instance.type !== 'pve' && instance.type !== 'pbs') continue;
    out.set(
      instance.id,
      new ProxmoxClient({
        provider: instance.id,
        providerType: instance.type,
        baseUrl: instance.url,
        tokenId: instance.tokenId,
        secret: instance.secret,
        insecureTls: instance.insecureTls,
        ...(instance.caFile ? { caFile: instance.caFile } : {}),
      }),
    );
  }
  return out;
}

async function probeChecks(instance: Config['providers'][number], client: ProxmoxClient | undefined): Promise<Check[]> {
  if (instance.type === 'ssh-host') {
    return [{ path: instance.command, ok: true, detail: 'remote command configured' }];
  }
  if (!client) return [];

  const paths: [string, string][] =
    instance.type === 'pve'
      ? [
          ['/access/permissions', 'effective permissions'],
          ['/cluster/backup', 'vzdump jobs'],
          ['/storage', 'storage config'],
        ]
      : [
          ['/access/acl', 'PBS ACL'],
          ['/status/datastore-usage', 'datastore usage'],
        ];

  const checks: Check[] = [];
  for (const [path, what] of paths) {
    try {
      await client.get<unknown>(path);
      checks.push({ path, ok: true, detail: what });
    } catch (e) {
      checks.push({ path, ok: false, detail: errorMessage(e).slice(0, 200) });
    }
  }
  return checks;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  loadDotEnv(join(process.cwd(), '.env'));
  const cfg = loadConfig(
    process.env,
    args.configPath !== undefined ? { configPath: args.configPath } : {},
  );

  if (args.printConfig) {
    console.log(JSON.stringify(redactedConfig(cfg), null, 2));
    return;
  }

  const providers = createProviders(cfg);
  const clients = buildClients(cfg);
  const reports: ProviderReport[] = [];

  if (!args.json) console.log('unidash probe — read-only\n');

  for (const provider of providers) {
    const health = await provider.health();
    const inventory = await provider.inventory().catch((): Resource[] => []);
    const tasks = await provider.tasks(5).catch(() => []);
    const sources: BackupSource[] = provider.backupSources
      ? await provider.backupSources().catch((): BackupSource[] => [])
      : [];
    const checks = await probeChecks(
      cfg.providers.find((p) => p.id === provider.id)!,
      clients.get(provider.id),
    );

    reports.push({
      id: provider.id,
      type: provider.type,
      required: provider.required,
      health,
      resources: {
        total: inventory.length,
        node: count(inventory, 'node'),
        host: count(inventory, 'host'),
        datastore: count(inventory, 'datastore'),
        ct: count(inventory, 'ct'),
        vm: count(inventory, 'vm'),
        container: count(inventory, 'container'),
      },
      tasks: tasks.length,
      sources: sources.map((s) => ({
        key: s.key,
        copies: Array.from(s.entries.values()).reduce((n, e) => n + e.copies, 0),
        errors: (s.errors ?? []).map((e) => `${e.target}: ${e.message}`),
      })),
      checks,
    });
  }

  if (args.json) {
    const ok = reports.every((r) => !r.required || r.health.state !== 'down');
    console.log(
      JSON.stringify(
        {
          ok,
          generatedAt: new Date().toISOString(),
          providers: reports,
        },
        null,
        2,
      ),
    );
    process.exit(ok ? 0 : 1);
  }

  const config = cfg.providers;
  if (config.length === 0) {
    line('config', null, 'no providers configured (legacy PVE_*/PBS_*/VPS_* or config/unidash.json)');
  }

  for (const report of reports) {
    const inst = config.find((p) => p.id === report.id);
    const target =
      inst && inst.type !== 'ssh-host'
        ? `${inst.url} v${report.health.version ?? '?'} ${report.health.latencyMs ?? '?'}ms`
        : inst
          ? `${inst.user}@${inst.host}`
          : report.id;

    const summary =
      report.type === 'pbs'
        ? `${target} — ${report.resources.datastore} datastore(s), ${report.sources.reduce((n, s) => n + s.copies, 0)} copies`
        : report.type === 'ssh-host'
          ? `${target} — ${report.resources.host} host, ${report.resources.container} container(s)`
          : `${target} — ${report.resources.total} resources: ${report.resources.node} node, ${report.resources.datastore} storage, ${report.resources.ct} CT, ${report.resources.vm} VM`;

    line(report.id, report.health.state !== 'down', summary);
    if (report.health.state !== 'ok') console.log(`         detail: ${report.health.detail}`);

    for (const check of report.checks) {
      console.log(`         ${check.path} → ${check.ok ? 'ok' : check.detail}`);
    }

    for (const source of report.sources) {
      console.log(
        `         source ${source.key}: ${source.copies} copies${source.errors.length > 0 ? ` (${source.errors.length} error(s))` : ''}`,
      );
      for (const error of source.errors.slice(0, 3)) console.log(`           ${error}`);
    }

    if (inst && inst.type === 'pbs' && (report.resources.datastore ?? 0) > 0) {
      const store = report.sources[0];
      if (store) console.log(`         datastore ${store.key}`);
    }
  }

  if (cfg.providers.some((p) => p.type === 'ssh-host')) {
    console.log('\nSSH hosts are optional: a missing agent only disables that instance.');
  }
  console.log('\nNext: `npm run dev` and open http://127.0.0.1:8787 for the live snapshot.');

  const ok = reports.every((r) => !r.required || r.health.state !== 'down');
  process.exit(ok ? 0 : 1);
}

void main().catch((e: unknown) => {
  console.error(`probe failed: ${errorMessage(e)}`);
  process.exit(2);
});
