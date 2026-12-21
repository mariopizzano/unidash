import type { ReactNode } from 'react';
import {
  certificateLabel,
  type NewCertErrors,
  type NewCertState,
  type NpmRecord,
} from './types';

export function Field({
  id,
  label,
  hint,
  error,
  required = false,
  children,
  className = '',
}: {
  id?: string;
  label: string;
  hint?: ReactNode;
  error?: string;
  required?: boolean;
  children: ReactNode;
  className?: string;
}): JSX.Element {
  return (
    <div className={`pmx-field npm-field${error ? ' has-error' : ''}${className ? ` ${className}` : ''}`}>
      <label className="npm-label" htmlFor={id}>
        {label}
        {required ? (
          <span className="npm-req" aria-hidden="true">
            {' '}
            *
          </span>
        ) : null}
      </label>
      {children}
      {hint ? <p className="npm-hint">{hint}</p> : null}
      {error ? (
        <p className="npm-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function Toggle({
  id,
  label,
  hint,
  checked,
  onChange,
  disabled = false,
}: {
  id: string;
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}): JSX.Element {
  return (
    <label className={`npm-toggle${disabled ? ' is-disabled' : ''}`} htmlFor={id}>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="npm-toggle-track" aria-hidden="true">
        <span className="npm-toggle-thumb" />
      </span>
      <span className="npm-toggle-copy">
        <span className="npm-toggle-label">{label}</span>
        {hint ? <span className="npm-toggle-hint">{hint}</span> : null}
      </span>
    </label>
  );
}

export function DomainNamesField({
  idPrefix,
  domains,
  onChange,
  error,
  hint,
  label = 'Domain Names',
  addLabel = 'Add domain',
  placeholder = 'example.com',
}: {
  idPrefix: string;
  domains: string[];
  onChange: (next: string[]) => void;
  error?: string;
  hint?: ReactNode;
  label?: string;
  addLabel?: string;
  placeholder?: string;
}): JSX.Element {
  const rows = domains.length > 0 ? domains : [''];
  const labelId = `${idPrefix}-domains-label`;

  const addRow = (): void => {
    onChange([...rows, '']);
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        const next = document.getElementById(`${idPrefix}-domain-${rows.length}`);
        if (next instanceof HTMLInputElement) next.focus();
      });
    }
  };

  return (
    <div className={`pmx-field npm-field npm-domain-field${error ? ' has-error' : ''}`}>
      <span className="npm-label" id={labelId}>
        {label}
        <span className="npm-req" aria-hidden="true">
          {' '}
          *
        </span>
      </span>
      <div className="npm-domain-list" role="group" aria-labelledby={labelId}>
        {rows.map((domain, index) => (
          <div className="npm-domain-row" key={index}>
            <input
              id={`${idPrefix}-domain-${index}`}
              type="text"
              value={domain}
              placeholder={placeholder}
              autoComplete="off"
              spellCheck={false}
              aria-label={`Domain name ${index + 1}`}
              aria-invalid={error ? true : undefined}
              onChange={(event) => {
                const next = rows.slice();
                next[index] = event.target.value;
                onChange(next);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && index === rows.length - 1) {
                  event.preventDefault();
                  addRow();
                }
              }}
            />
            <button
              type="button"
              className="pmx-btn pmx-btn-sm npm-row-remove"
              onClick={() => onChange(rows.length <= 1 ? [''] : rows.filter((_, i) => i !== index))}
              aria-label={`Remove domain ${index + 1}`}
            >
              Remove
            </button>
          </div>
        ))}
      </div>
      <div className="npm-domain-actions">
        <button type="button" className="pmx-btn pmx-btn-sm" onClick={addRow}>
          + {addLabel}
        </button>
      </div>
      {hint ? <p className="npm-hint">{hint}</p> : null}
      {error ? (
        <p className="npm-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function CertificateField({
  idPrefix,
  certificates,
  value,
  onChange,
  allowNew = false,
  error,
  hint,
  newCert,
  onNewCertChange,
  newCertErrors,
  disabled = false,
}: {
  idPrefix: string;
  certificates: NpmRecord[];
  value: number | 'new';
  onChange: (value: number | 'new') => void;
  allowNew?: boolean;
  error?: string;
  hint?: ReactNode;
  newCert?: NewCertState;
  onNewCertChange?: (patch: Partial<NewCertState>) => void;
  newCertErrors?: NewCertErrors;
  disabled?: boolean;
}): JSX.Element {
  const selectId = `${idPrefix}-certificate`;
  const selectValue = value === 'new' ? 'new' : String(value);
  const knownIds = new Set<number>();
  for (const cert of certificates) {
    const id = Number(cert.id);
    if (Number.isFinite(id) && id > 0) knownIds.add(id);
  }
  const missing = typeof value === 'number' && value > 0 && !knownIds.has(value);

  return (
    <div className="npm-cert-field">
      <Field id={selectId} label="SSL Certificate" error={error} hint={hint}>
        <select
          id={selectId}
          value={selectValue}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          onChange={(event) => {
            const raw = event.target.value;
            onChange(raw === 'new' ? 'new' : Number(raw));
          }}
        >
          <option value="0">None</option>
          {certificates.map((cert) => {
            const id = Number(cert.id);
            if (!Number.isFinite(id) || id <= 0) return null;
            return (
              <option key={id} value={String(id)}>
                {certificateLabel(cert)}
              </option>
            );
          })}
          {missing ? <option value={String(value)}>Certificate #{value} (not in list)</option> : null}
          {allowNew ? <option value="new">Request a new Let&apos;s Encrypt certificate</option> : null}
        </select>
      </Field>

      {allowNew && value === 'new' && newCert && onNewCertChange ? (
        <div className="npm-inline-panel">
          <p className="npm-inline-title">New Let&apos;s Encrypt Certificate</p>
          <Field
            id={`${idPrefix}-le-email`}
            label="Let's Encrypt Email"
            required
            error={newCertErrors?.email}
            hint="Used for account registration and expiry notices."
          >
            <input
              id={`${idPrefix}-le-email`}
              type="email"
              autoComplete="email"
              placeholder="admin@example.com"
              value={newCert.email}
              aria-invalid={newCertErrors?.email ? true : undefined}
              onChange={(event) => onNewCertChange({ email: event.target.value })}
            />
          </Field>

          <Toggle
            id={`${idPrefix}-le-dns`}
            label="Use DNS Challenge"
            hint="Required for wildcard domains and hosts that are not reachable over HTTP."
            checked={newCert.dnsChallenge}
            onChange={(checked) => onNewCertChange({ dnsChallenge: checked })}
          />

          {newCert.dnsChallenge ? (
            <>
              <Field
                id={`${idPrefix}-le-dns-provider`}
                label="DNS Provider"
                required
                error={newCertErrors?.dnsProvider}
                hint="Certbot DNS plugin id, for example cloudflare, route53 or digitalocean."
              >
                <input
                  id={`${idPrefix}-le-dns-provider`}
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="cloudflare"
                  value={newCert.dnsProvider}
                  aria-invalid={newCertErrors?.dnsProvider ? true : undefined}
                  onChange={(event) => onNewCertChange({ dnsProvider: event.target.value })}
                />
              </Field>
              <Field
                id={`${idPrefix}-le-dns-creds`}
                label="DNS Provider Credentials"
                hint="Optional credentials content passed to the DNS plugin (for example dns_cloudflare_api_token = ...)."
              >
                <textarea
                  id={`${idPrefix}-le-dns-creds`}
                  className="pmx-textarea"
                  spellCheck={false}
                  rows={4}
                  placeholder="dns_cloudflare_api_token = ..."
                  value={newCert.dnsCredentials}
                  onChange={(event) => onNewCertChange({ dnsCredentials: event.target.value })}
                />
              </Field>
            </>
          ) : null}

          <Toggle
            id={`${idPrefix}-le-agree`}
            label="I agree to the Let's Encrypt Terms of Service"
            hint="Let's Encrypt certificates are requested and renewed automatically by NPM."
            checked={newCert.agree}
            onChange={(checked) => onNewCertChange({ agree: checked })}
          />
          {newCertErrors?.agree ? (
            <p className="npm-error" role="alert">
              {newCertErrors.agree}
            </p>
          ) : null}
          {newCertErrors?.dnsChallenge ? (
            <p className="npm-error" role="alert">
              {newCertErrors.dnsChallenge}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
