import { useEffect, useState, type FormEvent } from 'react';
import type { InstalledPluginInfo, PluginConfigField, PluginsListing } from '../../types';
import { apiFetch } from '../../lib/api';

type FormValue = string | boolean;

function initialValues(plugin: InstalledPluginInfo): Record<string, FormValue> {
  const out: Record<string, FormValue> = {};
  for (const field of plugin.manifest.config ?? []) {
    if (field.type === 'secret') {
      out[field.key] = '';
    } else if (field.type === 'boolean') {
      out[field.key] = Boolean(plugin.config.values[field.key] ?? field.default ?? false);
    } else {
      const current = plugin.config.values[field.key];
      out[field.key] = current !== undefined && current !== null ? String(current) : field.default !== undefined ? String(field.default) : '';
    }
  }
  return out;
}

function fieldDefault(field: PluginConfigField): FormValue {
  if (field.type === 'boolean') return Boolean(field.default ?? false);
  if (field.type === 'secret') return '';
  return field.default !== undefined ? String(field.default) : '';
}

export function PluginConfigForm({
  plugin,
  onSaved,
  onError,
}: {
  plugin: InstalledPluginInfo;
  onSaved: (listing: PluginsListing) => void;
  onError?: (message: string) => void;
}): JSX.Element {
  const fields = plugin.manifest.config ?? [];
  const [values, setValues] = useState<Record<string, FormValue>>(() => initialValues(plugin));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setValues(initialValues(plugin));
    setNotice(null);
  }, [plugin.id, plugin.version, plugin.active, plugin.installedAt]);

  const setValue = (key: string, value: FormValue): void => {
    setValues((prev) => ({ ...prev, [key]: value }));
    setNotice(null);
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const config: Record<string, unknown> = {};
      for (const field of fields) {
        const raw = values[field.key] ?? fieldDefault(field);
        if (field.type === 'secret') {
          const secret = typeof raw === 'string' ? raw : '';
          if (secret.length > 0) config[field.key] = secret;
          continue;
        }
        if (field.type === 'boolean') {
          config[field.key] = Boolean(raw);
          continue;
        }
        const text = typeof raw === 'string' ? raw.trim() : String(raw);
        if (field.type === 'number') {
          if (text === '') config[field.key] = '';
          else {
            const parsed = Number(text);
            if (!Number.isFinite(parsed)) throw new Error(`${field.label} must be a number`);
            config[field.key] = parsed;
          }
        } else {
          config[field.key] = text;
        }
      }
      const listing = await apiFetch<PluginsListing>(
        `/api/v1/plugins/${encodeURIComponent(plugin.id)}/config`,
        { method: 'POST', body: JSON.stringify({ config }) },
      );
      // Clear secret inputs after a successful save; stored secrets stay server-side.
      setValues((prev) => {
        const next = { ...prev };
        for (const field of fields) {
          if (field.type === 'secret') next[field.key] = '';
        }
        return next;
      });
      setNotice('Configuration saved. Plugin reloaded.');
      onSaved(listing);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      onError?.(message);
    } finally {
      setSaving(false);
    }
  };

  if (fields.length === 0) {
    return <p className="pmx-muted">This plugin has no configuration fields.</p>;
  }

  return (
    <form className="plugin-config-form" onSubmit={(event) => void submit(event)}>
      {plugin.config.missing.length > 0 ? (
        <p className="pmx-muted plugin-config-note">
          Missing required fields: <strong>{plugin.config.missing.join(', ')}</strong>
        </p>
      ) : null}
      <div className="pmx-form-grid">
        {fields.map((field) => {
          const key = field.key;
          const value = values[key] ?? fieldDefault(field);
          if (field.type === 'boolean') {
            return (
              <label key={key} className="pmx-field plugin-check-field">
                <span>
                  {field.label}
                  {field.required ? ' *' : ''}
                </span>
                <span className="plugin-check-row">
                  <input
                    type="checkbox"
                    checked={Boolean(value)}
                    onChange={(event) => setValue(key, event.target.checked)}
                  />
                  <span>{Boolean(value) ? 'Enabled' : 'Disabled'}</span>
                </span>
                {field.help ? <small className="plugin-help">{field.help}</small> : null}
              </label>
            );
          }
          if (field.type === 'select') {
            return (
              <label key={key} className="pmx-field">
                <span>
                  {field.label}
                  {field.required ? ' *' : ''}
                </span>
                <select
                  className="pmx-select"
                  value={String(value)}
                  onChange={(event) => setValue(key, event.target.value)}
                >
                  {!field.required ? <option value="">Default</option> : null}
                  {(field.options ?? []).map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                {field.help ? <small className="plugin-help">{field.help}</small> : null}
              </label>
            );
          }
          const isSecret = field.type === 'secret';
          const secretSet = plugin.config.secretsSet[key] === true;
          return (
            <label key={key} className="pmx-field">
              <span>
                {field.label}
                {field.required ? ' *' : ''}
              </span>
              <input
                className="pmx-input"
                type={isSecret ? 'password' : field.type === 'number' ? 'number' : 'text'}
                value={String(value)}
                placeholder={
                  isSecret
                    ? secretSet
                      ? '•••••••• (leave blank to keep)'
                      : (field.placeholder ?? 'Secret value')
                    : (field.placeholder ?? '')
                }
                autoComplete={isSecret ? 'new-password' : 'off'}
                spellCheck={false}
                onChange={(event) => setValue(key, event.target.value)}
              />
              {field.help ? <small className="plugin-help">{field.help}</small> : null}
              {field.env ? (
                <small className="plugin-help">
                  Environment fallback: <span className="mono">{field.env}</span>
                </small>
              ) : null}
              {isSecret && secretSet ? <small className="plugin-help">A secret is stored server-side.</small> : null}
            </label>
          );
        })}
      </div>
      {error ? <p className="pmx-alert pmx-alert-danger">{error}</p> : null}
      {notice ? <p className="pmx-alert pmx-alert-info">{notice}</p> : null}
      <div className="plugin-form-actions">
        <button type="submit" className="pmx-btn pmx-btn-primary" disabled={saving}>
          {saving ? 'Saving…' : 'Save configuration'}
        </button>
      </div>
    </form>
  );
}
