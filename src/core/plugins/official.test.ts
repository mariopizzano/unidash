import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLogger } from '../logger.js';
import { PluginService } from './service.js';

const PLUGINS_DIR = resolve(process.cwd(), 'plugins');

const MIME: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

interface FakeServices {
  baseUrl: string;
  state: { lastServiceCall: Record<string, unknown> | null; adminLoginBody: string };
  close: () => Promise<void>;
}

async function startFakeServices(): Promise<FakeServices> {
  const state: FakeServices['state'] = { lastServiceCall: null, adminLoginBody: '' };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;
    const json = (body: unknown, status = 200, headers: Record<string, string> = {}): void => {
      const text = JSON.stringify(body);
      res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text), ...headers });
      res.end(text);
    };

    // Static plugin registry served from the repository plugins/ directory.
    if (path === '/plugins/registry.json' || path.startsWith('/plugins/')) {
      const relative = path.slice('/plugins/'.length);
      if (relative.includes('..')) {
        res.writeHead(400).end('bad path');
        return;
      }
      try {
        const file = join(PLUGINS_DIR, relative);
        const body = readFileSync(file);
        res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream', 'Content-Length': body.length });
        res.end(body);
      } catch {
        res.writeHead(404).end('not found');
      }
      return;
    }

    // Uptime Kuma
    if (path === '/uptime-kuma/api/status-page/status') {
      json({
        config: { slug: 'status', title: 'Lab status', description: 'Lab services' },
        publicGroupList: [
          {
            id: 1,
            name: 'Core',
            monitorList: [
              { id: 1, name: 'Website', type: 'http' },
              { id: 2, name: 'API', type: 'http' },
            ],
          },
        ],
      });
      return;
    }
    if (path === '/uptime-kuma/api/status-page/heartbeat/status') {
      json({
        heartbeatList: {
          '1': [{ status: 1, time: '2026-12-21 10:00:00', msg: '200 OK', ping: 42 }],
          '2': [{ status: 0, time: '2026-12-21 10:00:00', msg: 'Timeout', ping: null }],
        },
        uptimeList: { '1_24': 0.999, '1_720': 0.99, '2_24': 0.5, '2_720': 0.4 },
      });
      return;
    }

    // Cloudflare
    if (path === '/cloudflare/user/tokens/verify') {
      if (req.headers.authorization !== 'Bearer cf-token') {
        json({ success: false, errors: [{ code: 1000, message: 'bad token' }] }, 401);
        return;
      }
      json({ success: true, result: { status: 'active' } });
      return;
    }
    if (path === '/cloudflare/zones') {
      const zone = {
        id: 'zone123',
        name: 'example.com',
        status: 'active',
        paused: false,
        plan: { name: 'Free' },
        name_servers: ['ns1.example.net', 'ns2.example.net'],
        created_on: '2020-01-01T00:00:00Z',
        modified_on: '2026-01-01T00:00:00Z',
      };
      json({ success: true, result: [zone], result_info: { total_count: 1 } });
      return;
    }
    if (path === '/cloudflare/zones/zone123/dns_records') {
      json({
        success: true,
        result: [
          {
            id: 'rec1',
            name: 'www.example.com',
            type: 'A',
            content: '203.0.113.10',
            proxied: true,
            ttl: 1,
            modified_on: '2026-01-01T00:00:00Z',
          },
        ],
        result_info: { total_count: 1 },
      });
      return;
    }
    if (path === '/cloudflare/accounts/acct1/cfd_tunnel') {
      json({
        success: true,
        result: [{ id: 'tun1', name: 'homelab', status: 'healthy', connections: [{ id: 'c1' }, { id: 'c2' }], created_at: '2025-01-01T00:00:00Z' }],
      });
      return;
    }

    // Home Assistant
    if (path === '/ha/api/config') {
      json({
        location_name: 'Home',
        version: '2026.12.1',
        time_zone: 'Europe/Rome',
        state: 'RUNNING',
        components: ['light', 'switch', 'sensor'],
        unit_system: { temperature: '°C' },
      });
      return;
    }
    if (path === '/ha/api/states') {
      json([
        { entity_id: 'light.kitchen', state: 'on', attributes: { friendly_name: 'Kitchen light' }, last_changed: '2026-12-21T09:00:00Z' },
        { entity_id: 'switch.pump', state: 'unavailable', attributes: { friendly_name: 'Pump' }, last_changed: '2026-12-21T08:00:00Z' },
        {
          entity_id: 'sensor.temperature',
          state: '21.5',
          attributes: { friendly_name: 'Temperature', unit_of_measurement: '°C' },
          last_changed: '2026-12-21T09:30:00Z',
        },
      ]);
      return;
    }
    if (path === '/ha/api/states/light.kitchen') {
      json({
        entity_id: 'light.kitchen',
        state: 'on',
        attributes: { friendly_name: 'Kitchen light', brightness: 200 },
        last_changed: '2026-12-21T09:00:00Z',
      });
      return;
    }
    if (path === '/ha/api/services/light/turn_on' && req.method === 'POST') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        state.lastServiceCall = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        json([{ entity_id: 'light.kitchen', state: 'on', attributes: { friendly_name: 'Kitchen light' } }]);
      });
      return;
    }

    // Jellyfin
    if (path === '/jellyfin/System/Info') {
      json({ ServerName: 'Jellyfin Lab', Version: '10.10.7', OperatingSystem: 'Linux', HasPendingRestart: false, HasUpdateAvailable: false });
      return;
    }
    if (path === '/jellyfin/System/Info/Public') {
      json({ ServerName: 'Jellyfin Lab', Version: '10.10.7' });
      return;
    }
    if (path === '/jellyfin/Items/Counts') {
      json({ MovieCount: 10, SeriesCount: 3, EpisodeCount: 30, SongCount: 5, AlbumCount: 1, ArtistCount: 1, ItemCount: 49 });
      return;
    }
    if (path === '/jellyfin/Sessions') {
      json([
        {
          Id: 's1',
          UserName: 'mario',
          Client: 'Jellyfin Web',
          DeviceName: 'Chrome',
          NowPlayingItem: { Name: 'Arrival', Type: 'Movie' },
          PlayState: { IsPaused: false, PlayMethod: 'DirectPlay' },
        },
      ]);
      return;
    }
    if (path === '/jellyfin/Library/VirtualFolders') {
      json([{ Name: 'Movies', CollectionType: 'movies', Locations: ['/media/movies'], ItemId: 'lib1' }]);
      return;
    }

    // Immich
    if (path === '/immich/api/server/about') {
      json({ version: '2.5.0', repository: 'immich-app/immich', sourceRef: 'main' });
      return;
    }
    if (path === '/immich/api/server/statistics') {
      json({
        photos: 1200,
        videos: 30,
        usage: 5_000_000_000,
        usagePhotos: 3_000_000_000,
        usageVideos: 2_000_000_000,
        usageByUser: [{ userId: 'u1', userName: 'mario', photos: 1200, videos: 30, usage: 5_000_000_000 }],
      });
      return;
    }
    if (path === '/immich/api/server/storage') {
      json({ diskSizeRaw: 100_000_000_000, diskUseRaw: 46_000_000_000, diskAvailableRaw: 54_000_000_000, diskUsagePercentage: 46 });
      return;
    }
    if (path === '/immich/api/server/ping') {
      json({ res: 'pong' });
      return;
    }
    if (path === '/immich/api/users') {
      json([{ id: 'u1', name: 'Mario', email: 'mario@example.test', isAdmin: true, status: 'active' }]);
      return;
    }

    // Garage
    if (path === '/garage/v2/GetClusterHealth') {
      if (req.headers.authorization !== 'Bearer garage-token') {
        json({ error: 'unauthorized' }, 401);
        return;
      }
      json({
        status: 'healthy',
        knownNodes: 3,
        connectedNodes: 3,
        storageNodes: 3,
        storageNodesUp: 3,
        partitions: 256,
        partitionsQuorum: 256,
        partitionsAllOk: 256,
      });
      return;
    }
    if (path === '/garage/v2/GetClusterStatus') {
      json({
        layoutVersion: 5,
        nodes: [
          {
            id: 'node1',
            hostname: 'garage1',
            addr: '10.0.0.1:3901',
            isUp: true,
            draining: false,
            role: { zone: 'dc1', capacity: 100_000_000_000, tags: [] },
            dataPartition: { available: 60_000_000_000, total: 100_000_000_000 },
          },
        ],
      });
      return;
    }
    if (path === '/garage/v2/ListBuckets') {
      json([
        {
          id: 'bucket1',
          created: '2026-01-01T00:00:00Z',
          globalAliases: ['media', 'photos'],
          localAliases: [{ accessKeyId: 'GK123', alias: 'local-media' }],
        },
      ]);
      return;
    }
    if (path === '/garage/v2/GetBucketInfo') {
      json({
        id: url.searchParams.get('id') ?? 'bucket1',
        created: '2026-01-01T00:00:00Z',
        globalAliases: ['media'],
        localAliases: ['local-media'],
        websiteAccess: false,
        objects: 120,
        bytes: 4_000_000,
      });
      return;
    }

    // Vaultwarden
    if (path === '/vaultwarden/alive') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('"2026-12-21T10:00:00Z"');
      return;
    }
    if (path === '/vaultwarden/api/version') {
      json('1.37.3');
      return;
    }
    if (path === '/vaultwarden/api/config') {
      json({
        version: '2026.6.0',
        gitHash: 'abc123',
        server: { name: 'Vaultwarden' },
        environment: {
          api: 'https://vw.example.test/api',
          identity: 'https://vw.example.test/identity',
          notifications: 'https://vw.example.test/notifications',
          vault: 'https://vw.example.test',
        },
        featureStates: { 'autofill-v2': true, 'fido2-vault-credentials': true },
      });
      return;
    }
    if (path === '/vaultwarden/admin' && req.method === 'POST') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        state.adminLoginBody = Buffer.concat(chunks).toString('utf8');
        if (!state.adminLoginBody.includes('token=vw-admin')) {
          res.writeHead(401).end('bad token');
          return;
        }
        res.writeHead(303, { Location: '/admin', 'Set-Cookie': 'VW_ADMIN=admin-jwt; Path=/admin; HttpOnly; SameSite=Strict' });
        res.end();
      });
      return;
    }
    if (path === '/vaultwarden/admin/users') {
      if (req.headers.cookie !== 'VW_ADMIN=admin-jwt') {
        json({ error: 'unauthorized' }, 401);
        return;
      }
      json([
        {
          id: 'user1',
          email: 'mario@example.test',
          name: 'Mario',
          userEnabled: true,
          twoFactorEnabled: true,
          premium: true,
          createdAt: '2026-01-01 10:00:00',
          lastActive: '2026-12-21 09:00:00',
          privateKey: 'SECRET_PRIVATE_KEY',
          securityStamp: 'SECRET_STAMP',
        },
        {
          id: 'user2',
          email: 'guest@example.test',
          name: 'Guest',
          userEnabled: false,
          twoFactorEnabled: false,
          privateKey: 'OTHER_SECRET',
        },
      ]);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end(`not found: ${path}`);
  });

  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    state,
    close: () =>
      new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
        server.closeAllConnections();
      }),
  };
}

test('all first-party plugins install from the registry and talk to their services', async () => {
  const fake = await startFakeServices();
  const dataDir = mkdtempSync(join(tmpdir(), 'unidash-official-plugins-'));
  const service = new PluginService({
    dataDir,
    registryUrl: `${fake.baseUrl}/plugins/registry.json`,
    env: {},
    log: createLogger('error'),
  });
  try {
    await service.init();
    const initial = await service.list();
    assert.deepEqual(
      initial.registry.plugins.map((p) => p.id),
      ['uptime-kuma', 'cloudflare', 'home-assistant', 'jellyfin', 'immich', 'garage', 'vaultwarden'],
    );

    for (const entry of initial.registry.plugins) {
      const installed = await service.install(entry.id, 'test');
      const record = installed.installed.find((p) => p.id === entry.id);
      assert.ok(record, `installed ${entry.id}`);
      assert.equal(record.version, '1.0.0');
      if (entry.id === 'uptime-kuma' || entry.id === 'vaultwarden') {
        // URL fields have defaults and the vaultwarden admin token is optional.
        assert.equal(record.config.configured, true, `${entry.id} is configured out of the box`);
        assert.equal(record.active, true);
        assert.equal(record.health?.state, 'down', 'default localhost URL is not reachable in the test');
      } else {
        assert.equal(record.config.configured, false, `${entry.id} needs configuration before activation`);
        assert.equal(record.health?.state, 'disabled');
      }
      assert.ok((record.manifest.ui?.tabs?.length ?? 0) > 0, `${entry.id} declares a UI tab`);
    }
    assert.deepEqual(
      service.mcpTools().map((tool) => tool.name),
      [
        'plugin_uptime_kuma_overview',
        'plugin_uptime_kuma_monitor',
        'plugin_vaultwarden_overview',
        'plugin_vaultwarden_users',
      ],
      'only plugins with satisfied required configuration expose MCP tools',
    );

    // --- Uptime Kuma
    const kuma = await service.setConfig('uptime-kuma', { url: `${fake.baseUrl}/uptime-kuma`, slug: 'status' }, 'test');
    assert.equal(kuma.installed.find((p) => p.id === 'uptime-kuma')?.health?.state, 'degraded');
    const kumaOverview = (await service.callTool('uptime-kuma', 'overview', {})) as {
      summary: { monitors: number; up: number; down: number; overall: string };
      monitors: Array<{ id: number; name: string; status: string }>;
    };
    assert.equal(kumaOverview.summary.monitors, 2);
    assert.equal(kumaOverview.summary.up, 1);
    assert.equal(kumaOverview.summary.down, 1);
    assert.equal(kumaOverview.summary.overall, 'degraded');
    assert.equal(kumaOverview.monitors[0]?.status, 'up');
    assert.equal(((await service.callTool('uptime-kuma', 'monitor', { id: 2 })) as { monitor: { status: string } }).monitor.status, 'down');

    // --- Cloudflare
    const cf = await service.setConfig(
      'cloudflare',
      { apiToken: 'cf-token', accountId: 'acct1', apiBase: `${fake.baseUrl}/cloudflare` },
      'test',
    );
    assert.equal(cf.installed.find((p) => p.id === 'cloudflare')?.health?.state, 'ok');
    const cfOverview = (await service.callTool('cloudflare', 'overview', {})) as {
      summary: { zones: number; activeZones: number; tunnels: number; healthyTunnels: number };
      zones: Array<{ name: string; nameServers: string[] }>;
    };
    assert.equal(cfOverview.summary.zones, 1);
    assert.equal(cfOverview.summary.activeZones, 1);
    assert.equal(cfOverview.summary.tunnels, 1);
    assert.equal(cfOverview.summary.healthyTunnels, 1);
    assert.equal(cfOverview.zones[0]?.name, 'example.com');
    const dns = (await service.callTool('cloudflare', 'dns_records', { zone: 'example.com', type: 'A' })) as {
      total: number;
      records: Array<{ name: string; content: string; proxied: boolean }>;
    };
    assert.equal(dns.total, 1);
    assert.equal(dns.records[0]?.name, 'www.example.com');
    assert.equal(dns.records[0]?.proxied, true);
    assert.equal(((await service.callTool('cloudflare', 'tunnels', {})) as { tunnels: unknown[] }).tunnels.length, 1);
    await assert.rejects(() => service.callTool('cloudflare', 'dns_records', {}), /zone or zoneId is required/);

    // --- Home Assistant
    const ha = await service.setConfig('home-assistant', { url: `${fake.baseUrl}/ha`, token: 'ha-token' }, 'test');
    assert.equal(ha.installed.find((p) => p.id === 'home-assistant')?.health?.state, 'ok');
    const haOverview = (await service.callTool('home-assistant', 'overview', {})) as {
      summary: { entities: number; unavailable: number; available: number };
      attention: Array<{ entityId: string }>;
      domains: Array<{ domain: string; entities: number }>;
    };
    assert.equal(haOverview.summary.entities, 3);
    assert.equal(haOverview.summary.unavailable, 1);
    assert.equal(haOverview.summary.available, 2);
    assert.equal(haOverview.attention[0]?.entityId, 'switch.pump');
    assert.ok(haOverview.domains.some((d) => d.domain === 'light' && d.entities === 1));
    const entities = (await service.callTool('home-assistant', 'entities', { domain: 'light' })) as {
      total: number;
      entities: Array<{ entityId: string }>;
    };
    assert.equal(entities.total, 1);
    assert.equal(entities.entities[0]?.entityId, 'light.kitchen');
    const called = (await service.callTool('home-assistant', 'call_service', {
      domain: 'light',
      service: 'turn_on',
      entity_id: 'light.kitchen',
    })) as { changed: number };
    assert.equal(called.changed, 1);
    assert.deepEqual(fake.state.lastServiceCall, { entity_id: 'light.kitchen' });
    await assert.rejects(() => service.callTool('home-assistant', 'entity', { entity_id: 'not-an-entity' }), /does not match/);

    // --- Jellyfin
    const jf = await service.setConfig('jellyfin', { url: `${fake.baseUrl}/jellyfin`, apiKey: 'jf-key' }, 'test');
    assert.equal(jf.installed.find((p) => p.id === 'jellyfin')?.health?.state, 'ok');
    const jfOverview = (await service.callTool('jellyfin', 'overview', {})) as {
      summary: { movies: number; playing: number; sessions: number };
      sessions: Array<{ item: string; user: string }>;
      libraries: Array<{ name: string }>;
    };
    assert.equal(jfOverview.summary.movies, 10);
    assert.equal(jfOverview.summary.sessions, 1);
    assert.equal(jfOverview.summary.playing, 1);
    assert.equal(jfOverview.sessions[0]?.item, 'Arrival');
    assert.equal(jfOverview.libraries[0]?.name, 'Movies');

    // --- Immich
    const im = await service.setConfig('immich', { url: `${fake.baseUrl}/immich`, apiKey: 'im-key' }, 'test');
    assert.equal(im.installed.find((p) => p.id === 'immich')?.health?.state, 'ok');
    const imOverview = (await service.callTool('immich', 'overview', {})) as {
      summary: { assets: number; users: number; diskUsageRatio: number };
      users: Array<{ name: string }>;
    };
    assert.equal(imOverview.summary.assets, 1230);
    assert.equal(imOverview.summary.users, 1);
    assert.equal(imOverview.summary.diskUsageRatio, 0.46);
    assert.equal(imOverview.users[0]?.name, 'mario');
    assert.equal(((await service.callTool('immich', 'users', {})) as { total: number }).total, 1);

    // --- Garage
    const ga = await service.setConfig('garage', { url: `${fake.baseUrl}/garage`, adminToken: 'garage-token' }, 'test');
    assert.equal(ga.installed.find((p) => p.id === 'garage')?.health?.state, 'ok');
    const gaOverview = (await service.callTool('garage', 'overview', {})) as {
      summary: { status: string; buckets: number; connectedNodes: number };
      nodes: Array<{ hostname: string }>;
      buckets: Array<{ aliases: string[] }>;
    };
    assert.equal(gaOverview.summary.status, 'healthy');
    assert.equal(gaOverview.summary.buckets, 1);
    assert.equal(gaOverview.summary.connectedNodes, 3);
    assert.equal(gaOverview.nodes[0]?.hostname, 'garage1');
    assert.deepEqual(gaOverview.buckets[0]?.aliases, ['media', 'photos', 'local-media']);
    const bucketInfo = (await service.callTool('garage', 'bucket_info', { globalAlias: 'media' })) as {
      bucket: { objects: number; bytes: number; websiteAccess: boolean };
    };
    assert.equal(bucketInfo.bucket.objects, 120);
    await assert.rejects(() => service.callTool('garage', 'bucket_info', {}), /exactly one/);

    // --- Vaultwarden
    const vw = await service.setConfig('vaultwarden', { url: `${fake.baseUrl}/vaultwarden`, adminToken: 'vw-admin' }, 'test');
    assert.equal(vw.installed.find((p) => p.id === 'vaultwarden')?.health?.state, 'ok');
    const vwOverview = (await service.callTool('vaultwarden', 'overview', {})) as {
      version: string;
      bitwardenVersion: string;
      admin: { configured: boolean; total: number | null; enabled: number | null; twoFactor: number | null; error: string | null };
      users: Array<{ email: string }>;
    };
    assert.equal(fake.state.adminLoginBody, 'token=vw-admin&redirect=%2Fadmin');
    assert.equal(vwOverview.version, '1.37.3');
    assert.equal(vwOverview.bitwardenVersion, '2026.6.0');
    assert.equal(vwOverview.admin.total, 2);
    assert.equal(vwOverview.admin.enabled, 1);
    assert.equal(vwOverview.admin.twoFactor, 1);
    assert.equal(vwOverview.admin.error, null);
    assert.equal(vwOverview.users.length, 2);
    const vwUsers = await service.callTool('vaultwarden', 'users', {});
    const serialized = JSON.stringify(vwUsers);
    assert.equal(serialized.includes('SECRET_PRIVATE_KEY'), false);
    assert.equal(serialized.includes('SECRET_STAMP'), false);
    assert.equal(serialized.includes('OTHER_SECRET'), false);

    // All seven plugins now expose their tools through the MCP bridge.
    const mcpNames = service.mcpTools().map((tool) => tool.name);
    assert.ok(mcpNames.includes('plugin_uptime_kuma_overview'));
    assert.ok(mcpNames.includes('plugin_cloudflare_dns_records'));
    assert.ok(mcpNames.includes('plugin_home_assistant_call_service'));
    assert.ok(mcpNames.includes('plugin_jellyfin_overview'));
    assert.ok(mcpNames.includes('plugin_immich_overview'));
    assert.ok(mcpNames.includes('plugin_garage_buckets'));
    assert.ok(mcpNames.includes('plugin_vaultwarden_users'));
    assert.equal(service.mcpTools().filter((tool) => tool.write).map((tool) => tool.name).join(','), 'plugin_home_assistant_call_service');
  } finally {
    await fake.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
