import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AuditLog } from './audit.js';
import { errorMessage } from './errors.js';
import type { Logger } from './logger.js';

export interface McpAccessState {
  /** true when the MCP endpoint has a bearer token configured */
  enabled: boolean;
  /** configured value of mcp.allowWrite / UNIDASH_MCP_ALLOW_WRITE */
  allowWrite: boolean;
  /** runtime dashboard switch persisted in <dataDir>/mcp-safe-mode.json */
  safeMode: boolean;
  /** effective write access: allowWrite && !safeMode */
  writeEnabled: boolean;
}

export interface McpAccessOptions {
  dataDir: string;
  mcpEnabled: boolean;
  allowWriteConfigured: boolean;
  audit?: AuditLog;
  log?: Logger;
}

/**
 * Runtime MCP write-access guard. Safe mode is a dashboard-controlled switch
 * that forces MCP into read-only mode even when UNIDASH_MCP_ALLOW_WRITE=true.
 * It is persisted under the data directory and cannot be changed from MCP.
 */
export class McpAccessControl {
  private safeMode = false;
  private readonly file: string;

  constructor(private readonly options: McpAccessOptions) {
    this.file = join(options.dataDir, 'mcp-safe-mode.json');
    try {
      if (!existsSync(this.file)) return;
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as { safeMode?: unknown };
      if (typeof parsed.safeMode === 'boolean') this.safeMode = parsed.safeMode;
    } catch (e) {
      options.log?.warn('mcp.safe_mode.read_failed', { error: errorMessage(e) });
    }
  }

  state(): McpAccessState {
    return {
      enabled: this.options.mcpEnabled,
      allowWrite: this.options.allowWriteConfigured,
      safeMode: this.safeMode,
      writeEnabled: this.canWrite(),
    };
  }

  /** Effective write permission for tools/list and tools/call. */
  canWrite(): boolean {
    return this.options.allowWriteConfigured && !this.safeMode;
  }

  async setSafeMode(enabled: boolean, actor = 'api'): Promise<McpAccessState> {
    if (typeof enabled !== 'boolean') throw new TypeError('enabled must be a boolean');
    try {
      this.safeMode = enabled;
      await mkdir(dirname(this.file), { recursive: true });
      const temp = `${this.file}.${randomUUID()}.tmp`;
      await writeFile(temp, `${JSON.stringify({ safeMode: enabled }, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      try {
        await rename(temp, this.file);
      } catch {
        await rm(this.file, { force: true });
        await rename(temp, this.file);
      }
      try {
        await chmod(this.file, 0o600);
      } catch {
        // best effort on platforms without POSIX modes
      }
      if (this.options.audit) {
        await this.options.audit.write({
          actor,
          action: 'mcp.safe_mode',
          target: enabled ? 'on' : 'off',
          result: 'ok',
        });
      }
      return this.state();
    } catch (e) {
      this.safeMode = !enabled;
      if (this.options.audit) {
        await this.options.audit
          .write({
            actor,
            action: 'mcp.safe_mode',
            target: enabled ? 'on' : 'off',
            result: 'error',
            detail: errorMessage(e).slice(0, 300),
          })
          .catch(() => undefined);
      }
      throw e;
    }
  }
}
