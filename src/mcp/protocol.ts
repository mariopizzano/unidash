import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AppContext } from '../http/context.js';
import type { AuthService } from '../core/auth.js';
import type { ConsoleHub } from '../core/console.js';
import type { NpmService } from '../core/npm.js';
import type { PluginService } from '../core/plugins/service.js';
import type { McpAccessControl } from '../core/mcp-access.js';
import { errorMessage } from '../core/errors.js';
import { sendJson } from '../http/respond.js';
import { createMcpTools, type McpCallContext, type McpToolRegistry } from './tools.js';

export const MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;
const DEFAULT_PROTOCOL_VERSION = '2025-06-18';
const MAX_BODY_BYTES = 1024 * 1024;

const SERVER_INSTRUCTIONS =
  'unidash MCP server: Proxmox VE, Proxmox Backup Server and SSH hosts unified inventory, backup coverage, findings, tasks, actions, jobs, NPM and PBS administration, plugins, plus exec and console tickets for the PVE node and containers. ' +
  'Installed plugins extend this server with dynamic tools named plugin_<plugin_id>_<tool>; use plugins_list, plugin_install, plugin_uninstall, plugin_config and plugin_config_set to manage plugins from MCP. ' +
  'Read tools are always available. State-changing tools (action_create/action_confirm, job_create/job_confirm, task_stop, npm_*, pbs_s3_*, plugin_install, plugin_uninstall, plugin_config_set, console_ticket, exec, and write plugin tools) require allowWrite on the server and are audited with actor "mcp". ' +
  'The dashboard also has an MCP safe mode switch: when it is on, every write tool is hidden and denied even if allowWrite is configured. ' +
  'Actions and jobs are two-step: create returns a dry-run preview and a one-time confirmToken; confirm executes it. Never confirm a destructive action without reviewing its dry-run.';

export interface McpHandlerDeps {
  ctx: AppContext;
  plugins: PluginService;
  mcpAccess: McpAccessControl;
  npm: NpmService;
  consoleHub: ConsoleHub;
  auth: AuthService;
}

export type McpHandler = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void>;

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: unknown;
}

interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: JsonRpcError;
}

function tokenMatches(expected: string, supplied: string): boolean {
  const a = createHash('sha256').update(expected, 'utf8').digest();
  const b = createHash('sha256').update(supplied, 'utf8').digest();
  return timingSafeEqual(a, b);
}

function extractBearer(header: string | string[] | undefined): string | undefined {
  const value = Array.isArray(header) ? header[0] : header;
  if (!value) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(value.trim());
  const token = match?.[1]?.trim();
  return token && token.length > 0 ? token : undefined;
}

async function readBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buffer.length;
    if (size > maxBytes) throw new Error(`request body exceeds ${maxBytes} bytes`);
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function rpcError(id: string | number | null, code: number, message: string, data?: unknown): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    error: { code, message, ...(data !== undefined ? { data } : {}) },
  };
}

function rpcResult(id: string | number | null, result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, result };
}

function validId(value: unknown): value is string | number | null {
  return value === null || typeof value === 'string' || typeof value === 'number';
}

function serializeResult(value: unknown): string {
  try {
    return JSON.stringify(value ?? null);
  } catch {
    return String(value);
  }
}

export function createMcpHandler(deps: McpHandlerDeps): McpHandler {
  const { ctx, auth, mcpAccess } = deps;
  const registry: McpToolRegistry = createMcpTools(deps);

  async function executeRequest(
    message: JsonRpcRequest,
    requestId: string | number | null,
    call: McpCallContext,
  ): Promise<JsonRpcResponse> {
    const method = message.method;
    const params =
      typeof message.params === 'object' && message.params !== null && !Array.isArray(message.params)
        ? (message.params as Record<string, unknown>)
        : {};

    switch (method) {
      case 'initialize': {
        const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
        const protocolVersion = (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
          ? requested
          : DEFAULT_PROTOCOL_VERSION;
        return rpcResult(requestId, {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'unidash', version: '0.4.0' },
          instructions: `${SERVER_INSTRUCTIONS} Current MCP safe mode: ${
            mcpAccess.state().safeMode
              ? 'ON (read-only; all write tools are hidden and denied)'
              : 'off'
          }.`,
        });
      }
      case 'ping':
        return rpcResult(requestId, {});
      case 'tools/list':
        return rpcResult(requestId, { tools: registry.list() });
      case 'tools/call': {
        const name = params.name;
        if (typeof name !== 'string' || name.length === 0) {
          return rpcError(requestId, -32602, 'invalid params: name is required');
        }
        if (!registry.has(name)) {
          return rpcError(requestId, -32602, `unknown tool: ${name}`);
        }
        const outcome = await registry.call(name, params.arguments, call);
        if (outcome.ok) {
          return rpcResult(requestId, {
            content: [{ type: 'text', text: serializeResult(outcome.result) }],
          });
        }
        return rpcResult(requestId, {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                error: outcome.error ?? 'tool failed',
                ...(outcome.details !== undefined ? { details: outcome.details } : {}),
              }),
            },
          ],
          isError: true,
        });
      }
      default:
        return rpcError(requestId, -32601, `method not found: ${method}`);
    }
  }

  async function handleMessage(raw: unknown, call: McpCallContext): Promise<JsonRpcResponse | null> {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return rpcError(null, -32600, 'invalid request');
    }
    const message = raw as Record<string, unknown>;
    const hasId = Object.prototype.hasOwnProperty.call(message, 'id') && message.id !== undefined;
    const id = validId(message.id) ? message.id ?? null : null;
    if (message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      return hasId ? rpcError(id, -32600, 'invalid request') : null;
    }
    const request = message as unknown as JsonRpcRequest;
    if (!hasId) {
      // JSON-RPC notification (e.g. notifications/initialized): no response.
      return null;
    }
    if (!validId(message.id)) {
      return rpcError(null, -32600, 'invalid request id');
    }
    try {
      return await executeRequest(request, id, call);
    } catch (e) {
      ctx.log.error('mcp request failed', { method: request.method, error: e });
      return rpcError(id, -32603, errorMessage(e));
    }
  }

  return async (req: IncomingMessage, res: ServerResponse, _url: URL): Promise<void> => {
    try {
      const token = ctx.config.mcp?.token;
      if (!token) {
        sendJson(req, res, 404, { error: 'not found' });
        return;
      }
      const supplied = extractBearer(req.headers.authorization);
      if (!supplied || !tokenMatches(token, supplied)) {
        res.setHeader('WWW-Authenticate', 'Bearer realm="unidash-mcp"');
        sendJson(req, res, 401, { error: 'invalid or missing MCP bearer token' });
        return;
      }

      const method = req.method ?? 'GET';
      if (method === 'GET') {
        res.setHeader('Allow', 'POST, DELETE');
        sendJson(req, res, 405, { error: 'method not allowed: use POST for JSON-RPC' });
        return;
      }
      if (method === 'DELETE') {
        sendJson(req, res, 200, { ok: true });
        return;
      }
      if (method !== 'POST') {
        res.setHeader('Allow', 'POST, DELETE');
        sendJson(req, res, 405, { error: 'method not allowed' });
        return;
      }
      const contentType = req.headers['content-type'];
      const ct = Array.isArray(contentType) ? contentType.join(',') : contentType ?? '';
      if (ct && !ct.toLowerCase().includes('application/json')) {
        sendJson(req, res, 415, { error: 'content-type must be application/json' });
        return;
      }

      let text: string;
      try {
        text = await readBody(req, MAX_BODY_BYTES);
      } catch (e) {
        sendJson(req, res, 413, rpcError(null, -32600, errorMessage(e)));
        return;
      }
      if (text.trim().length === 0) {
        sendJson(req, res, 400, rpcError(null, -32700, 'parse error: empty body'));
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        sendJson(req, res, 400, rpcError(null, -32700, 'parse error'));
        return;
      }

      const call: McpCallContext = {
        ip: auth.clientIp(req.socket.remoteAddress, req.headers['x-forwarded-for']),
      };
      const started = Date.now();

      if (Array.isArray(parsed)) {
        if (parsed.length === 0) {
          sendJson(req, res, 400, rpcError(null, -32600, 'invalid request: empty batch'));
          return;
        }
        const responses: JsonRpcResponse[] = [];
        for (const message of parsed) {
          const response = await handleMessage(message, call);
          if (response) responses.push(response);
        }
        if (responses.length === 0) {
          res.writeHead(202, { 'Content-Length': 0, 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        sendJson(req, res, 200, responses);
      } else {
        const response = await handleMessage(parsed, call);
        if (!response) {
          res.writeHead(202, { 'Content-Length': 0, 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        sendJson(req, res, 200, response);
      }
      ctx.log.debug('mcp request', { ms: Date.now() - started });
    } catch (e) {
      ctx.log.error('mcp handler error', { error: e });
      if (!res.headersSent) sendJson(req, res, 500, rpcError(null, -32603, errorMessage(e)));
      else if (!res.writableEnded) res.end();
    }
  };
}
