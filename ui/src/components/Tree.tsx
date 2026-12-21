import { useMemo, useState } from 'react';
import type { InstalledPluginInfo, Snapshot } from '../types';
import { guestList, healthSorted, providerLabel } from '../lib/model';
import { Dot } from './ui';
import { statusMeta } from '../lib/model';

import type { DcSub, NodeSub } from '../lib/tabs';

export function Tree({
  snapshot,
  onOpenDc,
  onOpenNode,
  onOpenGuest,
  onOpenContainer,
  activeTabId,
  guestAdmin,
  onOpenNpm,
  onOpenPbsStore,
  plugins,
  onOpenPlugins,
  onOpenPluginTab,
}: {
  snapshot: Snapshot | null;
  onOpenDc: (sub: DcSub) => void;
  onOpenNode: (sourceId: string, sub: NodeSub) => void;
  onOpenGuest: (uid: string) => void;
  onOpenContainer: (uid: string) => void;
  activeTabId: string;
  guestAdmin: boolean;
  onOpenNpm: () => void;
  onOpenPbsStore: (sourceId: string, store: string) => void;
  plugins: InstalledPluginInfo[];
  onOpenPlugins: () => void;
  onOpenPluginTab: (pluginId: string, tabId: string) => void;
}): JSX.Element {
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const q = query.trim().toLowerCase();
  const health = healthSorted(snapshot?.health);
  const guests = useMemo(() => guestList(snapshot), [snapshot]);
  const containers = useMemo(
    () => (snapshot?.resources ?? []).filter((r) => r.kind === 'container'),
    [snapshot],
  );

  return (
    <aside className="pmx-tree" aria-label="Resource tree">
      <div className="pmx-tree-search">
        <input
          className="pmx-input"
          name="resource-filter"
          type="search"
          placeholder="Search"
          value={query}
          autoComplete="off"
          spellCheck={false}
          data-1p-ignore="true"
          data-lpignore="true"
          data-bwignore="true"
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Filter resources"
        />
      </div>
      <div className="pmx-tree-body">
        {!q ? (
          <>
            <div className="pmx-tree-root">
              <span className="pmx-tree-icon">▦</span>
              <strong>Datacenter</strong>
            </div>
            <div className="pmx-tree-children pmx-tree-dc-links">
              {(
                [
                  ['summary', 'Summary'],
                  ['coverage', 'Backup coverage'],
                  ['retention', 'Retention'],
                  ['jobs', 'Jobs'],
                  ['sources', 'Sources & alerts'],
                  ['audit', 'Audit log'],
                ] as Array<[DcSub, string]>
              ).map(([sub, label]) => (
                <button
                  key={sub}
                  type="button"
                  className={`pmx-tree-item${activeTabId === `dc:${sub}` ? ' is-active' : ''}`}
                  onClick={() => onOpenDc(sub)}
                >
                  {label}
                </button>
              ))}
              <button
                type="button"
                className={`pmx-tree-item${activeTabId === 'npm' ? ' is-active' : ''}`}
                onClick={onOpenNpm}
              >
                Nginx Proxy Manager
              </button>
              <button
                type="button"
                className={`pmx-tree-item${activeTabId === 'plugins' ? ' is-active' : ''}`}
                onClick={onOpenPlugins}
              >
                Plugins
              </button>
            </div>
          </>
        ) : null}

        {health.map((h) => {
          const isPve = h.type === 'pve';
          const isPbs = h.type === 'pbs';
          const nodeResource = (snapshot?.resources ?? []).find(
            (r) => r.source === h.source && (r.kind === 'node' || r.kind === 'host'),
          );
          const label = isPve
            ? nodeResource?.name ?? h.source
            : isPbs
              ? `PBS ${h.source}`
              : nodeResource?.name ?? h.source;
          const typeLabel = providerLabel(h.type);
          const typeBadge = isPbs ? 'PBS' : isPve ? 'PVE' : typeLabel;
          const sourceGuests = guests.filter((g) => g.source === h.source);
          const sourceContainers = containers.filter((c) => c.source === h.source);
          const sourceStores = (snapshot?.resources ?? []).filter(
            (r) => r.source === h.source && r.kind === 'datastore',
          );
          const isCollapsed = Boolean(collapsed[h.source]);
          const defaultSub: NodeSub = isPve ? 'guests' : 'summary';

          const guestChildren = (isPve ? sourceGuests : []).filter((g) => {
            if (!q) return true;
            return (
              g.name.toLowerCase().includes(q) ||
              String(g.vmid ?? '').includes(q) ||
              (g.role ?? '').toLowerCase().includes(q)
            );
          });
          const containerChildren = (!isPve && !isPbs ? sourceContainers : []).filter((c) => {
            if (!q) return true;
            return c.name.toLowerCase().includes(q) || c.uid.toLowerCase().includes(q);
          });
          const tasksMatch = !q || 'tasks'.includes(q);
          const storageMatch = !q || 'storage'.includes(q);
          if (q && isPve && guestChildren.length === 0 && !storageMatch && !tasksMatch) return null;
          if (q && isPbs && sourceStores.length === 0 && !tasksMatch) return null;
          if (q && !isPve && !isPbs && containerChildren.length === 0 && !tasksMatch) return null;

          const statusTone =
            h.state === 'ok' ? 'ok' : h.state === 'degraded' ? 'warn' : h.state === 'down' ? 'danger' : 'idle';

          return (
            <div key={h.source} className="pmx-tree-node">
              <div className="pmx-tree-row">
                <button
                  type="button"
                  className="pmx-tree-caret"
                  aria-label={isCollapsed ? `Expand ${h.source}` : `Collapse ${h.source}`}
                  onClick={() =>
                    setCollapsed((prev) => ({ ...prev, [h.source]: !prev[h.source] }))
                  }
                >
                  {isCollapsed ? '▸' : '▾'}
                </button>
                <button
                  type="button"
                  className={`pmx-tree-item pmx-tree-node-btn${activeTabId.startsWith(`node:${h.source}:`) ? ' is-active' : ''}`}
                  onClick={() => onOpenNode(h.source, defaultSub)}
                  title={`${typeLabel} · ${h.detail}`}
                >
                  <Dot tone={statusTone} />
                  <span className="pmx-tree-node-label">{label}</span>
                  <span className="pmx-tree-node-type">{typeBadge}</span>
                </button>
              </div>

              {!isCollapsed ? (
                <div className="pmx-tree-children">
                  {isPve && guestChildren.length > 0
                    ? guestChildren.map((g) => {
                        const meta = statusMeta(g.status);
                        return (
                          <button
                            key={g.uid}
                            type="button"
                            className={`pmx-tree-item pmx-tree-leaf${activeTabId === `guest:${g.uid}` ? ' is-active' : ''}`}
                            onClick={() => onOpenGuest(g.uid)}
                            title={g.role ?? g.name}
                          >
                            <Dot tone={meta.tone} />
                            <span className="pmx-tree-kind">{g.kind === 'ct' ? 'CT' : 'VM'}</span>
                            <span className="pmx-tree-vmid">{g.vmid}</span>
                            <span className="pmx-tree-name">{g.name}</span>
                          </button>
                        );
                      })
                    : null}
                  {!isPbs && !isPve
                    ? containerChildren.map((c) => {
                        const meta = statusMeta(c.status);
                        return (
                          <button
                            key={c.uid}
                            type="button"
                            className={`pmx-tree-item pmx-tree-leaf${activeTabId === `container:${c.uid}` ? ' is-active' : ''}`}
                            onClick={() => onOpenContainer(c.uid)}
                            title={c.name}
                          >
                            <Dot tone={meta.tone} />
                            <span className="pmx-tree-kind">Docker</span>
                            <span className="pmx-tree-name">{c.name}</span>
                          </button>
                        );
                      })
                    : null}
                  {isPbs && !q
                    ? sourceStores.map((s) => (
                        <button
                          key={s.uid}
                          type="button"
                          className={`pmx-tree-item pmx-tree-leaf${activeTabId === `pbs-store:${h.source}:${s.name}` ? ' is-active' : ''}`}
                          onClick={() => onOpenPbsStore(h.source, s.name)}
                          title={`Manage PBS datastore ${s.name}`}
                        >
                          <span className="pmx-tree-kind">store</span>
                          <span className="pmx-tree-name">{s.name}</span>
                        </button>
                      ))
                    : null}
                  {isPve && storageMatch ? (
                    <button
                      type="button"
                      className={`pmx-tree-item pmx-tree-link${activeTabId === `node:${h.source}:summary` ? ' is-active' : ''}`}
                      onClick={() => onOpenNode(h.source, 'summary')}
                    >
                      Summary
                    </button>
                  ) : null}
                  {isPve && storageMatch ? (
                    <button
                      type="button"
                      className={`pmx-tree-item pmx-tree-link${activeTabId === `node:${h.source}:storage` ? ' is-active' : ''}`}
                      onClick={() => onOpenNode(h.source, 'storage')}
                    >
                      Storage
                    </button>
                  ) : null}
                  {tasksMatch ? (
                    <button
                      type="button"
                      className={`pmx-tree-item pmx-tree-link${activeTabId === `node:${h.source}:tasks` ? ' is-active' : ''}`}
                      onClick={() => onOpenNode(h.source, 'tasks')}
                    >
                      Tasks
                    </button>
                  ) : null}
                  {isPve && guestAdmin && !q ? (
                    <>
                      <button
                        type="button"
                        className={`pmx-tree-item pmx-tree-link${activeTabId === `node:${h.source}:create` ? ' is-active' : ''}`}
                        onClick={() => onOpenNode(h.source, 'create')}
                      >
                        + Create CT
                      </button>
                      <button
                        type="button"
                        className={`pmx-tree-item pmx-tree-link${activeTabId === `node:${h.source}:create-vm` ? ' is-active' : ''}`}
                        onClick={() => onOpenNode(h.source, 'create-vm')}
                      >
                        + Create VM
                      </button>
                      <button
                        type="button"
                        className={`pmx-tree-item pmx-tree-link${activeTabId === `node:${h.source}:restore` ? ' is-active' : ''}`}
                        onClick={() => onOpenNode(h.source, 'restore')}
                      >
                        Restore
                      </button>
                    </>
                  ) : null}
                  {isPve && sourceGuests.length === 0 && !q ? (
                    <span className="pmx-tree-empty">No guests</span>
                  ) : null}
                </div>
              ) : null}
            </div>
          );
        })}
        {health.length === 0 && !q ? (
          <p className="pmx-tree-empty">No source configured.</p>
        ) : null}

        {plugins.length > 0 ? (
          <div className="pmx-tree-node plugin-tree-group">
            <div className="pmx-tree-row">
              <span className="pmx-tree-icon">◈</span>
              <strong>Plugins</strong>
              <span className="pmx-tree-node-type">{plugins.length}</span>
            </div>
            <div className="pmx-tree-children">
              {plugins.map((plugin) => {
                const tabs = plugin.manifest.ui?.tabs ?? [];
                const tone =
                  !plugin.config.configured
                    ? 'idle'
                    : plugin.health?.state === 'ok'
                      ? 'ok'
                      : plugin.health?.state === 'degraded'
                        ? 'warn'
                        : plugin.health?.state === 'down'
                          ? 'danger'
                          : 'idle';
                if (tabs.length === 0) {
                  if (q && !plugin.name.toLowerCase().includes(q)) return null;
                  return (
                    <button
                      key={plugin.id}
                      type="button"
                      className="pmx-tree-item pmx-tree-link"
                      onClick={onOpenPlugins}
                      title={plugin.description}
                    >
                      <Dot tone={tone} />
                      {plugin.name}
                    </button>
                  );
                }
                return tabs
                  .filter((tab) => !q || plugin.name.toLowerCase().includes(q) || tab.title.toLowerCase().includes(q))
                  .map((tab) => {
                    const id = `plugin:${plugin.id}:${tab.id}`;
                    return (
                      <button
                        key={id}
                        type="button"
                        className={`pmx-tree-item pmx-tree-link${activeTabId === id ? ' is-active' : ''}`}
                        onClick={() => onOpenPluginTab(plugin.id, tab.id)}
                        title={`${plugin.name} · ${tab.title}`}
                      >
                        <Dot tone={tone} />
                        {plugin.name} · {tab.title}
                      </button>
                    );
                  });
              })}
            </div>
          </div>
        ) : null}
      </div>
    </aside>
  );
}

export type { DcSub, NodeSub } from '../lib/tabs';
