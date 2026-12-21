function baseUrl(config) {
  return String(config.url ?? '').replace(/\/+$/, '');
}

function headers(ctx) {
  return { 'x-api-key': String(ctx.config.apiKey ?? ''), Accept: 'application/json' };
}

async function getJson(ctx, path) {
  return ctx.http.json({ url: `${baseUrl(ctx.config)}${path}`, headers: headers(ctx), timeoutMs: 10_000 });
}

function numberOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function normalizeStats(stats) {
  const usageByUser = Array.isArray(stats?.usageByUser) ? stats.usageByUser : [];
  return {
    photos: Number(stats?.photos ?? 0),
    videos: Number(stats?.videos ?? 0),
    usageBytes: numberOrNull(stats?.usage),
    usagePhotosBytes: numberOrNull(stats?.usagePhotos),
    usageVideosBytes: numberOrNull(stats?.usageVideos),
    users: usageByUser.map((u) => ({
      userId: String(u?.userId ?? ''),
      name: String(u?.userName ?? ''),
      photos: Number(u?.photos ?? 0),
      videos: Number(u?.videos ?? 0),
      usageBytes: numberOrNull(u?.usage),
    })),
  };
}

function normalizeStorage(storage) {
  if (!storage || typeof storage !== 'object') return null;
  const pct = numberOrNull(storage.diskUsagePercentage);
  const ratio = pct === null ? null : pct > 1 ? pct / 100 : pct;
  return {
    diskSizeRaw: numberOrNull(storage.diskSizeRaw),
    diskUseRaw: numberOrNull(storage.diskUseRaw),
    diskAvailableRaw: numberOrNull(storage.diskAvailableRaw),
    diskUsageRatio: ratio,
  };
}

function normalizeUser(user) {
  return {
    id: String(user?.id ?? ''),
    name: String(user?.name ?? ''),
    email: String(user?.email ?? ''),
    isAdmin: user?.isAdmin === true,
    status: String(user?.status ?? ''),
  };
}

async function overview(ctx) {
  const [aboutResult, statsResult, storageResult] = await Promise.allSettled([
    getJson(ctx, '/api/server/about'),
    getJson(ctx, '/api/server/statistics'),
    getJson(ctx, '/api/server/storage'),
  ]);
  if (aboutResult.status === 'rejected' && statsResult.status === 'rejected') {
    throw aboutResult.reason instanceof Error ? aboutResult.reason : new Error(String(aboutResult.reason));
  }
  const warnings = [];
  if (aboutResult.status === 'rejected') warnings.push(`about: ${aboutResult.reason?.message ?? aboutResult.reason}`);
  if (statsResult.status === 'rejected') warnings.push(`statistics: ${statsResult.reason?.message ?? statsResult.reason}`);
  if (storageResult.status === 'rejected') warnings.push(`storage: ${storageResult.reason?.message ?? storageResult.reason}`);
  const about = aboutResult.status === 'fulfilled' ? aboutResult.value : {};
  const stats = statsResult.status === 'fulfilled' ? normalizeStats(statsResult.value) : normalizeStats({});
  const storage = storageResult.status === 'fulfilled' ? normalizeStorage(storageResult.value) : null;
  const totalAssets = stats.photos + stats.videos;
  return {
    server: {
      version: String(about?.version ?? ''),
      repository: String(about?.repository ?? ''),
      sourceRef: String(about?.sourceRef ?? ''),
    },
    summary: {
      photos: stats.photos,
      videos: stats.videos,
      assets: totalAssets,
      usageBytes: stats.usageBytes,
      usagePhotosBytes: stats.usagePhotosBytes,
      usageVideosBytes: stats.usageVideosBytes,
      users: stats.users.length,
      diskUsageRatio: storage?.diskUsageRatio ?? null,
      diskUsedBytes: storage?.diskUseRaw ?? null,
      diskSizeBytes: storage?.diskSizeRaw ?? null,
      diskAvailableBytes: storage?.diskAvailableRaw ?? null,
    },
    users: stats.users,
    storage,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

export default {
  async activate(ctx) {
    return {
      tools: {
        overview: async () => await overview(ctx),
        statistics: async () => {
          const stats = normalizeStats(await getJson(ctx, '/api/server/statistics'));
          return { ...stats, assets: stats.photos + stats.videos };
        },
        users: async () => {
          const users = await getJson(ctx, '/api/users');
          return { total: Array.isArray(users) ? users.length : 0, users: Array.isArray(users) ? users.map(normalizeUser) : [] };
        },
      },
      health: async () => {
        await getJson(ctx, '/api/server/ping');
        return { state: 'ok', detail: 'Immich API reachable' };
      },
    };
  },
};
