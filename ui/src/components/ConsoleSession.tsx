import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { apiFetch } from '../lib/api';
import { ReauthForm } from './ReauthForm';

export function ConsoleSession({
  kind,
  sourceId,
  vmid,
  label,
  enabled,
  disabledReason,
}: {
  kind: 'node' | 'ct';
  sourceId: string;
  vmid?: number;
  label: string;
  enabled: boolean;
  disabledReason?: string;
}): JSX.Element {
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wsPath, setWsPath] = useState<string | null>(null);
  const [status, setStatus] = useState('connecting');
  const terminalRef = useRef<HTMLDivElement>(null);
  const termInstance = useRef<Terminal | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    if (!wsPath || !terminalRef.current) return;
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: 'Consolas, "Liberation Mono", Menlo, monospace',
      fontSize: 12,
      theme: { background: '#1f1f1f', foreground: '#dddddd' },
      cols: 110,
      rows: 30,
      convertEol: false,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(terminalRef.current);
    try {
      fit.fit();
    } catch {
      // keep default 110x30
    }
    term.writeln(`Connecting to ${label}...`);
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}${wsPath}`);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      setStatus('connected');
      term.clear();
      term.focus();
    };
    ws.onmessage = (event) => {
      if (typeof event.data === 'string') term.write(event.data);
      else if (event.data instanceof ArrayBuffer) term.write(new Uint8Array(event.data));
    };
    ws.onclose = () => {
      setStatus('closed');
      term.writeln('\r\n[session closed]');
    };
    ws.onerror = () => {
      setStatus('error');
      term.writeln('\r\n[session error]');
    };
    const dataSub = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(data);
    });
    const onResize = () => {
      try {
        fit.fit();
      } catch {
        // ignore
      }
    };
    window.addEventListener('resize', onResize);
    termInstance.current = term;
    wsRef.current = ws;
    return () => {
      window.removeEventListener('resize', onResize);
      dataSub.dispose();
      try {
        ws.close();
      } catch {
        // ignore
      }
      term.dispose();
      termInstance.current = null;
      wsRef.current = null;
    };
  }, [wsPath, label]);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ token: string; wsPath: string }>('/api/v1/console/ticket', {
        method: 'POST',
        body: JSON.stringify({
          kind,
          sourceId,
          ...(vmid !== undefined ? { vmid } : {}),
          password,
          ...(totp ? { totp } : {}),
        }),
      });
      setPassword('');
      setTotp('');
      setStatus('connecting');
      setWsPath(res.wsPath);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!enabled) {
    return <p className="pmx-muted">{disabledReason ?? 'Console and shell are disabled.'}</p>;
  }

  if (wsPath) {
    return (
      <div className="pmx-console">
        <div className="pmx-console-bar">
          <span>
            {label} · <strong>{status}</strong>
          </span>
          <button
            type="button"
            className="pmx-btn pmx-btn-sm"
            onClick={() => {
              setWsPath(null);
              setStatus('connecting');
            }}
          >
            Close session
          </button>
        </div>
        <div className="pmx-terminal" ref={terminalRef} />
      </div>
    );
  }

  return (
    <div className="pmx-console">
      <p className="pmx-muted" style={{ marginTop: 0 }}>
        Re-authentication is required before opening {label}. The session is audited and restricted to
        the configured IP ranges.
      </p>
      {error ? <div className="pmx-alert pmx-alert-error">{error}</div> : null}
      <ReauthForm
        idPrefix="console"
        password={password}
        totp={totp}
        onPassword={setPassword}
        onTotp={setTotp}
        busy={busy}
        submitLabel="Open session"
        onSubmit={(event) => void submit(event)}
      />
    </div>
  );
}
