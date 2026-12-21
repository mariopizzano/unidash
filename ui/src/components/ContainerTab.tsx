import type { ActionParams, ActionType, Capabilities, Resource } from '../types';
import { StateCell } from './ui';

const VERBS: Array<{ type: ActionType; label: string }> = [
  { type: 'docker-start', label: 'Start' },
  { type: 'docker-stop', label: 'Stop' },
  { type: 'docker-restart', label: 'Restart' },
];

export function ContainerTab({
  container,
  capabilities,
  onAction,
}: {
  container: Resource;
  capabilities: Capabilities[];
  onAction: (request: { type: ActionType; uid: string; params?: ActionParams }, title: string) => void;
}): JSX.Element {
  const cap = capabilities.find((c) => c.source === container.source);
  const allowed = (action: ActionType): boolean =>
    cap?.actions.find((a) => a.action === action)?.allowed === true;
  const reason = (action: ActionType): string | undefined =>
    cap?.actions.find((a) => a.action === action)?.reason;
  const anyAction = VERBS.some((v) => allowed(v.type));
  const image = container.tags.find((tag) => tag.length > 0 && !tag.startsWith('Up ')) ?? '—';

  return (
    <div className="pmx-guest-tab">
      <div className="pmx-object-head">
        <div className="pmx-object-title">
          <span className="pmx-object-icon">◫</span>
          <div>
            <h2>{container.name} <span className="pmx-vmid">(Docker)</span></h2>
            <p>
              <StateCell status={container.status} />
              <span className="pmx-sep">·</span>
              host <strong>{container.node ?? '—'}</strong>
              <span className="pmx-sep">·</span>
              source <strong>{container.source}</strong>
            </p>
          </div>
        </div>
        <div className="pmx-object-meta"><span className="mono">{container.uid}</span></div>
      </div>

      <div className="pmx-toolbar pmx-toolbar-actions">
        {VERBS.map((verb) => (
          <button
            key={verb.type}
            type="button"
            className={`pmx-btn${verb.type === 'docker-restart' ? ' pmx-btn-primary' : ''}`}
            disabled={!allowed(verb.type)}
            title={allowed(verb.type) ? `docker ${verb.label.toLowerCase()} ${container.name}` : reason(verb.type)}
            onClick={() =>
              onAction(
                { type: verb.type, uid: container.uid, params: { container: container.name } },
                `${verb.label} ${container.name}`,
              )
            }
          >
            {verb.label}
          </button>
        ))}
        {!anyAction ? (
          <span className="pmx-muted pmx-toolbar-note">
            Read-only: {reason('docker-start') ?? 'no write capability for this host'}
          </span>
        ) : null}
      </div>

      <div className="pmx-tab-body">
        <div className="pmx-grid-2">
          <div className="pmx-panel">
            <header className="pmx-panel-head"><div className="pmx-panel-title"><h2>Container</h2></div></header>
            <div className="pmx-panel-body">
              <dl className="pmx-kv">
                <dt>Name</dt><dd>{container.name}</dd>
                <dt>State</dt><dd><StateCell status={container.status} /></dd>
                <dt>Image</dt><dd className="mono">{image}</dd>
                <dt>Host</dt><dd>{container.node ?? '—'}</dd>
                <dt>Source</dt><dd>{container.source}</dd>
                <dt>Tags</dt><dd>{container.tags.length ? container.tags.join(' · ') : '—'}</dd>
              </dl>
            </div>
          </div>
          <div className="pmx-panel">
            <header className="pmx-panel-head"><div className="pmx-panel-title"><h2>Agent</h2></div></header>
            <div className="pmx-panel-body">
              <p className="pmx-muted">
                Status comes from the configured SSH agent command. Actions run
                <span className="mono"> docker start|stop|restart &lt;name&gt;</span> on the host through the same key.
              </p>
              <p className="pmx-muted" style={{ marginTop: '8px' }}>
                Container UID: <span className="mono">{container.uid}</span>
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
