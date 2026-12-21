import { useEffect, useRef, useState, type FormEvent } from 'react';
import RFB from '@novnc/novnc';
import { apiFetch } from '../lib/api';
import { ReauthForm } from './ReauthForm';

interface VncSession {
  wsPath: string;
  vncPassword: string;
}

export function VmConsole({
  sourceId,
  vmid,
  node,
  label,
  enabled,
}: {
  sourceId: string;
  vmid?: number;
  node?: string;
  label: string;
  enabled: boolean;
}): JSX.Element {
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [session, setSession] = useState<VncSession | null>(null);
  const [status, setStatus] = useState('connecting');
  const screenRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!session || !screenRef.current) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}${session.wsPath}`;
    const rfb = new RFB(screenRef.current, url, { wsProtocols: ['binary'] });
    rfb.scaleViewport = true;
    rfb.resizeSession = true;
    rfb.viewOnly = false;
    rfb.focusOnClick = true;
    rfb.background = '#1f1f1f';
    const onConnect = (): void => setStatus('connected');
    const onDisconnect = (): void => setStatus('disconnected');
    const onCredentials = (): void => rfb.sendCredentials({ password: session.vncPassword });
    const onSecurity = (): void => {
      setStatus('error');
      setError('VNC security failure');
    };
    rfb.addEventListener('connect', onConnect);
    rfb.addEventListener('disconnect', onDisconnect);
    rfb.addEventListener('credentialsrequired', onCredentials);
    rfb.addEventListener('securityfailure', onSecurity);
    return () => {
      rfb.removeEventListener('connect', onConnect);
      rfb.removeEventListener('disconnect', onDisconnect);
      rfb.removeEventListener('credentialsrequired', onCredentials);
      rfb.removeEventListener('securityfailure', onSecurity);
      try {
        rfb.disconnect();
      } catch {
        // ignore
      }
    };
  }, [session]);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (busy || !vmid || !node) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ wsPath: string; vncPassword?: string }>('/api/v1/console/ticket', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'vm',
          sourceId,
          vmid,
          node,
          password,
          ...(totp ? { totp } : {}),
        }),
      });
      setPassword('');
      setTotp('');
      setStatus('connecting');
      setSession({ wsPath: res.wsPath, vncPassword: res.vncPassword ?? '' });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!enabled) {
    return (
      <p className="pmx-muted">
        Console and shell are disabled. Set UNIDASH_ENABLE_SHELL=true and configure TOTP to enable them.
      </p>
    );
  }
  if (!vmid || !node) return <p className="pmx-muted">VM node/VMID unavailable.</p>;

  if (session) {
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
              setSession(null);
              setStatus('connecting');
            }}
          >
            Close session
          </button>
        </div>
        {error ? <div className="pmx-alert pmx-alert-error">{error}</div> : null}
        <div className="pmx-vnc" ref={screenRef} />
      </div>
    );
  }

  return (
    <div className="pmx-console">
      <p className="pmx-muted" style={{ marginTop: 0 }}>
        Re-authentication is required before opening the graphical console of {label}. The session is audited and
        restricted to the configured IP ranges.
      </p>
      {error ? <div className="pmx-alert pmx-alert-error">{error}</div> : null}
      <ReauthForm
        idPrefix="vm-console"
        password={password}
        totp={totp}
        onPassword={setPassword}
        onTotp={setTotp}
        busy={busy}
        submitLabel="Open console"
        onSubmit={(event) => void submit(event)}
      />
    </div>
  );
}
