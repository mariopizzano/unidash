import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type {
  InstalledPluginInfo,
  PluginUiFormField,
  PluginUiTab,
  PluginUiWidget,
} from '../../types';
import { apiFetch } from '../../lib/api';
import { EmptyState } from '../ui';
import { formatPluginValue, pluginPath, PluginBadge, valueTone } from './format';

interface SourceState {
  loading: boolean;
  result?: unknown;
  error?: string;
}

type SourceMap = Record<string, SourceState>;

function callPluginTool(pluginId: string, tool: string, args: Record<string, unknown>): Promise<unknown> {
  return apiFetch<{ ok: boolean; result: unknown }>(
    `/api/v1/plugins/${encodeURIComponent(pluginId)}/tools/${encodeURIComponent(tool)}`,
    { method: 'POST', body: JSON.stringify(args) },
  ).then((response) => response.result);
}

function PluginFormWidget({
  pluginId,
  widget,
  onSubmitted,
}: {
  pluginId: string;
  widget: Extract<PluginUiWidget, { type: 'form' }>;
  onSubmitted: () => void;
}): JSX.Element {
  const initial = useMemo(() => {
    const values: Record<string, string | boolean> = {};
    for (const field of widget.fields) {
      if (field.type === 'boolean') values[field.key] = Boolean(field.default ?? false);
      else values[field.key] = field.default !== undefined ? String(field.default) : '';
    }
    return values;
  }, [widget]);
  const [values, setValues] = useState<Record<string, string | boolean>>(initial);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<unknown>(undefined);
  const [done, setDone] = useState(false);

  useEffect(() => {
    setValues(initial);
    setError(null);
    setResult(undefined);
    setDone(false);
  }, [initial, pluginId]);

  const setValue = (key: string, value: string | boolean): void => {
    setValues((prev) => ({ ...prev, [key]: value }));
    setDone(false);
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (submitting) return;
    if (widget.confirm && !window.confirm(widget.confirm)) return;
    setSubmitting(true);
    setError(null);
    setResult(undefined);
    setDone(false);
    try {
      const args: Record<string, unknown> = {};
      for (const field of widget.fields) {
        const raw = values[field.key];
        if (field.type === 'boolean') {
          args[field.key] = Boolean(raw);
          continue;
        }
        const text = typeof raw === 'string' ? raw.trim() : '';
        if (text.length === 0) {
          if (field.required) throw new Error(`${field.label} is required`);
          continue;
        }
        if (field.type === 'number') {
          const n = Number(text);
          if (!Number.isFinite(n)) throw new Error(`${field.label} must be a number`);
          args[field.key] = n;
        } else {
          args[field.key] = text;
        }
      }
      const response = await callPluginTool(pluginId, widget.tool, args);
      setResult(response);
      setDone(true);
      onSubmitted();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <article className="pmx-panel plugin-widget">
      <div className="pmx-panel-head">
        <div className="pmx-panel-title">
          <h2>{widget.title}</h2>
          {widget.description ? <p>{widget.description}</p> : null}
        </div>
      </div>
      <div className="pmx-panel-body">
        <form className="plugin-form-widget" onSubmit={(event) => void submit(event)}>
          <div className="pmx-form-grid">
            {widget.fields.map((field) => (
              <PluginFormField
                key={field.key}
                field={field}
                value={values[field.key] ?? ''}
                onChange={(value) => setValue(field.key, value)}
              />
            ))}
          </div>
          {error ? <p className="pmx-alert pmx-alert-danger">{error}</p> : null}
          {done ? <p className="pmx-alert pmx-alert-info">Tool completed.</p> : null}
          <div className="plugin-form-actions">
            <button type="submit" className="pmx-btn pmx-btn-primary" disabled={submitting}>
              {submitting ? 'Running…' : (widget.submitLabel ?? 'Run')}
            </button>
          </div>
        </form>
        {done ? (
          <details className="plugin-result" open>
            <summary>Result</summary>
            <pre className="plugin-json">{JSON.stringify(result ?? null, null, 2)}</pre>
          </details>
        ) : null}
      </div>
    </article>
  );
}

function PluginFormField({
  field,
  value,
  onChange,
}: {
  field: PluginUiFormField;
  value: string | boolean;
  onChange: (value: string | boolean) => void;
}): JSX.Element {
  if (field.type === 'boolean') {
    return (
      <label className="pmx-field plugin-check-field">
        <span>
          {field.label}
          {field.required ? ' *' : ''}
        </span>
        <span className="plugin-check-row">
          <input
            type="checkbox"
            checked={Boolean(value)}
            onChange={(event) => onChange(event.target.checked)}
          />
          <span>{Boolean(value) ? 'Yes' : 'No'}</span>
        </span>
        {field.help ? <small className="plugin-help">{field.help}</small> : null}
      </label>
    );
  }
  if (field.type === 'select') {
    return (
      <label className="pmx-field">
        <span>
          {field.label}
          {field.required ? ' *' : ''}
        </span>
        <select
          className="pmx-select"
          value={String(value)}
          onChange={(event) => onChange(event.target.value)}
        >
          {!field.required ? <option value="">(any)</option> : null}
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
  return (
    <label className="pmx-field">
      <span>
        {field.label}
        {field.required ? ' *' : ''}
      </span>
      <input
        className="pmx-input"
        type={field.type === 'number' ? 'number' : field.type === 'password' ? 'password' : 'text'}
        value={String(value)}
        placeholder={field.placeholder ?? ''}
        autoComplete={field.type === 'password' ? 'new-password' : 'off'}
        spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
      />
      {field.help ? <small className="plugin-help">{field.help}</small> : null}
    </label>
  );
}

function SourceError({ source }: { source: SourceState | undefined }): JSX.Element | null {
  if (!source) return null;
  if (source.error) return <p className="pmx-alert pmx-alert-danger">Tool failed: {source.error}</p>;
  if (source.loading) return <p className="pmx-muted plugin-loading">Loading data…</p>;
  return null;
}

export function PluginTab({
  plugin,
  tab,
  refreshNonce = 0,
  onOpenPlugins,
}: {
  plugin: InstalledPluginInfo;
  tab: PluginUiTab;
  refreshNonce?: number;
  onOpenPlugins?: () => void;
}): JSX.Element {
  const sources = useMemo(() => tab.sources ?? [], [tab]);
  const [sourceData, setSourceData] = useState<SourceMap>({});
  const [reloadKey, setReloadKey] = useState(0);
  const requestSeq = useRef(0);

  const loadSources = useCallback(async (): Promise<void> => {
    const seq = requestSeq.current + 1;
    requestSeq.current = seq;
    if (sources.length === 0) {
      setSourceData({});
      return;
    }
    setSourceData((prev) => {
      const next: SourceMap = { ...prev };
      for (const source of sources) {
        next[source.id] = { loading: true, ...(prev[source.id]?.result !== undefined ? { result: prev[source.id]?.result } : {}) };
      }
      return next;
    });
    await Promise.all(
      sources.map(async (source) => {
        try {
          const result = await callPluginTool(plugin.id, source.tool, source.args ?? {});
          if (requestSeq.current !== seq) return;
          setSourceData((prev) => ({ ...prev, [source.id]: { loading: false, result } }));
        } catch (e) {
          if (requestSeq.current !== seq) return;
          const message = e instanceof Error ? e.message : String(e);
          setSourceData((prev) => ({ ...prev, [source.id]: { loading: false, error: message } }));
        }
      }),
    );
  }, [plugin.id, sources]);

  useEffect(() => {
    void loadSources();
    return () => {
      requestSeq.current += 1;
    };
  }, [loadSources, reloadKey, refreshNonce, plugin.version, plugin.installedAt]);

  const refresh = (): void => setReloadKey((n) => n + 1);

  if (!plugin.config.configured) {
    return (
      <div className="pmx-views">
        <article className="pmx-panel">
          <div className="pmx-panel-head">
            <div className="pmx-panel-title">
              <h2>{plugin.name} needs configuration</h2>
              <p>
                {tab.title} becomes available after setting the required fields
                {plugin.config.missing.length > 0 ? `: ${plugin.config.missing.join(', ')}` : ''}.
              </p>
            </div>
            {onOpenPlugins ? (
              <div className="pmx-panel-tools">
                <button type="button" className="pmx-btn pmx-btn-primary" onClick={onOpenPlugins}>
                  Open plugin manager
                </button>
              </div>
            ) : null}
          </div>
        </article>
      </div>
    );
  }

  const firstSourceId = sources[0]?.id;

  const renderWidget = (widget: PluginUiWidget, index: number): JSX.Element => {
    if (widget.type === 'text') {
      return (
        <article key={`text-${index}`} className="pmx-panel plugin-widget">
          {widget.title ? (
            <div className="pmx-panel-head">
              <div className="pmx-panel-title">
                <h2>{widget.title}</h2>
              </div>
            </div>
          ) : null}
          <div className="pmx-panel-body">
            <p className="plugin-text">{widget.content}</p>
          </div>
        </article>
      );
    }

    if (widget.type === 'stats') {
      const items = widget.items;
      const defaultSourceId = widget.source ?? firstSourceId;
      return (
        <section key={`stats-${index}`} className="plugin-widget-section">
          {widget.title ? <h3 className="plugin-section-title">{widget.title}</h3> : null}
          <div className="kpi-grid">
            {items.map((item, itemIndex) => {
              const sourceId = item.source ?? defaultSourceId;
              const source = sourceId ? sourceData[sourceId] : undefined;
              const value = pluginPath(source?.result, item.path);
              const tone = valueTone(value, item.toneMap, item.tone);
              return (
                <article key={`${item.label}-${itemIndex}`} className="kpi plugin-kpi">
                  <p className="kpi-label">{item.label}</p>
                  {tone ? (
                    <p className="kpi-value plugin-kpi-badge">
                      <PluginBadge value={value} tone={tone} format={item.format} />
                    </p>
                  ) : (
                    <p className={`kpi-value${item.format === 'code' ? ' plugin-code' : ''}`}>
                      {source?.loading && value === undefined ? '…' : formatPluginValue(value, item.format)}
                    </p>
                  )}
                  {source?.error ? <p className="kpi-footer plugin-kpi-error">{source.error}</p> : null}
                </article>
              );
            })}
          </div>
        </section>
      );
    }

    if (widget.type === 'table') {
      const sourceId = widget.source;
      const source = sourceData[sourceId];
      const raw = pluginPath(source?.result, widget.path);
      const rows = Array.isArray(raw) ? raw : raw !== null && raw !== undefined && typeof raw === 'object' ? [raw] : [];
      return (
        <article key={`table-${index}`} className="pmx-panel plugin-widget">
          <div className="pmx-panel-head">
            <div className="pmx-panel-title">
              {widget.title ? <h2>{widget.title}</h2> : null}
              <p>
                {source?.loading ? 'Loading…' : source?.error ? 'Source unavailable' : `${rows.length} row${rows.length === 1 ? '' : 's'}`}
              </p>
            </div>
          </div>
          <div className="pmx-panel-body">
            <SourceError source={source} />
            {rows.length === 0 && !source?.loading && !source?.error ? (
              <EmptyState title="No data" text="The tool returned no rows." />
            ) : rows.length > 0 ? (
              <div className="pmx-table-wrap">
                <table className="pmx-table">
                  <thead>
                    <tr>
                      {widget.columns.map((column) => (
                        <th key={column.key} scope="col">
                          {column.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, rowIndex) => (
                      <tr key={rowIndex}>
                        {widget.columns.map((column) => {
                          const value = pluginPath(row, column.key);
                          const formatted = formatPluginValue(value, column.format);
                          const isBadge = column.format === 'badge' || column.toneMap !== undefined;
                          return (
                            <td
                              key={column.key}
                              data-label={column.label}
                              className={column.format === 'code' ? 'plugin-code' : undefined}
                              title={formatted}
                            >
                              {isBadge ? (
                                <PluginBadge value={value} toneMap={column.toneMap} format={column.format} />
                              ) : (
                                <span className="plugin-cell">{formatted}</span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </div>
        </article>
      );
    }

    if (widget.type === 'form') {
      return (
        <PluginFormWidget
          key={`form-${index}`}
          pluginId={plugin.id}
          widget={widget}
          onSubmitted={refresh}
        />
      );
    }

    const sourceId = widget.source ?? firstSourceId;
    const source = sourceId ? sourceData[sourceId] : undefined;
    const value = pluginPath(source?.result, widget.path);
    return (
      <article key={`json-${index}`} className="pmx-panel plugin-widget">
        <div className="pmx-panel-head">
          <div className="pmx-panel-title">
            <h2>{widget.title ?? 'Raw data'}</h2>
          </div>
        </div>
        <div className="pmx-panel-body">
          <SourceError source={source} />
          <pre className="plugin-json">{source?.loading && value === undefined ? 'Loading…' : JSON.stringify(value ?? null, null, 2)}</pre>
        </div>
      </article>
    );
  };

  return (
    <div className="pmx-views plugin-tab">
      <div className="pmx-toolbar">
        <div className="pmx-panel-title">
          <h2>{tab.title}</h2>
          {tab.description ? <p>{tab.description}</p> : null}
        </div>
        <div className="pmx-toolbar-spacer" />
        <button type="button" className="pmx-btn" onClick={refresh}>
          Refresh plugin data
        </button>
      </div>
      {sources.some((source) => sourceData[source.id]?.error) ? (
        <div className="plugin-source-errors">
          {sources.map((source) => {
            const state = sourceData[source.id];
            if (!state?.error) return null;
            return (
              <p key={source.id} className="pmx-alert pmx-alert-danger">
                {source.tool}: {state.error}
              </p>
            );
          })}
        </div>
      ) : null}
      {tab.widgets.map((widget, index) => renderWidget(widget, index))}
    </div>
  );
}
