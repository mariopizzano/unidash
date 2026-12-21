/**
 * Generates plugins/registry.json and every first-party unidash-plugin.json,
 * recomputing the SHA-256 of each declared plugin file.
 *
 * Usage: npm run plugins:manifests
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type Json = Record<string, unknown>;
type ConfigType = 'string' | 'url' | 'secret' | 'number' | 'boolean' | 'select';

function field(key: string, label: string, type: ConfigType, extra: Json = {}): Json {
  return { key, label, type, ...extra };
}

function obj(properties: Json, required: string[] = []): Json {
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
}

const str = (description: string, extra: Json = {}): Json => ({ type: 'string', description, ...extra });
const int = (description: string, extra: Json = {}): Json => ({ type: 'integer', description, ...extra });

interface PluginDefinition {
  id: string;
  name: string;
  description: string;
  categories: string[];
  keywords: string[];
  config: Json[];
  tools: Json[];
  ui: Json;
  /** additional files besides index.mjs */
  extraFiles?: string[];
}

const plugins: PluginDefinition[] = [
  {
    id: 'uptime-kuma',
    name: 'Uptime Kuma',
    description: 'Read a public Uptime Kuma status page: overall state, monitor status, pings and uptime.',
    categories: ['monitoring'],
    keywords: ['uptime-kuma', 'status-page', 'monitoring'],
    config: [
      field('url', 'Uptime Kuma URL', 'url', {
        required: true,
        default: 'http://localhost:3001',
        placeholder: 'http://192.168.1.169:3001',
        help: 'Base URL reachable from the unidash server.',
      }),
      field('slug', 'Status page slug', 'string', {
        required: true,
        default: 'status',
        help: 'Slug of a published public status page (the part after /status/).',
      }),
    ],
    tools: [
      {
        name: 'overview',
        title: 'Status page overview',
        description: 'Overall status, monitor list with latest heartbeat, ping, 24h and 30d uptime.',
        inputSchema: obj({}),
      },
      {
        name: 'monitor',
        title: 'Monitor detail',
        description: 'One monitor from the public status page by numeric id.',
        inputSchema: obj({ id: int('Monitor id from overview', { minimum: 1 }) }, ['id']),
      },
    ],
    ui: {
      tabs: [
        {
          id: 'overview',
          title: 'Status page',
          description: 'Public status page data from the configured Uptime Kuma instance.',
          sources: [{ id: 'overview', tool: 'overview' }],
          widgets: [
            {
              type: 'stats',
              title: 'Summary',
              source: 'overview',
              items: [
                { label: 'Monitors', path: 'summary.monitors', format: 'number' },
                { label: 'Up', path: 'summary.up', format: 'number' },
                { label: 'Down', path: 'summary.down', format: 'number' },
                { label: 'Pending', path: 'summary.pending', format: 'number' },
                { label: 'Maintenance', path: 'summary.maintenance', format: 'number' },
                {
                  label: 'Overall',
                  path: 'summary.overall',
                  toneMap: { up: 'ok', degraded: 'warn', down: 'danger', unknown: 'idle' },
                },
              ],
            },
            {
              type: 'table',
              title: 'Monitors',
              source: 'overview',
              path: 'monitors',
              columns: [
                { key: 'name', label: 'Monitor' },
                { key: 'group', label: 'Group' },
                { key: 'type', label: 'Type' },
                {
                  key: 'status',
                  label: 'Status',
                  format: 'badge',
                  toneMap: { up: 'ok', down: 'danger', pending: 'warn', maintenance: 'idle', unknown: 'idle' },
                },
                { key: 'pingMs', label: 'Ping (ms)', format: 'number' },
                { key: 'uptime24h', label: 'Uptime 24h', format: 'percent' },
                { key: 'uptime30d', label: 'Uptime 30d', format: 'percent' },
                { key: 'lastCheck', label: 'Last check' },
              ],
            },
            {
              type: 'text',
              content:
                'Reads the public endpoints /api/status-page/{slug} and /api/status-page/heartbeat/{slug}. Publish the status page in Uptime Kuma and use its slug.',
            },
          ],
        },
      ],
    },
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare',
    description: 'Zones, DNS records and Cloudflare Tunnels through the Cloudflare API v4.',
    categories: ['network', 'dns'],
    keywords: ['cloudflare', 'dns', 'tunnels', 'zones'],
    config: [
      field('apiToken', 'API token', 'secret', {
        required: true,
        env: 'CLOUDFLARE_API_TOKEN',
        help: 'Scoped API token. Zone:Read and DNS:Read are enough for zones/DNS; Cloudflare Tunnel:Read adds tunnels.',
      }),
      field('accountId', 'Account ID', 'string', {
        env: 'CLOUDFLARE_ACCOUNT_ID',
        help: 'Optional. Required to list Cloudflare Tunnels.',
      }),
      field('apiBase', 'API base URL', 'url', {
        default: 'https://api.cloudflare.com/client/v4',
        help: 'Change only for testing or a proxy.',
      }),
    ],
    tools: [
      {
        name: 'overview',
        title: 'Cloudflare overview',
        description: 'Zone summary, tunnel status (when accountId is set) and zone list.',
        inputSchema: obj({}),
      },
      {
        name: 'dns_records',
        title: 'DNS records',
        description: 'List DNS records for a zone by zone name or zoneId, optionally filtered by type and name.',
        inputSchema: obj({
          zone: str('Zone name, for example example.com'),
          zoneId: str('Cloudflare zone id (alternative to zone)'),
          type: str('Record type filter', {
            enum: ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS', 'SRV', 'CAA'],
          }),
          name: str('Exact record name filter'),
          limit: int('Maximum records to return (1..500, default 100)', { minimum: 1, maximum: 500 }),
        }),
      },
      {
        name: 'tunnels',
        title: 'Cloudflare Tunnels',
        description: 'List Cloudflare Tunnels and their connection counts for an account.',
        inputSchema: obj({ accountId: str('Account id override; defaults to plugin config') }),
      },
    ],
    ui: {
      tabs: [
        {
          id: 'overview',
          title: 'Cloudflare',
          description: 'Zones, tunnels and DNS lookup from the Cloudflare API.',
          sources: [{ id: 'overview', tool: 'overview' }],
          widgets: [
            {
              type: 'stats',
              title: 'Account',
              source: 'overview',
              items: [
                { label: 'Zones', path: 'summary.zones', format: 'number' },
                { label: 'Active zones', path: 'summary.activeZones', format: 'number' },
                { label: 'Paused zones', path: 'summary.pausedZones', format: 'number' },
                { label: 'Tunnels', path: 'summary.tunnels', format: 'number' },
                { label: 'Healthy tunnels', path: 'summary.healthyTunnels', format: 'number' },
              ],
            },
            {
              type: 'table',
              title: 'Zones',
              source: 'overview',
              path: 'zones',
              columns: [
                { key: 'name', label: 'Zone' },
                {
                  key: 'status',
                  label: 'Status',
                  format: 'badge',
                  toneMap: { active: 'ok', pending: 'warn', moved: 'danger', initializing: 'idle' },
                },
                { key: 'paused', label: 'Paused', format: 'badge', toneMap: { false: 'ok', true: 'warn' } },
                { key: 'plan', label: 'Plan' },
                { key: 'nameServers', label: 'Name servers' },
              ],
            },
            {
              type: 'table',
              title: 'Tunnels',
              source: 'overview',
              path: 'tunnels',
              columns: [
                { key: 'name', label: 'Tunnel' },
                {
                  key: 'status',
                  label: 'Status',
                  format: 'badge',
                  toneMap: { healthy: 'ok', degraded: 'warn', down: 'danger', inactive: 'idle' },
                },
                { key: 'connections', label: 'Connections', format: 'number' },
                { key: 'createdAt', label: 'Created', format: 'datetime' },
              ],
            },
            {
              type: 'form',
              title: 'DNS lookup',
              description: 'List DNS records for a zone. Uses the read-only dns_records tool.',
              tool: 'dns_records',
              submitLabel: 'Look up records',
              fields: [
                { key: 'zone', label: 'Zone', type: 'string', required: true, placeholder: 'example.com' },
                {
                  key: 'type',
                  label: 'Type',
                  type: 'select',
                  options: ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS', 'SRV', 'CAA'].map((value) => ({ label: value, value })),
                },
                { key: 'name', label: 'Record name', type: 'string', placeholder: 'www.example.com' },
              ],
            },
            {
              type: 'text',
              content:
                'Configure accountId to see Cloudflare Tunnels in the overview. The token is stored server-side and never returned by the API.',
            },
          ],
        },
      ],
    },
  },
  {
    id: 'home-assistant',
    name: 'Home Assistant',
    description: 'Home Assistant overview, entity search and service calls through the REST API.',
    categories: ['automation', 'smart-home'],
    keywords: ['home-assistant', 'smart-home', 'entities', 'services'],
    config: [
      field('url', 'Home Assistant URL', 'url', {
        required: true,
        default: 'http://localhost:8123',
        placeholder: 'http://192.168.1.200:8123',
        help: 'Base URL of the Home Assistant frontend/API.',
      }),
      field('token', 'Long-lived access token', 'secret', {
        required: true,
        env: 'HOME_ASSISTANT_TOKEN',
        help: 'Profile → Security → Long-lived access tokens. The token carries its user permissions.',
      }),
      field('insecureTls', 'Allow self-signed TLS', 'boolean', {
        default: false,
        help: 'Accept self-signed certificates on the Home Assistant URL.',
      }),
    ],
    tools: [
      {
        name: 'overview',
        title: 'Home Assistant overview',
        description: 'Server info, entity counts, domain breakdown and unavailable/unknown entities.',
        inputSchema: obj({}),
      },
      {
        name: 'entities',
        title: 'Search entities',
        description: 'Filter entities by domain, state or text and return normalized states.',
        inputSchema: obj({
          domain: str('Domain filter, for example light'),
          search: str('Case-insensitive search in entity id and friendly name'),
          state: str('Exact state filter, for example on or unavailable'),
          limit: int('Maximum entities to return (1..500, default 100)', { minimum: 1, maximum: 500 }),
        }),
      },
      {
        name: 'entity',
        title: 'Entity state',
        description: 'Full state and attributes of one entity.',
        inputSchema: obj(
          { entity_id: str('Entity id, for example light.kitchen', { pattern: '^[a-z0-9_]+\\.[a-z0-9_]+$' }) },
          ['entity_id'],
        ),
      },
      {
        name: 'call_service',
        title: 'Call service',
        description:
          'Call a Home Assistant service/action (write tool). Sends POST /api/services/{domain}/{service} with entity_id and optional data.',
        write: true,
        inputSchema: obj(
          {
            domain: str('Service domain, for example light', { pattern: '^[a-z0-9_]+$' }),
            service: str('Service name, for example turn_on', { pattern: '^[a-z0-9_]+$' }),
            entity_id: str('Optional target entity id'),
            data: { type: 'object', description: 'Optional extra service data', additionalProperties: true },
          },
          ['domain', 'service'],
        ),
      },
    ],
    ui: {
      tabs: [
        {
          id: 'overview',
          title: 'Home Assistant',
          description: 'Entity health and service calls.',
          sources: [{ id: 'overview', tool: 'overview' }],
          widgets: [
            {
              type: 'stats',
              title: 'Server',
              source: 'overview',
              items: [
                { label: 'Entities', path: 'summary.entities', format: 'number' },
                { label: 'Available', path: 'summary.available', format: 'number' },
                { label: 'Unavailable', path: 'summary.unavailable', format: 'number' },
                { label: 'Unknown', path: 'summary.unknown', format: 'number' },
                { label: 'Domains', path: 'summary.domains', format: 'number' },
                { label: 'Version', path: 'server.version' },
              ],
            },
            {
              type: 'table',
              title: 'Needs attention',
              source: 'overview',
              path: 'attention',
              columns: [
                { key: 'name', label: 'Entity' },
                { key: 'entityId', label: 'Entity id', format: 'code' },
                {
                  key: 'state',
                  label: 'State',
                  format: 'badge',
                  toneMap: { unavailable: 'danger', unknown: 'warn' },
                },
                { key: 'lastChanged', label: 'Last changed' },
              ],
            },
            {
              type: 'table',
              title: 'Domains',
              source: 'overview',
              path: 'domains',
              columns: [
                { key: 'domain', label: 'Domain' },
                { key: 'entities', label: 'Entities', format: 'number' },
                { key: 'unavailable', label: 'Unavailable', format: 'number' },
              ],
            },
            {
              type: 'form',
              title: 'Call a service',
              description: 'Calls POST /api/services/{domain}/{service}. This performs a real action in Home Assistant.',
              tool: 'call_service',
              submitLabel: 'Call service',
              confirm: 'Call this Home Assistant service? This can change devices or automations.',
              fields: [
                { key: 'domain', label: 'Domain', type: 'string', required: true, placeholder: 'light' },
                { key: 'service', label: 'Service', type: 'string', required: true, placeholder: 'turn_on' },
                { key: 'entity_id', label: 'Entity id', type: 'string', placeholder: 'light.kitchen' },
              ],
            },
          ],
        },
      ],
    },
  },
  {
    id: 'jellyfin',
    name: 'Jellyfin',
    description: 'Jellyfin server info, library counts, active sessions and libraries.',
    categories: ['media'],
    keywords: ['jellyfin', 'media', 'sessions', 'libraries'],
    config: [
      field('url', 'Jellyfin URL', 'url', {
        required: true,
        default: 'http://localhost:8096',
        help: 'Base URL reachable from the unidash server.',
      }),
      field('apiKey', 'API key', 'secret', {
        required: true,
        env: 'JELLYFIN_API_KEY',
        help: 'Dashboard → Advanced → API Keys. An administrator key is needed for library and system endpoints.',
      }),
      field('insecureTls', 'Allow self-signed TLS', 'boolean', { default: false }),
    ],
    tools: [
      {
        name: 'overview',
        title: 'Jellyfin overview',
        description: 'Server info, item counts, active sessions and libraries (optional calls report warnings).',
        inputSchema: obj({}),
      },
      {
        name: 'sessions',
        title: 'Active sessions',
        description: 'Current Jellyfin sessions and now-playing items.',
        inputSchema: obj({}),
      },
      {
        name: 'libraries',
        title: 'Libraries',
        description: 'Configured Jellyfin virtual folders/libraries.',
        inputSchema: obj({}),
      },
    ],
    ui: {
      tabs: [
        {
          id: 'overview',
          title: 'Jellyfin',
          description: 'Server, library and streaming session overview.',
          sources: [{ id: 'overview', tool: 'overview' }],
          widgets: [
            {
              type: 'stats',
              title: 'Library',
              source: 'overview',
              items: [
                { label: 'Version', path: 'server.version' },
                { label: 'Movies', path: 'summary.movies', format: 'number' },
                { label: 'Series', path: 'summary.series', format: 'number' },
                { label: 'Episodes', path: 'summary.episodes', format: 'number' },
                { label: 'Songs', path: 'summary.songs', format: 'number' },
                { label: 'Sessions', path: 'summary.sessions', format: 'number' },
                { label: 'Playing', path: 'summary.playing', format: 'number' },
              ],
            },
            {
              type: 'table',
              title: 'Sessions',
              source: 'overview',
              path: 'sessions',
              columns: [
                { key: 'user', label: 'User' },
                { key: 'client', label: 'Client' },
                { key: 'device', label: 'Device' },
                { key: 'item', label: 'Now playing' },
                { key: 'itemType', label: 'Type' },
                { key: 'playMethod', label: 'Method' },
                {
                  key: 'paused',
                  label: 'Paused',
                  format: 'badge',
                  toneMap: { false: 'ok', true: 'warn' },
                },
              ],
            },
            {
              type: 'table',
              title: 'Libraries',
              source: 'overview',
              path: 'libraries',
              columns: [
                { key: 'name', label: 'Library' },
                { key: 'collectionType', label: 'Type' },
                { key: 'locations', label: 'Locations' },
              ],
            },
            {
              type: 'text',
              content: 'Sessions and system info use the Jellyfin API with the configured key. Optional endpoints that fail are reported in overview warnings.',
            },
          ],
        },
      ],
    },
  },
  {
    id: 'immich',
    name: 'Immich',
    description: 'Immich server version, photo/video counts, storage usage and per-user statistics.',
    categories: ['media', 'photos'],
    keywords: ['immich', 'photos', 'storage'],
    config: [
      field('url', 'Immich URL', 'url', {
        required: true,
        default: 'http://localhost:2283',
        help: 'Base URL reachable from the unidash server (API is under /api).',
      }),
      field('apiKey', 'API key', 'secret', {
        required: true,
        env: 'IMMICH_API_KEY',
        help: 'Account Settings → API Keys. Server statistics require an administrator key.',
      }),
      field('insecureTls', 'Allow self-signed TLS', 'boolean', { default: false }),
    ],
    tools: [
      {
        name: 'overview',
        title: 'Immich overview',
        description: 'Server info, library counts, storage usage and per-user usage.',
        inputSchema: obj({}),
      },
      {
        name: 'statistics',
        title: 'Statistics',
        description: 'Raw normalized server statistics (photos, videos, storage usage).',
        inputSchema: obj({}),
      },
      {
        name: 'users',
        title: 'Users',
        description: 'Immich users (requires an administrator API key).',
        inputSchema: obj({}),
      },
    ],
    ui: {
      tabs: [
        {
          id: 'overview',
          title: 'Immich',
          description: 'Library and storage overview from the Immich API.',
          sources: [{ id: 'overview', tool: 'overview' }],
          widgets: [
            {
              type: 'stats',
              title: 'Library',
              source: 'overview',
              items: [
                { label: 'Version', path: 'server.version' },
                { label: 'Photos', path: 'summary.photos', format: 'number' },
                { label: 'Videos', path: 'summary.videos', format: 'number' },
                { label: 'Assets', path: 'summary.assets', format: 'number' },
                { label: 'Usage', path: 'summary.usageBytes', format: 'bytes' },
                { label: 'Users', path: 'summary.users', format: 'number' },
                { label: 'Disk usage', path: 'summary.diskUsageRatio', format: 'percent' },
                { label: 'Disk used', path: 'summary.diskUsedBytes', format: 'bytes' },
                { label: 'Disk size', path: 'summary.diskSizeBytes', format: 'bytes' },
              ],
            },
            {
              type: 'table',
              title: 'Users',
              source: 'overview',
              path: 'users',
              columns: [
                { key: 'name', label: 'User' },
                { key: 'photos', label: 'Photos', format: 'number' },
                { key: 'videos', label: 'Videos', format: 'number' },
                { key: 'usageBytes', label: 'Usage', format: 'bytes' },
              ],
            },
            {
              type: 'text',
              content: 'Uses /api/server/about, /api/server/statistics, /api/server/storage and /api/server/ping with the x-api-key header.',
            },
          ],
        },
      ],
    },
  },
  {
    id: 'garage',
    name: 'Garage S3',
    description: 'Garage cluster health, node status, buckets and bucket details through the Admin API v2.',
    categories: ['storage', 's3'],
    keywords: ['garage', 's3', 'storage', 'cluster'],
    config: [
      field('url', 'Garage Admin API URL', 'url', {
        required: true,
        default: 'http://localhost:3903',
        placeholder: 'http://192.168.1.150:3903',
        help: 'Garage admin API port (3903 by default), not the S3 API port.',
      }),
      field('adminToken', 'Admin API token', 'secret', {
        required: true,
        env: 'GARAGE_ADMIN_TOKEN',
        help: 'Admin API bearer token configured in Garage (admin.metrics_token / garage.toml).',
      }),
      field('insecureTls', 'Allow self-signed TLS', 'boolean', { default: false }),
    ],
    tools: [
      {
        name: 'overview',
        title: 'Garage overview',
        description: 'Cluster health, node connectivity, layout version, buckets and node list.',
        inputSchema: obj({}),
      },
      {
        name: 'health',
        title: 'Cluster health',
        description: 'GetClusterHealth: cluster status and partition quorum counts.',
        inputSchema: obj({}),
      },
      {
        name: 'nodes',
        title: 'Cluster nodes',
        description: 'GetClusterStatus: nodes, addresses, role, capacity and free space.',
        inputSchema: obj({}),
      },
      {
        name: 'buckets',
        title: 'Buckets',
        description: 'ListBuckets: all buckets with global and local aliases.',
        inputSchema: obj({}),
      },
      {
        name: 'bucket_info',
        title: 'Bucket detail',
        description: 'GetBucketInfo for one bucket by id or globalAlias.',
        inputSchema: obj({
          id: str('Bucket id (hex)'),
          globalAlias: str('Bucket global alias'),
        }),
      },
    ],
    ui: {
      tabs: [
        {
          id: 'overview',
          title: 'Garage',
          description: 'Cluster health, nodes and buckets.',
          sources: [{ id: 'overview', tool: 'overview' }],
          widgets: [
            {
              type: 'stats',
              title: 'Cluster',
              source: 'overview',
              items: [
                {
                  label: 'Status',
                  path: 'summary.status',
                  toneMap: { healthy: 'ok', degraded: 'warn', unavailable: 'danger', unknown: 'idle' },
                },
                { label: 'Connected nodes', path: 'summary.connectedNodes', format: 'number' },
                { label: 'Known nodes', path: 'summary.knownNodes', format: 'number' },
                { label: 'Storage nodes up', path: 'summary.storageNodesUp', format: 'number' },
                { label: 'Storage nodes', path: 'summary.storageNodes', format: 'number' },
                { label: 'Buckets', path: 'summary.buckets', format: 'number' },
                { label: 'Partitions quorum', path: 'summary.partitionsQuorum', format: 'number' },
                { label: 'Partitions', path: 'summary.partitions', format: 'number' },
                { label: 'Layout version', path: 'summary.layoutVersion', format: 'number' },
              ],
            },
            {
              type: 'table',
              title: 'Nodes',
              source: 'overview',
              path: 'nodes',
              columns: [
                { key: 'hostname', label: 'Hostname' },
                { key: 'addr', label: 'Address', format: 'code' },
                { key: 'isUp', label: 'Up', format: 'badge', toneMap: { true: 'ok', false: 'danger' } },
                { key: 'draining', label: 'Draining', format: 'badge', toneMap: { false: 'ok', true: 'warn' } },
                { key: 'zone', label: 'Zone' },
                { key: 'capacity', label: 'Capacity', format: 'bytes' },
                { key: 'garageVersion', label: 'Version' },
              ],
            },
            {
              type: 'table',
              title: 'Buckets',
              source: 'overview',
              path: 'buckets',
              columns: [
                { key: 'aliases', label: 'Aliases' },
                { key: 'id', label: 'Bucket id', format: 'code' },
                { key: 'created', label: 'Created', format: 'datetime' },
              ],
            },
            {
              type: 'text',
              content: 'Uses the Garage Admin API v2 (/v2/GetClusterHealth, /v2/GetClusterStatus, /v2/ListBuckets) with an Authorization: Bearer token.',
            },
          ],
        },
      ],
    },
  },
  {
    id: 'vaultwarden',
    name: 'Vaultwarden',
    description: 'Vaultwarden liveness, version, client configuration and optional admin user overview.',
    categories: ['security'],
    keywords: ['vaultwarden', 'bitwarden', 'passwords'],
    config: [
      field('url', 'Vaultwarden URL', 'url', {
        required: true,
        default: 'http://localhost:8000',
        help: 'Base URL reachable from the unidash server.',
      }),
      field('adminToken', 'Admin token', 'secret', {
        env: 'VAULTWARDEN_ADMIN_TOKEN',
        help: 'Optional ADMIN_TOKEN from Vaultwarden. When set, the plugin also lists users via /admin/users (read-only).',
      }),
      field('insecureTls', 'Allow self-signed TLS', 'boolean', { default: false }),
    ],
    tools: [
      {
        name: 'overview',
        title: 'Vaultwarden overview',
        description: 'Liveness, server version, client config and optional admin user summary.',
        inputSchema: obj({}),
      },
      {
        name: 'users',
        title: 'Users',
        description: 'List Vaultwarden users (requires adminToken). Secrets such as keys and security stamps are never returned.',
        inputSchema: obj({}),
      },
    ],
    ui: {
      tabs: [
        {
          id: 'overview',
          title: 'Vaultwarden',
          description: 'Liveness, version and optional user directory.',
          sources: [{ id: 'overview', tool: 'overview' }],
          widgets: [
            {
              type: 'stats',
              title: 'Server',
              source: 'overview',
              items: [
                { label: 'Alive', path: 'alive', toneMap: { true: 'ok', false: 'danger' } },
                { label: 'Version', path: 'version' },
                { label: 'Bitwarden API', path: 'bitwardenVersion' },
                { label: 'Features', path: 'features.count', format: 'number' },
                { label: 'Users', path: 'admin.total', format: 'number' },
                { label: 'Enabled users', path: 'admin.enabled', format: 'number' },
                { label: '2FA users', path: 'admin.twoFactor', format: 'number' },
              ],
            },
            {
              type: 'table',
              title: 'Users',
              source: 'overview',
              path: 'users',
              columns: [
                { key: 'email', label: 'Email' },
                { key: 'name', label: 'Name' },
                { key: 'enabled', label: 'Enabled', format: 'badge', toneMap: { yes: 'ok', no: 'idle' } },
                { key: 'twoFactor', label: '2FA', format: 'badge', toneMap: { yes: 'ok', no: 'idle' } },
                { key: 'lastActive', label: 'Last active' },
              ],
            },
            {
              type: 'text',
              content:
                'Without adminToken the plugin only calls the public /alive, /api/version and /api/config endpoints. With adminToken it logs into /admin to read /admin/users and never returns private keys or security stamps.',
            },
          ],
        },
      ],
    },
  },
];

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function main(): void {
  const root = process.cwd();
  const registry: { schemaVersion: 1; updatedAt: string; plugins: Json[] } = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString().slice(0, 10),
    plugins: [],
  };

  for (const plugin of plugins) {
    const dir = join(root, 'plugins', plugin.id);
    const fileNames = ['index.mjs', ...(plugin.extraFiles ?? [])];
    if (!existsSync(join(dir, 'index.mjs'))) {
      throw new Error(`missing plugin entry: plugins/${plugin.id}/index.mjs`);
    }
    const files = fileNames.map((path) => {
      const full = join(dir, path);
      if (!existsSync(full)) throw new Error(`missing plugin file: plugins/${plugin.id}/${path}`);
      return { path, sha256: sha256File(full) };
    });
    const manifest = {
      schemaVersion: 1,
      id: plugin.id,
      name: plugin.name,
      version: '1.0.0',
      description: plugin.description,
      author: 'Mario Pizzano',
      license: 'MIT',
      homepage: `https://github.com/mariopizzano/unidash/tree/main/plugins/${plugin.id}`,
      categories: plugin.categories,
      keywords: plugin.keywords,
      compatibility: { pluginApi: 1, unidash: '>=0.4.0' },
      entry: 'index.mjs',
      files,
      config: plugin.config,
      tools: plugin.tools,
      ui: plugin.ui,
    };
    writeFileSync(join(dir, 'unidash-plugin.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    registry.plugins.push({
      id: plugin.id,
      name: plugin.name,
      version: '1.0.0',
      description: plugin.description,
      author: 'Mario Pizzano',
      categories: plugin.categories,
      manifestUrl: `${plugin.id}/unidash-plugin.json`,
    });
  }

  writeFileSync(join(root, 'plugins', 'registry.json'), `${JSON.stringify(registry, null, 2)}\n`, 'utf8');
  console.log(`plugins: wrote registry with ${plugins.length} plugins`);
}

main();
