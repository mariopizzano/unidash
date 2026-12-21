function baseUrl(config) {
  return String(config.url ?? '').replace(/\/+$/, '');
}

function headers(ctx) {
  const token = String(ctx.config.apiKey ?? '');
  return {
    Authorization: `MediaBrowser Token="${token.replace(/"/g, '')}"`,
    'X-Emby-Token': token,
    Accept: 'application/json',
  };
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
    throw new Error(`Jellyfin HTTP ${res.status} for ${path}: ${res.body.slice(0, 300)}`);
  }
  if (!res.body.trim()) return null;
  try {
    return JSON.parse(res.body);
  } catch {
    return res.body;
  }
}

async function getJson(ctx, path, query) {
  return call(ctx, 'GET', path, { ...(query ? { query } : {}), timeoutMs: 10_000 });
}

function normalizeSession(session) {
  const item = session?.NowPlayingItem ?? null;
  const playState = session?.PlayState ?? {};
  return {
    id: String(session?.Id ?? ''),
    user: String(session?.UserName ?? ''),
    client: String(session?.Client ?? ''),
    device: String(session?.DeviceName ?? ''),
    item: item?.Name ? String(item.Name) : '',
    itemType: item?.Type ? String(item.Type) : '',
    paused: playState.IsPaused === true,
    playMethod: playState.PlayMethod ? String(playState.PlayMethod) : '',
    lastActivity: session?.LastActivityDate ? String(session.LastActivityDate) : null,
  };
}

function normalizeUser(user) {
  const policy = user?.Policy ?? {};
  return {
    id: String(user?.Id ?? ''),
    name: String(user?.Name ?? ''),
    isAdmin: policy.IsAdministrator === true,
    isDisabled: policy.IsDisabled === true,
    lastLogin: user?.LastLoginDate ? String(user.LastLoginDate) : null,
    lastActivity: user?.LastActivityDate ? String(user.LastActivityDate) : null,
  };
}

async function loadSessions(ctx) {
  const sessions = await getJson(ctx, '/Sessions');
  if (!Array.isArray(sessions)) return [];
  return sessions.map(normalizeSession);
}

async function loadLibraries(ctx) {
  const folders = await getJson(ctx, '/Library/VirtualFolders');
  if (!Array.isArray(folders)) return [];
  return folders.map((folder) => ({
    name: String(folder?.Name ?? ''),
    collectionType: folder?.CollectionType ? String(folder.CollectionType) : '',
    locations: Array.isArray(folder?.Locations) ? folder.Locations.map(String) : [],
    itemId: folder?.ItemId ? String(folder.ItemId) : '',
  }));
}

async function listUsers(ctx) {
  const users = await getJson(ctx, '/Users');
  const list = Array.isArray(users) ? users.map(normalizeUser) : [];
  return {
    total: list.length,
    admins: list.filter((u) => u.isAdmin).length,
    disabled: list.filter((u) => u.isDisabled).length,
    users: list,
  };
}

async function resolveUser(ctx, args) {
  const userId = typeof args.userId === 'string' ? args.userId.trim() : '';
  const username = typeof args.username === 'string' ? args.username.trim() : '';
  if (!userId && !username) throw new Error('userId or username is required');
  if (userId) {
    return await getJson(ctx, `/Users/${encodeURIComponent(userId)}`);
  }
  const users = await getJson(ctx, '/Users');
  const match = (Array.isArray(users) ? users : []).find(
    (u) => String(u?.Name ?? '').toLowerCase() === username.toLowerCase(),
  );
  if (!match?.Id) throw new Error(`Jellyfin user not found: ${username}`);
  return match;
}

async function updatePolicy(ctx, user, patch) {
  if (!user?.Id) throw new Error('user has no Id');
  if (!user.Policy || typeof user.Policy !== 'object') {
    throw new Error(`Jellyfin did not return a policy for user ${user.Id}; refusing to replace it blindly`);
  }
  await call(ctx, 'POST', `/Users/${encodeURIComponent(user.Id)}/Policy`, {
    body: { ...user.Policy, ...patch },
  });
  return await getJson(ctx, `/Users/${encodeURIComponent(user.Id)}`);
}

async function overview(ctx) {
  const info = await getJson(ctx, '/System/Info');
  const [countsResult, sessionsResult, librariesResult] = await Promise.allSettled([
    getJson(ctx, '/Items/Counts'),
    loadSessions(ctx),
    loadLibraries(ctx),
  ]);
  const counts = countsResult.status === 'fulfilled' && countsResult.value ? countsResult.value : {};
  const sessions = sessionsResult.status === 'fulfilled' ? sessionsResult.value : [];
  const libraries = librariesResult.status === 'fulfilled' ? librariesResult.value : [];
  const warnings = [];
  if (countsResult.status === 'rejected') warnings.push(`counts: ${countsResult.reason?.message ?? countsResult.reason}`);
  if (sessionsResult.status === 'rejected') warnings.push(`sessions: ${sessionsResult.reason?.message ?? sessionsResult.reason}`);
  if (librariesResult.status === 'rejected') warnings.push(`libraries: ${librariesResult.reason?.message ?? librariesResult.reason}`);
  return {
    server: {
      name: String(info?.ServerName ?? ''),
      version: String(info?.Version ?? ''),
      operatingSystem: String(info?.OperatingSystem ?? ''),
      pendingRestart: info?.HasPendingRestart === true,
      updateAvailable: info?.HasUpdateAvailable === true,
      startupWarnings: Array.isArray(info?.StartupWarnings) ? info.StartupWarnings.map(String) : [],
    },
    summary: {
      movies: Number(counts?.MovieCount ?? 0),
      series: Number(counts?.SeriesCount ?? 0),
      episodes: Number(counts?.EpisodeCount ?? 0),
      songs: Number(counts?.SongCount ?? 0),
      albums: Number(counts?.AlbumCount ?? 0),
      artists: Number(counts?.ArtistCount ?? 0),
      totalItems: Number(counts?.ItemCount ?? 0),
      sessions: sessions.length,
      activeSessions: sessions.filter((s) => s.item).length,
      playing: sessions.filter((s) => s.item && !s.paused).length,
    },
    sessions,
    libraries,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

export default {
  async activate(ctx) {
    return {
      tools: {
        overview: async () => await overview(ctx),
        sessions: async () => {
          const sessions = await loadSessions(ctx);
          return {
            summary: {
              total: sessions.length,
              active: sessions.filter((s) => s.item).length,
              playing: sessions.filter((s) => s.item && !s.paused).length,
            },
            sessions,
          };
        },
        libraries: async () => {
          const libraries = await loadLibraries(ctx);
          return { total: libraries.length, libraries };
        },
        users: async () => await listUsers(ctx),
        create_user: async (args) => {
          const name = String(args.name ?? '').trim();
          if (!name) throw new Error('name is required');
          const body = { Name: name };
          if (typeof args.password === 'string' && args.password.length > 0) body.Password = args.password;
          let created = await call(ctx, 'POST', '/Users/New', { body });
          if (args.isAdmin === true && created?.Id) {
            const current = await getJson(ctx, `/Users/${encodeURIComponent(created.Id)}`);
            created = await updatePolicy(ctx, current, { IsAdministrator: true });
          }
          return { user: normalizeUser(created) };
        },
        set_password: async (args) => {
          const user = await resolveUser(ctx, args);
          const newPassword = String(args.newPassword ?? '');
          if (newPassword.length === 0) throw new Error('newPassword is required');
          await call(ctx, 'POST', '/Users/Password', {
            query: { userId: user.Id },
            body: { NewPw: newPassword },
          });
          return { ok: true, userId: String(user.Id), name: String(user.Name ?? '') };
        },
        set_user_enabled: async (args) => {
          const user = await resolveUser(ctx, args);
          const enabled = args.enabled !== false;
          const updated = await updatePolicy(ctx, user, { IsDisabled: !enabled });
          return { ok: true, user: normalizeUser(updated) };
        },
        delete_user: async (args) => {
          const user = await resolveUser(ctx, args);
          await call(ctx, 'DELETE', `/Users/${encodeURIComponent(user.Id)}`);
          return { ok: true, userId: String(user.Id), name: String(user.Name ?? ''), deleted: true };
        },
        refresh_library: async () => {
          await call(ctx, 'POST', '/Library/Refresh');
          return { ok: true, started: true };
        },
      },
      health: async () => {
        const info = await getJson(ctx, '/System/Info/Public');
        const name = info?.ServerName ? String(info.ServerName) : 'Jellyfin';
        const version = info?.Version ? ` v${info.Version}` : '';
        return { state: 'ok', detail: `${name}${version}` };
      },
    };
  },
};
