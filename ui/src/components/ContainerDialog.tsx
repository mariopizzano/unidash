import { useEffect, useRef, type CSSProperties } from 'react';
import type { ActionParams, ActionType, Capabilities, Resource } from '../types';
import { Dot, Icon, StaleBadge, StateCell } from './ui';

interface ContainerDialogProps {
  container: Resource | null;
  capabilities: Capabilities[];
  onAction: (request: { type: ActionType; uid: string; params?: ActionParams }, title: string) => void;
  onClose: () => void;
}

const VERBS: Array<{ type: ActionType; label: string; hint: string }> = [
  { type: 'docker-start', label: 'Start', hint: 'Start the Docker container' },
  { type: 'docker-stop', label: 'Stop', hint: 'Stop the Docker container' },
  { type: 'docker-restart', label: 'Restart', hint: 'Restart the Docker container' },
];

export function ContainerDialog({
  container,
  capabilities,
  onAction,
  onClose,
}: ContainerDialogProps): JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (container && !dialog.open) dialog.showModal();
    if (!container && dialog.open) dialog.close();
  }, [container]);

  const cap = container ? capabilities.find((c) => c.source === container.source) : undefined;
  const allowed = (action: ActionType): boolean =>
    cap?.actions.find((a) => a.action === action)?.allowed === true;
  const reason = (action: ActionType): string | undefined =>
    cap?.actions.find((a) => a.action === action)?.reason;
  const anyAction = VERBS.some((verb) => allowed(verb.type));
  const readOnlyReason =
    cap?.actions[0]?.reason ?? cap?.error ?? 'read-write access is not configured for this host';

  const image = container?.tags.find((tag) => tag.length > 0 && !tag.startsWith('Up ')) ?? undefined;

  return (
    <dialog
      className="modal-screen"
      id="container-detail"
      ref={dialogRef}
      aria-labelledby="containerDetailTitle"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialogRef.current) onClose();
      }}
    >
      <div className="modal-shell">
        <header className="modal-head">
          <div className="modal-head-copy od-fill">
            <p className="modal-id">{container?.uid ?? '—'}</p>
            <h2 className="modal-title" id="containerDetailTitle">
              {container?.name ?? 'Container'}
            </h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close container details">
            <Icon name="i-close" size={18} />
          </button>
        </header>

        <div className="modal-body">
          {container ? (
            <div className="modal-grid guest-modal-grid">
              <div className="modal-section">
                <div className="od-row" style={{ '--od-gap': '8px', flexWrap: 'wrap' } as CSSProperties}>
                  <StateCell status={container.status} />
                  <span className="pill-kind">Docker</span>
                  {container.stale ? <StaleBadge /> : null}
                </div>
                <p className="hint">
                  {image ? <>Image: <span className="mono">{image}</span></> : 'No image tag reported by the agent.'}
                </p>
              </div>

              <div className="modal-section">
                <p className="modal-section-title">Identity</p>
                <dl className="kv">
                  <dt>Host</dt>
                  <dd>{container.node ?? '—'}</dd>
                  <dt>Source</dt>
                  <dd>{container.source}</dd>
                  <dt>Container UID</dt>
                  <dd className="mono" style={{ overflowWrap: 'anywhere' }}>
                    {container.uid}
                  </dd>
                </dl>
              </div>

              <div className="modal-section">
                <p className="modal-section-title">Actions</p>
                <div className="od-row" style={{ '--od-gap': '8px', flexWrap: 'wrap' } as CSSProperties}>
                  {VERBS.map((verb) => (
                    <button
                      key={verb.type}
                      type="button"
                      className={`btn btn-sm ${verb.type === 'docker-restart' ? 'btn-primary' : 'btn-secondary'}`}
                      disabled={!allowed(verb.type)}
                      title={allowed(verb.type) ? verb.hint : reason(verb.type)}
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
                </div>
                {!anyAction ? <p className="hint">Read-only for this host: {readOnlyReason}.</p> : null}
              </div>

              <div className="modal-section">
                <p className="modal-section-title">Agent</p>
                <p className="hint">
                  Status comes from the configured SSH agent command. Actions run
                  <span className="mono"> docker start|stop|restart &lt;name&gt;</span> on the host through the same key.
                </p>
                <div className="od-row" style={{ '--od-gap': '6px' } as CSSProperties}>
                  <Dot tone={cap ? (anyAction ? 'ok' : 'warn') : 'idle'} />
                  <span className="mono tiny muted">
                    {cap ? (anyAction ? 'capability granted' : `no capability: ${readOnlyReason}`) : 'capabilities not loaded'}
                  </span>
                </div>
              </div>

              <p className="readonly-line">
                <Icon name="i-lock" size={14} />
                {anyAction
                  ? 'Write actions are capability-gated: dry-run → one-time confirmation → tracked result.'
                  : `Read-only: ${readOnlyReason}.`}
              </p>
            </div>
          ) : null}
        </div>
      </div>
    </dialog>
  );
}
