import { useEffect, useRef, useState } from 'react';
import type {
  ActionCreation,
  ActionParams,
  ActionRecord,
  ActionType,
} from '../types';
import { confirmAction, createAction, getAction } from '../lib/actions';
import type { DotTone } from '../lib/model';
import { Dot, Icon } from './ui';

export interface ActionDialogRequest {
  type: ActionType;
  uid: string;
  params?: ActionParams;
}

interface ActionDialogProps {
  request: ActionDialogRequest;
  title: string;
  onClose: () => void;
  onCompleted?: (action: ActionRecord) => void;
}

const STATE_TONE: Record<ActionRecord['state'], DotTone> = {
  pending: 'idle',
  running: 'warn',
  succeeded: 'ok',
  failed: 'danger',
  expired: 'idle',
};

export function ActionDialog({
  request,
  title,
  onClose,
  onCompleted,
}: ActionDialogProps): JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [creation, setCreation] = useState<ActionCreation | null>(null);
  const [action, setAction] = useState<ActionRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const completed = useRef(false);
  const onCompletedRef = useRef(onCompleted);
  onCompletedRef.current = onCompleted;

  const requestKey = `${request.type}|${request.uid}|${JSON.stringify(request.params ?? {})}`;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  useEffect(() => {
    let cancelled = false;
    completed.current = false;
    setCreation(null);
    setAction(null);
    setError(null);

    void createAction(request)
      .then((result) => {
        if (!cancelled) setCreation(result);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });

    return () => {
      cancelled = true;
    };
  }, [requestKey]);

  useEffect(() => {
    if (!action || action.state !== 'running') return;
    const timer = window.setInterval(() => {
      void getAction(action.id)
        .then((result) => setAction(result.action))
        .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    }, 1500);
    return () => window.clearInterval(timer);
  }, [action?.id, action?.state]);

  useEffect(() => {
    if (!action || action.state === 'pending' || action.state === 'running') return;
    if (completed.current) return;
    completed.current = true;
    onCompletedRef.current?.(action);
  }, [action]);

  const confirm = async (): Promise<void> => {
    if (!creation) return;
    setBusy(true);
    setError(null);
    try {
      const result = await confirmAction(creation.action.id, creation.confirmToken);
      setAction(result.action);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const current = action ?? creation?.action ?? null;
  const dryRun = current?.dryRun;
  const running = current?.state === 'running';
  const terminal = current && current.state !== 'pending' && current.state !== 'running';

  return (
    <dialog
      className="modal-screen"
      id="action-dialog"
      ref={dialogRef}
      aria-labelledby="actionDialogTitle"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) onClose();
      }}
    >
      <div className="modal-shell has-foot">
        <header className="modal-head">
          <div className="modal-head-copy od-fill">
            <p className="modal-id">Action</p>
            <h2 className="modal-title" id="actionDialogTitle">
              {title}
            </h2>
            <p className="modal-sub">
              {current ? `${current.target.uid} · ${current.state}` : 'Preparing dry-run…'}
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="i-close" size={18} />
          </button>
        </header>

        <div className="modal-body">
          <div className="modal-column">
            {error ? <p className="note-box">{error}</p> : null}

            {!current && !error ? (
              <p className="hint">Requesting a dry-run from the backend…</p>
            ) : null}

            {current && dryRun ? (
              <>
                <section className="modal-section">
                  <p className="modal-section-title">Dry-run</p>
                  <p>{dryRun.summary}</p>
                  <ul className="hint modal-effects">
                    {dryRun.effects.map((effect) => (
                      <li key={effect}>{effect}</li>
                    ))}
                  </ul>
                  {dryRun.warnings.length > 0 ? (
                    <div className="note-box">
                      {dryRun.warnings.map((warning) => (
                        <p key={warning}>{warning}</p>
                      ))}
                    </div>
                  ) : null}
                  {dryRun.willOverwrite.length > 0 ? (
                    <p className="hint">Overwrites: {dryRun.willOverwrite.join(', ')}</p>
                  ) : null}
                </section>

                <section className="modal-section">
                  <p className="modal-section-title">State</p>
                  <p className="state">
                    <Dot tone={STATE_TONE[current.state]} />
                    {current.state}
                    {current.upid ? (
                      <span className="mono" style={{ fontSize: '11px' }}>
                        {' '}
                        · {current.upid}
                      </span>
                    ) : null}
                  </p>
                  {current.result ? <p className="hint">Result: {current.result}</p> : null}
                  {current.error ? <p className="note-box">{current.error}</p> : null}
                  {running ? (
                    <p className="hint">
                      Running in the background. You can close this dialog; the action continues and is audited.
                    </p>
                  ) : null}
                </section>
              </>
            ) : null}
          </div>
        </div>

        <footer className="modal-foot">
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
            {running ? 'Close (keep running)' : 'Close'}
          </button>
          {!terminal && current?.state === 'pending' ? (
            <button type="button" className="btn btn-primary" onClick={() => void confirm()} disabled={busy}>
              {busy ? 'Confirming…' : 'Confirm and execute'}
            </button>
          ) : null}
        </footer>
      </div>
    </dialog>
  );
}
