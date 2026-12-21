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

async function getJson(ctx, path, query) {
  return ctx.http.json({
    url: `${baseUrl(ctx.config)}${path}`,
    headers: headers(ctx),
    ...(query ? { query } : {}),
    timeoutMs: 10_000,
  });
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
