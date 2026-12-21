import { useState } from 'react';
import {
  asRecord,
  bool,
  certificateIdValue,
  cleanBase,
  portError,
  str,
  streamHostError,
  type NpmRecord,
  type NpmWizardProps,
} from './types';
import { useWizard, type StepErrors } from './wizard';
import { WizardModal, type WizardStep } from './WizardModal';
import { CertificateField, Field, Toggle } from './fields';

const STEPS: WizardStep[] = [
  { id: 'details', label: 'Details' },
  { id: 'security', label: 'Security' },
];

export function StreamWizard({
  initial,
  related,
  busy,
  error,
  onCancel,
  onSubmit,
}: NpmWizardProps): JSX.Element {
  const isEdit = initial !== null;
  const base = initial ?? {};

  const [incomingPort, setIncomingPort] = useState(() => str(base.incoming_port));
  const [forwardingHost, setForwardingHost] = useState(() => str(base.forwarding_host));
  const [forwardingPort, setForwardingPort] = useState(() => {
    const existing = str(base.forwarding_port);
    return existing || '80';
  });
  const [tcpForwarding, setTcpForwarding] = useState(() => bool(base.tcp_forwarding, true));
  const [udpForwarding, setUdpForwarding] = useState(() => bool(base.udp_forwarding, false));
  const [certId, setCertId] = useState<number>(() => {
    const value = certificateIdValue(base.certificate_id);
    return typeof value === 'number' ? value : 0;
  });
  const [sslPreread, setSslPreread] = useState(() =>
    bool(base.ssl_preread, bool(asRecord(base.meta).ssl_preread, false)),
  );
  const [enabled, setEnabled] = useState(() => bool(base.enabled, true));

  const incomingErr = portError(incomingPort, 'Incoming port');
  const forwardingPortErr = portError(forwardingPort, 'Forwarding port');
  const hostErr = streamHostError(forwardingHost);
  const protocolErr =
    !tcpForwarding && !udpForwarding ? 'Enable TCP forwarding, UDP forwarding, or both.' : undefined;

  const stepDetailsErrors: StepErrors = {};
  if (incomingErr) stepDetailsErrors.incomingPort = incomingErr;
  if (hostErr) stepDetailsErrors.forwardingHost = hostErr;
  if (forwardingPortErr) stepDetailsErrors.forwardingPort = forwardingPortErr;
  if (protocolErr) stepDetailsErrors.protocols = protocolErr;

  const stepsErrors: StepErrors[] = [stepDetailsErrors, {}];

  const buildPayload = (): NpmRecord => {
    const cleanRecord = cleanBase(base);
    const incoming = Number(incomingPort);
    const forwarding = Number(forwardingPort);
    return {
      ...cleanRecord,
      incoming_port: Number.isFinite(incoming) ? incoming : 0,
      forwarding_host: forwardingHost.trim(),
      forwarding_port: Number.isFinite(forwarding) ? forwarding : 0,
      tcp_forwarding: tcpForwarding,
      udp_forwarding: udpForwarding,
      certificate_id: certId,
      ssl_preread: sslPreread,
      enabled,
      meta: { ...asRecord(cleanRecord.meta) },
    };
  };

  const wizard = useWizard(stepsErrors, () => onSubmit(buildPayload()));
  const formAlert =
    wizard.submitAttempted && wizard.hasAnyErrors
      ? 'Please fix the highlighted fields before saving.'
      : null;

  return (
    <WizardModal
      kicker="Nginx Proxy Manager"
      title={isEdit ? `Edit Stream #${str(base.id)}` : 'New Stream'}
      subtitle={
        isEdit
          ? 'Changes are merged onto the full stream object so hidden fields are preserved.'
          : 'Forward a TCP or UDP port to a backend host.'
      }
      steps={STEPS}
      currentStep={wizard.step}
      onStepChange={wizard.setStep}
      stepHasError={wizard.stepHasVisibleError}
      onClose={onCancel}
      onSubmit={wizard.onSubmitClick}
      onNext={wizard.onNext}
      onBack={wizard.onBack}
      submitLabel={isEdit ? 'Save changes' : 'Create stream'}
      busy={busy}
      error={error}
      formAlert={formAlert}
    >
      {wizard.step === 0 ? (
        <>
          <section className="npm-section">
            <h3 className="npm-section-head">Forwarding</h3>
            <div className="npm-form-grid">
              <Field
                id="npm-stream-incoming-port"
                label="Incoming Port"
                required
                error={wizard.currentErrors.incomingPort}
                hint="Port exposed by NPM on this host."
              >
                <input
                  id="npm-stream-incoming-port"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={65535}
                  placeholder="12345"
                  value={incomingPort}
                  aria-invalid={wizard.currentErrors.incomingPort ? true : undefined}
                  onChange={(event) => setIncomingPort(event.target.value)}
                />
              </Field>
              <Field
                id="npm-stream-forwarding-port"
                label="Forwarding Port"
                required
                error={wizard.currentErrors.forwardingPort}
              >
                <input
                  id="npm-stream-forwarding-port"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={65535}
                  placeholder="80"
                  value={forwardingPort}
                  aria-invalid={wizard.currentErrors.forwardingPort ? true : undefined}
                  onChange={(event) => setForwardingPort(event.target.value)}
                />
              </Field>
              <Field
                id="npm-stream-forwarding-host"
                label="Forwarding Hostname / IP"
                required
                error={wizard.currentErrors.forwardingHost}
                className="npm-span-2"
              >
                <input
                  id="npm-stream-forwarding-host"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="192.168.1.10 or app.local"
                  value={forwardingHost}
                  aria-invalid={wizard.currentErrors.forwardingHost ? true : undefined}
                  onChange={(event) => setForwardingHost(event.target.value)}
                />
              </Field>
            </div>
          </section>

          <section className="npm-section">
            <h3 className="npm-section-head">Protocols</h3>
            <div className="npm-toggle-grid">
              <Toggle
                id="npm-stream-tcp"
                label="TCP Forwarding"
                hint="Forward TCP connections to the backend port."
                checked={tcpForwarding}
                onChange={(checked) => {
                  setTcpForwarding(checked);
                  if (!checked && !udpForwarding) setUdpForwarding(true);
                }}
              />
              <Toggle
                id="npm-stream-udp"
                label="UDP Forwarding"
                hint="Forward UDP datagrams to the backend port."
                checked={udpForwarding}
                onChange={(checked) => {
                  setUdpForwarding(checked);
                  if (!checked && !tcpForwarding) setTcpForwarding(true);
                }}
              />
            </div>
            {wizard.currentErrors.protocols ? (
              <p className="npm-error" role="alert">
                {wizard.currentErrors.protocols}
              </p>
            ) : null}
          </section>

          <section className="npm-section">
            <h3 className="npm-section-head">Availability</h3>
            <Toggle
              id="npm-stream-enabled"
              label="Enabled"
              hint="Disabled streams keep their settings but are not published to Nginx."
              checked={enabled}
              onChange={setEnabled}
            />
          </section>
        </>
      ) : null}

      {wizard.step === 1 ? (
        <section className="npm-section">
          <h3 className="npm-section-head">TLS / SSL</h3>
          <CertificateField
            idPrefix="npm-stream"
            certificates={related.certificates}
            value={certId}
            onChange={(value) => setCertId(value === 'new' ? 0 : value)}
            allowNew={false}
            hint="Optional certificate used for TLS termination on this stream."
          />
          <Toggle
            id="npm-stream-ssl-preread"
            label="SSL Preread"
            hint="Inspect the TLS ClientHello SNI so NPM can route encrypted streams without terminating TLS."
            checked={sslPreread}
            onChange={setSslPreread}
          />
        </section>
      ) : null}
    </WizardModal>
  );
}
