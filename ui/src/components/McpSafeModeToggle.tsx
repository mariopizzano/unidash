import { useCallback, useEffect, useState } from 'react';
import type { McpAccessState } from '../types';
import { apiFetch } from '../lib/api';

/**
 * Header switch for MCP safe mode. Safe mode is persisted server-side and
 * forces every MCP write tool to be hidden and denied (read tools stay up).
 * It is intentionally a dashboard-only control and cannot be toggled from MCP.
 */
export function McpSafeModeToggle(): JSX.Element | null {
  const [status, setStatus] = useState<McpAccessState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    try {
      setStatus(await apiFetch<McpAccessState>('/api/v1/mcp/status'));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 30_000);
    return () => window.clearInterval(timer);
  }, [load]);

  if (!status || !status.enabled) return null;

  const toggle = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await apiFetch<McpAccessState>('/api/v1/mcp/safe-mode', {
        method: 'POST',
        body: JSON.stringify({ enabled: !status.safeMode }),
      });
      setStatus(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const on = status.safeMode;
  const title = error
    ? `MCP safe mode error: ${error}`
    : on
      ? 'MCP safe mode is ON: all MCP write tools are hidden and denied. Click to allow writes again.'
      : status.allowWrite
        ? 'MCP safe mode is off: MCP write tools are available. Click to make MCP read-only.'
        : 'MCP writes are disabled by server configuration (UNIDASH_MCP_ALLOW_WRITE=false). Safe mode is off.';

  return (
    <button
      type="button"
      className={`pmx-header-btn mcp-safe-btn${on ? ' is-on' : ''}`}
      aria-pressed={on}
      aria-label={on ? 'MCP safe mode on, disable safe mode' : 'MCP safe mode off, enable safe mode'}
      disabled={busy}
      onClick={() => void toggle()}
      title={title}
    >
      <span className="mcp-safe-dot" aria-hidden="true" />
      <span className="mcp-safe-label">MCP safe: {busy ? '…' : on ? 'ON' : 'off'}</span>
    </button>
  );
}
