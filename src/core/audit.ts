import { appendFile, mkdir, readFile, rename, stat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export interface AuditEvent {
  ts: string;
  actor: string;
  action: string;
  target?: string;
  result: 'ok' | 'error';
  detail?: string;
}

/**
 * Append-only audit log in JSONL, with size-based rotation.
 * Phase 1 records system events (startup, health changes, poll errors).
 * Phase 2 actions will be recorded here before and after execution.
 */
export class AuditLog {
  private readonly file: string;
  private ready: Promise<void> | null = null;

  constructor(
    dataDir: string,
    private readonly maxBytes = 5 * 1024 * 1024,
  ) {
    this.file = join(dataDir, 'audit.jsonl');
  }

  private ensure(): Promise<void> {
    this.ready ??= mkdir(dirname(this.file), { recursive: true }).then(
      () => undefined,
      (e: unknown) => {
        this.ready = null;
        throw e;
      },
    );
    return this.ready;
  }

  private async rotate(): Promise<void> {
    try {
      const info = await stat(this.file);
      if (info.size < this.maxBytes) return;
      await unlink(`${this.file}.1`).catch(() => undefined);
      await rename(this.file, `${this.file}.1`);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }

  async write(event: Omit<AuditEvent, 'ts'> & { ts?: string }): Promise<void> {
    await this.ensure();
    await this.rotate();
    const record: AuditEvent = { ...event, ts: event.ts ?? new Date().toISOString() };
    await appendFile(this.file, `${JSON.stringify(record)}\n`, 'utf8');
  }

  async tail(limit = 50): Promise<AuditEvent[]> {
    let text: string;
    try {
      text = await readFile(this.file, 'utf8');
    } catch {
      return [];
    }
    const lines = text.trim().split('\n').filter(Boolean).slice(-limit);
    const out: AuditEvent[] = [];
    for (const line of lines) {
      try {
        out.push(JSON.parse(line) as AuditEvent);
      } catch {
        // skip a corrupted line instead of failing the endpoint
      }
    }
    return out;
  }
}
