import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ActionRecord,
  AlertStatus,
  AuditEvent,
  Capabilities,
  CapabilitiesResponse,
  CoverageResponse,
  FindingsResponse,
  JobsResponse,
  PluginsListing,
  RetentionReport,
  SourcesResponse,
  Task,
} from './types';
import { useSnapshotStore } from './hooks/useSnapshotStore';
import { useEndpoint } from './hooks/useEndpoint';
import {
  coverageCounts,
  coverageModel,
  findGuest,
  sourceRows,
} from './lib/model';
import { fmtStamp } from './lib/format';
import { fetchAuthMe, logoutRequest, type AuthMe } from './lib/auth';
import { apiFetch } from './lib/api';
import { Sprite } from './components/Sprite';
import { Dot } from './components/ui';
import { LoginPage } from './components/LoginPage';
import { Tree } from './components/Tree';
import { TabBar } from './components/TabBar';
import { PbsSourceTab } from './components/pbs/PbsSourceTab';
import { PbsStoreTab } from './components/pbs/PbsStoreTab';
import { useTabs } from './hooks/useTabs';
import { clearPersistedTabs, type DcSub, type NodeSub, type Tab } from './lib/tabs';
import {
  AuditTable,
  DatacenterSummary,
  GuestsTable,
  NodePanel,
  StorageTable,
  TasksTable,
} from './components/ProxmoxViews';
import { GuestTab } from './components/GuestTab';
import { ContainerTab } from './components/ContainerTab';
import { CreateCtTab } from './components/CreateCtTab';
import { CreateVmTab } from './components/CreateVmTab';
import { NpmTab } from './components/NpmTab';
import { PluginsTab } from './components/plugins/PluginsTab';
import { PluginTab } from './components/plugins/PluginTab';
import { RestoreTab } from './components/RestoreTab';
import { Taskbar } from './components/Taskbar';
import { ActionDialog, type ActionDialogRequest } from './components/ActionDialog';
import { BackupCoverage } from './components/BackupCoverage';
import { Retention } from './components/Retention';
import { Jobs } from './components/Jobs';
import { Sources } from './components/Sources';
import { ThemeToggle } from './components/ThemeToggle';
import { McpSafeModeToggle } from './components/McpSafeModeToggle';

const DC_TITLES: Record<DcSub, string> = {
  summary: 'Datacenter',
  coverage: 'Backup coverage',
  retention: 'Retention',
  jobs: 'Jobs',
  sources: 'Sources & alerts',
  audit: 'Audit log',
};

const NODE_SUB_TITLES: Record<NodeSub, string> = {
  summary: 'Summary',
  guests: 'Guests',
  storage: 'Storage',
  tasks: 'Tasks',
  create: 'Create CT',
  'create-vm': 'Create VM',
  restore: 'Restore',
};

export function App(): JSX.Element {
  const [auth, setAuth] = useState<AuthMe | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  const refreshAuth = useCallback(async (): Promise<void> => {
    try {
      setAuth(await fetchAuthMe());
      setAuthError(null);
    } catch (e) {
      setAuthError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void refreshAuth();
    const onUnauthorized = (): void => {
      void refreshAuth();
    };
    window.addEventListener('unidash:unauthorized', onUnauthorized);
    const timer = window.setInterval(() => void refreshAuth(), 30_000);
    return () => {
      window.removeEventListener('unidash:unauthorized', onUnauthorized);
      window.clearInterval(timer);
    };
  }, [refreshAuth]);

  if (!auth) {
    return (
      <div className="pmx-splash">
        <div className="pmx-splash-card">
          <h1>unidash</h1>
          {authError ? (
            <>
              <p className="pmx-alert pmx-alert-error">Cannot reach the API: {authError}</p>
              <button type="button" className="pmx-btn" onClick={() => void refreshAuth()}>
                Retry
              </button>
            </>
          ) : (
            <p>Connecting to the API…</p>
          )}
        </div>
      </div>
    );
  }

  if (auth.enabled && !auth.authenticated) {
    return <LoginPage me={auth} onLoggedIn={() => void refreshAuth()} />;
  }

  return <Dashboard auth={auth} onLoggedOut={() => void refreshAuth()} />;
}

function Dashboard({ auth, onLoggedOut }: { auth: AuthMe; onLoggedOut: () => void }): JSX.Element {
  const store = useSnapshotStore();
  const snapshot = store.snapshot;
  const tabState = useTabs();
  const { entries: tabEntries, activeId } = tabState;
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [actionDialog, setActionDialog] = useState<{ request: ActionDialogRequest; title: string } | null>(null);
  const [taskFocusKey, setTaskFocusKey] = useState<string | null>(null);
  const [treeOpen, setTreeOpen] = useState(false);
  const [pluginsListing, setPluginsListing] = useState<PluginsListing | null>(null);
  const [pluginsLoading, setPluginsLoading] = useState(true);
  const [pluginsError, setPluginsError] = useState<string | null>(null);
  const lastSnapshotRef = useRef<string | null>(null);

  useEffect(() => {
    if (snapshot?.generatedAt && snapshot.generatedAt !== lastSnapshotRef.current) {
      lastSnapshotRef.current = snapshot.generatedAt;
      setRefreshNonce((n) => n + 1);
    }
  }, [snapshot?.generatedAt]);

  const loadPlugins = useCallback(async (): Promise<void> => {
    try {
      const listing = await apiFetch<PluginsListing>('/api/v1/plugins');
      setPluginsListing(listing);
      setPluginsError(null);
    } catch (e) {
      setPluginsError(e instanceof Error ? e.message : String(e));
    } finally {
      setPluginsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPlugins();
  }, [loadPlugins, refreshNonce]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const findingsEp = useEndpoint<FindingsResponse>('/api/v1/findings', true, refreshNonce);
  const capabilitiesEp = useEndpoint<CapabilitiesResponse>('/api/v1/capabilities', true, refreshNonce);
  const sourcesEp = useEndpoint<SourcesResponse>('/api/v1/sources', true, refreshNonce);
  const coverageEp = useEndpoint<CoverageResponse>('/api/v1/coverage', true, refreshNonce);
  const jobsEp = useEndpoint<JobsResponse>('/api/v1/jobs?limit=50', true, refreshNonce);
  const retentionEp = useEndpoint<RetentionReport>('/api/v1/retention', true, refreshNonce);
  const alertsEp = useEndpoint<AlertStatus>('/api/v1/alerts', true, refreshNonce);
  const auditEp = useEndpoint<{ events: AuditEvent[] }>('/api/v1/audit?limit=100', true, refreshNonce);
  const actionsEp = useEndpoint<{ actions: ActionRecord[] }>('/api/v1/actions?limit=30', true, refreshNonce);

  const findings = useMemo(() => {
    const body = findingsEp.data;
    if (body && snapshot && body.generatedAt >= snapshot.generatedAt) return body.findings;
    return snapshot?.findings ?? [];
  }, [findingsEp.data, snapshot]);
  const capabilities = useMemo<Capabilities[]>(() => capabilitiesEp.data?.sources ?? [], [capabilitiesEp.data]);
  const coverage = useMemo(() => coverageModel(snapshot, coverageEp.data), [snapshot, coverageEp.data]);
  const sources = useMemo(() => sourceRows(snapshot, sourcesEp.data), [snapshot, sourcesEp.data]);
  const audit = auditEp.data?.events ?? [];
  const actions = actionsEp.data?.actions ?? [];
  const jobs = jobsEp.data?.jobs ?? [];
  const counts = coverageCounts(snapshot);

  const showToast = (message: string): void => setToast(message);

  const openTab = (tab: Tab): void => {
    tabState.open(tab);
    setTreeOpen(false);
  };
  const openDc = (sub: DcSub): void => openTab({ id: `dc:${sub}`, kind: 'dc', sub });
  const openNode = (sourceId: string, sub: NodeSub): void =>
    openTab({ id: `node:${sourceId}:${sub}`, kind: 'node', sourceId, sub });
  const openGuest = (uid: string): void => openTab({ id: `guest:${uid}`, kind: 'guest', uid });
  const openContainer = (uid: string): void => openTab({ id: `container:${uid}`, kind: 'container', uid });
  const openNpm = (): void => openTab({ id: 'npm', kind: 'npm' });
  const openPbsStore = (sourceId: string, store: string): void =>
    openTab({ id: `pbs-store:${sourceId}:${store}`, kind: 'pbs-store', sourceId, store });
  const openPlugins = (): void => openTab({ id: 'plugins', kind: 'plugins' });
  const openPluginTab = (pluginId: string, tabId: string): void =>
    openTab({ id: `plugin:${pluginId}:${tabId}`, kind: 'plugin', pluginId, tabId });

  const refreshAll = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      const ok = await store.refresh();
      setRefreshNonce((n) => n + 1);
      showToast(ok ? 'Snapshot and view data refreshed.' : 'Refresh failed: showing the last snapshot.');
    } finally {
      setBusy(false);
    }
  };

  const doLogout = async (): Promise<void> => {
    try {
      await logoutRequest();
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e));
    }
    clearPersistedTabs();
    onLoggedOut();
  };

  const activeTab = tabState.activeEntry.tab;

  const sourceLabel = (sourceId: string): string => {
    const res = (snapshot?.resources ?? []).find(
      (r) => r.source === sourceId && (r.kind === 'node' || r.kind === 'host'),
    );
    return res?.name ?? sourceId;
  };

  const tabTitle = (tab: Tab): string => {
    if (tab.kind === 'dc') return DC_TITLES[tab.sub];
    if (tab.kind === 'npm') return 'Nginx Proxy Manager';
    if (tab.kind === 'plugins') return 'Plugins';
    if (tab.kind === 'plugin') {
      const plugin = pluginsListing?.installed.find((item) => item.id === tab.pluginId);
      const uiTab = plugin?.manifest.ui?.tabs?.find((item) => item.id === tab.tabId);
      return plugin ? `${plugin.name} · ${uiTab?.title ?? tab.tabId}` : `${tab.pluginId} · ${tab.tabId}`;
    }
    if (tab.kind === 'pbs-store') return `${sourceLabel(tab.sourceId)} · ${tab.store}`;
    if (tab.kind === 'node') {
      const label = sourceLabel(tab.sourceId);
      const sub = NODE_SUB_TITLES[tab.sub];
      return tab.sub === 'guests' && snapshot?.health[tab.sourceId]?.type === 'pve'
        ? label
        : `${label} · ${sub}`;
    }
    if (tab.kind === 'guest') {
      const guest = findGuest(snapshot, tab.uid);
      return guest ? `${guest.kind === 'vm' ? 'VM' : 'CT'} ${guest.vmid ?? ''} ${guest.name}`.trim() : 'Guest';
    }
    const container = (snapshot?.resources ?? []).find((r) => r.uid === tab.uid);
    return container?.name ?? 'Container';
  };

  useEffect(() => {
    const notice = tabState.notice;
    if (!notice) return;
    if (notice.type === 'evicted') {
      showToast(`Closed least-recently-used tab: ${tabTitle(notice.tab)}`);
    } else {
      showToast('Tab limit reached (10): all tabs are pinned. Unpin or close a tab first.');
    }
    tabState.clearNotice();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabState.notice]);

  const openTask = (task: Task): void => {
    setTaskFocusKey(`provider|${task.provider}|${task.id}`);
    setRefreshNonce((n) => n + 1);
  };

  const renderContent = (tab: Tab): JSX.Element => {
    if (tab.kind === 'plugins') {
      return (
        <PluginsTab
          listing={pluginsListing}
          loading={pluginsLoading}
          error={pluginsError}
          onListingChanged={setPluginsListing}
          onReload={loadPlugins}
          onOpenPluginTab={openPluginTab}
        />
      );
    }
    if (tab.kind === 'plugin') {
      const plugin = pluginsListing?.installed.find((item) => item.id === tab.pluginId);
      const uiTab = plugin?.manifest.ui?.tabs?.find((item) => item.id === tab.tabId);
      if (!plugin || !uiTab) {
        return (
          <div className="pmx-views">
            <div className="pmx-empty">
              <h2>Plugin tab not available</h2>
              <p>
                {plugin
                  ? `${plugin.name} no longer declares the tab "${tab.tabId}".`
                  : `Plugin "${tab.pluginId}" is not installed.`}
              </p>
              <button type="button" className="pmx-btn pmx-btn-primary" onClick={openPlugins}>
                Open plugin manager
              </button>
            </div>
          </div>
        );
      }
      return (
        <PluginTab
          plugin={plugin}
          tab={uiTab}
          refreshNonce={refreshNonce}
          onOpenPlugins={openPlugins}
        />
      );
    }
    if (tab.kind === 'npm') return <NpmTab features={auth.features} />;
    if (tab.kind === 'pbs-store') {
      return (
        <PbsStoreTab
          sourceId={tab.sourceId}
          storeName={tab.store}
          snapshot={snapshot}
          capabilities={capabilities}
          features={auth.features}
          refreshNonce={refreshNonce}
          onAction={(request, title) => setActionDialog({ request, title })}
          onBack={() => openNode(tab.sourceId, 'summary')}
        />
      );
    }
    if (tab.kind === 'dc') {
      if (tab.sub === 'summary') {
        return <DatacenterSummary snapshot={snapshot} findings={findings} audit={audit} />;
      }
      if (tab.sub === 'coverage') {
        return (
          <BackupCoverage
            snapshot={snapshot}
            model={coverage}
            endpointError={coverageEp.error}
            loading={coverageEp.loading || (store.loading && !snapshot)}
            onOpenGuest={openGuest}
          />
        );
      }
      if (tab.sub === 'retention') {
        return (
          <Retention
            report={retentionEp.data}
            orphans={snapshot?.orphans ?? []}
            error={retentionEp.error}
            loading={retentionEp.loading || (store.loading && !snapshot)}
          />
        );
      }
      if (tab.sub === 'jobs') {
        return (
          <Jobs
            data={jobsEp.data}
            error={jobsEp.error}
            loading={jobsEp.loading || (store.loading && !snapshot)}
          />
        );
      }
      if (tab.sub === 'sources') {
        return (
          <Sources
            rows={sources}
            generatedAt={sourcesEp.data?.generatedAt ?? snapshot?.generatedAt ?? ''}
            error={sourcesEp.error}
            loading={sourcesEp.loading || (store.loading && !snapshot)}
            healthStatus={store.healthStatus}
            alerts={alertsEp.data}
            alertsError={alertsEp.error}
          />
        );
      }
      return <AuditTable events={audit} />;
    }

    if (tab.kind === 'node') {
      if (tab.sub === 'summary') {
        if (snapshot?.health[tab.sourceId]?.type === 'pbs') {
          return (
            <PbsSourceTab
              sourceId={tab.sourceId}
              snapshot={snapshot}
              capabilities={capabilities}
              features={auth.features}
              refreshNonce={refreshNonce}
              onAction={(request, title) => setActionDialog({ request, title })}
              onOpenStore={openPbsStore}
            />
          );
        }
        return (
          <NodePanel
            snapshot={snapshot}
            sourceId={tab.sourceId}
            shell={auth.features.shell}
            hostShell={auth.features.hostShell}
            capabilities={capabilities}
            features={auth.features}
            onAction={(request, title) => setActionDialog({ request, title })}
          />
        );
      }
      if (tab.sub === 'create-vm') {
        return (
          <CreateVmTab
            snapshot={snapshot}
            sourceId={tab.sourceId}
            capabilities={capabilities}
            features={auth.features}
            onAction={(request, title) => setActionDialog({ request, title })}
          />
        );
      }
      if (tab.sub === 'restore') {
        return (
          <RestoreTab
            snapshot={snapshot}
            sourceId={tab.sourceId}
            capabilities={capabilities}
            features={auth.features}
            onAction={(request, title) => setActionDialog({ request, title })}
          />
        );
      }
      if (tab.sub === 'create') {
        return (
          <CreateCtTab
            snapshot={snapshot}
            sourceId={tab.sourceId}
            capabilities={capabilities}
            features={auth.features}
            onAction={(request, title) => setActionDialog({ request, title })}
          />
        );
      }
      if (tab.sub === 'guests') {
        return <GuestsTable snapshot={snapshot} sourceFilter={tab.sourceId} onOpenGuest={openGuest} />;
      }
      if (tab.sub === 'storage') {
        const stores = (snapshot?.resources ?? []).filter(
          (r) => r.kind === 'datastore' && r.source === tab.sourceId,
        );
        return (
          <div className="pmx-views">
            <StorageTable resources={stores} />
          </div>
        );
      }
      return (
        <TasksTable
          tasks={snapshot?.tasks ?? []}
          sourceFilter={tab.sourceId}
          onOpenTask={openTask}
        />
      );
    }

    if (tab.kind === 'guest') {
      const guest = findGuest(snapshot, tab.uid);
      if (!guest) {
        return <div className="pmx-empty">Guest not found in the current snapshot.</div>;
      }
      return (
        <GuestTab
          guest={guest}
          snapshot={snapshot}
          capabilities={capabilities}
          features={auth.features}
          onAction={(request, title) => setActionDialog({ request, title })}
        />
      );
    }

    const container = (snapshot?.resources ?? []).find(
      (r) => r.uid === tab.uid && r.kind === 'container',
    );
    if (!container) {
      return <div className="pmx-empty">Container not found in the current snapshot.</div>;
    }
    return (
      <ContainerTab
        container={container}
        capabilities={capabilities}
        onAction={(request, title) => setActionDialog({ request, title })}
      />
    );
  };

  const streamLabel =
    store.mode === 'sse'
      ? 'live'
      : store.mode === 'polling'
        ? 'polling 10s'
        : store.mode === 'connecting'
          ? 'connecting'
          : 'offline';
  const streamTone = store.mode === 'sse' ? 'ok' : store.mode === 'polling' ? 'warn' : store.mode === 'offline' ? 'danger' : 'idle';

  return (
    <>
      <Sprite />
      <div className={`pmx-app${treeOpen ? ' is-nav-open' : ''}`}>
        <header className="pmx-header">
          <button
            type="button"
            className="pmx-nav-toggle"
            aria-label="Toggle navigation"
            onClick={() => setTreeOpen((v) => !v)}
          >
            ☰
          </button>
          <div className="pmx-brand">
            <span className="pmx-brand-mark" aria-hidden="true">U</span>
            <span className="pmx-brand-name">unidash</span>
          </div>
          <div className="pmx-header-sep" />
          <div className="pmx-header-title">{tabTitle(activeTab)}</div>
          <div className="pmx-header-spacer" />
          <span className="pmx-header-status" title={`Snapshot ${snapshot ? fmtStamp(snapshot.generatedAt) : 'not loaded'}`}>
            <Dot tone={streamTone} />
            <span>{streamLabel}</span>
            <span className="pmx-header-time">
              {snapshot ? fmtStamp(snapshot.generatedAt) : 'waiting for snapshot'}
            </span>
          </span>
          <McpSafeModeToggle />
          <ThemeToggle />
          <button
            type="button"
            className="pmx-header-btn"
            onClick={() => void refreshAll()}
            disabled={busy}
          >
            {busy ? 'Refreshing…' : 'Refresh'}
          </button>
          <span className="pmx-header-user" title={auth.username ?? 'anonymous'}>
            {auth.username ?? 'anonymous'}
          </span>
          {auth.enabled ? (
            <button type="button" className="pmx-header-btn" onClick={() => void doLogout()}>
              Logout
            </button>
          ) : null}
        </header>

        <div className="pmx-main">
          <Tree
            snapshot={snapshot}
            activeTabId={activeId}
            onOpenDc={openDc}
            onOpenNode={openNode}
            onOpenGuest={openGuest}
            onOpenContainer={openContainer}
            guestAdmin={auth.features.guestAdmin}
            onOpenNpm={openNpm}
            onOpenPbsStore={openPbsStore}
            plugins={pluginsListing?.installed ?? []}
            onOpenPlugins={openPlugins}
            onOpenPluginTab={openPluginTab}
          />
          {treeOpen ? (
            <button
              type="button"
              className="pmx-tree-backdrop"
              aria-label="Close navigation"
              onClick={() => setTreeOpen(false)}
            />
          ) : null}

          <main className="pmx-workspace">
            <TabBar
              entries={tabEntries}
              activeId={activeId}
              titleFor={tabTitle}
              onActivate={tabState.activate}
              onClose={tabState.close}
              onTogglePin={tabState.togglePin}
              onCloseOthers={tabState.closeOthers}
              onCloseRight={tabState.closeRight}
              onCloseAll={tabState.closeAll}
            />

            <div className="pmx-tab-content">
              {snapshot && snapshot.schemaVersion !== 2 ? (
                <div className="pmx-alert pmx-alert-danger">
                  Unsupported schemaVersion {String(snapshot.schemaVersion)}; this dashboard implements schema v2.
                </div>
              ) : null}
              {snapshot && snapshot.sources.length === 0 ? (
                <div className="pmx-alert pmx-alert-warn">
                  No provider configured. Add PVE, PBS or SSH host instances to the configuration and restart.
                </div>
              ) : null}
              {store.error && snapshot ? (
                <div className="pmx-alert pmx-alert-warn">
                  Last refresh failed: {store.error}. Showing the snapshot from {fmtStamp(snapshot.generatedAt)}.
                </div>
              ) : null}
              {!snapshot && store.error ? (
                <div className="pmx-alert pmx-alert-danger">
                  Cannot load the snapshot: {store.error}
                </div>
              ) : null}
              {renderContent(activeTab)}
            </div>
          </main>
        </div>

        <Taskbar
          snapshot={snapshot}
          actions={actions}
          jobs={jobs}
          capabilities={capabilities}
          refreshNonce={refreshNonce}
          onChanged={() => setRefreshNonce((n) => n + 1)}
          focusTaskKey={taskFocusKey}
        />

        <footer className="pmx-statusbar">
          <span>
            {snapshot
              ? `${counts.redundant} redundant · ${counts.single} single · ${counts.stale} stale · ${counts.missing} missing`
              : 'No snapshot'}
          </span>
          <span className="pmx-statusbar-spacer" />
          <span>schema v2</span>
          {snapshot?.partial ? <span className="pmx-statusbar-warn">partial</span> : null}
        </footer>
      </div>

      {actionDialog ? (
        <ActionDialog
          request={actionDialog.request}
          title={actionDialog.title}
          onClose={() => setActionDialog(null)}
          onCompleted={(action) => {
            setActionDialog(null);
            showToast(`${action.type} ${action.state}${action.error ? `: ${action.error}` : ''}`);
            void store.refresh().finally(() => setRefreshNonce((n) => n + 1));
          }}
        />
      ) : null}

      <div className="toast" role="status" aria-live="polite" hidden={!toast}>
        <Dot tone="ok" />
        <span id="toastText">{toast}</span>
      </div>
    </>
  );
}
