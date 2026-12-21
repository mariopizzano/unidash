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

interface FakeJellyfinUser {
  Id: string;
  Name: string;
  Policy: Record<string, unknown>;
  LastLoginDate: string | null;
  LastActivityDate: string | null;
}

interface FakeImmichUser {
  id: string;
  email: string;
  name: string;
  password?: string;
  isAdmin: boolean;
  status: string;
  quotaSizeInBytes: number | null;
  quotaUsageInBytes: number | null;
  shouldChangePassword: boolean;
  createdAt: string;
  deletedAt: string | null;
}

interface FakeGarageBucket {
  id: string;
  created: string;
  globalAliases: string[];
  websiteAccess: boolean;
  websiteConfig: { indexDocument?: string; errorDocument?: string } | null;
  objects: number;
  bytes: number;
  quotas: { maxSize: number | null; maxObjects: number | null };
  keys: unknown[];
}

interface FakeGarageKey {
  accessKeyId: string;
  name: string;
  secretAccessKey: string;
  expired: boolean;
  created: string;
  expiration: string | null;
  permissions: { createBucket: boolean };
  buckets: unknown[];
}

interface FakeServices {
  baseUrl: string;
  state: {
    lastServiceCall: Record<string, unknown> | null;
    adminLoginBody: string;
    jellyfinUsers: FakeJellyfinUser[];
    jellyfinPasswordUserId: string | null;
    jellyfinRefreshCount: number;
    immichUsers: FakeImmichUser[];
    immichQueues: Array<{ name: string; isPaused: boolean; statistics: Record<string, number> }>;
    lastImmichJob: string | null;
    garageBuckets: FakeGarageBucket[];
    garageKeys: FakeGarageKey[];
  };
  close: () => Promise<void>;
}

async function startFakeServices(): Promise<FakeServices> {
  const state: FakeServices['state'] = {
    lastServiceCall: null,
    adminLoginBody: '',
    jellyfinUsers: [
      {
        Id: 'jf-admin',
        Name: 'mario',
        Policy: { IsAdministrator: true, IsDisabled: false, AuthenticationProviderId: 'jellyfin', PasswordResetProviderId: 'jellyfin' },
        LastLoginDate: '2026-12-20T10:00:00Z',
        LastActivityDate: '2026-12-21T09:00:00Z',
      },
    ],
    jellyfinPasswordUserId: null,
    jellyfinRefreshCount: 0,
    immichUsers: [
      {
        id: 'u1',
        email: 'mario@example.test',
        name: 'mario',
        isAdmin: true,
        status: 'active',
        quotaSizeInBytes: null,
        quotaUsageInBytes: null,
        shouldChangePassword: false,
        createdAt: '2026-01-01T00:00:00Z',
        deletedAt: null,
      },
    ],
    immichQueues: [
      {
        name: 'thumbnailGeneration',
        isPaused: false,
        statistics: { active: 1, completed: 5, failed: 2, delayed: 0, waiting: 3, paused: 0 },
      },
      {
        name: 'metadataExtraction',
        isPaused: true,
        statistics: { active: 0, completed: 9, failed: 0, delayed: 0, waiting: 0, paused: 0 },
      },
    ],
    lastImmichJob: null,
    garageBuckets: [
      {
        id: 'bucket1',
        created: '2026-01-01T00:00:00Z',
        globalAliases: ['media', 'photos'],
        websiteAccess: false,
        websiteConfig: null,
        objects: 120,
        bytes: 4_000_000,
        quotas: { maxSize: null, maxObjects: null },
        keys: [
          {
            accessKeyId: 'GK123',
            name: 'media-key',
            permissions: { read: true, write: true, owner: true },
            bucketLocalAliases: ['local-media'],
          },
        ],
      },
    ],
    garageKeys: [
      {
        accessKeyId: 'GK123',
        name: 'media-key',
        secretAccessKey: 'never-return-me',
        expired: false,
        created: '2026-01-01T00:00:00Z',
        expiration: null,
        permissions: { createBucket: false },
        buckets: [
          {
            id: 'bucket1',
            globalAliases: ['media', 'photos'],
            localAliases: ['local-media'],
            permissions: { read: true, write: true, owner: true },
          },
        ],
      },
    ],
  };
  const readJson = (req: http.IncomingMessage): Promise<Record<string, any>> =>
    new Promise((resolve) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        try {
          resolve(text ? (JSON.parse(text) as Record<string, any>) : {});
        } catch {
          resolve({});
        }
      });
    });
  const bucketInfo = (bucket: FakeGarageBucket) => ({
    id: bucket.id,
    created: bucket.created,
    globalAliases: bucket.globalAliases,
    websiteAccess: bucket.websiteAccess,
    websiteConfig: bucket.websiteConfig,
    keys: bucket.keys,
    objects: bucket.objects,
    bytes: bucket.bytes,
    unfinishedUploads: 0,
    unfinishedMultipartUploads: 0,
    unfinishedMultipartUploadParts: 0,
    unfinishedMultipartUploadBytes: 0,
    quotas: bucket.quotas,
  });
  const okEmpty = (res: http.ServerResponse): void => {
    res.writeHead(200, { 'Content-Length': 0 });
    res.end();
  };
  const noContent = (res: http.ServerResponse): void => {
    res.writeHead(204, { 'Content-Length': 0 });
    res.end();
  };
  const server = http.createServer(async (req, res) => {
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
    if (path === '/jellyfin/Users' && req.method === 'GET') {
      json(state.jellyfinUsers);
      return;
    }
    if (path === '/jellyfin/Users/New' && req.method === 'POST') {
      const body = await readJson(req);
      const user: FakeJellyfinUser = {
        Id: `jf-${state.jellyfinUsers.length + 1}-${Date.now()}`,
        Name: String(body.Name),
        Policy: {
          IsAdministrator: false,
          IsDisabled: false,
          AuthenticationProviderId: 'jellyfin',
          PasswordResetProviderId: 'jellyfin',
        },
        LastLoginDate: null,
        LastActivityDate: null,
      };
      state.jellyfinUsers.push(user);
      json(user);
      return;
    }
    if (path === '/jellyfin/Users/Password' && req.method === 'POST') {
      const body = await readJson(req);
      state.jellyfinPasswordUserId = url.searchParams.get('userId');
      if (!body.NewPw) {
        json({ error: 'NewPw required' }, 400);
        return;
      }
      noContent(res);
      return;
    }
    const jellyfinPolicy = /^\/jellyfin\/Users\/([^/]+)\/Policy$/.exec(path);
    if (jellyfinPolicy && req.method === 'POST') {
      const id = decodeURIComponent(jellyfinPolicy[1]!);
      const user = state.jellyfinUsers.find((u) => u.Id === id);
      if (!user) {
        json({ error: 'not found' }, 404);
        return;
      }
      user.Policy = await readJson(req);
      noContent(res);
      return;
    }
    const jellyfinUser = /^\/jellyfin\/Users\/([^/]+)$/.exec(path);
    if (jellyfinUser && req.method === 'GET') {
      const id = decodeURIComponent(jellyfinUser[1]!);
      const user = state.jellyfinUsers.find((u) => u.Id === id);
      if (!user) {
        json({ error: 'not found' }, 404);
        return;
      }
      json(user);
      return;
    }
    if (jellyfinUser && req.method === 'DELETE') {
      const id = decodeURIComponent(jellyfinUser[1]!);
      state.jellyfinUsers = state.jellyfinUsers.filter((u) => u.Id !== id);
      noContent(res);
      return;
    }
    if (path === '/jellyfin/Library/Refresh' && req.method === 'POST') {
      state.jellyfinRefreshCount += 1;
      noContent(res);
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
    if (path === '/immich/api/admin/users' && req.method === 'GET') {
      json(state.immichUsers);
      return;
    }
    if (path === '/immich/api/admin/users' && req.method === 'POST') {
      const body = await readJson(req);
      const user: FakeImmichUser = {
        id: `u${state.immichUsers.length + 1}`,
        email: String(body.email),
        name: String(body.name),
        password: body.password ? String(body.password) : undefined,
        isAdmin: body.isAdmin === true,
        status: 'active',
        quotaSizeInBytes: typeof body.quotaSizeInBytes === 'number' ? body.quotaSizeInBytes : null,
        quotaUsageInBytes: 0,
        shouldChangePassword: body.shouldChangePassword === true,
        createdAt: '2026-12-21T10:00:00Z',
        deletedAt: null,
      };
      state.immichUsers.push(user);
      json(user);
      return;
    }
    const immichUser = /^\/immich\/api\/admin\/users\/([^/]+)$/.exec(path);
    if (immichUser && req.method === 'PUT') {
      const id = decodeURIComponent(immichUser[1]!);
      const user = state.immichUsers.find((u) => u.id === id);
      if (!user) {
        json({ error: 'not found' }, 404);
        return;
      }
      Object.assign(user, await readJson(req), { id: user.id });
      json(user);
      return;
    }
    if (immichUser && req.method === 'DELETE') {
      const id = decodeURIComponent(immichUser[1]!);
      await readJson(req);
      state.immichUsers = state.immichUsers.filter((u) => u.id !== id);
      noContent(res);
      return;
    }
    if (path === '/immich/api/queues' && req.method === 'GET') {
      json(state.immichQueues);
      return;
    }
    const immichQueue = /^\/immich\/api\/queues\/([^/]+)$/.exec(path);
    if (immichQueue && req.method === 'PUT') {
      const name = decodeURIComponent(immichQueue[1]!);
      const queue = state.immichQueues.find((q) => q.name === name);
      if (!queue) {
        json({ error: 'queue not found' }, 404);
        return;
      }
      const body = await readJson(req);
      if (typeof body.isPaused === 'boolean') queue.isPaused = body.isPaused;
      json(queue);
      return;
    }
    if (path === '/immich/api/jobs' && req.method === 'POST') {
      const body = await readJson(req);
      state.lastImmichJob = String(body.name);
      noContent(res);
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
      const id = url.searchParams.get('id');
      const alias = url.searchParams.get('globalAlias');
      const bucket = state.garageBuckets.find((b) => (id ? b.id === id : alias ? b.globalAliases.includes(alias) : false));
      if (!bucket) {
        json({ error: 'bucket not found' }, 404);
        return;
      }
      json(bucketInfo(bucket));
      return;
    }
    if (path === '/garage/v2/ListKeys' && req.method === 'GET') {
      json(
        state.garageKeys.map((k) => ({
          id: k.accessKeyId,
          name: k.name,
          expired: k.expired,
          created: k.created,
          expiration: k.expiration,
        })),
      );
      return;
    }
    if (path === '/garage/v2/GetKeyInfo' && req.method === 'GET') {
      const key = state.garageKeys.find((k) => k.accessKeyId === url.searchParams.get('id'));
      if (!key) {
        json({ error: 'key not found' }, 404);
        return;
      }
      json({ ...key, secretAccessKey: url.searchParams.get('showSecretKey') === 'true' ? key.secretAccessKey : null });
      return;
    }
    if (path === '/garage/v2/CreateBucket' && req.method === 'POST') {
      const body = await readJson(req);
      const alias = typeof body.globalAlias === 'string' && body.globalAlias.trim() ? body.globalAlias.trim() : null;
      if (alias && state.garageBuckets.some((b) => b.globalAliases.includes(alias))) {
        json({ error: 'alias already exists' }, 409);
        return;
      }
      const bucket: FakeGarageBucket = {
        id: String(state.garageBuckets.length + 2).padStart(64, 'b'),
        created: '2026-12-21T10:00:00Z',
        globalAliases: alias ? [alias] : [],
        websiteAccess: false,
        websiteConfig: null,
        objects: 0,
        bytes: 0,
        quotas: { maxSize: null, maxObjects: null },
        keys: [],
      };
      state.garageBuckets.push(bucket);
      json(bucketInfo(bucket));
      return;
    }
    if (path === '/garage/v2/DeleteBucket' && req.method === 'POST') {
      const id = url.searchParams.get('id') ?? '';
      const bucket = state.garageBuckets.find((b) => b.id === id);
      if (!bucket) {
        json({ error: 'bucket not found' }, 404);
        return;
      }
      if (bucket.objects > 0) {
        json({ error: 'bucket is not empty' }, 400);
        return;
      }
      state.garageBuckets = state.garageBuckets.filter((b) => b.id !== id);
      okEmpty(res);
      return;
    }
    if (path === '/garage/v2/CreateKey' && req.method === 'POST') {
      const body = await readJson(req);
      const key: FakeGarageKey = {
        accessKeyId: `GKNEW${state.garageKeys.length + 1}`,
        name: typeof body.name === 'string' && body.name ? body.name : 'API Key',
        secretAccessKey: 'secret-once-only',
        expired: false,
        created: '2026-12-21T10:00:00Z',
        expiration: null,
        permissions: { createBucket: false },
        buckets: [],
      };
      state.garageKeys.push(key);
      json(key);
      return;
    }
    if (path === '/garage/v2/DeleteKey' && req.method === 'POST') {
      const id = url.searchParams.get('id') ?? '';
      state.garageKeys = state.garageKeys.filter((k) => k.accessKeyId !== id);
      okEmpty(res);
      return;
    }
    if (path === '/garage/v2/UpdateBucket' && req.method === 'POST') {
      const id = url.searchParams.get('id') ?? '';
      const bucket = state.garageBuckets.find((b) => b.id === id);
      if (!bucket) {
        json({ error: 'bucket not found' }, 404);
        return;
      }
      const body = await readJson(req);
      if (body.websiteAccess && typeof body.websiteAccess === 'object') {
        const enabled = body.websiteAccess.enabled === true;
        bucket.websiteAccess = enabled;
        bucket.websiteConfig = enabled
          ? {
              ...(body.websiteAccess.indexDocument ? { indexDocument: String(body.websiteAccess.indexDocument) } : {}),
              ...(body.websiteAccess.errorDocument ? { errorDocument: String(body.websiteAccess.errorDocument) } : {}),
            }
          : null;
      }
      if (body.quotas && typeof body.quotas === 'object') {
        bucket.quotas = {
          maxSize: typeof body.quotas.maxSize === 'number' ? body.quotas.maxSize : null,
          maxObjects: typeof body.quotas.maxObjects === 'number' ? body.quotas.maxObjects : null,
        };
      }
      json(bucketInfo(bucket));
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
      assert.equal(record.version, entry.version);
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

    const jfUsers0 = (await service.callTool('jellyfin', 'users', {})) as {
      total: number;
      users: Array<{ id: string; name: string; isAdmin: boolean; isDisabled: boolean }>;
    };
    assert.equal(jfUsers0.total, 1);
    assert.equal(jfUsers0.users[0]?.name, 'mario');
    assert.equal(jfUsers0.users[0]?.isAdmin, true);
    const createdJf = (await service.callTool('jellyfin', 'create_user', {
      name: 'newuser',
      password: 'pw1',
      isAdmin: true,
    })) as { user: { id: string; name: string; isAdmin: boolean; isDisabled: boolean } };
    assert.equal(createdJf.user.name, 'newuser');
    assert.equal(createdJf.user.isAdmin, true);
    assert.equal(createdJf.user.isDisabled, false);
    assert.equal((await service.callTool('jellyfin', 'users', {}).then((r) => (r as { total: number }).total)), 2);
    const jfPassword = (await service.callTool('jellyfin', 'set_password', {
      username: 'newuser',
      newPassword: 'pw2',
    })) as { ok: boolean; userId: string };
    assert.equal(jfPassword.ok, true);
    assert.equal(jfPassword.userId, createdJf.user.id);
    assert.equal(fake.state.jellyfinPasswordUserId, createdJf.user.id);
    const jfDisabled = (await service.callTool('jellyfin', 'set_user_enabled', {
      userId: createdJf.user.id,
      enabled: false,
    })) as { ok: boolean; user: { isDisabled: boolean } };
    assert.equal(jfDisabled.ok, true);
    assert.equal(jfDisabled.user.isDisabled, true);
    const jfDeleted = (await service.callTool('jellyfin', 'delete_user', { userId: createdJf.user.id })) as {
      ok: boolean;
      deleted: boolean;
    };
    assert.equal(jfDeleted.deleted, true);
    assert.equal((await service.callTool('jellyfin', 'users', {}).then((r) => (r as { total: number }).total)), 1);
    assert.deepEqual(await service.callTool('jellyfin', 'refresh_library', {}), { ok: true, started: true });
    assert.equal(fake.state.jellyfinRefreshCount, 1);
    await assert.rejects(() => service.callTool('jellyfin', 'create_user', {}), /name is required/);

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

    const imAdmin0 = (await service.callTool('immich', 'admin_users', {})) as {
      total: number;
      users: Array<{ id: string; email: string; name: string; isAdmin: boolean }>;
    };
    assert.equal(imAdmin0.total, 1);
    assert.equal(imAdmin0.users[0]?.email, 'mario@example.test');
    const createdIm = (await service.callTool('immich', 'create_user', {
      email: 'new@example.test',
      password: 'pw1',
      name: 'New User',
      quotaSizeInBytes: 1024,
    })) as { user: { id: string; email: string; name: string; isAdmin: boolean; status: string } };
    assert.equal(createdIm.user.email, 'new@example.test');
    assert.equal(createdIm.user.isAdmin, false);
    assert.equal(createdIm.user.status, 'active');
    const updatedIm = (await service.callTool('immich', 'update_user', {
      userId: createdIm.user.id,
      name: 'Updated User',
      isAdmin: true,
    })) as { user: { name: string; isAdmin: boolean } };
    assert.equal(updatedIm.user.name, 'Updated User');
    assert.equal(updatedIm.user.isAdmin, true);
    const imQueues0 = (await service.callTool('immich', 'queues', {})) as {
      total: number;
      paused: number;
      failedJobs: number;
      queues: Array<{ name: string; isPaused: boolean; failed: number }>;
    };
    assert.equal(imQueues0.total, 2);
    assert.equal(imQueues0.paused, 1);
    assert.equal(imQueues0.failedJobs, 2);
    assert.equal(imQueues0.queues.find((q) => q.name === 'thumbnailGeneration')?.isPaused, false);
    const pausedQueue = (await service.callTool('immich', 'set_queue_paused', {
      name: 'thumbnailGeneration',
      paused: true,
    })) as { ok: boolean; queue: { name: string; isPaused: boolean } };
    assert.equal(pausedQueue.ok, true);
    assert.equal(pausedQueue.queue.isPaused, true);
    assert.deepEqual(await service.callTool('immich', 'run_job', { name: 'backup-database' }), {
      ok: true,
      started: true,
      job: 'backup-database',
    });
    assert.equal(fake.state.lastImmichJob, 'backup-database');
    const deletedIm = (await service.callTool('immich', 'delete_user', {
      userId: createdIm.user.id,
      force: true,
    })) as { ok: boolean; deleted: boolean };
    assert.equal(deletedIm.deleted, true);
    assert.equal(((await service.callTool('immich', 'admin_users', {})) as { total: number }).total, 1);
    await assert.rejects(() => service.callTool('immich', 'create_user', { email: 'bad', password: 'x', name: 'X' }), /does not match/);
    await assert.rejects(() => service.callTool('immich', 'run_job', { name: 'nope' }), /must be one of/);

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
    const gaKeys = (await service.callTool('garage', 'keys', {})) as {
      total: number;
      keys: Array<{ id: string; name: string }>;
    };
    assert.equal(gaKeys.total, 1);
    assert.equal(gaKeys.keys[0]?.name, 'media-key');
    const gaKeyInfo = (await service.callTool('garage', 'key_info', { accessKeyId: 'GK123' })) as {
      key: { accessKeyId: string; secretAccessKey?: string; buckets: Array<{ id: string }> };
    };
    assert.equal(gaKeyInfo.key.accessKeyId, 'GK123');
    assert.equal(gaKeyInfo.key.secretAccessKey, undefined);
    assert.equal(gaKeyInfo.key.buckets[0]?.id, 'bucket1');
    const createdBucket = (await service.callTool('garage', 'create_bucket', { globalAlias: 'new-bucket' })) as {
      bucket: { id: string; globalAliases: string[] };
    };
    assert.deepEqual(createdBucket.bucket.globalAliases, ['new-bucket']);
    const website = (await service.callTool('garage', 'update_bucket_website', {
      bucket: 'new-bucket',
      enabled: true,
      indexDocument: 'index.html',
    })) as { bucket: { websiteAccess: boolean; websiteConfig: { indexDocument: string } | null } };
    assert.equal(website.bucket.websiteAccess, true);
    assert.equal(website.bucket.websiteConfig?.indexDocument, 'index.html');
    const quota = (await service.callTool('garage', 'update_bucket_quota', {
      bucket: 'new-bucket',
      maxSizeBytes: 123456,
    })) as { bucket: { quotas: { maxSize: number | null; maxObjects: number | null } } };
    assert.equal(quota.bucket.quotas.maxSize, 123456);
    assert.equal(quota.bucket.quotas.maxObjects, null);
    await assert.rejects(() => service.callTool('garage', 'delete_bucket', { bucket: 'media' }), /HTTP 400/);
    const deletedBucket = (await service.callTool('garage', 'delete_bucket', { bucket: 'new-bucket' })) as {
      ok: boolean;
      deleted: boolean;
    };
    assert.equal(deletedBucket.deleted, true);
    const createdKey = (await service.callTool('garage', 'create_key', { name: 'ci-key' })) as {
      key: { accessKeyId: string; name: string; secretAccessKey: string };
    };
    assert.equal(createdKey.key.name, 'ci-key');
    assert.equal(createdKey.key.secretAccessKey, 'secret-once-only');
    const deletedKey = (await service.callTool('garage', 'delete_key', {
      accessKeyId: createdKey.key.accessKeyId,
    })) as { ok: boolean; deleted: boolean };
    assert.equal(deletedKey.deleted, true);
    assert.equal(((await service.callTool('garage', 'keys', {})) as { total: number }).total, 1);
    await assert.rejects(
      () => service.callTool('garage', 'update_bucket_quota', { bucket: 'media' }),
      /at least one of maxSizeBytes or maxObjects/,
    );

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
    assert.deepEqual(
      service.mcpTools().filter((tool) => tool.write).map((tool) => tool.name).sort(),
      [
        'plugin_garage_create_bucket',
        'plugin_garage_create_key',
        'plugin_garage_delete_bucket',
        'plugin_garage_delete_key',
        'plugin_garage_update_bucket_quota',
        'plugin_garage_update_bucket_website',
        'plugin_home_assistant_call_service',
        'plugin_immich_create_user',
        'plugin_immich_delete_user',
        'plugin_immich_run_job',
        'plugin_immich_set_queue_paused',
        'plugin_immich_update_user',
        'plugin_jellyfin_create_user',
        'plugin_jellyfin_delete_user',
        'plugin_jellyfin_refresh_library',
        'plugin_jellyfin_set_password',
        'plugin_jellyfin_set_user_enabled',
      ].sort(),
    );
  } finally {
    await fake.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
