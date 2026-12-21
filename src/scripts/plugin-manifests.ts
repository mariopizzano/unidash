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
  /** defaults to 1.0.0 */
  version?: string;
  description: string;
  categories: string[];
  keywords: string[];
  config: Json[];
  tools: Json[];
  ui: Json;
  /** additional files besides index.mjs */
  extraFiles?: string[];
}

const QUEUE_NAMES = [
  'thumbnailGeneration',
  'metadataExtraction',
  'videoConversion',
  'faceDetection',
  'facialRecognition',
  'smartSearch',
  'duplicateDetection',
  'backgroundTask',
  'storageTemplateMigration',
  'migration',
  'search',
  'sidecar',
  'library',
  'notifications',
  'backupDatabase',
  'ocr',
  'workflow',
  'integrityCheck',
  'editor',
];

const MANUAL_JOB_NAMES = [
  'backup-database',
  'memory-create',
  'memory-cleanup',
  'person-cleanup',
  'tag-cleanup',
  'user-cleanup',
  'integrity-missing-files',
  'integrity-untracked-files',
  'integrity-checksum-mismatch',
  'integrity-missing-files-refresh',
  'integrity-untracked-files-refresh',
  'integrity-checksum-mismatch-refresh',
];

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
    version: '1.1.0',
    description: 'Jellyfin server overview, library and session monitoring, user administration and library refresh.',
    categories: ['media'],
    keywords: ['jellyfin', 'media', 'sessions', 'libraries', 'users'],
    config: [
      field('url', 'Jellyfin URL', 'url', {
        required: true,
        default: 'http://localhost:8096',
        help: 'Base URL reachable from the unidash server.',
      }),
      field('apiKey', 'API key', 'secret', {
        required: true,
        env: 'JELLYFIN_API_KEY',
        help: 'Dashboard → Advanced → API Keys. An administrator key is required for users, library and system endpoints.',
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
      {
        name: 'users',
        title: 'List users',
        description: 'Jellyfin users with admin, disabled and last activity information.',
        inputSchema: obj({}),
      },
      {
        name: 'create_user',
        title: 'Create user',
        description: 'Create a Jellyfin user (write). Optionally set a password and grant administrator privileges.',
        write: true,
        inputSchema: obj(
          {
            name: str('Username', { minLength: 1, maxLength: 80 }),
            password: str('Optional initial password', { minLength: 1, maxLength: 200 }),
            isAdmin: { type: 'boolean', description: 'Grant administrator privileges' },
          },
          ['name'],
        ),
      },
      {
        name: 'set_password',
        title: 'Set password',
        description: 'Set a new password for a Jellyfin user (write). Identify the user by userId or username.',
        write: true,
        inputSchema: obj(
          {
            userId: str('User id from the users tool'),
            username: str('Username (alternative to userId)'),
            newPassword: str('New password', { minLength: 1, maxLength: 200 }),
          },
          ['newPassword'],
        ),
      },
      {
        name: 'set_user_enabled',
        title: 'Enable / disable user',
        description: 'Enable or disable a Jellyfin user through the user policy (write). Identify by userId or username.',
        write: true,
        inputSchema: obj(
          {
            userId: str('User id from the users tool'),
            username: str('Username (alternative to userId)'),
            enabled: { type: 'boolean', description: 'true enables the user, false disables it' },
          },
          ['enabled'],
        ),
      },
      {
        name: 'delete_user',
        title: 'Delete user',
        description: 'Delete a Jellyfin user (write, destructive). Identify by userId or username.',
        write: true,
        inputSchema: obj({
          userId: str('User id from the users tool'),
          username: str('Username (alternative to userId)'),
        }),
      },
      {
        name: 'refresh_library',
        title: 'Refresh library',
        description: 'Start a full Jellyfin library scan (write).',
        write: true,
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
        {
          id: 'admin',
          title: 'Users & admin',
          description: 'Jellyfin users and library administration. Write actions need an administrator API key and are blocked when MCP safe mode is on.',
          sources: [{ id: 'users', tool: 'users' }],
          widgets: [
            {
              type: 'table',
              title: 'Users',
              source: 'users',
              path: 'users',
              columns: [
                { key: 'name', label: 'User' },
                { key: 'id', label: 'User id', format: 'code' },
                { key: 'isAdmin', label: 'Admin', format: 'badge', toneMap: { true: 'ok', false: 'idle' } },
                { key: 'isDisabled', label: 'Disabled', format: 'badge', toneMap: { false: 'ok', true: 'danger' } },
                { key: 'lastLogin', label: 'Last login', format: 'datetime' },
                { key: 'lastActivity', label: 'Last activity', format: 'datetime' },
              ],
            },
            {
              type: 'form',
              title: 'Create user',
              description: 'Creates a Jellyfin user with an optional password.',
              tool: 'create_user',
              submitLabel: 'Create user',
              confirm: 'Create this Jellyfin user?',
              fields: [
                { key: 'name', label: 'Username', type: 'string', required: true, placeholder: 'username' },
                { key: 'password', label: 'Password', type: 'password', help: 'Optional; can be set later.' },
                { key: 'isAdmin', label: 'Administrator', type: 'boolean', default: false },
              ],
            },
            {
              type: 'form',
              title: 'Set password',
              description: 'Sets a new password for an existing user. Use the user id or the username.',
              tool: 'set_password',
              submitLabel: 'Set password',
              confirm: 'Change the password for this Jellyfin user?',
              fields: [
                { key: 'userId', label: 'User id', type: 'string', placeholder: 'id from the table' },
                { key: 'username', label: 'Username', type: 'string', placeholder: 'or username' },
                { key: 'newPassword', label: 'New password', type: 'password', required: true },
              ],
            },
            {
              type: 'form',
              title: 'Enable / disable user',
              tool: 'set_user_enabled',
              submitLabel: 'Update user state',
              confirm: 'Apply this enabled/disabled state to the Jellyfin user?',
              fields: [
                { key: 'userId', label: 'User id', type: 'string', placeholder: 'id from the table' },
                { key: 'username', label: 'Username', type: 'string', placeholder: 'or username' },
                { key: 'enabled', label: 'Enabled', type: 'boolean', default: true },
              ],
            },
            {
              type: 'form',
              title: 'Delete user',
              description: 'Destructive: deletes the Jellyfin user. Use the user id or the username.',
              tool: 'delete_user',
              submitLabel: 'Delete user',
              confirm: 'Delete this Jellyfin user? This cannot be undone.',
              fields: [
                { key: 'userId', label: 'User id', type: 'string', placeholder: 'id from the table' },
                { key: 'username', label: 'Username', type: 'string', placeholder: 'or username' },
              ],
            },
            {
              type: 'form',
              title: 'Library scan',
              tool: 'refresh_library',
              submitLabel: 'Start library scan',
              confirm: 'Start a full Jellyfin library scan now?',
              fields: [],
            },
          ],
        },
      ],
    },
  },
  {
    id: 'immich',
    name: 'Immich',
    version: '1.1.0',
    description: 'Immich library and storage overview, queue controls, manual jobs and user administration.',
    categories: ['media', 'photos'],
    keywords: ['immich', 'photos', 'storage', 'queues', 'users'],
    config: [
      field('url', 'Immich URL', 'url', {
        required: true,
        default: 'http://localhost:2283',
        help: 'Base URL reachable from the unidash server (API is under /api).',
      }),
      field('apiKey', 'API key', 'secret', {
        required: true,
        env: 'IMMICH_API_KEY',
        help: 'Administrator API key. Read tools need server.about, server.statistics, server.storage and user.read; write tools additionally need adminUser.*, queue.read/update and job.create.',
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
      {
        name: 'admin_users',
        title: 'Admin users',
        description: 'Detailed Immich user list with ids, admin flags, status and quota usage.',
        inputSchema: obj({}),
      },
      {
        name: 'create_user',
        title: 'Create user',
        description: 'Create an Immich user (write). Requires adminUser.create.',
        write: true,
        inputSchema: obj(
          {
            email: str('User email', { pattern: '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$' }),
            password: str('Initial password', { minLength: 1, maxLength: 200 }),
            name: str('Display name', { minLength: 1, maxLength: 120 }),
            isAdmin: { type: 'boolean', description: 'Grant administrator privileges' },
            quotaSizeInBytes: int('Storage quota in bytes', { minimum: 0 }),
            shouldChangePassword: { type: 'boolean', description: 'Require password change at next login' },
          },
          ['email', 'password', 'name'],
        ),
      },
      {
        name: 'update_user',
        title: 'Update user',
        description: 'Update Immich user fields (write). Requires adminUser.update; requires userId plus at least one field.',
        write: true,
        inputSchema: obj(
          {
            userId: str('Immich user id', { minLength: 1 }),
            email: str('New email', { pattern: '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$' }),
            password: str('New password', { minLength: 1, maxLength: 200 }),
            name: str('Display name', { minLength: 1, maxLength: 120 }),
            isAdmin: { type: 'boolean', description: 'Grant or revoke administrator privileges' },
            quotaSizeInBytes: int('Storage quota in bytes', { minimum: 0 }),
            shouldChangePassword: { type: 'boolean', description: 'Require password change at next login' },
          },
          ['userId'],
        ),
      },
      {
        name: 'delete_user',
        title: 'Delete user',
        description: 'Delete an Immich user (write, destructive). Requires adminUser.delete; force optionally deletes users with assets.',
        write: true,
        inputSchema: obj(
          {
            userId: str('Immich user id', { minLength: 1 }),
            force: { type: 'boolean', description: 'Force delete even if the user has assets' },
          },
          ['userId'],
        ),
      },
      {
        name: 'queues',
        title: 'Queues',
        description: 'Immich job queues with paused state and job counts.',
        inputSchema: obj({}),
      },
      {
        name: 'set_queue_paused',
        title: 'Pause / resume queue',
        description: 'Pause or resume an Immich job queue (write). Requires queue.update.',
        write: true,
        inputSchema: obj(
          {
            name: { type: 'string', enum: QUEUE_NAMES, description: 'Queue name' },
            paused: { type: 'boolean', description: 'true pauses the queue, false resumes it' },
          },
          ['name', 'paused'],
        ),
      },
      {
        name: 'run_job',
        title: 'Run manual job',
        description: 'Run a manual Immich job (write). Requires job.create. Examples: backup-database, memory-create, integrity-missing-files.',
        write: true,
        inputSchema: obj(
          { name: { type: 'string', enum: MANUAL_JOB_NAMES, description: 'Manual job name' } },
          ['name'],
        ),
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
        {
          id: 'admin',
          title: 'Queues & users',
          description: 'Immich queues, manual jobs and user administration. Write tools require safe mode off and MCP allowWrite for MCP calls.',
          sources: [
            { id: 'queues', tool: 'queues' },
            { id: 'users', tool: 'admin_users' },
          ],
          widgets: [
            {
              type: 'stats',
              title: 'Operations',
              items: [
                { label: 'Queues', path: 'total', source: 'queues', format: 'number' },
                { label: 'Paused queues', path: 'paused', source: 'queues', format: 'number' },
                { label: 'Failed jobs', path: 'failedJobs', source: 'queues', format: 'number' },
                { label: 'Users', path: 'total', source: 'users', format: 'number' },
              ],
            },
            {
              type: 'table',
              title: 'Queues',
              source: 'queues',
              path: 'queues',
              columns: [
                { key: 'name', label: 'Queue' },
                { key: 'isPaused', label: 'Paused', format: 'badge', toneMap: { false: 'ok', true: 'warn' } },
                { key: 'active', label: 'Active', format: 'number' },
                { key: 'waiting', label: 'Waiting', format: 'number' },
                { key: 'delayed', label: 'Delayed', format: 'number' },
                { key: 'completed', label: 'Completed', format: 'number' },
                { key: 'failed', label: 'Failed', format: 'number' },
              ],
            },
            {
              type: 'form',
              title: 'Pause / resume queue',
              tool: 'set_queue_paused',
              submitLabel: 'Update queue',
              confirm: 'Apply this pause/resume state to the Immich queue?',
              fields: [
                {
                  key: 'name',
                  label: 'Queue',
                  type: 'select',
                  required: true,
                  options: QUEUE_NAMES.map((value) => ({ label: value, value })),
                },
                { key: 'paused', label: 'Paused', type: 'boolean', default: true },
              ],
            },
            {
              type: 'form',
              title: 'Run manual job',
              tool: 'run_job',
              submitLabel: 'Run job',
              confirm: 'Run this Immich manual job now? Some cleanup jobs can modify data.',
              fields: [
                {
                  key: 'name',
                  label: 'Job',
                  type: 'select',
                  required: true,
                  options: MANUAL_JOB_NAMES.map((value) => ({ label: value, value })),
                },
              ],
            },
            {
              type: 'table',
              title: 'Users',
              source: 'users',
              path: 'users',
              columns: [
                { key: 'email', label: 'Email' },
                { key: 'name', label: 'Name' },
                { key: 'isAdmin', label: 'Admin', format: 'badge', toneMap: { true: 'ok', false: 'idle' } },
                { key: 'status', label: 'Status' },
                { key: 'quotaUsageInBytes', label: 'Used', format: 'bytes' },
                { key: 'quotaSizeInBytes', label: 'Quota', format: 'bytes' },
                { key: 'createdAt', label: 'Created', format: 'datetime' },
              ],
            },
            {
              type: 'form',
              title: 'Create user',
              tool: 'create_user',
              submitLabel: 'Create user',
              confirm: 'Create this Immich user?',
              fields: [
                { key: 'email', label: 'Email', type: 'string', required: true, placeholder: 'user@example.com' },
                { key: 'name', label: 'Name', type: 'string', required: true, placeholder: 'Display name' },
                { key: 'password', label: 'Password', type: 'password', required: true },
                { key: 'isAdmin', label: 'Administrator', type: 'boolean', default: false },
                { key: 'shouldChangePassword', label: 'Require password change', type: 'boolean', default: false },
              ],
            },
            {
              type: 'form',
              title: 'Update user',
              description: 'Set the user id plus one or more fields to change. Leave a field empty to keep it unchanged.',
              tool: 'update_user',
              submitLabel: 'Update user',
              confirm: 'Apply these changes to the Immich user?',
              fields: [
                { key: 'userId', label: 'User id', type: 'string', required: true, placeholder: 'uuid from the table' },
                { key: 'name', label: 'New name', type: 'string' },
                { key: 'email', label: 'New email', type: 'string' },
                { key: 'password', label: 'New password', type: 'password' },
                { key: 'quotaSizeInBytes', label: 'Quota (bytes)', type: 'number' },
              ],
            },
            {
              type: 'form',
              title: 'Delete user',
              description: 'Destructive. Force deletes users that still own assets.',
              tool: 'delete_user',
              submitLabel: 'Delete user',
              confirm: 'Delete this Immich user? This can remove their assets and cannot be undone.',
              fields: [
                { key: 'userId', label: 'User id', type: 'string', required: true, placeholder: 'uuid from the table' },
                { key: 'force', label: 'Force', type: 'boolean', default: false },
              ],
            },
            {
              type: 'text',
              content: 'Write tools need an administrator API key with adminUser.*, queue.read/update and job.create permissions, and are hidden/denied when MCP safe mode is on.',
            },
          ],
        },
      ],
    },
  },
  {
    id: 'garage',
    name: 'Garage S3',
    version: '1.1.0',
    description: 'Garage cluster health, nodes, buckets and access keys with guarded bucket/key administration through the Admin API v2.',
    categories: ['storage', 's3'],
    keywords: ['garage', 's3', 'storage', 'cluster', 'buckets', 'keys'],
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
      {
        name: 'keys',
        title: 'Access keys',
        description: 'ListKeys: Garage access keys with id, name, expiration and expired flag (no secrets).',
        inputSchema: obj({}),
      },
      {
        name: 'key_info',
        title: 'Access key detail',
        description: 'GetKeyInfo for one access key: permissions and bucket access (no secret key).',
        inputSchema: obj({ accessKeyId: str('Access key id') }, ['accessKeyId']),
      },
      {
        name: 'create_bucket',
        title: 'Create bucket',
        description: 'Create a Garage bucket with an optional global alias (write).',
        write: true,
        inputSchema: obj({ globalAlias: str('Optional global alias for the new bucket') }),
      },
      {
        name: 'delete_bucket',
        title: 'Delete bucket',
        description: 'Delete an empty Garage bucket by id or global alias (write, destructive; non-empty buckets are refused by Garage).',
        write: true,
        inputSchema: obj({ bucket: str('Bucket id (64 hex) or global alias', { minLength: 1 }) }, ['bucket']),
      },
      {
        name: 'create_key',
        title: 'Create access key',
        description: 'Create a Garage S3 access key (write). The secretAccessKey is returned only once in this response.',
        write: true,
        inputSchema: obj({ name: str('Optional key name', { maxLength: 100 }) }),
      },
      {
        name: 'delete_key',
        title: 'Delete access key',
        description: 'Delete a Garage S3 access key (write, destructive).',
        write: true,
        inputSchema: obj({ accessKeyId: str('Access key id', { minLength: 1 }) }, ['accessKeyId']),
      },
      {
        name: 'update_bucket_website',
        title: 'Update bucket website',
        description: 'Enable/disable static website serving for a bucket and optionally set index/error documents (write).',
        write: true,
        inputSchema: obj(
          {
            bucket: str('Bucket id (64 hex) or global alias', { minLength: 1 }),
            enabled: { type: 'boolean', description: 'Enable or disable website access' },
            indexDocument: str('Optional index document, for example index.html'),
            errorDocument: str('Optional error document, for example 404.html'),
          },
          ['bucket', 'enabled'],
        ),
      },
      {
        name: 'update_bucket_quota',
        title: 'Update bucket quota',
        description: 'Set maxSize (bytes) and/or maxObjects for a bucket (write). Omitted limits are preserved.',
        write: true,
        inputSchema: obj(
          {
            bucket: str('Bucket id (64 hex) or global alias', { minLength: 1 }),
            maxSizeBytes: int('Maximum bucket size in bytes', { minimum: 0 }),
            maxObjects: int('Maximum number of objects', { minimum: 0 }),
          },
          ['bucket'],
        ),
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
        {
          id: 'admin',
          title: 'Buckets & keys',
          description: 'Garage access keys, buckets, website access and quotas. Write tools require MCP safe mode off for MCP calls.',
          sources: [{ id: 'keys', tool: 'keys' }],
          widgets: [
            {
              type: 'table',
              title: 'Access keys',
              source: 'keys',
              path: 'keys',
              columns: [
                { key: 'id', label: 'Access key id', format: 'code' },
                { key: 'name', label: 'Name' },
                { key: 'expired', label: 'Expired', format: 'badge', toneMap: { false: 'ok', true: 'danger' } },
                { key: 'created', label: 'Created', format: 'datetime' },
                { key: 'expiration', label: 'Expiration', format: 'datetime' },
              ],
            },
            {
              type: 'form',
              title: 'Create bucket',
              description: 'Creates a new empty bucket, optionally with a global alias.',
              tool: 'create_bucket',
              submitLabel: 'Create bucket',
              confirm: 'Create this Garage bucket?',
              fields: [{ key: 'globalAlias', label: 'Global alias', type: 'string', placeholder: 'optional alias' }],
            },
            {
              type: 'form',
              title: 'Delete bucket',
              description: 'Destructive. Garage refuses to delete non-empty buckets. Use the bucket id or global alias.',
              tool: 'delete_bucket',
              submitLabel: 'Delete bucket',
              confirm: 'Delete this Garage bucket? Aliases will be removed too.',
              fields: [{ key: 'bucket', label: 'Bucket id or alias', type: 'string', required: true }],
            },
            {
              type: 'form',
              title: 'Create access key',
              description: 'The new secret access key is shown only in the result of this call. Store it securely.',
              tool: 'create_key',
              submitLabel: 'Create key',
              confirm: 'Create a new Garage S3 access key?',
              fields: [{ key: 'name', label: 'Key name', type: 'string', placeholder: 'unidash-key' }],
            },
            {
              type: 'form',
              title: 'Delete access key',
              description: 'Destructive: revokes the key on all buckets.',
              tool: 'delete_key',
              submitLabel: 'Delete key',
              confirm: 'Delete this Garage access key? Its access will be removed from every bucket.',
              fields: [{ key: 'accessKeyId', label: 'Access key id', type: 'string', required: true, placeholder: 'GK...' }],
            },
            {
              type: 'form',
              title: 'Bucket website',
              description: 'Enable/disable static website serving for a bucket.',
              tool: 'update_bucket_website',
              submitLabel: 'Update website',
              confirm: 'Update the static website configuration of this bucket?',
              fields: [
                { key: 'bucket', label: 'Bucket id or alias', type: 'string', required: true },
                { key: 'enabled', label: 'Website enabled', type: 'boolean', default: true },
                { key: 'indexDocument', label: 'Index document', type: 'string', placeholder: 'index.html' },
                { key: 'errorDocument', label: 'Error document', type: 'string', placeholder: '404.html' },
              ],
            },
            {
              type: 'form',
              title: 'Bucket quota',
              description: 'Set a byte size and/or object count quota. Omitted values are preserved.',
              tool: 'update_bucket_quota',
              submitLabel: 'Update quota',
              confirm: 'Apply these quota limits to the Garage bucket?',
              fields: [
                { key: 'bucket', label: 'Bucket id or alias', type: 'string', required: true },
                { key: 'maxSizeBytes', label: 'Max size (bytes)', type: 'number' },
                { key: 'maxObjects', label: 'Max objects', type: 'number' },
              ],
            },
            {
              type: 'text',
              content: 'All write tools call the Garage Admin API v2 and are audited by unidash; secrets returned by create_key are never logged by unidash.',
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
    const version = plugin.version ?? '1.0.0';
    const manifest = {
      schemaVersion: 1,
      id: plugin.id,
      name: plugin.name,
      version,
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
      version,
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
