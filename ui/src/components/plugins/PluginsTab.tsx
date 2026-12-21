import { useEffect, useState } from 'react';
import type { InstalledPluginInfo, PluginsListing, RegistryPluginInfo } from '../../types';
import { apiFetch } from '../../lib/api';
import { Dot, EmptyState } from '../ui';
import { fmtDateTime } from '../../lib/format';
import { PluginConfigForm } from './PluginConfigForm';
import type { DotTone } from '../../lib/model';

function healthTone(plugin: InstalledPluginInfo): DotTone {
  if (!plugin.config.configured) return 'idle';
  switch (plugin.health?.state) {
    case 'ok':
      return 'ok';
    case 'degraded':
      return 'warn';
    case 'down':
      return 'danger';
    default:
      return 'idle';
  }
}

function healthLabel(plugin: InstalledPluginInfo): string {
  if (!plugin.config.configured) return 'needs configuration';
  if (plugin.error) return 'load failed';
  return plugin.health?.state ?? 'unknown';
}

export function PluginsTab({
  listing,
  loading,
  error,
  onListingChanged,
  onReload,
  onOpenPluginTab,
}: {
  listing: PluginsListing | null;
  loading: boolean;
  error: string | null;
  onListingChanged: (listing: PluginsListing) => void;
  onReload: () => Promise<void> | void;
  onOpenPluginTab: (pluginId: string, tabId: string) => void;
}): JSX.Element {
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const run = async (key: string, work: () => Promise<PluginsListing>, success: (listing: PluginsListing) => string): Promise<void> => {
    if (busy) return;
    setBusy(key);
    setActionError(null);
    setNotice(null);
    try {
      const updated = await work();
      onListingChanged(updated);
      setNotice(success(updated));
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const refreshRegistry = (): void => {
    if (busy) return;
    setBusy('registry');
    setActionError(null);
    setNotice(null);
    void apiFetch<PluginsListing>('/api/v1/plugins/registry/refresh', { method: 'POST' })
      .then((updated) => {
        onListingChanged(updated);
        setNotice(updated.registry.error ? `Catalog refresh failed: ${updated.registry.error}` : 'Plugin catalog refreshed.');
      })
      .catch((e: unknown) => setActionError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(null));
  };

  const install = (entry: RegistryPluginInfo): void => {
    void run(
      `install:${entry.id}`,
      () =>
        apiFetch<PluginsListing>('/api/v1/plugins/install', {
          method: 'POST',
          body: JSON.stringify({ id: entry.id }),
        }),
      () => `${entry.name} v${entry.version} installed. Configure it below if required.`,
    ).then(() => {
      setExpanded(entry.id);
    });
  };

  const uninstall = (plugin: InstalledPluginInfo): void => {
    if (!window.confirm(`Uninstall ${plugin.name}? Its plugin files, stored configuration and state will be removed.`)) return;
    void run(
      `uninstall:${plugin.id}`,
      () =>
        apiFetch<PluginsListing>('/api/v1/plugins/uninstall', {
          method: 'POST',
          body: JSON.stringify({ id: plugin.id }),
        }),
      () => `${plugin.name} uninstalled.`,
    ).then(() => {
      setExpanded((current) => (current === plugin.id ? null : current));
    });
  };

  if (!listing && loading) {
    return (
      <div className="pmx-views">
        <EmptyState title="Loading plugins…" text="Reading installed plugins and the downloadable catalog." />
      </div>
    );
  }

  const installed = listing?.installed ?? [];
  const installedIds = new Set(installed.map((plugin) => plugin.id));
  const available = (listing?.registry.plugins ?? []).filter((entry) => !installedIds.has(entry.id));
  const updates = (listing?.registry.plugins ?? []).filter((entry) => entry.updateAvailable === true);

  return (
    <div className="pmx-views plugins-manager">
      <div className="pmx-toolbar">
        <div className="pmx-panel-title">
          <h2>Plugin manager</h2>
          <p>
            Download, install, configure and remove service plugins. Installed plugins add dashboard tabs and MCP tools
            automatically.
          </p>
        </div>
        <div className="pmx-toolbar-spacer" />
        <button type="button" className="pmx-btn" onClick={() => void onReload()} disabled={Boolean(busy)}>
          Reload
        </button>
        <button type="button" className="pmx-btn pmx-btn-primary" onClick={refreshRegistry} disabled={Boolean(busy)}>
          {busy === 'registry' ? 'Refreshing…' : 'Refresh catalog'}
        </button>
      </div>

      {error ? <p className="pmx-alert pmx-alert-danger">Cannot load plugins: {error}</p> : null}
      {actionError ? <p className="pmx-alert pmx-alert-danger">{actionError}</p> : null}
      {notice ? <p className="pmx-alert pmx-alert-info">{notice}</p> : null}
      {listing?.registry.error ? (
        <p className="pmx-alert pmx-alert-warn">
          Registry error: {listing.registry.error}
          {listing.registry.fetchedAt ? ` — showing cached catalog from ${fmtDateTime(listing.registry.fetchedAt)}.` : ''}
        </p>
      ) : null}

      <p className="plugin-security-note">
        <strong>Trust model:</strong> plugins are JavaScript modules that run inside the unidash process with the same
        operating-system permissions as unidash itself. Install only plugins you trust. Every file is verified against
        the SHA-256 checksum in its signed-off manifest before activation.
      </p>

      <section className="plugin-section">
        <div className="plugin-section-head">
          <h3 className="plugin-section-title">Installed plugins</h3>
          <span className="plugin-count">{installed.length}</span>
        </div>
        {installed.length === 0 ? (
          <EmptyState
            title="No plugin installed"
            text="Pick a plugin from the catalog below and press Install. Installation, configuration and removal all happen here in the dashboard."
          />
        ) : (
          <div className="plugin-grid">
            {installed.map((plugin) => {
              const open = expanded === plugin.id;
              const tabs = plugin.manifest.ui?.tabs ?? [];
              const tone = healthTone(plugin);
              return (
                <article key={plugin.id} className={`pmx-panel plugin-card${open ? ' is-open' : ''}`}>
                  <div className="pmx-panel-head">
                    <div className="pmx-panel-title">
                      <h2>
                        {plugin.name}{' '}
                        <span className="plugin-version">v{plugin.version}</span>
                      </h2>
                      <p>{plugin.description}</p>
                    </div>
                    <div className="pmx-panel-tools">
                      <span className={`plugin-health is-${tone}`} title={plugin.health?.detail ?? ''}>
                        <Dot tone={tone} />
                        {healthLabel(plugin)}
                      </span>
                    </div>
                  </div>
                  <div className="pmx-panel-body">
                    <div className="plugin-meta">
                      <span>by {plugin.author}</span>
                      {plugin.license ? <span>{plugin.license}</span> : null}
                      {plugin.categories?.length ? <span>{plugin.categories.join(', ')}</span> : null}
                    </div>
                    {plugin.error ? <p className="pmx-alert pmx-alert-danger">{plugin.error}</p> : null}
                    {plugin.health?.detail && plugin.config.configured && !plugin.error ? (
                      <p className="plugin-health-detail">{plugin.health.detail}</p>
                    ) : null}
                    {!plugin.config.configured ? (
                      <p className="pmx-alert pmx-alert-warn">
                        Needs configuration: {plugin.config.missing.join(', ') || 'required fields missing'}
                      </p>
                    ) : null}
                    <div className="plugin-card-actions">
                      {tabs.map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          className="pmx-btn pmx-btn-sm pmx-btn-primary"
                          onClick={() => onOpenPluginTab(plugin.id, tab.id)}
                        >
                          Open {tab.title}
                        </button>
                      ))}
                      <button
                        type="button"
                        className="pmx-btn pmx-btn-sm"
                        onClick={() => setExpanded(open ? null : plugin.id)}
                      >
                        {open ? 'Hide configuration' : 'Configure'}
                      </button>
                      {plugin.homepage ? (
                        <a className="pmx-btn pmx-btn-sm" href={plugin.homepage} target="_blank" rel="noreferrer">
                          Homepage
                        </a>
                      ) : null}
                      <span className="plugin-card-spacer" />
                      <button
                        type="button"
                        className="pmx-btn pmx-btn-sm pmx-btn-danger"
                        disabled={Boolean(busy)}
                        onClick={() => uninstall(plugin)}
                      >
                        {busy === `uninstall:${plugin.id}` ? 'Removing…' : 'Uninstall'}
                      </button>
                    </div>
                    {open ? (
                      <div className="plugin-config-wrap">
                        <PluginConfigForm
                          plugin={plugin}
                          onSaved={(updated) => {
                            onListingChanged(updated);
                            setNotice('Configuration saved.');
                          }}
                        />
                      </div>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {updates.length > 0 ? (
        <section className="plugin-section">
          <div className="plugin-section-head">
            <h3 className="plugin-section-title">Updates available</h3>
            <span className="plugin-count">{updates.length}</span>
          </div>
          <div className="plugin-update-list">
            {updates.map((entry) => (
              <div key={entry.id} className="plugin-update-row">
                <span>
                  <strong>{entry.name}</strong> {entry.installedVersion} → {entry.version}
                </span>
                <button
                  type="button"
                  className="pmx-btn pmx-btn-sm pmx-btn-primary"
                  disabled={Boolean(busy)}
                  onClick={() => install(entry)}
                >
                  {busy === `install:${entry.id}` ? 'Updating…' : 'Update'}
                </button>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <section className="plugin-section">
        <div className="plugin-section-head">
          <h3 className="plugin-section-title">Available plugins</h3>
          <span className="plugin-count">{available.length}</span>
        </div>
        {available.length === 0 ? (
          <EmptyState
            title="No downloadable plugin"
            text={
              listing?.registry.error
                ? 'The catalog could not be loaded. Check the registry URL and press Refresh catalog.'
                : 'Every plugin in the current catalog is installed, or the catalog is empty.'
            }
          />
        ) : (
          <div className="plugin-grid">
            {available.map((entry) => (
              <article key={entry.id} className="pmx-panel plugin-card">
                <div className="pmx-panel-head">
                  <div className="pmx-panel-title">
                    <h2>
                      {entry.name} <span className="plugin-version">v{entry.version}</span>
                    </h2>
                    <p>{entry.description}</p>
                  </div>
                </div>
                <div className="pmx-panel-body">
                  <div className="plugin-meta">
                    <span>by {entry.author}</span>
                    {entry.categories?.length ? <span>{entry.categories.join(', ')}</span> : null}
                  </div>
                  <div className="plugin-card-actions">
                    <span className="plugin-card-spacer" />
                    <button
                      type="button"
                      className="pmx-btn pmx-btn-primary"
                      disabled={Boolean(busy)}
                      onClick={() => install(entry)}
                    >
                      {busy === `install:${entry.id}` ? 'Installing…' : 'Install'}
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <p className="plugin-registry-foot">
        Registry: <span className="mono">{listing?.registry.url ?? '—'}</span>
        {listing?.registry.fetchedAt ? ` · fetched ${fmtDateTime(listing.registry.fetchedAt)}` : ''}
        {listing ? ` · plugin API v${listing.apiVersion} · unidash ${listing.unidashVersion}` : ''}
      </p>
    </div>
  );
}
