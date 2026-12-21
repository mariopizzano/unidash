import http from 'node:http';
import https from 'node:https';
import { readFileSync } from 'node:fs';

export interface HttpOptions {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  /** true = accept a self-signed certificate (private network only). */
  insecureTls?: boolean;
  /** PEM of a CA to trust (preferred over insecureTls). */
  caFile?: string;
  /** hard cap on the response body, default 16 MiB */
  maxBytes?: number;
}

export interface HttpResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

export class HttpError extends Error {
  readonly status: number;
  readonly bodyText: string;
  readonly url: string;

  constructor(status: number, bodyText: string, url: string) {
    super(`HTTP ${status} for ${url}`);
    this.name = 'HttpError';
    this.status = status;
    this.bodyText = bodyText;
    this.url = url;
  }
}

const agents = new Map<string, http.Agent>();

function agentFor(insecureTls: boolean, caFile?: string): http.Agent {
  const key = `${insecureTls}|${caFile ?? ''}`;
  const existing = agents.get(key);
  if (existing) return existing;

  const agent = new https.Agent({
    keepAlive: true,
    maxSockets: 8,
    rejectUnauthorized: !insecureTls,
    ...(caFile ? { ca: readFileSync(caFile) } : {}),
  });
  agents.set(key, agent);
  return agent;
}

/** Raw HTTP(S) request. Never throws on 4xx/5xx: returns the status. */
export function httpRaw(opts: HttpOptions): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const u = new URL(opts.url);
    const isHttps = u.protocol === 'https:';
    const maxBytes = opts.maxBytes ?? 16 * 1024 * 1024;
    const headers: Record<string, string | string[] | number | undefined> = { ...(opts.headers ?? {}) };
    // Node only auto-chunks some methods; a DELETE/PUT with a body without
    // Content-Length is sent as an invalid request. Always set it explicitly.
    if (opts.body !== undefined) {
      const hasLength = Object.keys(headers).some((key) => {
        const lower = key.toLowerCase();
        return lower === 'content-length' || lower === 'transfer-encoding';
      });
      if (!hasLength) headers['Content-Length'] = String(Buffer.byteLength(opts.body, 'utf8'));
    }

    const requestOptions: https.RequestOptions = {
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || (isHttps ? 443 : 80),
      path: `${u.pathname}${u.search}`,
      method: opts.method ?? 'GET',
      headers,
      timeout: opts.timeoutMs ?? 15_000,
      ...(isHttps ? { agent: agentFor(opts.insecureTls ?? false, opts.caFile) } : {}),
    };

    let settled = false;
    const fail = (e: Error): void => {
      if (settled) return;
      settled = true;
      reject(e);
    };

    const onResponse = (res: http.IncomingMessage): void => {
      const chunks: Buffer[] = [];
      let size = 0;

      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > maxBytes) {
          res.destroy(new Error(`response exceeds ${maxBytes} bytes: ${opts.url}`));
          return;
        }
        chunks.push(c);
      });
      res.on('error', fail);
      res.on('end', () => {
        if (settled) return;
        settled = true;
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    };

    const req = isHttps
      ? https.request(requestOptions, onResponse)
      : http.request(requestOptions, onResponse);

    req.on('timeout', () =>
      req.destroy(new Error(`timeout after ${opts.timeoutMs ?? 15_000}ms: ${opts.url}`)),
    );
    req.on('error', fail);

    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

/** Request + JSON parse; throws HttpError on non-2xx. */
export async function httpJson<T>(opts: HttpOptions): Promise<T> {
  const res = await httpRaw(opts);
  if (res.status < 200 || res.status >= 300) {
    throw new HttpError(res.status, res.body.slice(0, 2000), opts.url);
  }
  try {
    return JSON.parse(res.body) as T;
  } catch {
    throw new Error(`invalid JSON from ${opts.url}: ${res.body.slice(0, 200)}`);
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
