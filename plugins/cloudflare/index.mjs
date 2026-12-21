function baseUrl(config) {
  return String(config.apiBase ?? 'https://api.cloudflare.com/client/v4').replace(/\/+$/, '');
}

async function cf(ctx, path, query) {
  const result = await ctx.http.json({
    url: `${baseUrl(ctx.config)}${path}`,
    headers: { Authorization: `Bearer ${ctx.config.apiToken}`, Accept: 'application/json' },
    ...(query ? { query } : {}),
    timeoutMs: 10_000,
  });
  if (!result || result.success !== true) {
    const errors = Array.isArray(result?.errors)
      ? result.errors.map((e) => `${e.code ?? ''} ${e.message ?? ''}`.trim()).join('; ')
      : 'unknown error';
    throw new Error(`Cloudflare API error: ${errors}`);
  }
  return result;
}

function normalizeZone(zone) {
  return {
    id: String(zone.id ?? ''),
    name: String(zone.name ?? ''),
    status: String(zone.status ?? 'unknown'),
    paused: zone.paused === true,
    plan: zone.plan?.name ? String(zone.plan.name) : '',
    nameServers: Array.isArray(zone.name_servers) ? zone.name_servers.map(String) : [],
    createdAt: zone.created_on ? String(zone.created_on) : null,
    modifiedAt: zone.modified_on ? String(zone.modified_on) : null,
  };
}

function normalizeTunnel(tunnel) {
  return {
    id: String(tunnel.id ?? ''),
    name: String(tunnel.name ?? ''),
    status: String(tunnel.status ?? 'unknown'),
    connections: Array.isArray(tunnel.connections) ? tunnel.connections.length : 0,
    createdAt: tunnel.created_at ? String(tunnel.created_at) : null,
    deletedAt: tunnel.deleted_at ? String(tunnel.deleted_at) : null,
  };
}

function normalizeRecord(record) {
  return {
    id: String(record.id ?? ''),
    name: String(record.name ?? ''),
    type: String(record.type ?? ''),
    content: String(record.content ?? ''),
    proxied: record.proxied === true,
    ttl: typeof record.ttl === 'number' ? record.ttl : null,
    priority: typeof record.priority === 'number' ? record.priority : null,
    comment: record.comment ? String(record.comment) : '',
    modifiedAt: record.modified_on ? String(record.modified_on) : null,
  };
}

async function listTunnels(ctx, accountId) {
  const result = await cf(ctx, `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel`, {
    is_deleted: 'false',
    per_page: 100,
  });
  return Array.isArray(result.result) ? result.result.map(normalizeTunnel) : [];
}

async function overview(ctx) {
  const zonesRes = await cf(ctx, '/zones', { per_page: 50, order: 'name', direction: 'asc' });
  const zones = Array.isArray(zonesRes.result) ? zonesRes.result.map(normalizeZone) : [];
  const accountId = String(ctx.config.accountId ?? '').trim();
  let tunnels = [];
  let tunnelsError = null;
  if (accountId) {
    try {
      tunnels = await listTunnels(ctx, accountId);
    } catch (e) {
      tunnelsError = e instanceof Error ? e.message : String(e);
    }
  }
  const summary = {
    zones: zones.length,
    activeZones: zones.filter((z) => z.status === 'active' && !z.paused).length,
    pausedZones: zones.filter((z) => z.paused).length,
    tunnels: tunnels.length,
    healthyTunnels: tunnels.filter((t) => t.status === 'healthy').length,
    tunnelsStatus: !accountId ? 'not_configured' : tunnelsError ? 'unavailable' : 'ok',
  };
  return {
    summary,
    zones,
    tunnels,
    ...(tunnelsError ? { tunnelsError } : {}),
  };
}

async function resolveZone(ctx, args) {
  if (typeof args.zoneId === 'string' && args.zoneId.trim()) {
    useZoneCheck(args.zoneId.trim());
    return { id: args.zoneId.trim(), name: null };
  }
  if (typeof args.zone !== 'string' || !args.zone.trim()) {
    throw new Error('zone or zoneId is required');
  }
  const name = args.zone.trim().toLowerCase();
  const result = await cf(ctx, '/zones', { name, per_page: 50 });
  const zones = Array.isArray(result.result) ? result.result.map(normalizeZone) : [];
  const zone = zones.find((z) => z.name.toLowerCase() === name) ?? zones[0];
  if (!zone) throw new Error(`zone not found: ${args.zone}`);
  return zone;
}

function useZoneCheck(value) {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(value)) throw new Error('invalid zoneId');
}

async function dnsRecords(ctx, args) {
  const zone = await resolveZone(ctx, args);
  const limit = typeof args.limit === 'number' ? Math.max(1, Math.min(500, Math.floor(args.limit))) : 100;
  const records = [];
  let total = null;
  let page = 1;
  while (records.length < limit && page <= 5) {
    const perPage = Math.min(100, limit - records.length);
    const query = { per_page: perPage, page, order: 'name', direction: 'asc' };
    if (args.type) query.type = String(args.type);
    if (args.name) query.name = String(args.name);
    const result = await cf(ctx, `/zones/${encodeURIComponent(zone.id)}/dns_records`, query);
    const batch = Array.isArray(result.result) ? result.result.map(normalizeRecord) : [];
    if (typeof result.result_info?.total_count === 'number') total = result.result_info.total_count;
    records.push(...batch);
    if (batch.length < perPage || batch.length === 0) break;
    page += 1;
  }
  return {
    zone: { id: zone.id, name: zone.name ?? String(args.zone ?? '') },
    total: total ?? records.length,
    records,
  };
}

export default {
  async activate(ctx) {
    async function tunnels(args) {
      const accountId = String(args.accountId ?? ctx.config.accountId ?? '').trim();
      if (!accountId) throw new Error('accountId is required (set it in plugin config or pass accountId)');
      return { accountId, tunnels: await listTunnels(ctx, accountId) };
    }
    return {
      tools: {
        overview: async () => await overview(ctx),
        dns_records: async (args) => await dnsRecords(ctx, args),
        tunnels: async (args) => await tunnels(args),
      },
      health: async () => {
        const result = await cf(ctx, '/user/tokens/verify');
        const status = result.result?.status ?? 'unknown';
        return status === 'active'
          ? { state: 'ok', detail: 'API token is active' }
          : { state: 'degraded', detail: `API token status: ${status}` };
      },
    };
  },
};
