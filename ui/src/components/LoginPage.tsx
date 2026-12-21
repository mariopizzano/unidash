import { useState, type FormEvent } from 'react';
import type { AuthMe } from '../lib/auth';
import { loginRequest } from '../lib/auth';

export function LoginPage({
  me,
  onLoggedIn,
}: {
  me: AuthMe;
  onLoggedIn: () => void;
}): JSX.Element {
  const [username, setUsername] = useState(me.username ?? 'admin');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await loginRequest(username, password, totp);
      onLoggedIn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pmx-login">
      <div className="pmx-login-top">unidash</div>
      <form className="pmx-login-card" onSubmit={(event) => void submit(event)}>
        <div className="pmx-login-brand">
          <span className="pmx-login-logo" aria-hidden="true">
            U
          </span>
          <div>
            <h1>unidash</h1>
            <p>Proxmox VE · PBS · Hosts console</p>
          </div>
        </div>

        {error ? (
          <div className="pmx-alert pmx-alert-error" role="alert">
            {error}
          </div>
        ) : null}

        <label className="pmx-field">
          <span>User name</span>
          <input
            type="text"
            name="username"
            value={username}
            autoComplete="username"
            autoFocus
            onChange={(event) => setUsername(event.target.value)}
            disabled={busy}
          />
        </label>

        <label className="pmx-field">
          <span>Password</span>
          <input
            type="password"
            name="password"
            value={password}
            autoComplete="current-password"
            onChange={(event) => setPassword(event.target.value)}
            disabled={busy}
          />
        </label>

        {me.totpRequired ? (
          <label className="pmx-field" htmlFor="login-totp">
            <span>Authenticator code (TOTP)</span>
            <input
              id="login-totp"
              name="totp"
              type="text"
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              placeholder="6 digits"
              value={totp}
              autoComplete="one-time-code"
              aria-label="Authenticator code (TOTP)"
              onChange={(event) => setTotp(event.target.value.replace(/\D/g, '').slice(0, 6))}
              disabled={busy}
            />
          </label>
        ) : null}

        <button type="submit" className="pmx-btn pmx-btn-primary pmx-login-submit" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>

        <p className="pmx-login-note">
          Session cookie is HttpOnly and SameSite=Strict. Repeated failures are rate limited.
        </p>
      </form>
      <div className="pmx-login-foot">
        {me.features.hostShell
          ? 'Host shell enabled — protected by TOTP'
          : me.features.shell
            ? 'User shell enabled'
            : 'Read-only console features'}
      </div>
    </div>
  );
}
