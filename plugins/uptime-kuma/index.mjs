const STATUS = {
  0: 'down',
  1: 'up',
  2: 'pending',
  3: 'maintenance',
};

function baseUrl(config) {
  return String(config.url ?? '').replace(/\/+$/, '');
}

function ratio(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function normalizeMonitor(monitor, group, heartbeats, uptimeList) {
  const id = Number(monitor.id);
  const beats = (heartbeats && (heartbeats[String(id)] || heartbeats[id])) || [];
  const last = Array.isArray(beats) && beats.length > 0 ? beats[beats.length - 1] : null;
  let status = 'unknown';
  if (last && Number.isInteger(Number(last.status))) status = STATUS[Number(last.status)] ?? 'unknown';
  else if (typeof monitor.status === 'string' && ['up', 'down', 'pending', 'maintenance'].includes(monitor.status)) {
    status = monitor.status;
  }
  return {
    id,
    name: String(monitor.name ?? `Monitor ${id}`),
    group: group ? String(group) : '',
    type: String(monitor.type ?? ''),
    status,
    statusCode: last && last.status !== undefined ? Number(last.status) : null,
    message: last && last.msg ? String(last.msg) : null,
    pingMs: last && typeof last.ping === 'number' ? last.ping : null,
    lastCheck: last && last.time ? String(last.time) : null,
    uptime24h: ratio(uptimeList ? uptimeList[`${id}_24`] : null),
    uptime30d: ratio(uptimeList ? uptimeList[`${id}_720`] : null),
  };
}

async function overview(ctx) {
  const base = baseUrl(ctx.config);
  const slug = encodeURIComponent(String(ctx.config.slug ?? 'status'));
  const [page, heartbeat] = await Promise.all([
    ctx.http.json({ url: `${base}/api/status-page/${slug}`, timeoutMs: 10_000 }),
    ctx.http.json({ url: `${base}/api/status-page/heartbeat/${slug}`, timeoutMs: 10_000 }),
  ]);
  const groups = Array.isArray(page?.publicGroupList) ? page.publicGroupList : [];
  const heartbeats = heartbeat?.heartbeatList ?? {};
  const uptimeList = heartbeat?.uptimeList ?? {};
  const monitors = [];
  for (const group of groups) {
    const groupName = group?.name ? String(group.name) : '';
    for (const monitor of Array.isArray(group?.monitorList) ? group.monitorList : []) {
      monitors.push(normalizeMonitor(monitor, groupName, heartbeats, uptimeList));
    }
  }
  const counts = { up: 0, down: 0, pending: 0, maintenance: 0, unknown: 0 };
  for (const monitor of monitors) counts[monitor.status] += 1;
  const overall =
    monitors.length === 0
      ? 'unknown'
      : counts.down === 0 && counts.pending === 0
        ? 'up'
        : counts.up === 0 && counts.maintenance === 0
          ? 'down'
          : 'degraded';
  const config = page?.config ?? {};
  return {
    page: {
      slug: String(config.slug ?? ctx.config.slug ?? 'status'),
      title: String(config.title ?? 'Uptime Kuma'),
      description: config.description ? String(config.description) : '',
    },
    summary: {
      monitors: monitors.length,
      up: counts.up,
      down: counts.down,
      pending: counts.pending,
      maintenance: counts.maintenance,
      unknown: counts.unknown,
      overall,
    },
    monitors,
  };
}

export default {
  async activate(ctx) {
    return {
      tools: {
        overview: async () => await overview(ctx),
        monitor: async (args) => {
          const result = await overview(ctx);
          const monitor = result.monitors.find((item) => item.id === Number(args.id));
          if (!monitor) throw new Error(`monitor not found on the public status page: ${args.id}`);
          return { page: result.page, monitor };
        },
      },
      health: async () => {
        const result = await overview(ctx);
        const s = result.summary;
        if (s.monitors === 0) return { state: 'degraded', detail: 'No monitors are published on this status page' };
        const detail = `${s.up}/${s.monitors} up, ${s.down} down, ${s.pending} pending`;
        if (s.overall === 'up') return { state: 'ok', detail };
        if (s.overall === 'down') return { state: 'down', detail };
        return { state: 'degraded', detail };
      },
    };
  },
};
