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

function baseUrl(config) {
  return String(config.url ?? '').replace(/\/+$/, '');
}

function headers(ctx) {
  return { 'x-api-key': String(ctx.config.apiKey ?? ''), Accept: 'application/json' };
}

async function call(ctx, method, path, options = {}) {
  const res = await ctx.http.raw({
    url: `${baseUrl(ctx.config)}${path}`,
    method,
    headers: headers(ctx),
    ...(options.query ? { query: options.query } : {}),
    ...(options.body !== undefined ? { json: options.body } : {}),
    timeoutMs: options.timeoutMs ?? 15_000,
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Immich HTTP ${res.status} for ${path}: ${res.body.slice(0, 300)}`);
  }
  if (!res.body.trim()) return null;
  try {
    return JSON.parse(res.body);
  } catch {
    return res.body;
  }
}

async function getJson(ctx, path) {
  return call(ctx, 'GET', path, { timeoutMs: 10_000 });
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

function normalizeAdminUser(user) {
  return {
    id: String(user?.id ?? ''),
    email: String(user?.email ?? ''),
    name: String(user?.name ?? ''),
    isAdmin: user?.isAdmin === true,
    status: String(user?.status ?? ''),
    quotaSizeInBytes: numberOrNull(user?.quotaSizeInBytes),
    quotaUsageInBytes: numberOrNull(user?.quotaUsageInBytes),
    shouldChangePassword: user?.shouldChangePassword === true,
    createdAt: user?.createdAt ? String(user.createdAt) : null,
    deletedAt: user?.deletedAt ? String(user.deletedAt) : null,
  };
}

function normalizeQueue(queue) {
  const stats = queue?.statistics ?? {};
  return {
    name: String(queue?.name ?? ''),
    isPaused: queue?.isPaused === true,
    active: Number(stats.active ?? 0),
    completed: Number(stats.completed ?? 0),
    failed: Number(stats.failed ?? 0),
    delayed: Number(stats.delayed ?? 0),
    waiting: Number(stats.waiting ?? 0),
    pausedJobs: Number(stats.paused ?? 0),
  };
}

function buildUserBody(args, { requireIdentity }) {
  const body = {};
  if (requireIdentity) {
    const email = String(args.email ?? '').trim();
    const password = String(args.password ?? '');
    const name = String(args.name ?? '').trim();
    if (!email) throw new Error('email is required');
    if (!password) throw new Error('password is required');
    if (!name) throw new Error('name is required');
    body.email = email;
    body.password = password;
    body.name = name;
  } else {
    if (typeof args.email === 'string' && args.email.trim()) body.email = args.email.trim();
    if (typeof args.password === 'string' && args.password.length > 0) body.password = args.password;
    if (typeof args.name === 'string' && args.name.trim()) body.name = args.name.trim();
  }
  if (typeof args.isAdmin === 'boolean') body.isAdmin = args.isAdmin;
  if (typeof args.quotaSizeInBytes === 'number') body.quotaSizeInBytes = args.quotaSizeInBytes;
  if (typeof args.shouldChangePassword === 'boolean') body.shouldChangePassword = args.shouldChangePassword;
  return body;
}

async function adminUsers(ctx) {
  const users = await getJson(ctx, '/api/admin/users');
  const list = Array.isArray(users) ? users.map(normalizeAdminUser) : [];
  return { total: list.length, users: list };
}

async function queues(ctx) {
  const raw = await getJson(ctx, '/api/queues');
  const list = Array.isArray(raw) ? raw.map(normalizeQueue) : [];
  return {
    total: list.length,
    paused: list.filter((q) => q.isPaused).length,
    failedJobs: list.reduce((sum, q) => sum + q.failed, 0),
    queues: list,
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
        admin_users: async () => await adminUsers(ctx),
        create_user: async (args) => {
          const body = buildUserBody(args, { requireIdentity: true });
          const created = await call(ctx, 'POST', '/api/admin/users', { body });
          return { user: normalizeAdminUser(created) };
        },
        update_user: async (args) => {
          const userId = String(args.userId ?? '').trim();
          if (!userId) throw new Error('userId is required');
          const body = buildUserBody(args, { requireIdentity: false });
          if (Object.keys(body).length === 0) throw new Error('at least one field to update is required');
          const updated = await call(ctx, 'PUT', `/api/admin/users/${encodeURIComponent(userId)}`, { body });
          return { user: normalizeAdminUser(updated) };
        },
        delete_user: async (args) => {
          const userId = String(args.userId ?? '').trim();
          if (!userId) throw new Error('userId is required');
          await call(ctx, 'DELETE', `/api/admin/users/${encodeURIComponent(userId)}`, {
            body: { force: args.force === true },
          });
          return { ok: true, userId, deleted: true, force: args.force === true };
        },
        queues: async () => await queues(ctx),
        set_queue_paused: async (args) => {
          const name = String(args.name ?? '');
          if (!QUEUE_NAMES.includes(name)) throw new Error(`unknown Immich queue: ${name}`);
          const paused = args.paused !== false;
          const updated = await call(ctx, 'PUT', `/api/queues/${encodeURIComponent(name)}`, {
            body: { isPaused: paused },
          });
          return {
            ok: true,
            queue: updated && typeof updated === 'object' ? normalizeQueue(updated) : { name, isPaused: paused },
          };
        },
        run_job: async (args) => {
          const name = String(args.name ?? '');
          await call(ctx, 'POST', '/api/jobs', { body: { name } });
          return { ok: true, started: true, job: name };
        },
      },
      health: async () => {
        await getJson(ctx, '/api/server/ping');
        return { state: 'ok', detail: 'Immich API reachable' };
      },
    };
  },
};
