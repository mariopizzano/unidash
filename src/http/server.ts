import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import type { AppContext } from './context.js';
import type { BackupState, Resource, Snapshot } from '../core/types.js';
import { isGuest } from '../core/types.js';
import { errorMessage } from '../core/errors.js';
import { ActionError } from '../core/actions.js';
import { AuthService } from '../core/auth.js';
import { ConsoleHub, type ConsoleTarget } from '../core/console.js';
import { NpmError, NpmService } from '../core/npm.js';
import { PluginError } from '../core/plugins/types.js';
import { PluginService } from '../core/plugins/service.js';
import { McpAccessControl } from '../core/mcp-access.js';
import { WebSocketServer } from 'ws';
import { buildRetentionReport } from '../core/retention.js';
import {
  RequestError,
  parseConfirmBody,
  parseConsoleTicketBody,
  parseCreateAction,
  parseCreateJob,
  parsePbsS3Body,
} from './parse.js';
import { sendJson } from './respond.js';
import { createMcpHandler } from '../mcp/protocol.js';

type Handler = (
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  params: Record<string, string>,
) => Promise<void> | void;

interface Route {
  method: string;
  path: string;
  handler: Handler;
}

const EMPTY_BACKUP: BackupState = { state: 'missing', domains: [], sources: [], newestAt: null };

/** The built UI imports Google Fonts; scripts stay local, inline theme bootstrap is allowed. */
const UI_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

/**
 * Framework-free HTTP server. The number of endpoints is small enough that a
 * router is cheaper than a framework; if the surface grows, only this file is
 * replaced and handlers stay the same.
 */
export function createServer(ctx: AppContext): http.Server {
  const uiDir = resolve(ctx.uiDir ?? join(process.cwd(), 'ui', 'dist'));
  const auth = new AuthService(ctx.config.auth, ctx.audit, ctx.log);
  const pveProvider = ctx.config.providers.find((p) => p.type === 'pve');
  const consoleHub = new ConsoleHub(
    ctx.config.console,
    ctx.audit,
    ctx.log,
    Date.now,
    pveProvider
      ? {
          url: pveProvider.url,
          insecureTls: pveProvider.insecureTls,
          ...(pveProvider.caFile ? { caFile: pveProvider.caFile } : {}),
        }
      : undefined,
  );
  const npm = new NpmService(
    ctx.config.npm,
    ctx.config.features?.npmWrite === true,
    ctx.audit,
    ctx.log,
  );
  const plugins: PluginService =
    ctx.plugins ??
    new PluginService({
      dataDir: ctx.config.server.dataDir,
      ...(ctx.config.plugins?.registryUrl ? { registryUrl: ctx.config.plugins.registryUrl } : {}),
      audit: ctx.audit,
      log: ctx.log,
      env: process.env,
    });
  if (!ctx.plugins) void plugins.init().catch((e: unknown) => ctx.log.warn('plugin.init.failed', { error: e }));
  const mcpAccess = new McpAccessControl({
    dataDir: ctx.config.server.dataDir,
    mcpEnabled: Boolean(ctx.config.mcp?.token),
    allowWriteConfigured: ctx.config.mcp?.allowWrite === true,
    audit: ctx.audit,
    log: ctx.log,
  });
  const mcp = createMcpHandler({ ctx, plugins, mcpAccess, npm, consoleHub, auth });

  function actorFor(req: IncomingMessage): string {
    const session = auth.sessionFromCookie(req.headers.cookie);
    return session?.username ?? 'web';
  }

  const routes: Route[] = [
    { method: 'GET', path: '/', handler: handleRoot },
    { method: 'GET', path: '/health', handler: handleHealth },
    { method: 'GET', path: '/api/v1/auth/me', handler: handleAuthMe },
    { method: 'POST', path: '/api/v1/auth/login', handler: handleLogin },
    { method: 'POST', path: '/api/v1/auth/logout', handler: handleLogout },
    { method: 'POST', path: '/api/v1/auth/verify', handler: handleAuthVerify },
    { method: 'POST', path: '/api/v1/console/ticket', handler: handleConsoleTicket },
    { method: 'GET', path: '/api/v1/npm/status', handler: handleNpmStatus },
    { method: 'GET', path: '/api/v1/npm/:kind', handler: handleNpmList },
    { method: 'POST', path: '/api/v1/npm/:kind', handler: handleNpmCreate },
    { method: 'GET', path: '/api/v1/npm/:kind/:id', handler: handleNpmGet },
    { method: 'PUT', path: '/api/v1/npm/:kind/:id', handler: handleNpmUpdate },
    { method: 'DELETE', path: '/api/v1/npm/:kind/:id', handler: handleNpmDelete },
    { method: 'POST', path: '/api/v1/npm/certificates/:id/renew', handler: handleNpmRenew },
    { method: 'GET', path: '/api/v1/pbs/overview', handler: handlePbsOverview },
    { method: 'GET', path: '/api/v1/pbs/s3', handler: handlePbsS3List },
    { method: 'POST', path: '/api/v1/pbs/s3', handler: handlePbsS3Create },
    { method: 'PUT', path: '/api/v1/pbs/s3/:id', handler: handlePbsS3Update },
    { method: 'DELETE', path: '/api/v1/pbs/s3/:id', handler: handlePbsS3Delete },
    { method: 'GET', path: '/api/v1/pbs/s3/:id/buckets', handler: handlePbsS3Buckets },
    { method: 'GET', path: '/api/v1/snapshot', handler: handleSnapshot },
    { method: 'GET', path: '/api/v1/sources', handler: handleSources },
    { method: 'GET', path: '/api/v1/inventory', handler: handleInventory },
    { method: 'GET', path: '/api/v1/coverage', handler: handleCoverage },
    { method: 'GET', path: '/api/v1/tasks', handler: handleTasks },
    { method: 'GET', path: '/api/v1/tasks', handler: handleTasks },
    { method: 'GET', path: '/api/v1/tasks/:id/log', handler: handleTaskLog },
    { method: 'POST', path: '/api/v1/tasks/:id/stop', handler: handleTaskStop },
    { method: 'GET', path: '/api/v1/snapshots', handler: handleSnapshots },
    { method: 'GET', path: '/api/v1/pve/templates', handler: handlePveTemplates },
    { method: 'GET', path: '/api/v1/findings', handler: handleFindings },
    { method: 'GET', path: '/api/v1/audit', handler: handleAudit },
    { method: 'GET', path: '/api/v1/events', handler: handleEvents },
    { method: 'GET', path: '/api/v1/capabilities', handler: handleCapabilities },
    { method: 'GET', path: '/api/v1/actions', handler: handleListActions },
    { method: 'POST', path: '/api/v1/actions', handler: handleCreateAction },
    { method: 'GET', path: '/api/v1/actions/:id', handler: handleGetAction },
    { method: 'POST', path: '/api/v1/actions/:id/confirm', handler: handleConfirmAction },
    { method: 'GET', path: '/api/v1/jobs', handler: handleListJobs },
    { method: 'POST', path: '/api/v1/jobs', handler: handleCreateJob },
    { method: 'GET', path: '/api/v1/jobs/:id', handler: handleGetJob },
    { method: 'POST', path: '/api/v1/jobs/:id/confirm', handler: handleConfirmJob },
    { method: 'GET', path: '/api/v1/orphans', handler: handleOrphans },
    { method: 'GET', path: '/api/v1/retention', handler: handleRetention },
    { method: 'GET', path: '/api/v1/alerts', handler: handleAlerts },
    { method: 'GET', path: '/api/v1/mcp/status', handler: handleMcpStatus },
    { method: 'POST', path: '/api/v1/mcp/safe-mode', handler: handleMcpSafeMode },
    { method: 'GET', path: '/api/v1/plugins', handler: handlePluginsList },
    { method: 'POST', path: '/api/v1/plugins/registry/refresh', handler: handlePluginsRefresh },
    { method: 'POST', path: '/api/v1/plugins/install', handler: handlePluginInstall },
    { method: 'POST', path: '/api/v1/plugins/uninstall', handler: handlePluginUninstall },
    { method: 'POST', path: '/api/v1/plugins/:id/config', handler: handlePluginConfig },
    { method: 'POST', path: '/api/v1/plugins/:id/tools/:tool', handler: handlePluginTool },
  ];

  async function handleRoot(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    if (await serveUi(req, res, url)) return;
    sendHtml(res, 200, servicePage());
  }

  /**
   * Serves the built React app when ui/dist exists. API paths are never
   * handled here; unknown non-API navigation paths fall back to index.html.
   */
  async function serveUi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    if ((req.method ?? 'GET') !== 'GET') return false;
    const pathname = safeDecode(url.pathname);
    if (pathname === null) return false;
    if (
      pathname === '/api' ||
      pathname.startsWith('/api/') ||
      pathname === '/health' ||
      pathname.startsWith('/health/')
    ) {
      return false;
    }

    if (pathname === '/' || pathname === '/index.html') {
      return sendUiFile(res, join(uiDir, 'index.html'), true);
    }

    const candidate = resolve(uiDir, pathname.replace(/^\/+/, ''));
    if (candidate !== uiDir && !candidate.startsWith(`${uiDir}${sep}`)) return false;
    if (await isFile(candidate)) return sendUiFile(res, candidate, false);

    // SPA fallback for navigation paths, but not for missing assets.
    if (!extname(pathname)) return sendUiFile(res, join(uiDir, 'index.html'), true);
    return false;
  }

  function featuresPayload() {
    return (
      ctx.config.features ?? {
        shell: false,
        hostShell: false,
        guestAdmin: false,
        npmWrite: false,
        pbsAdmin: false,
      }
    );
  }

  async function handleAuthMe(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const session = auth.sessionFromCookie(req.headers.cookie);
    const enabled = auth.enabled;
    sendJson(req, res, 200, {
      enabled,
      authenticated: enabled ? Boolean(session) : true,
      ...(session
        ? {
            username: session.username,
            csrfToken: session.csrfToken,
            expiresAt: new Date(session.expiresAt).toISOString(),
          }
        : enabled
          ? {}
          : { username: 'anonymous', csrfToken: null }),
      totpRequired: auth.totpRequired,
      features: featuresPayload(),
    });
  }

  async function handleLogin(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = parseLoginBody(await readJsonBody(req));
    const ip = auth.clientIp(req.socket.remoteAddress, req.headers['x-forwarded-for']);
    const result = await auth.login(body.username, body.password, body.totp, ip);
    if (!result.ok || !result.session) {
      if (result.retryAfterSeconds !== undefined) {
        res.setHeader('Retry-After', String(result.retryAfterSeconds));
      }
      sendJson(req, res, result.status, { error: result.error ?? 'login failed' });
      return;
    }
    if (result.cookie) res.setHeader('Set-Cookie', result.cookie);
    sendJson(req, res, 200, {
      ok: true,
      user: result.session.username,
      csrfToken: result.session.csrfToken,
      expiresAt: new Date(result.session.expiresAt).toISOString(),
    });
  }

  async function handleLogout(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const ip = auth.clientIp(req.socket.remoteAddress, req.headers['x-forwarded-for']);
    await auth.logout(req.headers.cookie, ip);
    res.setHeader('Set-Cookie', auth.clearCookieHeader());
    sendJson(req, res, 200, { ok: true });
  }

  async function handleAuthVerify(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const session = auth.sessionFromCookie(req.headers.cookie);
    if (!session) {
      throw new RequestError(401, 'authentication required');
    }
    const body = parseReauthBody(await readJsonBody(req));
    const ip = auth.clientIp(req.socket.remoteAddress, req.headers['x-forwarded-for']);
    const result = await auth.reauthenticate(session, body.password, body.totp, ip);
    if (!result.ok) {
      if (result.retryAfterSeconds !== undefined) {
        res.setHeader('Retry-After', String(result.retryAfterSeconds));
      }
      sendJson(req, res, result.status, { error: result.error ?? 'verification failed' });
      return;
    }
    sendJson(req, res, 200, { ok: true });
  }

  async function handleNpmStatus(req: IncomingMessage, res: ServerResponse): Promise<void> {
    sendJson(req, res, 200, npm.status());
  }

  async function handleNpmList(
    req: IncomingMessage,
    res: ServerResponse,
    _url: URL,
    params: Record<string, string>,
  ): Promise<void> {
    const kind = params.kind ?? '';
    sendJson(req, res, 200, { kind, items: await npm.list(kind) });
  }

  async function handleNpmGet(
    req: IncomingMessage,
    res: ServerResponse,
    _url: URL,
    params: Record<string, string>,
  ): Promise<void> {
    const kind = params.kind ?? '';
    const item = await npm.get(kind, params.id ?? '');
    sendJson(req, res, 200, { kind, item });
  }

  async function handleNpmCreate(
    req: IncomingMessage,
    res: ServerResponse,
    _url: URL,
    params: Record<string, string>,
  ): Promise<void> {
    const kind = params.kind ?? '';
    const body = await readJsonBody(req, 128 * 1024);
    const item = await npm.create(kind, body);
    sendJson(req, res, 200, { kind, item });
  }

  async function handleNpmUpdate(
    req: IncomingMessage,
    res: ServerResponse,
    _url: URL,
    params: Record<string, string>,
  ): Promise<void> {
    const kind = params.kind ?? '';
    const body = await readJsonBody(req, 128 * 1024);
    const item = await npm.update(kind, params.id ?? '', body);
    sendJson(req, res, 200, { kind, item });
  }

  async function handleNpmDelete(
    req: IncomingMessage,
    res: ServerResponse,
    _url: URL,
    params: Record<string, string>,
  ): Promise<void> {
    const kind = params.kind ?? '';
    const result = await npm.remove(kind, params.id ?? '');
    sendJson(req, res, 200, { ok: true, kind, result });
  }

  async function handleNpmRenew(
    req: IncomingMessage,
    res: ServerResponse,
    _url: URL,
    params: Record<string, string>,
  ): Promise<void> {
    const result = await npm.renewCertificate(params.id ?? '');
    sendJson(req, res, 200, { ok: true, result });
  }

  async function handlePbsOverview(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> {
    const source = url.searchParams.get('source') ?? undefined;
    sendJson(req, res, 200, await ctx.actions.pbsOverview(source));
  }

  function requireSource(url: URL): string {
    const source = url.searchParams.get('source');
    if (!source) throw new RequestError(400, 'source query parameter is required');
    return source;
  }

  async function handlePbsS3List(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> {
    const source = requireSource(url);
    sendJson(req, res, 200, { source, endpoints: await ctx.actions.listPbsS3(source) });
  }

  async function handlePbsS3Create(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> {
    const source = requireSource(url);
    const body = parsePbsS3Body(await readJsonBody(req, 64 * 1024), 'create');
    const endpoint = await ctx.actions.createPbsS3(source, body);
    sendJson(req, res, 201, { endpoint });
  }

  async function handlePbsS3Update(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    params: Record<string, string>,
  ): Promise<void> {
    const source = requireSource(url);
    const id = params.id ?? '';
    const body = parsePbsS3Body(await readJsonBody(req, 64 * 1024), 'update');
    const endpoint = await ctx.actions.updatePbsS3(source, id, body);
    sendJson(req, res, 200, { endpoint });
  }

  async function handlePbsS3Delete(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    params: Record<string, string>,
  ): Promise<void> {
    const source = requireSource(url);
    await ctx.actions.deletePbsS3(source, params.id ?? '');
    sendJson(req, res, 200, { ok: true });
  }

  async function handlePbsS3Buckets(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    params: Record<string, string>,
  ): Promise<void> {
    const source = requireSource(url);
    const buckets = await ctx.actions.listPbsBuckets(source, params.id ?? '');
    sendJson(req, res, 200, { source, id: params.id ?? '', buckets });
  }

  async function handleConsoleTicket(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const session = auth.sessionFromCookie(req.headers.cookie);
    if (!session) throw new RequestError(401, 'authentication required');
    const body = parseConsoleTicketBody(await readJsonBody(req));
    const ip = auth.clientIp(req.socket.remoteAddress, req.headers['x-forwarded-for']);
    const features = featuresPayload();
    if (!features.shell) {
      throw new RequestError(403, 'shell is disabled (UNIDASH_ENABLE_SHELL)');
    }
    if (body.kind === 'node' && !features.hostShell) {
      throw new RequestError(403, 'node shell is disabled (UNIDASH_ENABLE_HOST_SHELL)');
    }
    if (!auth.shellAllowed(ip)) {
      throw new RequestError(403, `shell is not allowed from ${ip}`);
    }
    if (!consoleHub.available()) {
      throw new RequestError(422, 'console SSH is not configured');
    }
    const snapshot = ctx.aggregator.current;
    const source = snapshot?.health[body.sourceId];
    if (source && source.type !== 'pve') {
      throw new RequestError(422, `console source must be a PVE instance: ${body.sourceId}`);
    }
    if (body.kind === 'ct' && body.vmid === undefined) {
      throw new RequestError(400, 'vmid is required for a container console');
    }
    if (body.kind === 'vm' && (body.vmid === undefined || !body.node)) {
      throw new RequestError(400, 'vmid and node are required for a VM console');
    }
    const reauth = await auth.reauthenticate(session, body.password, body.totp, ip);
    if (!reauth.ok) {
      if (reauth.retryAfterSeconds !== undefined) {
        res.setHeader('Retry-After', String(reauth.retryAfterSeconds));
      }
      sendJson(req, res, reauth.status, { error: reauth.error ?? 'verification failed' });
      return;
    }
    const target: ConsoleTarget =
      body.kind === 'vm'
        ? { kind: 'vm', sourceId: body.sourceId, vmid: body.vmid, node: body.node }
        : body.kind === 'ct'
          ? { kind: 'ct', sourceId: body.sourceId, vmid: body.vmid }
          : { kind: 'node', sourceId: body.sourceId };
    const created = await consoleHub.createTicket(target, session.username, ip);
    sendJson(req, res, 200, {
      token: created.token,
      ...(created.vncPassword !== undefined ? { vncPassword: created.vncPassword } : {}),
      wsPath: `/ws/console?token=${encodeURIComponent(created.token)}`,
    });
  }

  async function snapshotOrRefresh(): Promise<Snapshot> {
    return ctx.aggregator.current ?? (await ctx.aggregator.refresh());
  }

  async function handleHealth(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const snap = ctx.aggregator.current;
    const health = snap?.health ?? {};
    const list = Object.values(health);
    const requiredDown = list.some((h) => h.required && h.state === 'down');
    const anyDown = list.some((h) => h.state === 'down');
    const anyDegraded = list.some((h) => h.state === 'degraded');
    const partial = snap?.partial ?? false;

    const status = !snap
      ? 'starting'
      : requiredDown
        ? 'down'
        : anyDown || anyDegraded || partial
          ? 'degraded'
          : 'ok';

    sendJson(req, res, requiredDown ? 503 : 200, {
      status,
      uptimeSeconds: Math.round((Date.now() - ctx.startedAt) / 1000),
      lastSnapshot: snap?.generatedAt ?? null,
      partial,
      providers: health,
    });
  }

  async function handleSnapshot(req: IncomingMessage, res: ServerResponse): Promise<void> {
    sendJson(req, res, 200, await snapshotOrRefresh());
  }

  async function handleSources(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const snap = await snapshotOrRefresh();
    const capabilities = await ctx.actions.capabilities();
    const capabilitiesById = new Map(capabilities.map((c) => [c.source, c]));
    sendJson(req, res, 200, {
      generatedAt: snap.generatedAt,
      schemaVersion: snap.schemaVersion,
      sources: Object.values(snap.health).map((h) => ({
        id: h.source,
        type: h.type,
        state: h.state,
        configured: h.configured,
        required: h.required,
        detail: h.detail,
        ...(h.version ? { version: h.version } : {}),
        ...(h.latencyMs !== undefined ? { latencyMs: h.latencyMs } : {}),
        checkedAt: h.checkedAt,
        ...(h.lastOkAt ? { lastOkAt: h.lastOkAt } : {}),
        stale: h.stale,
        ...(h.ageSeconds !== undefined ? { ageSeconds: h.ageSeconds } : {}),
        capabilities: capabilitiesById.get(h.source) ?? null,
      })),
    });
  }

  async function handleInventory(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const snap = await snapshotOrRefresh();
    sendJson(req, res, 200, {
      generatedAt: snap.generatedAt,
      stats: snap.stats,
      resources: snap.resources,
    });
  }

  async function handleCoverage(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const snap = await snapshotOrRefresh();
    const guests = snap.resources.filter((g) => isGuest(g) && !g.template).map((g: Resource) => ({
      uid: g.uid,
      source: g.source,
      vmid: g.vmid,
      name: g.name,
      kind: g.kind,
      status: g.status,
      backup: g.backup ?? EMPTY_BACKUP,
      role: g.overlay?.role,
    }));

    sendJson(req, res, 200, {
      generatedAt: snap.generatedAt,
      total: guests.length,
      ...snap.stats.coverage,
      guests,
    });
  }

  async function handleTasks(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const snap = await snapshotOrRefresh();
    sendJson(req, res, 200, { generatedAt: snap.generatedAt, tasks: snap.tasks });
  }

  async function handlePveTemplates(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> {
    const source = url.searchParams.get('source');
    if (!source) throw new RequestError(400, 'source query parameter is required');
    const node = url.searchParams.get('node') ?? undefined;
    const templates = await ctx.actions.listTemplates(source, node);
    sendJson(req, res, 200, { source, node: node ?? null, templates });
  }

  async function handleSnapshots(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> {
    const uid = url.searchParams.get('uid');
    if (!uid) throw new RequestError(400, 'uid query parameter is required');
    const snapshots = await ctx.actions.listGuestSnapshots(uid);
    sendJson(req, res, 200, { uid, snapshots });
  }

  async function handleTaskLog(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    params: Record<string, string>,
  ): Promise<void> {
    const source = url.searchParams.get('source');
    if (!source) throw new RequestError(400, 'source query parameter is required');
    const node = url.searchParams.get('node') ?? undefined;
    const lines = await ctx.actions.taskLog(source, params.id ?? '', node);
    sendJson(req, res, 200, { source, taskId: params.id, lines });
  }

  async function handleTaskStop(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    params: Record<string, string>,
  ): Promise<void> {
    const source = url.searchParams.get('source');
    if (!source) throw new RequestError(400, 'source query parameter is required');
    const node = url.searchParams.get('node') ?? undefined;
    await ctx.actions.stopTask(source, params.id ?? '', node);
    sendJson(req, res, 200, { ok: true });
  }

  async function handleFindings(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const snap = await snapshotOrRefresh();
    sendJson(req, res, 200, { generatedAt: snap.generatedAt, findings: snap.findings });
  }

  async function handleAudit(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const limit = Math.min(Number(url.searchParams.get('limit') ?? 50) || 50, 500);
    sendJson(req, res, 200, { events: await ctx.audit.tail(limit) });
  }

  async function handleCapabilities(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const sources = await ctx.actions.capabilities();
    sendJson(req, res, 200, {
      generatedAt: new Date().toISOString(),
      sources,
    });
  }

  async function handleListActions(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> {
    const limit = Math.min(Number(url.searchParams.get('limit') ?? 50) || 50, 200);
    sendJson(req, res, 200, { actions: ctx.actions.list(limit) });
  }

  async function handleCreateAction(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readJsonBody(req);
    const created = await ctx.actions.create(parseCreateAction(body));
    sendJson(req, res, 201, created);
  }

  async function handleGetAction(
    req: IncomingMessage,
    res: ServerResponse,
    _url: URL,
    params: Record<string, string>,
  ): Promise<void> {
    const action = ctx.actions.get(params.id ?? '');
    if (!action) throw new RequestError(404, 'action not found');
    sendJson(req, res, 200, { action });
  }

  async function handleConfirmAction(
    req: IncomingMessage,
    res: ServerResponse,
    _url: URL,
    params: Record<string, string>,
  ): Promise<void> {
    const body = await readJsonBody(req);
    const token = parseConfirmBody(body);
    const action = await ctx.actions.confirm(params.id ?? '', token);
    sendJson(req, res, 200, { action });
  }

  async function handleListJobs(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> {
    const limit = Math.min(Number(url.searchParams.get('limit') ?? 50) || 50, 200);
    sendJson(req, res, 200, { jobs: ctx.jobs.list(limit) });
  }

  async function handleCreateJob(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readJsonBody(req);
    const created = await ctx.jobs.create(parseCreateJob(body));
    sendJson(req, res, 201, created);
  }

  async function handleGetJob(
    req: IncomingMessage,
    res: ServerResponse,
    _url: URL,
    params: Record<string, string>,
  ): Promise<void> {
    const job = ctx.jobs.get(params.id ?? '');
    if (!job) throw new RequestError(404, 'job not found');
    sendJson(req, res, 200, { job });
  }

  async function handleConfirmJob(
    req: IncomingMessage,
    res: ServerResponse,
    _url: URL,
    params: Record<string, string>,
  ): Promise<void> {
    const body = await readJsonBody(req);
    const token = parseConfirmBody(body);
    const job = await ctx.jobs.confirm(params.id ?? '', token);
    sendJson(req, res, 200, { job });
  }

  async function handleOrphans(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const snap = await snapshotOrRefresh();
    sendJson(req, res, 200, {
      generatedAt: snap.generatedAt,
      orphans: snap.orphans,
    });
  }

  async function handleRetention(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const snap = await snapshotOrRefresh();
    sendJson(req, res, 200, buildRetentionReport(snap, ctx.config.coverage));
  }

  async function handleAlerts(req: IncomingMessage, res: ServerResponse): Promise<void> {
    sendJson(req, res, 200, ctx.alerts.status());
  }

  async function handleMcpStatus(req: IncomingMessage, res: ServerResponse): Promise<void> {
    sendJson(req, res, 200, mcpAccess.state());
  }

  async function handleMcpSafeMode(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = asObject(await readJsonBody(req));
    if (typeof body.enabled !== 'boolean') throw new RequestError(400, 'enabled must be a boolean');
    sendJson(req, res, 200, await mcpAccess.setSafeMode(body.enabled, actorFor(req)));
  }

  async function handlePluginsList(req: IncomingMessage, res: ServerResponse): Promise<void> {
    sendJson(req, res, 200, await plugins.list());
  }

  async function handlePluginsRefresh(req: IncomingMessage, res: ServerResponse): Promise<void> {
    sendJson(req, res, 200, await plugins.refreshRegistry(actorFor(req)));
  }

  async function handlePluginInstall(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = asObject(await readJsonBody(req));
    const id = typeof body.id === 'string' ? body.id : '';
    if (!id) throw new RequestError(400, 'id is required');
    sendJson(req, res, 200, await plugins.install(id, actorFor(req)));
  }

  async function handlePluginUninstall(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = asObject(await readJsonBody(req));
    const id = typeof body.id === 'string' ? body.id : '';
    if (!id) throw new RequestError(400, 'id is required');
    sendJson(req, res, 200, await plugins.uninstall(id, actorFor(req)));
  }

  async function handlePluginConfig(
    req: IncomingMessage,
    res: ServerResponse,
    _url: URL,
    params: Record<string, string>,
  ): Promise<void> {
    const body = asObject(await readJsonBody(req, 64 * 1024));
    if (typeof body.config !== 'object' || body.config === null || Array.isArray(body.config)) {
      throw new RequestError(400, 'config must be a JSON object');
    }
    sendJson(req, res, 200, await plugins.setConfig(params.id ?? '', body.config, actorFor(req)));
  }

  async function handlePluginTool(
    req: IncomingMessage,
    res: ServerResponse,
    _url: URL,
    params: Record<string, string>,
  ): Promise<void> {
    const body = await readJsonBody(req, 256 * 1024);
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new RequestError(400, 'tool arguments must be a JSON object');
    }
    const result = await plugins.callTool(params.id ?? '', params.tool ?? '', body, {
      actor: actorFor(req),
    });
    sendJson(req, res, 200, { ok: true, result });
  }

  function handleEvents(req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
    });
    res.write(': connected\n\n');

    let writing = false;
    let pending: Snapshot | null = null;

    const flush = (): void => {
      if (writing || !pending || res.writableEnded) return;
      const snapshot = pending;
      pending = null;
      writing = true;
      const ok = res.write(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`);
      if (ok) {
        writing = false;
        flush();
        return;
      }
      res.once('drain', () => {
        writing = false;
        flush();
      });
    };

    const send = (snapshot: Snapshot): void => {
      pending = snapshot;
      flush();
    };

    const current = ctx.aggregator.current;
    if (current) send(current);

    const unsubscribe = ctx.bus.onSnapshot(send);

    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n');
    }, 15_000);
    heartbeat.unref();

    const close = (): void => {
      clearInterval(heartbeat);
      unsubscribe();
      if (!res.writableEnded) res.end();
    };
    req.on('close', close);
    req.on('error', close);
  }

  const server = http.createServer((req, res) => {
    const started = Date.now();
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    // MCP Streamable HTTP endpoint: dedicated bearer auth, not the web session.
    if (url.pathname === '/mcp') {
      void mcp(req, res, url);
      return;
    }

    const pathRoutes = routes
      .map((route) => ({ route, params: matchPath(route.path, url.pathname) }))
      .filter((m): m is { route: Route; params: Record<string, string> } => m.params !== null);

    if (pathRoutes.length === 0) {
      if (method === 'GET') {
        void serveUi(req, res, url)
          .then((served) => {
            if (!served) sendJson(req, res, 404, { error: 'not found', path: url.pathname });
          })
          .catch((e: unknown) => {
            ctx.log.error('static request failed', { path: url.pathname, error: e });
            if (!res.headersSent) sendJson(req, res, 500, { error: errorMessage(e) });
          });
        return;
      }
      sendJson(req, res, 404, { error: 'not found', path: url.pathname });
      return;
    }

    const matched = pathRoutes.find((m) => m.route.method === method);
    if (!matched) {
      const allow = Array.from(new Set(pathRoutes.map((m) => m.route.method))).join(', ');
      res.writeHead(405, { Allow: allow, 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'method not allowed', path: url.pathname, method }));
      return;
    }

    const isApi = url.pathname === '/api' || url.pathname.startsWith('/api/');
    const authPublic =
      url.pathname === '/api/v1/auth/me' || url.pathname === '/api/v1/auth/login';
    if (auth.enabled && isApi && !authPublic) {
      const session = auth.sessionFromCookie(req.headers.cookie);
      if (!session) {
        sendJson(req, res, 401, { error: 'authentication required' });
        return;
      }
      const mutating =
        method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
      if (mutating && !auth.csrfValid(session, req.headers['x-csrf-token'])) {
        sendJson(req, res, 403, { error: 'invalid CSRF token' });
        return;
      }
    }

    void (async () => {
      try {
        await matched.route.handler(req, res, url, matched.params);
      } catch (e) {
        if (e instanceof ActionError) {
          if (!res.headersSent) {
            sendJson(req, res, e.status, {
              error: e.message,
              ...(e.details && typeof e.details === 'object' ? e.details : {}),
            });
          } else if (!res.writableEnded) {
            res.end();
          }
          return;
        }
        if (e instanceof NpmError) {
          if (!res.headersSent) sendJson(req, res, e.status, { error: e.message });
          else if (!res.writableEnded) res.end();
          return;
        }
        if (e instanceof PluginError) {
          if (!res.headersSent) sendJson(req, res, e.status, { error: e.message });
          else if (!res.writableEnded) res.end();
          return;
        }
        if (e instanceof RequestError) {
          if (!res.headersSent) sendJson(req, res, e.status, { error: e.message });
          else if (!res.writableEnded) res.end();
          return;
        }
        ctx.log.error('request failed', { path: url.pathname, error: e });
        if (!res.headersSent) sendJson(req, res, 500, { error: errorMessage(e) });
        else if (!res.writableEnded) res.end();
      }
    })().finally(() => {
      ctx.log.debug('request', {
        method,
        path: url.pathname,
        ms: Date.now() - started,
      });
    });
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      if (url.pathname !== '/ws/console') {
        socket.destroy();
        return;
      }
      const origin = req.headers.origin;
      if (origin) {
        let originHost = '';
        try {
          originHost = new URL(origin).host;
        } catch {
          originHost = '';
        }
        if (originHost !== (req.headers.host ?? '')) {
          socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
      }
      const token = url.searchParams.get('token') ?? '';
      const ticket = consoleHub.consumeTicket(token);
      if (!ticket) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => consoleHub.attach(ws, ticket));
    } catch {
      socket.destroy();
    }
  });

  return server;
}

function matchPath(pattern: string, pathname: string): Record<string, string> | null {
  const patternParts = pattern.split('/').filter(Boolean);
  const pathParts = pathname.split('/').filter(Boolean);
  if (patternParts.length !== pathParts.length) return null;

  const params: Record<string, string> = {};
  for (let i = 0; i < patternParts.length; i += 1) {
    const expected = patternParts[i] as string;
    const actual = pathParts[i] as string;
    if (expected.startsWith(':')) {
      try {
        params[expected.slice(1)] = decodeURIComponent(actual);
      } catch {
        return null;
      }
    } else if (expected !== actual) {
      return null;
    }
  }
  return params;
}


function asObject(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new RequestError(400, 'body must be a JSON object');
  }
  return body as Record<string, unknown>;
}

async function readJsonBody(req: IncomingMessage, maxBytes = 16 * 1024): Promise<unknown> {
  const contentType = req.headers['content-type'];
  const ct = Array.isArray(contentType) ? contentType.join(',') : contentType;
  if (ct && !ct.toLowerCase().includes('application/json')) {
    throw new RequestError(415, 'content-type must be application/json');
  }

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buffer.length;
    if (size > maxBytes) throw new RequestError(413, `request body exceeds ${maxBytes} bytes`);
    chunks.push(buffer);
  }
  if (size === 0) throw new RequestError(400, 'request body is required');

  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RequestError(400, 'invalid JSON body');
  }
}


function parseLoginBody(body: unknown): { username: string; password: string; totp?: string } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new RequestError(400, 'body must be a JSON object');
  }
  const raw = body as Record<string, unknown>;
  const username = typeof raw.username === 'string' ? raw.username : '';
  const password = typeof raw.password === 'string' ? raw.password : '';
  const totp = typeof raw.totp === 'string' ? raw.totp : undefined;
  return { username, password, ...(totp !== undefined ? { totp } : {}) };
}


function parseReauthBody(body: unknown): { password: string; totp?: string } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new RequestError(400, 'body must be a JSON object');
  }
  const raw = body as Record<string, unknown>;
  const password = typeof raw.password === 'string' ? raw.password : '';
  const totp = typeof raw.totp === 'string' ? raw.totp : undefined;
  return { password, ...(totp !== undefined ? { totp } : {}) };
}


async function sendUiFile(res: ServerResponse, file: string, isIndex: boolean): Promise<boolean> {
  let body: Buffer;
  try {
    body = await readFile(file);
  } catch {
    return false;
  }

  const type = MIME[extname(file).toLowerCase()] ?? 'application/octet-stream';
  const immutable = !isIndex && file.includes(`${sep}assets${sep}`);

  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': body.length,
    'Cache-Control': isIndex
      ? 'no-store'
      : immutable
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...(isIndex ? { 'Content-Security-Policy': UI_CSP } : {}),
  });
  res.end(body);
  return true;
}

async function isFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function sendHtml(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
  });
  res.end(body);
}

/**
 * Service page: not the project UI, just proof that the backend responds.
 * It consumes only /api/v1/snapshot, like the future frontend will.
 */
function servicePage(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>unidash</title>
<style>
  :root{color-scheme:dark}
  body{margin:0;padding:24px;background:#070d18;color:#e6edf7;font:14px ui-sans-serif,system-ui,sans-serif}
  h1{font-size:18px;margin:0 0 4px}
  .sub{color:#8ea3bf;font-size:12px;margin-bottom:18px}
  .row{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:18px}
  .pill{border:1px solid #2a4a6f;background:#0f1b2e;border-radius:999px;padding:6px 11px;font-size:12px}
  .pill.ok{color:#34d399;border-color:#2a6b52}.pill.bad{color:#f87171;border-color:#7f2f2f}
  .pill.warn{color:#fbbf24;border-color:#7a5a16}.pill.off{color:#8ea3bf;border-color:#2a4a6f}
  .kpi{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px;margin-bottom:20px}
  .kpi div{background:#0f1b2e;border:1px solid #1f3550;border-radius:12px;padding:12px}
  .kpi b{display:block;font-size:22px}
  .kpi span{color:#8ea3bf;font-size:11px;text-transform:uppercase;letter-spacing:.06em}
  table{width:100%;border-collapse:collapse;font-size:12.5px;background:#0f1b2e;border:1px solid #1f3550;border-radius:12px;overflow:hidden}
  th{text-align:left;background:#13233a;color:#8ea3bf;font-size:10.5px;text-transform:uppercase;letter-spacing:.07em;padding:8px 10px}
  td{padding:8px 10px;border-top:1px solid #1f3550}
  .mono{font-family:ui-monospace,Consolas,monospace}
  .g{color:#34d399}.y{color:#fbbf24}.r{color:#f87171}.m{color:#8ea3bf}
</style></head><body>
<h1>unidash</h1>
<div class="sub">phase 1 · read-only · <span id="gen">waiting for the first poll…</span></div>
<div class="row" id="health"></div>
<div class="kpi" id="kpi"></div>
<table><thead><tr><th>ID</th><th>Name</th><th>Source</th><th>Type</th><th>Status</th><th>Role</th><th>Backup</th></tr></thead>
<tbody id="guests"></tbody></table>
<p class="sub" style="margin-top:14px">API: <span class="mono">/api/v1/snapshot · /api/v1/sources · /api/v1/coverage · /api/v1/events (SSE)</span></p>
<script>
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const pillClass = (state) => state === 'ok' ? 'ok' : state === 'down' ? 'bad' : state === 'disabled' ? 'off' : 'warn';
const backupLabel = (b) => {
  if (!b || b.state === 'missing') return '<span class="r">missing</span>';
  if (b.state === 'redundant') return '<span class="g">redundant</span>';
  if (b.state === 'stale') return '<span class="y">stale</span>';
  return '<span class="y">single</span>';
};
async function refresh() {
  try {
    const r = await fetch('/api/v1/snapshot').then(x => x.json());
    document.getElementById('gen').textContent = 'last poll ' + new Date(r.generatedAt).toLocaleTimeString() + (r.partial ? ' · partial' : '');
    document.getElementById('health').innerHTML = Object.values(r.health).map(h =>
      '<span class="pill ' + pillClass(h.state) + '">' + esc(h.source) + ' ' + esc(h.state) + '</span>').join('')
      || '<span class="pill off">no providers configured</span>';
    const s = r.stats;
    document.getElementById('kpi').innerHTML = [
      ['Guests', s.guests], ['Running', s.running], ['Stopped', s.stopped],
      ['Missing backups', s.coverage.missing], ['Single domain', s.coverage.single],
      ['Stale', s.coverage.stale], ['Failed tasks 24h', s.tasksFailed24h],
    ].map(([k, v]) => '<div><b>' + v + '</b><span>' + k + '</span></div>').join('');
    const guests = r.resources.filter(x => x.kind === 'ct' || x.kind === 'vm');
    document.getElementById('guests').innerHTML = guests.map(g =>
      '<tr><td class="mono">' + g.vmid + '</td><td>' + esc(g.name) + '</td><td class="m">' + esc(g.source) +
      '</td><td class="m">' + g.kind + '</td><td class="' + (g.status === 'running' ? 'g' : 'm') + '">' + g.status +
      '</td><td class="m">' + esc(g.overlay?.role ?? '—') + '</td><td>' + backupLabel(g.backup) + '</td></tr>').join('');
  } catch (e) {
    document.getElementById('gen').textContent = 'error: ' + e.message;
  }
}
refresh();
setInterval(refresh, 10000);
</script></body></html>`;
}
