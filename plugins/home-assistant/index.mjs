function baseUrl(config) {
  return String(config.url ?? '').replace(/\/+$/, '');
}

function headers(ctx) {
  return { Authorization: `Bearer ${ctx.config.token}`, Accept: 'application/json' };
}

async function getJson(ctx, path) {
  return ctx.http.json({ url: `${baseUrl(ctx.config)}${path}`, headers: headers(ctx), timeoutMs: 10_000 });
}

function normalizeState(state) {
  const entityId = String(state?.entity_id ?? '');
  const attributes = state?.attributes && typeof state.attributes === 'object' ? state.attributes : {};
  return {
    entityId,
    domain: entityId.includes('.') ? entityId.slice(0, entityId.indexOf('.')) : '',
    name: attributes.friendly_name ? String(attributes.friendly_name) : entityId,
    state: String(state?.state ?? 'unknown'),
    lastChanged: state?.last_changed ? String(state.last_changed) : null,
    lastUpdated: state?.last_updated ? String(state.last_updated) : null,
  };
}

function isUnavailable(state) {
  return state.state === 'unavailable' || state.state === 'unknown';
}

async function loadStates(ctx) {
  const states = await getJson(ctx, '/api/states');
  if (!Array.isArray(states)) throw new Error('unexpected Home Assistant /api/states response');
  return states.map(normalizeState);
}

function summarize(states) {
  const domainMap = new Map();
  let unavailable = 0;
  let unknown = 0;
  for (const state of states) {
    if (state.state === 'unavailable') unavailable += 1;
    if (state.state === 'unknown') unknown += 1;
    const entry = domainMap.get(state.domain) ?? { domain: state.domain, entities: 0, unavailable: 0 };
    entry.entities += 1;
    if (isUnavailable(state)) entry.unavailable += 1;
    domainMap.set(state.domain, entry);
  }
  return {
    entities: states.length,
    available: states.length - unavailable - unknown,
    unavailable,
    unknown,
    domains: domainMap.size,
  };
}

async function overview(ctx) {
  const [config, states] = await Promise.all([getJson(ctx, '/api/config'), loadStates(ctx)]);
  const summary = summarize(states);
  const domains = [...new Set(states.map((s) => s.domain))]
    .sort()
    .map((domain) => {
      const list = states.filter((s) => s.domain === domain);
      return { domain, entities: list.length, unavailable: list.filter(isUnavailable).length };
    })
    .sort((a, b) => b.entities - a.entities);
  const attention = states
    .filter(isUnavailable)
    .slice(0, 50)
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    server: {
      locationName: String(config?.location_name ?? ''),
      version: String(config?.version ?? ''),
      timeZone: String(config?.time_zone ?? ''),
      state: String(config?.state ?? ''),
      components: Array.isArray(config?.components) ? config.components.length : 0,
      temperatureUnit: config?.unit_system?.temperature ? String(config.unit_system.temperature) : null,
    },
    summary,
    domains,
    attention,
  };
}

export default {
  async activate(ctx) {
    return {
      tools: {
        overview: async () => await overview(ctx),
        entities: async (args) => {
          const states = await loadStates(ctx);
          const domain = typeof args.domain === 'string' ? args.domain.trim() : '';
          const search = typeof args.search === 'string' ? args.search.trim().toLowerCase() : '';
          const wantedState = typeof args.state === 'string' ? args.state.trim() : '';
          const limit = typeof args.limit === 'number' ? Math.max(1, Math.min(500, Math.floor(args.limit))) : 100;
          const filtered = states.filter((state) => {
            if (domain && state.domain !== domain) return false;
            if (wantedState && state.state !== wantedState) return false;
            if (search && !state.entityId.toLowerCase().includes(search) && !state.name.toLowerCase().includes(search)) {
              return false;
            }
            return true;
          });
          return { total: filtered.length, returned: Math.min(limit, filtered.length), entities: filtered.slice(0, limit) };
        },
        entity: async (args) => {
          const entityId = String(args.entity_id ?? '');
          const raw = await getJson(ctx, `/api/states/${encodeURIComponent(entityId)}`);
          const normalized = normalizeState(raw);
          return {
            ...normalized,
            attributes: raw?.attributes && typeof raw.attributes === 'object' ? raw.attributes : {},
          };
        },
        call_service: async (args) => {
          const domain = String(args.domain ?? '');
          const service = String(args.service ?? '');
          const data = args.data && typeof args.data === 'object' && !Array.isArray(args.data) ? { ...args.data } : {};
          if (typeof args.entity_id === 'string' && args.entity_id.trim()) data.entity_id = args.entity_id.trim();
          const result = await ctx.http.json({
            url: `${baseUrl(ctx.config)}/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`,
            method: 'POST',
            headers: headers(ctx),
            json: data,
            timeoutMs: 15_000,
          });
          const changed = Array.isArray(result) ? result.map(normalizeState) : [];
          return { domain, service, changed: changed.length, states: changed.slice(0, 25) };
        },
      },
      health: async () => {
        const config = await getJson(ctx, '/api/config');
        const version = config?.version ? ` v${config.version}` : '';
        const location = config?.location_name ? ` (${config.location_name})` : '';
        return { state: 'ok', detail: `Home Assistant${version}${location}` };
      },
    };
  },
};
