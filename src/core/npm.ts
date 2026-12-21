import type { AuditLog } from './audit.js';
import { randomUUID } from 'node:crypto';
import type { NpmConfig } from './config.js';
import { errorMessage } from './errors.js';
import { httpJson, HttpError } from './http.js';
import type { Logger } from './logger.js';

export type NpmKind =
  | 'proxy-hosts'
  | 'redirection-hosts'
  | 'streams'
  | 'certificates'
  | 'access-lists';

export const NPM_KINDS: readonly NpmKind[] = [
  'proxy-hosts',
  'redirection-hosts',
  'streams',
  'certificates',
  'access-lists',
];

const KIND_PATH: Record<NpmKind, string> = {
  'proxy-hosts': '/api/nginx/proxy-hosts',
  'redirection-hosts': '/api/nginx/redirection-hosts',
  streams: '/api/nginx/streams',
  certificates: '/api/nginx/certificates',
  'access-lists': '/api/nginx/access-lists',
};

export class NpmError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'NpmError';
  }
}

export class NpmService {
  constructor(
    private readonly config: NpmConfig | undefined,
    private readonly writable: boolean,
    private readonly audit?: AuditLog,
    private readonly log?: Logger,
  ) {}

  configured(): boolean {
    return Boolean(this.config);
  }

  status(): { configured: boolean; writeEnabled: boolean; url: string | null } {
    return {
      configured: this.configured(),
      writeEnabled: this.configured() && this.writable,
      url: this.config ? this.config.url : null,
    };
  }

  kind(value: string): NpmKind {
    if (!(NPM_KINDS as readonly string[]).includes(value)) {
      throw new NpmError(404, `unsupported NPM resource: ${value}`);
    }
    return value as NpmKind;
  }

  private id(value: string): number {
    if (!/^\d+$/.test(value) || Number(value) <= 0) {
      throw new NpmError(400, `invalid NPM id: ${value}`);
    }
    return Number(value);
  }

  private requireWritable(): void {
    if (!this.configured()) throw new NpmError(503, 'NPM is not configured (NPM_URL / NPM_TOKEN)');
    if (!this.writable) {
      throw new NpmError(403, 'NPM write is disabled (UNIDASH_ENABLE_NPM_WRITE)');
    }
  }

  private data(value: unknown): Record<string, unknown> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new NpmError(400, 'body must be a JSON object');
    }
    return value as Record<string, unknown>;
  }

  private mapRequestError(method: string, path: string, e: unknown): NpmError {
    if (e instanceof NpmError) return e;
    if (e instanceof HttpError) {
      let detail = '';
      try {
        const parsed = JSON.parse(e.bodyText) as { error?: { message?: string } | string };
        detail =
          typeof parsed.error === 'string' ? parsed.error : (parsed.error?.message ?? '');
      } catch {
        detail = e.bodyText.slice(0, 160);
      }
      this.log?.warn('NPM API error', { method, path, status: e.status });
      return new NpmError(
        e.status >= 400 && e.status < 600 ? e.status : 502,
        `NPM API HTTP ${e.status}${detail ? `: ${detail}` : ''}`,
      );
    }
    return new NpmError(502, `NPM request failed: ${errorMessage(e)}`);
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<T> {
    const cfg = this.config;
    if (!cfg) throw new NpmError(503, 'NPM is not configured (NPM_URL / NPM_TOKEN)');
    try {
      return await httpJson<T>({
        url: `${cfg.url}${path}`,
        method,
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        insecureTls: cfg.insecureTls,
        timeoutMs: 20_000,
      });
    } catch (e) {
      throw this.mapRequestError(method, path, e);
    }
  }

  /** Upload PEM files the way NPM's certificate validate/upload endpoints expect. */
  private async requestMultipart(
    path: string,
    parts: Array<{ name: string; filename: string; content: string }>,
  ): Promise<unknown> {
    const cfg = this.config;
    if (!cfg) throw new NpmError(503, 'NPM is not configured (NPM_URL / NPM_TOKEN)');
    const boundary = `----unidash-${randomUUID()}`;
    const chunks: string[] = [];
    for (const part of parts) {
      const normalized = part.content.replace(/\r?\n/g, '\r\n');
      const content = normalized.endsWith('\r\n') ? normalized : `${normalized}\r\n`;
      chunks.push(
        `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="${part.name}"; filename="${part.filename}"\r\n` +
          'Content-Type: application/x-pem-file\r\n\r\n' +
          content,
      );
    }
    chunks.push(`--${boundary}--\r\n`);
    const body = chunks.join('');
    try {
      return await httpJson<unknown>({
        url: `${cfg.url}${path}`,
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          Accept: 'application/json',
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': String(Buffer.byteLength(body, 'utf8')),
        },
        body,
        insecureTls: cfg.insecureTls,
        timeoutMs: 120_000,
      });
    } catch (e) {
      throw this.mapRequestError('POST', path, e);
    }
  }

  async list(kindValue: string): Promise<unknown[]> {
    const kind = this.kind(kindValue);
    // Access lists keep Basic Auth users (items) and IP rules (clients) as relations;
    // NPM omits relations unless expand is requested.
    const expand = kind === 'access-lists' ? '?expand=items,clients' : '';
    return this.request<unknown[]>('GET', `${KIND_PATH[kind]}${expand}`);
  }

  async get(kindValue: string, idValue: string): Promise<unknown> {
    const kind = this.kind(kindValue);
    const id = this.id(idValue);
    const expand = kind === 'access-lists' ? '?expand=items,clients' : '';
    return this.request<unknown>('GET', `${KIND_PATH[kind]}/${id}${expand}`);
  }

  private async audited<T>(
    action: string,
    kind: NpmKind,
    id: number | null,
    fn: () => Promise<T>,
  ): Promise<T> {
    const target = `npm:${kind}${id !== null ? `/${id}` : ''}`;
    try {
      const result = await fn();
      await this.audit?.write({ actor: 'operator', action, target, result: 'ok' });
      return result;
    } catch (e) {
      await this.audit?.write({
        actor: 'operator',
        action,
        target,
        result: 'error',
        detail: errorMessage(e),
      });
      throw e;
    }
  }

  /**
   * NPM 2.x validates JSON bodies strictly and keeps a host's enabled state behind
   * dedicated enable/disable endpoints for redirection hosts and streams. Streams
   * also have no ssl_preread column; preserve the flag in meta so the wizard can
   * round-trip it without tripping additionalProperties validation.
   */
  private prepareWrite(
    kind: NpmKind,
    raw: Record<string, unknown>,
  ): { body: Record<string, unknown>; desiredEnabled?: boolean } {
    const body: Record<string, unknown> = { ...raw };
    let desiredEnabled: boolean | undefined;

    if (kind === 'redirection-hosts' || kind === 'streams') {
      if (typeof body.enabled === 'boolean') desiredEnabled = body.enabled;
      delete body.enabled;
    }

    if (kind === 'streams' && 'ssl_preread' in body) {
      const meta =
        typeof body.meta === 'object' && body.meta !== null && !Array.isArray(body.meta)
          ? { ...(body.meta as Record<string, unknown>) }
          : {};
      if (typeof body.ssl_preread === 'boolean') meta.ssl_preread = body.ssl_preread;
      body.meta = meta;
      delete body.ssl_preread;
    }

    return desiredEnabled === undefined ? { body } : { body, desiredEnabled };
  }

  private async syncEnabled(
    kind: NpmKind,
    id: number,
    result: unknown,
    desiredEnabled: boolean | undefined,
    assumeEnabledWhenMissing: boolean,
  ): Promise<unknown> {
    if (desiredEnabled === undefined) return result;
    if (typeof result !== 'object' || result === null || !Number.isInteger(id) || id <= 0) {
      return result;
    }
    const record = result as Record<string, unknown>;
    const currentEnabled =
      typeof record.enabled === 'boolean'
        ? record.enabled
        : assumeEnabledWhenMissing
          ? true
          : undefined;
    if (currentEnabled === undefined || currentEnabled === desiredEnabled) return result;
    await this.request<unknown>(
      'POST',
      `${KIND_PATH[kind]}/${id}/${desiredEnabled ? 'enable' : 'disable'}`,
      {},
    );
    return { ...record, enabled: desiredEnabled };
  }

  private certificateFiles(
    raw: Record<string, unknown>,
  ): Array<{ name: string; filename: string; content: string }> {
    const files: Array<{ name: string; filename: string; content: string }> = [];
    const certificate = typeof raw.certificate === 'string' ? raw.certificate.trim() : '';
    const key = typeof raw.certificate_key === 'string' ? raw.certificate_key.trim() : '';
    const intermediate =
      typeof raw.intermediate_certificate === 'string'
        ? raw.intermediate_certificate.trim()
        : '';
    if (certificate) {
      files.push({ name: 'certificate', filename: 'certificate.pem', content: certificate });
    }
    if (key) {
      files.push({ name: 'certificate_key', filename: 'private.key', content: key });
    }
    if (intermediate) {
      files.push({
        name: 'intermediate_certificate',
        filename: 'intermediate.pem',
        content: intermediate,
      });
    }
    return files;
  }

  /**
   * NPM 2.x creates custom certificates as an empty "other" row and then uploads
   * the PEM files as multipart/form-data. The JSON API accepts the body shape the
   * UI sends (certificate/certificate_key/intermediate_certificate), so translate
   * it to NPM's two-step flow here and validate first to avoid orphan rows.
   */
  private async createCustomCertificate(raw: Record<string, unknown>): Promise<unknown> {
    const files = this.certificateFiles(raw);
    if (files.length > 0) {
      await this.requestMultipart(`${KIND_PATH.certificates}/validate`, files);
    }
    const createBody: Record<string, unknown> = { provider: 'other' };
    const niceName = typeof raw.nice_name === 'string' ? raw.nice_name.trim() : '';
    if (niceName) createBody.nice_name = niceName;
    const created = await this.request<Record<string, unknown>>(
      'POST',
      KIND_PATH.certificates,
      createBody,
    );
    const id = Number(created.id);
    if (files.length === 0 || !Number.isInteger(id) || id <= 0) return created;
    try {
      await this.requestMultipart(`${KIND_PATH.certificates}/${id}/upload`, files);
    } catch (e) {
      try {
        await this.request<unknown>('DELETE', `${KIND_PATH.certificates}/${id}`);
      } catch {
        // best-effort cleanup of the row created just above
      }
      throw e;
    }
    return created;
  }

  private async updateCustomCertificate(
    id: number,
    raw: Record<string, unknown>,
  ): Promise<unknown> {
    const current = await this.request<Record<string, unknown>>(
      'GET',
      `${KIND_PATH.certificates}/${id}`,
    );
    const currentName = typeof current.nice_name === 'string' ? current.nice_name : '';
    const niceName = typeof raw.nice_name === 'string' ? raw.nice_name.trim() : '';
    const files = this.certificateFiles(raw);
    if (files.length > 0) {
      await this.requestMultipart(`${KIND_PATH.certificates}/validate`, files);
      await this.requestMultipart(`${KIND_PATH.certificates}/${id}/upload`, files);
    }
    const nameChanged = niceName !== '' && niceName !== currentName;
    if (!nameChanged) {
      return files.length > 0
        ? this.request<unknown>('GET', `${KIND_PATH.certificates}/${id}`)
        : current;
    }
    const updateBody: Record<string, unknown> = { provider: 'other', nice_name: niceName };
    try {
      return await this.request<unknown>(
        'PUT',
        `${KIND_PATH.certificates}/${id}`,
        updateBody,
      );
    } catch (e) {
      if (e instanceof NpmError && (e.status === 404 || e.status === 405)) {
        if (files.length > 0) {
          // Newer NPM versions have no certificate PUT route; the upload already succeeded.
          return this.request<unknown>('GET', `${KIND_PATH.certificates}/${id}`);
        }
        throw new NpmError(
          e.status,
          'This NPM version does not allow renaming a custom certificate through the API; upload new certificate files to replace it.',
        );
      }
      throw e;
    }
  }

  /**
   * Older NPM 2.x expects meta.letsencrypt_email / letsencrypt_agree on certificate
   * creation, while newer versions reject them with additionalProperties. Try the
   * requested payload first and retry without the legacy keys if NPM rejects them.
   */
  private async createLetsEncryptCertificate(body: Record<string, unknown>): Promise<unknown> {
    try {
      return await this.request<unknown>('POST', KIND_PATH.certificates, body);
    } catch (e) {
      if (e instanceof NpmError && e.status === 400 && /additional propert/i.test(e.message)) {
        const meta =
          typeof body.meta === 'object' && body.meta !== null && !Array.isArray(body.meta)
            ? { ...(body.meta as Record<string, unknown>) }
            : null;
        if (
          meta &&
          ('letsencrypt_email' in meta || 'letsencrypt_agree' in meta)
        ) {
          delete meta.letsencrypt_email;
          delete meta.letsencrypt_agree;
          return this.request<unknown>('POST', KIND_PATH.certificates, { ...body, meta });
        }
      }
      throw e;
    }
  }

  async create(kindValue: string, bodyValue: unknown): Promise<unknown> {
    const kind = this.kind(kindValue);
    const raw = this.data(bodyValue);
    this.requireWritable();
    return this.audited('npm.create', kind, null, async () => {
      if (kind === 'certificates') {
        if (raw.provider === 'other') return this.createCustomCertificate(raw);
        if (raw.provider === 'letsencrypt') return this.createLetsEncryptCertificate(raw);
      }
      const { body, desiredEnabled } = this.prepareWrite(kind, raw);
      const created = await this.request<unknown>('POST', KIND_PATH[kind], body);
      if (desiredEnabled === undefined) return created;
      const record =
        typeof created === 'object' && created !== null
          ? (created as Record<string, unknown>)
          : {};
      const id = typeof record.id === 'number' ? record.id : Number(record.id);
      return this.syncEnabled(kind, id, created, desiredEnabled, true);
    });
  }

  async update(kindValue: string, idValue: string, bodyValue: unknown): Promise<unknown> {
    const kind = this.kind(kindValue);
    const id = this.id(idValue);
    const raw = this.data(bodyValue);
    this.requireWritable();
    return this.audited('npm.update', kind, id, async () => {
      if (kind === 'certificates' && raw.provider === 'other') {
        return this.updateCustomCertificate(id, raw);
      }
      const { body, desiredEnabled } = this.prepareWrite(kind, raw);
      const updated = await this.request<unknown>('PUT', `${KIND_PATH[kind]}/${id}`, body);
      return this.syncEnabled(kind, id, updated, desiredEnabled, false);
    });
  }

  async remove(kindValue: string, idValue: string): Promise<unknown> {
    const kind = this.kind(kindValue);
    const id = this.id(idValue);
    this.requireWritable();
    return this.audited('npm.delete', kind, id, () =>
      this.request<unknown>('DELETE', `${KIND_PATH[kind]}/${id}`),
    );
  }

  async renewCertificate(idValue: string): Promise<unknown> {
    const id = this.id(idValue);
    this.requireWritable();
    return this.audited('npm.renew', 'certificates', id, () =>
      this.request<unknown>('POST', `${KIND_PATH.certificates}/${id}/renew`, {}),
    );
  }
}
