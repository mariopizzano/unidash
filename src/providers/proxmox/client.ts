import { HttpError, httpJson, sleep } from '../../core/http.js';
import { ProviderError, errorMessage } from '../../core/errors.js';

export interface ProxmoxClientOptions {
  provider: string;
  providerType: 'pve' | 'pbs';
  baseUrl: string;
  tokenId: string;
  secret: string;
  insecureTls: boolean;
  caFile?: string;
  timeoutMs?: number;
  maxRetries?: number;
}

interface Envelope<T> {
  data: T;
}

/**
 * Minimal Proxmox API client. PVE and PBS share the `{ data: ... }` envelope
 * and the token model, but NOT the Authorization scheme:
 *
 *   PVE: Authorization: PVEAPIToken=<user>@<realm>!<tokenid>=<secret>
 *   PBS: Authorization: PBSAPIToken=<user>@<realm>!<tokenid>:<secret>
 *
 * Permissions also differ; those live in the adapters.
 */
export class ProxmoxClient {
  private readonly base: string;
  private readonly tokenHeader: string;

  constructor(private readonly opts: ProxmoxClientOptions) {
    this.base = opts.baseUrl.replace(/\/+$/, '');
    this.tokenHeader =
      opts.providerType === 'pbs'
        ? `PBSAPIToken=${opts.tokenId}:${opts.secret}`
        : `PVEAPIToken=${opts.tokenId}=${opts.secret}`;
  }

  get<T>(path: string, params?: Record<string, string | number | undefined>): Promise<T> {
    return this.call<T>('GET', path, params);
  }

  post<T>(path: string, body?: FormBody): Promise<T> {
    return this.call<T>('POST', path, undefined, body);
  }

  put<T>(path: string, body?: FormBody): Promise<T> {
    return this.call<T>('PUT', path, undefined, body);
  }

  delete<T>(path: string, params?: Record<string, string | number | undefined>): Promise<T> {
    return this.call<T>('DELETE', path, params);
  }

  private async call<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    params?: Record<string, string | number | undefined>,
    body?: FormBody,
  ): Promise<T> {
    let url = `${this.base}/api2/json${path}`;
    if (params) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined) qs.set(k, String(v));
      }
      const s = qs.toString();
      if (s) url += `?${s}`;
    }

    const maxRetries = this.opts.maxRetries ?? 2;
    const formBody = body ? new URLSearchParams(stringify(body)).toString() : undefined;
    let lastError: unknown;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      try {
        const res = await httpJson<Envelope<T>>({
          url,
          method,
          headers: {
            Authorization: this.tokenHeader,
            Accept: 'application/json',
            ...(formBody !== undefined
              ? {
                  'Content-Type': 'application/x-www-form-urlencoded',
                  'Content-Length': String(Buffer.byteLength(formBody)),
                }
              : {}),
          },
          body: formBody,
          timeoutMs: this.opts.timeoutMs ?? 15_000,
          insecureTls: this.opts.insecureTls,
          ...(this.opts.caFile ? { caFile: this.opts.caFile } : {}),
        });
        return res.data;
      } catch (e) {
        lastError = e;

        if (e instanceof HttpError) {
          if (e.status === 401 || e.status === 403) {
            throw new ProviderError(
              this.opts.provider,
              'auth',
              `insufficient authentication/permissions (HTTP ${e.status}) on ${path}: ${e.bodyText.slice(0, 300)}`,
              e.status,
            );
          }
          // 595/596 = "busy"/"connection refused" on the Proxmox side, common
          // during a long task: worth a short retry.
          const retryable = e.status === 595 || e.status === 596 || e.status === 503;
          if (!retryable) {
            const detail = e.bodyText ? `: ${e.bodyText.slice(0, 300)}` : '';
            throw new ProviderError(
              this.opts.provider,
              'http',
              `HTTP ${e.status} on ${path}${detail}`,
              e.status,
            );
          }
        } else {
          const msg = errorMessage(e);
          const retryable = /ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|timeout/i.test(msg);
          if (!retryable) {
            throw new ProviderError(this.opts.provider, 'network', msg);
          }
        }

        if (attempt < maxRetries) await sleep(250 * (attempt + 1));
      }
    }

    throw new ProviderError(this.opts.provider, 'network', errorMessage(lastError));
  }
}

type FormValue = string | number | boolean | Array<string | number | boolean>;
export type FormBody = Record<string, FormValue>;

function stringify(body: FormBody): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(body)) {
    if (Array.isArray(v)) {
      for (const item of v) out.push([k, String(item)]);
    } else {
      out.push([k, String(v)]);
    }
  }
  return out;
}
