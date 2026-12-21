import type { CSSProperties } from 'react';
import type { Capabilities, Snapshot } from '../types';
import {
  backupUsageList,
  containerList,
  datastoreList,
  hostCards,
  providerLabel,
  providerTone,
} from '../lib/model';
import { fmtBytes, usagePct } from '../lib/format';
import { Dot, EmptyState, Meter, StaleBadge, StateCell } from './ui';

export function Hosts({
  snapshot,
  capabilities,
  onOpenContainer,
}: {
  snapshot: Snapshot | null;
  capabilities: Capabilities[];
  onOpenContainer: (uid: string) => void;
}): JSX.Element {
  const cards = hostCards(snapshot);
  const stores = datastoreList(snapshot);
  const usage = backupUsageList(snapshot);
  const containers = containerList(snapshot);

  return (
    <>
      <div className="host-grid" id="hostGrid" style={{ marginBottom: '16px' }}>
        {cards.length === 0 ? (
          <article className="panel host-card" style={{ gridColumn: '1 / -1' }}>
            <p className="eyebrow">Hosts and sources</p>
            <p className="host-version">
              {snapshot
                ? 'No node, host or PBS source reported. Check config/unidash.json.'
                : 'Waiting for the first snapshot from /api/v1/snapshot.'}
            </p>
          </article>
        ) : (
          cards.map((card) => {
            const state = providerTone(card.state);
            return (
              <article className="panel host-card" key={card.key}>
                <div className="host-head">
                  <div className="od-fill">
                    <p className="eyebrow">{card.eyebrow}</p>
                    <h2 className="host-name">{card.name}</h2>
                    <p className="host-version">
                      {card.version ? `${providerLabel(card.type)} ${card.version}` : providerLabel(card.type)}
                      {card.source !== card.name ? ` · ${card.source}` : ''}
                    </p>
                  </div>
                  <span className="state">
                    <Dot tone={state.tone} />
                    {state.label}
                  </span>
                </div>
                <div className="specs">
                  {card.specs.map((spec) => (
                    <div className="spec" key={spec.label}>
                      <span className="spec-label">{spec.label}</span>
                      <span className="spec-value">{spec.value}</span>
                    </div>
                  ))}
                </div>
                <div className="host-foot" style={{ flexWrap: 'wrap' }}>
                  <Dot tone={card.footTone} />
                  <span>{card.detail || 'No detail reported'}</span>
                  {card.latencyMs !== undefined ? <span>· {card.latencyMs} ms</span> : null}
                  {card.stale ? <StaleBadge ageSeconds={card.ageSeconds} /> : null}
                </div>
              </article>
            );
          })
        )}
      </div>

      <div className="hosts-bottom">
        <article className="panel" aria-labelledby="pveStorTitle">
          <div className="panel-head">
            <div>
              <h2 className="panel-title" id="pveStorTitle">
                Datastores
              </h2>
              <p className="panel-sub">Declared capacity and current usage.</p>
            </div>
            <span className="pill-kind">{stores.length} total</span>
          </div>
          <div className="table-wrap">
            <table className="table">
              <caption className="sr-only">Storage pools and datastores with size and usage</caption>
              <thead>
                <tr>
                  <th scope="col">Datastore</th>
                  <th scope="col">Source</th>
                  <th scope="col">Content</th>
                  <th scope="col" className="right">
                    Size
                  </th>
                  <th scope="col" className="right">
                    Used
                  </th>
                  <th scope="col">Fill</th>
                </tr>
              </thead>
              <tbody id="hostStorageBody">
                {stores.length === 0 ? (
                  <tr>
                    <td colSpan={6} data-label="">
                      <EmptyState
                        title="No datastore"
                        text={snapshot ? 'No storage pool or PBS datastore appears in this snapshot.' : 'Waiting for the first snapshot.'}
                      />
                    </td>
                  </tr>
                ) : (
                  stores.map((store, index) => {
                    const percent = usagePct(store.disk);
                    return (
                      <tr key={store.uid} style={{ '--i': index } as CSSProperties}>
                        <td data-label="Datastore">
                          <span className="cell-title" style={{ fontSize: '12.5px' }}>
                            {store.name}
                          </span>
                          {store.stale ? <StaleBadge /> : null}
                        </td>
                        <td data-label="Source">
                          <span className="mono" style={{ fontSize: '11px', color: 'var(--muted)' }}>
                            {store.source}
                          </span>
                        </td>
                        <td data-label="Content">
                          <span className="pill-kind">{store.sourceType}</span>{' '}
                          <span className="mono" style={{ fontSize: '10.5px', color: 'var(--muted)' }}>
                            {(store.content ?? []).join(', ') || '—'}
                          </span>
                        </td>
                        <td className="right nowrap" data-label="Size">
                          <span className="mono" style={{ fontSize: '11.5px' }}>
                            {store.disk ? fmtBytes(store.disk.max) : '—'}
                          </span>
                        </td>
                        <td className="right nowrap" data-label="Used">
                          <span className="mono" style={{ fontSize: '11.5px' }}>
                            {store.disk ? `${fmtBytes(store.disk.used)} · ${percent}%` : '—'}
                          </span>
                        </td>
                        <td data-label="Fill" style={{ minWidth: '120px' }}>
                          <Meter percent={percent} extra={percent >= 85 ? 'meter-warn' : store.sourceType === 'pbs' ? 'meter-pbs' : ''} />
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </article>

        <div className="od-stack" style={{ '--od-gap': '16px' } as CSSProperties}>
          <article className="panel" aria-labelledby="pbsStoreTitle">
            <div className="panel-head">
              <div>
                <h2 className="panel-title" id="pbsStoreTitle">
                  Backup usage
                </h2>
                <p className="panel-sub">
                  From <span className="mono">stats.backupUsage</span>.
                </p>
              </div>
            </div>
            <div id="pbsStore">
              {usage.length === 0 ? (
                <p className="hint">No backup datastore reports usage in this snapshot.</p>
              ) : (
                <div className="storage-list">
                  {usage.map((item) => (
                    <div className="storage-row" key={`${item.source}/${item.label}`}>
                      <div className="storage-head">
                        <span className="storage-name">{item.label}</span>
                        <span className="storage-type">{item.source}</span>
                        <span className="storage-val num">
                          {fmtBytes(item.used)} · {item.pct}%
                        </span>
                      </div>
                      <Meter percent={item.pct} extra={item.pct >= 85 ? 'meter-warn' : 'meter-pbs'} />
                      <p className="hint" style={{ marginTop: '6px' }}>
                        {fmtBytes(item.used)} of {fmtBytes(item.total)} · backup datastore
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </article>

          <article className="draft">
            <p className="draft-label">Not in API v2</p>
            <p className="draft-title">Per-container resources</p>
            <p className="draft-text">
              The agent reports container name, state and image tags. CPU, memory, ports and public endpoints per container are not
              exposed by schema v2.
            </p>
          </article>
        </div>
      </div>

      <article className="panel" style={{ marginTop: '16px' }} aria-labelledby="containersTitle">
        <div className="panel-head">
          <div>
            <h2 className="panel-title" id="containersTitle">
              Containers
            </h2>
            <p className="panel-sub">Reported by SSH host agents. Open one to start, stop or restart it.</p>
          </div>
          <span className="pill-kind">{containers.length} total</span>
        </div>
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Containers reported by hosts with state and image</caption>
            <thead>
              <tr>
                <th scope="col">Container</th>
                <th scope="col">State</th>
                <th scope="col">Source</th>
                <th scope="col">Host</th>
                <th scope="col">Tags</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody id="containerBody">
              {containers.length === 0 ? (
                <tr>
                  <td colSpan={6} data-label="">
                    <EmptyState
                      title="No container reported"
                      text={
                        snapshot
                          ? 'Either no SSH host is configured or its agent returned no container. Containers are optional in the contract.'
                          : 'Waiting for the first snapshot.'
                      }
                    />
                  </td>
                </tr>
              ) : (
                containers.map((container, index) => (
                  <tr
                    key={container.uid}
                    style={{ '--i': index } as CSSProperties}
                    tabIndex={0}
                    onClick={() => onOpenContainer(container.uid)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        onOpenContainer(container.uid);
                      }
                    }}
                  >
                    <td data-label="Container">
                      <span className="cell-title">{container.name}</span>
                      <span className="cell-sub">{container.uid}</span>
                    </td>
                    <td data-label="State">
                      <StateCell status={container.status} />
                    </td>
                    <td data-label="Source">
                      <span className="pill-kind">{container.source}</span>
                    </td>
                    <td data-label="Host">
                      <span className="mono" style={{ fontSize: '11px' }}>
                        {container.node ?? '—'}
                      </span>
                    </td>
                    <td data-label="Tags">
                      <span className="mono" style={{ fontSize: '10.5px', color: 'var(--muted)' }}>
                        {container.tags.length > 0 ? container.tags.join(' · ') : '—'}
                      </span>
                    </td>
                    <td data-label="Actions">
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={(event) => {
                          event.stopPropagation();
                          onOpenContainer(container.uid);
                        }}
                      >
                        {hasDockerActions(capabilities, container.source) ? 'Manage' : 'Details'}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="panel-foot">
          <span>Container inventory comes from the read-only agent over SSH; actions are capability-gated.</span>
          <span>{hasAnyDockerActions(capabilities) ? 'start · stop · restart' : 'no write capability'}</span>
        </div>
      </article>
    </>
  );
}

function hasDockerActions(capabilities: Capabilities[], source: string): boolean {
  return (capabilities.find((c) => c.source === source)?.actions ?? []).some(
    (a) => a.action.startsWith('docker-') && a.allowed,
  );
}

function hasAnyDockerActions(capabilities: Capabilities[]): boolean {
  return capabilities.some((c) => c.actions.some((a) => a.action.startsWith('docker-') && a.allowed));
}
