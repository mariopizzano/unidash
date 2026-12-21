import type { FormEvent } from 'react';
import { getAuthUsername } from '../lib/auth';

/**
 * Shared password + TOTP re-authentication form for shells and consoles.
 *
 * Password managers need a username field inside the same form as the password;
 * without it they fill the first visible text input on the page (the resource
 * search). The username is read-only context and is never sent to the API.
 */
export function ReauthForm({
  idPrefix,
  password,
  totp,
  onPassword,
  onTotp,
  busy,
  submitLabel,
  onSubmit,
}: {
  idPrefix: string;
  password: string;
  totp: string;
  onPassword: (value: string) => void;
  onTotp: (value: string) => void;
  busy: boolean;
  submitLabel: string;
  onSubmit: (event: FormEvent) => void;
}): JSX.Element {
  return (
    <form className="pmx-console-form" autoComplete="on" onSubmit={onSubmit}>
      <label className="sr-only" htmlFor={`${idPrefix}-username`}>
        User name
      </label>
      <input
        className="sr-only"
        id={`${idPrefix}-username`}
        name="username"
        type="text"
        autoComplete="username"
        defaultValue={getAuthUsername() ?? 'admin'}
        tabIndex={-1}
        aria-hidden="true"
      />
      <label className="pmx-field" htmlFor={`${idPrefix}-password`}>
        <span>Password</span>
        <input
          id={`${idPrefix}-password`}
          name="password"
          type="password"
          value={password}
          autoComplete="current-password"
          onChange={(event) => onPassword(event.target.value)}
          disabled={busy}
        />
      </label>
      <label className="pmx-field" htmlFor={`${idPrefix}-totp`}>
        <span>Authenticator code (TOTP)</span>
        <input
          id={`${idPrefix}-totp`}
          name="totp"
          type="text"
          inputMode="numeric"
          pattern="[0-9]{6}"
          maxLength={6}
          value={totp}
          placeholder="6 digits"
          autoComplete="one-time-code"
          aria-label="Authenticator code (TOTP)"
          onChange={(event) => onTotp(event.target.value.replace(/\D/g, '').slice(0, 6))}
          disabled={busy}
        />
      </label>
      <button type="submit" className="pmx-btn pmx-btn-primary" disabled={busy || !password}>
        {busy ? 'Verifying…' : submitLabel}
      </button>
    </form>
  );
}
