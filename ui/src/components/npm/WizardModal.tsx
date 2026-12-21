import { useEffect, useRef, type ReactNode } from 'react';
import { Icon } from '../ui';

export interface WizardStep {
  id: string;
  label: string;
}

interface WizardModalProps {
  kicker: string;
  title: string;
  subtitle?: string;
  steps: WizardStep[];
  currentStep: number;
  onStepChange: (step: number) => void;
  stepHasError?: (index: number) => boolean;
  onClose: () => void;
  onSubmit: () => void;
  onNext: () => void;
  onBack: () => void;
  submitLabel: string;
  busy?: boolean;
  error?: string | null;
  formAlert?: string | null;
  children: ReactNode;
}

export function WizardModal({
  kicker,
  title,
  subtitle,
  steps,
  currentStep,
  onStepChange,
  stepHasError,
  onClose,
  onSubmit,
  onNext,
  onBack,
  submitLabel,
  busy = false,
  error,
  formAlert,
  children,
}: WizardModalProps): JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) {
      try {
        dialog.showModal();
      } catch {
        dialog.setAttribute('open', '');
      }
    }
  }, []);

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [currentStep]);

  const isLastStep = currentStep >= steps.length - 1;

  return (
    <dialog
      ref={dialogRef}
      className="modal-screen npm-wizard-dialog"
      aria-labelledby="npm-wizard-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current && !busy) onClose();
      }}
    >
      <div className="modal-shell has-foot npm-wizard-shell">
        <header className="modal-head">
          <div className="modal-head-copy od-fill">
            <p className="modal-id">{kicker}</p>
            <h2 className="modal-title" id="npm-wizard-title">
              {title}
            </h2>
            {subtitle ? <p className="modal-sub">{subtitle}</p> : null}
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={busy}
            aria-label="Close wizard"
          >
            <Icon name="i-close" size={18} />
          </button>
        </header>

        {steps.length > 1 ? (
          <nav className="npm-wizard-steps" aria-label="Wizard sections">
            <ol className="npm-steps">
              {steps.map((stepItem, index) => {
                const active = index === currentStep;
                const invalid = stepHasError?.(index) ?? false;
                return (
                  <li key={stepItem.id}>
                    <button
                      type="button"
                      className={`npm-step-btn${active ? ' is-active' : ''}${invalid ? ' has-error' : ''}`}
                      aria-current={active ? 'step' : undefined}
                      disabled={busy}
                      onClick={() => onStepChange(index)}
                    >
                      <span className="npm-step-num" aria-hidden="true">
                        {index + 1}
                      </span>
                      <span>{stepItem.label}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </nav>
        ) : null}

        <div className="modal-body npm-wizard-body" ref={bodyRef}>
          <div className="npm-wizard-content">
            {error ? (
              <div className="pmx-alert pmx-alert-error" role="alert">
                {error}
              </div>
            ) : null}
            {formAlert ? (
              <div className="pmx-alert pmx-alert-error" role="alert">
                {formAlert}
              </div>
            ) : null}
            {children}
          </div>
        </div>

        <footer className="modal-foot npm-wizard-foot">
          <button type="button" className="pmx-btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <span className="npm-foot-spacer" />
          {currentStep > 0 ? (
            <button type="button" className="pmx-btn" onClick={onBack} disabled={busy}>
              Back
            </button>
          ) : null}
          {!isLastStep ? (
            <button type="button" className="pmx-btn" onClick={onNext} disabled={busy}>
              Next
            </button>
          ) : null}
          <button
            type="button"
            className="pmx-btn pmx-btn-primary"
            onClick={onSubmit}
            disabled={busy}
          >
            {busy ? 'Saving…' : submitLabel}
          </button>
        </footer>
      </div>
    </dialog>
  );
}

export function WizardLoadingDialog({
  title,
  loading,
  error,
  onClose,
  onRetry,
}: {
  title: string;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onRetry: () => void;
}): JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) {
      try {
        dialog.showModal();
      } catch {
        dialog.setAttribute('open', '');
      }
    }
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="modal-screen npm-wizard-dialog"
      aria-labelledby="npm-wizard-loading-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) onClose();
      }}
    >
      <div className="modal-shell has-foot npm-wizard-shell npm-wizard-shell-small">
        <header className="modal-head">
          <div className="modal-head-copy od-fill">
            <p className="modal-id">Nginx Proxy Manager</p>
            <h2 className="modal-title" id="npm-wizard-loading-title">
              {title}
            </h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="i-close" size={18} />
          </button>
        </header>
        <div className="modal-body">
          {loading ? (
            <div className="npm-loading" role="status">
              <span className="npm-spinner" aria-hidden="true" />
              <span>Loading resource details…</span>
            </div>
          ) : (
            <div className="pmx-alert pmx-alert-error" role="alert">
              {error ?? 'Unable to load resource details.'}
            </div>
          )}
        </div>
        <footer className="modal-foot npm-wizard-foot">
          <button type="button" className="pmx-btn" onClick={onClose}>
            Close
          </button>
          {error ? (
            <button type="button" className="pmx-btn pmx-btn-primary" onClick={onRetry}>
              Retry
            </button>
          ) : null}
        </footer>
      </div>
    </dialog>
  );
}
