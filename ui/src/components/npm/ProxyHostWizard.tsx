import { useState } from 'react';
import {
  bool,
  certificateIdValue,
  cleanBase,
  cleanDomains,
  domainsError,
  emptyNewCert,
  applyNewCertMeta,
  asRecord,
  forwardHostError,
  num,
  portError,
  str,
  strArray,
  validateNewCertificate,
  type NewCertErrors,
  type NewCertState,
  type NpmRecord,
  type NpmWizardProps,
} from './types';
import { useWizard, type StepErrors } from './wizard';
import { WizardModal, type WizardStep } from './WizardModal';
import { CertificateField, DomainNamesField, Field, Toggle } from './fields';

const STEPS: WizardStep[] = [
  { id: 'details', label: 'Details' },
  { id: 'security', label: 'Security' },
  { id: 'advanced', label: 'Advanced' },
];

export function ProxyHostWizard({
  initial,
  related,
  busy,
  error,
  onCancel,
  onSubmit,
}: NpmWizardProps): JSX.Element {
  const isEdit = initial !== null;
  const base = initial ?? {};
  const baseMeta = asRecord(base.meta);

  const [domains, setDomains] = useState<string[]>(() => {
    const existing = strArray(base.domain_names);
    return existing.length > 0 ? existing : [''];
  });
  const [scheme, setScheme] = useState<'http' | 'https'>(() =>
    str(base.forward_scheme, 'http') === 'https' ? 'https' : 'http',
  );
  const [forwardHost, setForwardHost] = useState(() => str(base.forward_host));
  const [forwardPort, setForwardPort] = useState(() => {
    const existing = str(base.forward_port);
    return existing || '80';
  });
  const [cachingEnabled, setCachingEnabled] = useState(() => bool(base.caching_enabled, false));
  const [blockExploits, setBlockExploits] = useState(() => bool(base.block_exploits, true));
  const [websockets, setWebsockets] = useState(() => bool(base.allow_websocket_upgrade, true));
  const [accessListId, setAccessListId] = useState(() => String(num(base.access_list_id, 0)));
  const [certId, setCertId] = useState<number | 'new'>(() => certificateIdValue(base.certificate_id));
  const [sslForced, setSslForced] = useState(() => bool(base.ssl_forced, true));
  const [http2, setHttp2] = useState(() => bool(base.http2_support, true));
  const [hstsEnabled, setHstsEnabled] = useState(() => bool(base.hsts_enabled, false));
  const [hstsSubdomains, setHstsSubdomains] = useState(() => bool(base.hsts_subdomains, false));
  const [advancedConfig, setAdvancedConfig] = useState(() => str(base.advanced_config));
  const [enabled, setEnabled] = useState(() => bool(base.enabled, true));
  const [newCert, setNewCert] = useState<NewCertState>(() => ({
    ...emptyNewCert(),
    email: str(baseMeta.letsencrypt_email),
    agree: bool(baseMeta.letsencrypt_agree, false),
    dnsChallenge: bool(baseMeta.dns_challenge, false),
    dnsProvider: str(baseMeta.dns_provider),
    dnsCredentials: '',
  }));

  const hasCert = certId === 'new' || certId > 0;
  const cleanDomainList = cleanDomains(domains);
  const accessLists = related.accessLists;
  const accessListKnown = accessLists.some(
    (record) => String(num(record.id, -1)) === accessListId,
  );
  const baseLocations = Array.isArray(base.locations) ? base.locations : [];

  const handleCertChange = (value: number | 'new'): void => {
    setCertId(value);
    if (value === 0) {
      setSslForced(false);
      setHttp2(false);
      setHstsEnabled(false);
      setHstsSubdomains(false);
    }
  };

  const patchNewCert = (patch: Partial<NewCertState>): void => {
    setNewCert((prev) => ({ ...prev, ...patch }));
  };

  const domainErr = domainsError(domains);
  const hostErr = forwardHostError(forwardHost);
  const portErr = portError(forwardPort, 'Forward port');
  const newCertErrs: NewCertErrors =
    certId === 'new' ? validateNewCertificate(newCert, cleanDomainList) : {};

  const stepDetailsErrors: StepErrors = {};
  if (domainErr) stepDetailsErrors.domains = domainErr;
  if (hostErr) stepDetailsErrors.forwardHost = hostErr;
  if (portErr) stepDetailsErrors.forwardPort = portErr;

  const stepSecurityErrors: StepErrors = {};
  if (newCertErrs.email) stepSecurityErrors.leEmail = newCertErrs.email;
  if (newCertErrs.agree) stepSecurityErrors.leAgree = newCertErrs.agree;
  if (newCertErrs.dnsChallenge) stepSecurityErrors.leDnsChallenge = newCertErrs.dnsChallenge;
  if (newCertErrs.dnsProvider) stepSecurityErrors.leDnsProvider = newCertErrs.dnsProvider;

  const stepsErrors: StepErrors[] = [stepDetailsErrors, stepSecurityErrors, {}];

  const buildPayload = (): NpmRecord => {
    const cleanRecord = cleanBase(base);
    const meta =
      certId === 'new' ? applyNewCertMeta(cleanRecord, newCert) : { ...asRecord(cleanRecord.meta) };
    const port = Number(forwardPort);
    return {
      ...cleanRecord,
      domain_names: cleanDomainList,
      forward_scheme: scheme,
      forward_host: forwardHost.trim(),
      forward_port: Number.isFinite(port) ? port : 80,
      access_list_id: Number(accessListId) || 0,
      certificate_id: certId === 'new' ? 'new' : certId,
      ssl_forced: hasCert ? sslForced : false,
      caching_enabled: cachingEnabled,
      block_exploits: blockExploits,
      allow_websocket_upgrade: websockets,
      http2_support: hasCert ? http2 : false,
      hsts_enabled: hasCert ? hstsEnabled : false,
      hsts_subdomains: hasCert && hstsEnabled ? hstsSubdomains : false,
      meta,
      advanced_config: advancedConfig,
      locations: cleanRecord.locations ?? [],
      enabled,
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
      title={isEdit ? `Edit Proxy Host #${str(base.id)}` : 'New Proxy Host'}
      subtitle={
        isEdit
          ? 'Changes are merged onto the full host object so hidden fields are preserved.'
          : 'Route a public domain to a backend service.'
      }
      steps={STEPS}
      currentStep={wizard.step}
      onStepChange={wizard.setStep}
      stepHasError={wizard.stepHasVisibleError}
      onClose={onCancel}
      onSubmit={wizard.onSubmitClick}
      onNext={wizard.onNext}
      onBack={wizard.onBack}
      submitLabel={isEdit ? 'Save changes' : 'Create proxy host'}
      busy={busy}
      error={error}
      formAlert={formAlert}
    >
      {wizard.step === 0 ? (
        <>
          <section className="npm-section">
            <h3 className="npm-section-head">Routing</h3>
            <DomainNamesField
              idPrefix="npm-proxy"
              domains={domains}
              onChange={setDomains}
              error={wizard.currentErrors.domains}
              hint="Add one or more domains. Wildcards (*.example.com) require a DNS challenge when requesting a new certificate."
            />
            <div className="npm-host-row">
              <Field id="npm-proxy-scheme" label="Scheme" required>
                <select
                  id="npm-proxy-scheme"
                  value={scheme}
                  onChange={(event) =>
                    setScheme(event.target.value === 'https' ? 'https' : 'http')
                  }
                >
                  <option value="http">http</option>
                  <option value="https">https</option>
                </select>
              </Field>
              <Field
                id="npm-proxy-forward-host"
                label="Forward Hostname / IP"
                required
                error={wizard.currentErrors.forwardHost}
              >
                <input
                  id="npm-proxy-forward-host"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="192.168.1.10 or app.local"
                  value={forwardHost}
                  aria-invalid={wizard.currentErrors.forwardHost ? true : undefined}
                  onChange={(event) => setForwardHost(event.target.value)}
                />
              </Field>
              <Field
                id="npm-proxy-forward-port"
                label="Forward Port"
                required
                error={wizard.currentErrors.forwardPort}
              >
                <input
                  id="npm-proxy-forward-port"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={65535}
                  placeholder="80"
                  value={forwardPort}
                  aria-invalid={wizard.currentErrors.forwardPort ? true : undefined}
                  onChange={(event) => setForwardPort(event.target.value)}
                />
              </Field>
            </div>
          </section>

          <section className="npm-section">
            <h3 className="npm-section-head">Access &amp; Availability</h3>
            <Field
              id="npm-proxy-access-list"
              label="Access List"
              hint="Restrict access with an NPM access list (Basic Auth users and/or IP rules)."
            >
              <select
                id="npm-proxy-access-list"
                value={accessListId}
                onChange={(event) => setAccessListId(event.target.value)}
              >
                <option value="0">Publicly Accessible</option>
                {accessLists.map((record) => {
                  const id = Number(record.id);
                  if (!Number.isFinite(id) || id <= 0) return null;
                  return (
                    <option key={id} value={String(id)}>
                      {str(record.name, `Access List #${id}`)}
                    </option>
                  );
                })}
                {accessListId !== '0' && !accessListKnown ? (
                  <option value={accessListId}>Access List #{accessListId} (not in list)</option>
                ) : null}
              </select>
            </Field>
            <Toggle
              id="npm-proxy-enabled"
              label="Enabled"
              hint="Disabled hosts keep their settings but are not published to Nginx."
              checked={enabled}
              onChange={setEnabled}
            />
          </section>
        </>
      ) : null}

      {wizard.step === 1 ? (
        <>
          <section className="npm-section">
            <h3 className="npm-section-head">TLS / SSL</h3>
            <CertificateField
              idPrefix="npm-proxy"
              certificates={related.certificates}
              value={certId}
              onChange={handleCertChange}
              allowNew
              error={wizard.currentErrors.certificate}
              newCert={newCert}
              onNewCertChange={patchNewCert}
              newCertErrors={
                wizard.showErrors && certId === 'new'
                  ? {
                      email: wizard.currentErrors.leEmail,
                      agree: wizard.currentErrors.leAgree,
                      dnsChallenge: wizard.currentErrors.leDnsChallenge,
                      dnsProvider: wizard.currentErrors.leDnsProvider,
                    }
                  : undefined
              }
              hint="Choose an existing certificate or request a new Let's Encrypt certificate when saving."
            />
            {!hasCert ? (
              <p className="npm-note">TLS options are disabled until a certificate is selected.</p>
            ) : null}
            <div className="npm-toggle-grid">
              <Toggle
                id="npm-proxy-ssl-forced"
                label="Force SSL"
                hint="Redirect all HTTP traffic to HTTPS."
                checked={hasCert && sslForced}
                disabled={!hasCert}
                onChange={setSslForced}
              />
              <Toggle
                id="npm-proxy-http2"
                label="HTTP/2 Support"
                hint="Serve assets over HTTP/2 when TLS is enabled."
                checked={hasCert && http2}
                disabled={!hasCert}
                onChange={setHttp2}
              />
              <Toggle
                id="npm-proxy-hsts"
                label="HSTS Enabled"
                hint="Send Strict-Transport-Security headers."
                checked={hasCert && hstsEnabled}
                disabled={!hasCert}
                onChange={(checked) => {
                  setHstsEnabled(checked);
                  if (!checked) setHstsSubdomains(false);
                }}
              />
              <Toggle
                id="npm-proxy-hsts-subdomains"
                label="HSTS Subdomains"
                hint="Include all subdomains in the HSTS policy."
                checked={hasCert && hstsEnabled && hstsSubdomains}
                disabled={!hasCert || !hstsEnabled}
                onChange={setHstsSubdomains}
              />
            </div>
          </section>

          <section className="npm-section">
            <h3 className="npm-section-head">Protection &amp; Performance</h3>
            <div className="npm-toggle-grid">
              <Toggle
                id="npm-proxy-block-exploits"
                label="Block Common Exploits"
                hint="Enable NPM's built-in exploit and injection rules."
                checked={blockExploits}
                onChange={setBlockExploits}
              />
              <Toggle
                id="npm-proxy-caching"
                label="Cache Assets"
                hint="Cache static assets at the proxy."
                checked={cachingEnabled}
                onChange={setCachingEnabled}
              />
              <Toggle
                id="npm-proxy-websockets"
                label="Websockets Support"
                hint="Allow websocket upgrade headers for all paths."
                checked={websockets}
                onChange={setWebsockets}
              />
            </div>
          </section>
        </>
      ) : null}

      {wizard.step === 2 ? (
        <>
          <section className="npm-section">
            <h3 className="npm-section-head">Advanced Configuration</h3>
            <Field
              id="npm-proxy-advanced"
              label="Custom Nginx Configuration"
              hint="Inserted into the generated server block. Leave empty unless you need custom directives."
            >
              <textarea
                id="npm-proxy-advanced"
                className="pmx-textarea"
                rows={8}
                spellCheck={false}
                placeholder="# custom nginx directives"
                value={advancedConfig}
                onChange={(event) => setAdvancedConfig(event.target.value)}
              />
            </Field>
          </section>
          {baseLocations.length > 0 ? (
            <p className="npm-note">
              {baseLocations.length} existing custom location
              {baseLocations.length === 1 ? '' : 's'} will be preserved when you save.
            </p>
          ) : null}
        </>
      ) : null}
    </WizardModal>
  );
}
