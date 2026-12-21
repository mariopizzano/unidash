function baseUrl(config) {
  return String(config.url ?? '').replace(/\/+$/, '');
}

function cookieHeader(res) {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const cookie of list) {
    const match = /(?:^|,\s*)VW_ADMIN=([^;]+)/.exec(cookie);
    if (match) return `VW_ADMIN=${match[1]}`;
  }
  return null;
}

async function adminSession(ctx) {
  const token = String(ctx.config.adminToken ?? '');
  if (!token) throw new Error('Vaultwarden admin token is not configured');
  const base = baseUrl(ctx.config);
  const login = await ctx.http.raw({
    url: `${base}/admin`,
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'text/html,application/xhtml+xml',
    },
    body: `token=${encodeURIComponent(token)}&redirect=${encodeURIComponent('/admin')}`,
    timeoutMs: 10_000,
  });
  if (login.status === 401 || login.status === 403) throw new Error('Vaultwarden rejected the admin token');
  if (login.status < 200 || login.status >= 400) throw new Error(`Vaultwarden admin login returned HTTP ${login.status}`);
  const cookie = cookieHeader(login);
  if (!cookie) throw new Error('Vaultwarden did not return an admin session cookie (is the admin panel enabled?)');
  return { base, cookie };
}

function normalizeUser(user) {
  return {
    id: String(user?.id ?? ''),
    name: String(user?.name ?? ''),
    email: String(user?.email ?? ''),
    enabled: user?.userEnabled === true ? 'yes' : 'no',
    twoFactor: user?.twoFactorEnabled === true ? 'yes' : 'no',
    premium: user?.premium === true,
    createdAt: user?.createdAt ? String(user.createdAt) : null,
    lastActive: user?.lastActive ? String(user.lastActive) : null,
  };
}

async function listUsers(ctx) {
  const { base, cookie } = await adminSession(ctx);
  const raw = await ctx.http.json({
    url: `${base}/admin/users`,
    headers: { Cookie: cookie, Accept: 'application/json' },
    timeoutMs: 10_000,
  });
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.users) ? raw.users : [];
  const users = list.map(normalizeUser);
  return {
    total: users.length,
    enabled: users.filter((u) => u.enabled === 'yes').length,
    twoFactor: users.filter((u) => u.twoFactor === 'yes').length,
    users,
  };
}

async function publicInfo(ctx) {
  const base = baseUrl(ctx.config);
  const [aliveRes, version, config] = await Promise.all([
    ctx.http.raw({ url: `${base}/alive`, timeoutMs: 10_000 }),
    ctx.http.json({ url: `${base}/api/version`, timeoutMs: 10_000 }),
    ctx.http.json({ url: `${base}/api/config`, timeoutMs: 10_000 }),
  ]);
  if (aliveRes.status < 200 || aliveRes.status >= 300) {
    throw new Error(`Vaultwarden /alive returned HTTP ${aliveRes.status}`);
  }
  let serverTime = aliveRes.body.trim();
  try {
    const parsed = JSON.parse(serverTime);
    serverTime = typeof parsed === 'string' ? parsed : serverTime;
  } catch {
    // plain text body is fine
  }
  const featureStates = config?.featureStates && typeof config.featureStates === 'object' ? config.featureStates : {};
  return {
    alive: true,
    serverTime,
    version: typeof version === 'string' ? version : String(version?.version ?? ''),
    bitwardenVersion: config?.version ? String(config.version) : '',
    serverName: config?.server?.name ? String(config.server.name) : 'Vaultwarden',
    gitHash: config?.gitHash ? String(config.gitHash) : '',
    environment: {
      api: config?.environment?.api ? String(config.environment.api) : '',
      identity: config?.environment?.identity ? String(config.environment.identity) : '',
      notifications: config?.environment?.notifications ? String(config.environment.notifications) : '',
      vault: config?.environment?.vault ? String(config.environment.vault) : '',
    },
    features: { count: Object.keys(featureStates).length, states: featureStates },
  };
}

async function overview(ctx) {
  const info = await publicInfo(ctx);
  const adminConfigured = Boolean(ctx.config.adminToken);
  let admin = { configured: adminConfigured, total: null, enabled: null, twoFactor: null, error: null };
  let users = [];
  if (adminConfigured) {
    try {
      const result = await listUsers(ctx);
      users = result.users;
      admin = { configured: true, total: result.total, enabled: result.enabled, twoFactor: result.twoFactor, error: null };
    } catch (e) {
      admin = { configured: true, total: null, enabled: null, twoFactor: null, error: e instanceof Error ? e.message : String(e) };
    }
  }
  return { ...info, admin, users };
}

export default {
  async activate(ctx) {
    return {
      tools: {
        overview: async () => await overview(ctx),
        users: async () => await listUsers(ctx),
      },
      health: async () => {
        const info = await publicInfo(ctx);
        return { state: 'ok', detail: `Vaultwarden ${info.version}`.trim() };
      },
    };
  },
};
