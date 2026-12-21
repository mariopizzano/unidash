import { execFile } from 'node:child_process';
import { ProviderError, errorMessage } from '../../core/errors.js';
import type { SshHostProviderConfig } from '../../core/config.js';

export interface SshResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Runs one remote command, with no user-supplied arguments. The command string
 * comes from the instance config; the remote side is expected to allow only
 * that command (forced command in authorized_keys or a dedicated agent).
 */
export function runRemote(cfg: SshHostProviderConfig, command: string, timeoutMs = 10_000): Promise<SshResult> {
  return new Promise((resolve, reject) => {
    const args = [
      '-i',
      cfg.keyFile,
      '-o',
      'BatchMode=yes',
      '-o',
      'IdentitiesOnly=yes',
      '-o',
      `StrictHostKeyChecking=${cfg.hostKeyPolicy === 'strict' ? 'yes' : 'accept-new'}`,
      '-o',
      `ConnectTimeout=${Math.max(2, Math.round(timeoutMs / 1000))}`,
      '-p',
      String(cfg.port),
      ...(cfg.knownHostsFile ? ['-o', `UserKnownHostsFile=${cfg.knownHostsFile}`] : []),
      `${cfg.user}@${cfg.host}`,
      command,
    ];

    execFile('ssh', args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        const e = err as NodeJS.ErrnoException & { code?: number | string };
        if (e.code === 'ENOENT') {
          reject(new ProviderError('ssh', 'network', 'ssh binary not found in PATH'));
          return;
        }
        reject(new ProviderError('ssh', 'network', `ssh failed: ${errorMessage(err)} ${stderr.trim()}`));
        return;
      }
      resolve({ code: 0, stdout, stderr });
    });
  });
}
