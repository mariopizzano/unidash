import {
  spawn,
  type ChildProcessByStdio,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process';
import { randomBytes } from 'node:crypto';
import type { Readable } from 'node:stream';
import WebSocket, { type WebSocket as WsClient } from 'ws';
import type { AuditLog } from './audit.js';
import type { ConsoleConfig } from './config.js';
import { httpJson } from './http.js';
import type { Logger } from './logger.js';

export interface ConsoleTarget {
  kind: 'node' | 'ct' | 'vm';
  sourceId: string;
  vmid?: number;
  node?: string;
}

export interface PveConsoleEndpoint {
  url: string;
  insecureTls: boolean;
  caFile?: string;
}

export interface ConsoleExecOptions {
  timeoutMs?: number;
  maxOutputBytes?: number;
}

export interface ConsoleExecResult {
  kind: 'node' | 'ct';
  target: string;
  command: string;
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
  durationMs: number;
}

/** POSIX single-quote escaping for a command passed through ssh to a remote shell. */
export function shQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

interface ConsoleTicket {
  target: ConsoleTarget;
  actor: string;
  ip: string;
  expiresAt: number;
  vm?: { wsUrl: string; cookie: string; origin: string; password: string; rejectUnauthorized: boolean };
}

const TICKET_TTL_MS = 30_000;
const MAX_TICKETS = 500;
const INITIAL_STTY = 'stty rows 30 cols 110 2>/dev/null || true; ';

export class ConsoleHub {
  private readonly tickets = new Map<string, ConsoleTicket>();

  constructor(
    private readonly config: ConsoleConfig | undefined,
    private readonly audit: AuditLog,
    private readonly log: Logger,
    private readonly now: () => number = Date.now,
    private readonly pve?: PveConsoleEndpoint,
  ) {}

  readonly available = (): boolean => Boolean(this.config);

  private async prepareVm(target: ConsoleTarget): Promise<NonNullable<ConsoleTicket['vm']>> {
    const cfg = this.config;
    if (!cfg || !this.pve) throw new Error('VM console is not configured');
    if (!cfg.pveUser || !cfg.pvePassword) throw new Error('PVE_CONSOLE_USER / PVE_CONSOLE_PASSWORD are not configured');
    const vmid = target.vmid;
    const node = target.node;
    if (!vmid || !node) throw new Error('VM console requires node and vmid');
    const pve = this.pve;
    const origin = `https://${new URL(pve.url).host}`;
    const formBody = new URLSearchParams({ username: cfg.pveUser, password: cfg.pvePassword }).toString();
    const ticketRes = await httpJson<{ data: { ticket: string; CSRFPreventionToken: string } }>({
      url: `${pve.url.replace(/\/+$/, '')}/api2/json/access/ticket`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': String(Buffer.byteLength(formBody)),
        Accept: 'application/json',
      },
      body: formBody,
      insecureTls: pve.insecureTls,
      ...(pve.caFile ? { caFile: pve.caFile } : {}),
      timeoutMs: 15_000,
    });
    const cookie = `PVEAuthCookie=${encodeURIComponent(ticketRes.data.ticket)}`;
    const proxyRes = await httpJson<{
      data: { ticket: string; port: number; password?: string };
    }>({
      url: `${pve.url.replace(/\/+$/, '')}/api2/json/nodes/${encodeURIComponent(node)}/qemu/${vmid}/vncproxy`,
      method: 'POST',
      headers: {
        Cookie: cookie,
        CSRFPreventionToken: ticketRes.data.CSRFPreventionToken,
        'Content-Length': '0',
        Origin: origin,
        Accept: 'application/json',
      },
      body: '',
      insecureTls: pve.insecureTls,
      ...(pve.caFile ? { caFile: pve.caFile } : {}),
      timeoutMs: 15_000,
    });
    const wsBase = pve.url.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:').replace(/\/+$/, '');
    const wsUrl = `${wsBase}/api2/json/nodes/${encodeURIComponent(node)}/qemu/${vmid}/vncwebsocket?port=${proxyRes.data.port}&vncticket=${encodeURIComponent(proxyRes.data.ticket)}`;
    return {
      wsUrl,
      cookie,
      origin,
      password: proxyRes.data.password ?? '',
      rejectUnauthorized: !pve.insecureTls && !pve.caFile,
    };
  }

  async createTicket(
    target: ConsoleTarget,
    actor: string,
    ip: string,
  ): Promise<{ token: string; vncPassword?: string }> {
    if (!this.config) throw new Error('console is not configured');
    const now = this.now();
    for (const [key, value] of this.tickets) {
      if (value.expiresAt <= now) this.tickets.delete(key);
    }
    if (this.tickets.size >= MAX_TICKETS) {
      const oldest = this.tickets.keys().next().value;
      if (oldest) this.tickets.delete(oldest);
    }
    const vm = target.kind === 'vm' ? await this.prepareVm(target) : undefined;
    const token = randomBytes(24).toString('base64url');
    this.tickets.set(token, {
      target,
      actor,
      ip,
      expiresAt: now + TICKET_TTL_MS,
      ...(vm ? { vm } : {}),
    });
    await this.audit.write({
      actor,
      action: 'console.open',
      target: this.targetLabel(target),
      result: 'ok',
      detail: `ip=${ip} ticket_ttl=${TICKET_TTL_MS / 1000}s`,
    });
    return { token, ...(vm ? { vncPassword: vm.password } : {}) };
  }

  consumeTicket(token: string): ConsoleTicket | null {
    const ticket = this.tickets.get(token);
    if (!ticket) return null;
    this.tickets.delete(token);
    if (ticket.expiresAt <= this.now()) return null;
    return ticket;
  }

  /**
   * Runs a one-shot command on the PVE node or inside a CT through the SSH
   * connection configured for the console. Non-zero exit codes are returned in
   * the result; spawn/SSH errors reject.
   */
  async exec(
    target: ConsoleTarget,
    command: string,
    actor = 'mcp',
    options: ConsoleExecOptions = {},
  ): Promise<ConsoleExecResult> {
    const cfg = this.config;
    if (!cfg) throw new Error('console is not configured');
    if (target.kind === 'vm') {
      throw new Error('exec is not supported for VM targets (use console_ticket)');
    }
    if (command.trim().length === 0) throw new Error('command is required');
    if (command.length > 8000) throw new Error('command is too long (max 8000 characters)');
    if (target.kind === 'ct' && (!Number.isInteger(target.vmid) || (target.vmid ?? 0) <= 0)) {
      throw new Error('vmid is required for a container exec');
    }
    const timeoutMs = Math.max(1_000, Math.min(options.timeoutMs ?? 30_000, 120_000));
    const maxOutputBytes = Math.max(1_024, Math.min(options.maxOutputBytes ?? 200_000, 1_000_000));
    const kind: 'node' | 'ct' = target.kind === 'ct' ? 'ct' : 'node';
    const remote =
      kind === 'ct'
        ? `pct exec ${target.vmid} -- sh -lc ${shQuote(command)}`
        : `sh -lc ${shQuote(command)}`;
    const args = [
      '-T',
      '-i',
      cfg.keyFile,
      '-o',
      'BatchMode=yes',
      '-o',
      'IdentitiesOnly=yes',
      '-o',
      `StrictHostKeyChecking=${cfg.hostKeyPolicy === 'strict' ? 'yes' : 'accept-new'}`,
      ...(cfg.knownHostsFile ? ['-o', `UserKnownHostsFile=${cfg.knownHostsFile}`] : []),
      '-o',
      'ServerAliveInterval=30',
      '-p',
      String(cfg.port),
      `${cfg.user}@${cfg.host}`,
      remote,
    ];
    const label = this.targetLabel(target);
    const started = Date.now();
    return await new Promise<ConsoleExecResult>((resolve, reject) => {
      let child: ChildProcessByStdio<null, Readable, Readable>;
      try {
        child = spawn('ssh', args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
        return;
      }
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      let outBytes = 0;
      let errBytes = 0;
      let truncated = false;
      const append = (list: Buffer[], current: number, chunk: Buffer): number => {
        const remaining = maxOutputBytes - current;
        if (remaining <= 0) {
          truncated = true;
          return current;
        }
        if (chunk.length > remaining) {
          list.push(chunk.subarray(0, remaining));
          truncated = true;
          return maxOutputBytes;
        }
        list.push(chunk);
        return current + chunk.length;
      };
      let settled = false;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        const killTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }, 2_000);
        killTimer.unref();
      }, timeoutMs);
      timer.unref();
      child.stdout.on('data', (chunk: Buffer) => {
        outBytes = append(out, outBytes, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      child.stderr.on('data', (chunk: Buffer) => {
        errBytes = append(err, errBytes, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      child.on('error', (e) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        void this.audit.write({
          actor,
          action: 'console.exec',
          target: label,
          result: 'error',
          detail: `spawn failed: ${e.message}`,
        });
        reject(e);
      });
      child.on('close', (code, signal) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const result: ConsoleExecResult = {
          kind,
          target: label,
          command,
          exitCode: code,
          signal,
          stdout: Buffer.concat(out).toString('utf8'),
          stderr: Buffer.concat(err).toString('utf8'),
          truncated,
          timedOut,
          durationMs: Date.now() - started,
        };
        void this.audit
          .write({
            actor,
            action: 'console.exec',
            target: label,
            result: code === 0 && !timedOut ? 'ok' : 'error',
            detail: `exit=${code ?? signal ?? '?'} timedOut=${timedOut} cmd=${command.slice(0, 200)}`,
          })
          .finally(() => resolve(result));
      });
    });
  }

  private targetLabel(target: ConsoleTarget): string {
    if (target.kind === 'vm') return `${target.sourceId}:vm/${target.vmid ?? '?'}`;
    return target.kind === 'ct'
      ? `${target.sourceId}:ct/${target.vmid ?? '?'}`
      : `${target.sourceId}:node-shell`;
  }

  attach(ws: WebSocket, ticket: ConsoleTicket): void {
    const target = ticket.target;
    if (target.kind === 'vm') {
      this.attachVm(ws, ticket);
      return;
    }
    const cfg = this.config;
    if (!cfg) {
      ws.close(1011, 'console not configured');
      return;
    }
    if (target.kind === 'ct') {
      if (!Number.isInteger(target.vmid) || (target.vmid ?? 0) <= 0) {
        ws.close(1011, 'invalid vmid');
        return;
      }
    }
    const remote =
      target.kind === 'ct'
        ? `${INITIAL_STTY}exec pct enter ${target.vmid}`
        : `${INITIAL_STTY}exec bash -l`;
    const args = [
      '-tt',
      '-i',
      cfg.keyFile,
      '-o',
      'BatchMode=yes',
      '-o',
      'IdentitiesOnly=yes',
      '-o',
      `StrictHostKeyChecking=${cfg.hostKeyPolicy === 'strict' ? 'yes' : 'accept-new'}`,
      ...(cfg.knownHostsFile ? ['-o', `UserKnownHostsFile=${cfg.knownHostsFile}`] : []),
      '-o',
      'ServerAliveInterval=30',
      '-p',
      String(cfg.port),
      `${cfg.user}@${cfg.host}`,
      remote,
    ];

    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn('ssh', args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) {
      ws.close(1011, `ssh spawn failed: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }

    const label = this.targetLabel(target);
    let closed = false;
    const cleanup = (reason: string): void => {
      if (closed) return;
      closed = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      if (ws.readyState === 1) ws.close(1000, reason);
      void this.audit.write({
        actor: ticket.actor,
        action: 'console.close',
        target: label,
        result: reason === 'exit' || reason === 'client-close' ? 'ok' : 'error',
        detail: reason,
      });
    };

    child.on('error', (e) => {
      this.log.warn('console ssh error', { error: e.message, target: label });
      if (ws.readyState === 1) ws.send(`\r\n[unidash] ssh error: ${e.message}\r\n`);
      cleanup('ssh-error');
    });
    child.on('exit', (code, signal) => {
      cleanup(code === 0 || signal === 'SIGTERM' || signal === null ? 'exit' : `exit-${code ?? signal}`);
    });
    child.stdout.on('data', (chunk: Buffer) => {
      if (ws.readyState === 1) ws.send(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (ws.readyState === 1) ws.send(chunk);
    });
    child.stdin.on('error', () => cleanup('stdin-error'));

    ws.on('message', (data) => {
      if (child.stdin.destroyed) return;
      if (Buffer.isBuffer(data)) child.stdin.write(data);
      else if (Array.isArray(data)) child.stdin.write(Buffer.concat(data));
      else child.stdin.write(Buffer.from(String(data)));
    });
    ws.on('close', () => cleanup('client-close'));
    ws.on('error', () => cleanup('ws-error'));
  }

  private attachVm(ws: WebSocket, ticket: ConsoleTicket): void {
    const session = ticket.vm;
    const label = this.targetLabel(ticket.target);
    if (!session) {
      ws.close(1011, 'VM console session was not prepared');
      return;
    }
    const pveWs: WsClient = new WebSocket(session.wsUrl, {
      headers: { Cookie: session.cookie, Origin: session.origin },
      rejectUnauthorized: session.rejectUnauthorized,
      perMessageDeflate: false,
    });
    let closed = false;
    const cleanup = (reason: string): void => {
      if (closed) return;
      closed = true;
      try {
        pveWs.close();
      } catch {
        // ignore
      }
      if (ws.readyState === 1) ws.close(1000, reason);
      void this.audit.write({
        actor: ticket.actor,
        action: 'console.close',
        target: label,
        result: reason === 'pve-close' || reason === 'client-close' ? 'ok' : 'error',
        detail: reason,
      });
    };
    pveWs.on('open', () => {
      ws.on('message', (data) => {
        if (pveWs.readyState === WebSocket.OPEN) {
          if (Buffer.isBuffer(data)) pveWs.send(data);
          else if (Array.isArray(data)) pveWs.send(Buffer.concat(data));
          else pveWs.send(Buffer.from(String(data)));
        }
      });
    });
    pveWs.on('message', (data) => {
      if (ws.readyState !== 1) return;
      if (Buffer.isBuffer(data)) ws.send(data, { binary: true });
      else if (Array.isArray(data)) ws.send(Buffer.concat(data), { binary: true });
      else ws.send(Buffer.from(String(data)), { binary: true });
    });
    pveWs.on('error', (e) => {
      this.log.warn('console vnc websocket error', { error: e.message, target: label });
      cleanup('pve-error');
    });
    pveWs.on('close', () => cleanup('pve-close'));
    ws.on('close', () => cleanup('client-close'));
    ws.on('error', () => cleanup('ws-error'));
  }
}
