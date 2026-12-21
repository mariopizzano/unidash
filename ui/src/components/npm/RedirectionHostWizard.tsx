import { useState } from 'react';
import {
  applyNewCertMeta,
  asRecord,
  bool,
  certificateIdValue,
  cleanBase,
  cleanDomains,
  domainsError,
  emptyNewCert,
  forwardDomainError,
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

const HTTP_CODES: Array<{ value: string; label: string }> = [
  { value: '301', label: '301 — Moved Permanently' },
  { value: '302', label: '302 — Found (Temporary)' },
  { value: '307', label: '307 — Temporary Redirect' },
  { value: '308', label: '308 — Permanent Redirect' },
];

type RedirectScheme = 'http' | 'https' | 'auto';

function initialCode(value: unknown): string {
  const raw = str(value, '301');
  return HTTP_CODES.some((code) => code.value === raw) ? raw : '301';
}

function initialScheme(value: unknown): RedirectScheme {
  const raw = str(value, 'https');
  return raw === 'http' || raw === 'auto' ? raw : 'https';
}

export function RedirectionHostWizard({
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
  const [httpCode, setHttpCode] = useState(() => initialCode(base.forward_http_code));
  const [scheme, setScheme] = useState<RedirectScheme>(() => initialScheme(base.forward_scheme));
  const [forwardDomain, setForwardDomain] = useState(() => str(base.forward_domain_name));
  const [preservePath, setPreservePath] = useState(() => bool(base.preserve_path, true));
  const [certId, setCertId] = useState<number | 'new'>(() => certificateIdValue(base.certificate_id));
  const [sslForced, setSslForced] = useState(() => bool(base.ssl_forced, true));
  const [hstsEnabled, setHstsEnabled] = useState(() => bool(base.hsts_enabled, false));
  const [hstsSubdomains, setHstsSubdomains] = useState(() => bool(base.hsts_subdomains, false));
  const [blockExploits, setBlockExploits] = useState(() => bool(base.block_exploits, true));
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

  const handleCertChange = (value: number | 'new'): void => {
    setCertId(value);
    if (value === 0) {
      setSslForced(false);
      setHstsEnabled(false);
      setHstsSubdomains(false);
    }
  };

  const patchNewCert = (patch: Partial<NewCertState>): void => {
    setNewCert((prev) => ({ ...prev, ...patch }));
  };

  const domainErr = domainsError(domains);
  const redirectDomainErr = forwardDomainError(forwardDomain);
  const newCertErrs: NewCertErrors =
    certId === 'new' ? validateNewCertificate(newCert, cleanDomainList) : {};

  const stepDetailsErrors: StepErrors = {};
  if (domainErr) stepDetailsErrors.domains = domainErr;
  if (redirectDomainErr) stepDetailsErrors.forwardDomain = redirectDomainErr;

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
    return {
      ...cleanRecord,
      domain_names: cleanDomainList,
      forward_http_code: Number(httpCode),
      forward_scheme: scheme,
      forward_domain_name: forwardDomain.trim(),
      preserve_path: preservePath,
      certificate_id: certId === 'new' ? 'new' : certId,
      ssl_forced: hasCert ? sslForced : false,
      block_exploits: blockExploits,
      http2_support: bool(cleanRecord.http2_support, false),
      hsts_enabled: hasCert ? hstsEnabled : false,
      hsts_subdomains: hasCert && hstsEnabled ? hstsSubdomains : false,
      meta,
      advanced_config: advancedConfig,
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
      title={isEdit ? `Edit Redirection Host #${str(base.id)}` : 'New Redirection Host'}
      subtitle={
        isEdit
          ? 'Changes are merged onto the full redirection object so hidden fields are preserved.'
          : 'Redirect one or more domains to another domain or scheme.'
      }
      steps={STEPS}
      currentStep={wizard.step}
      onStepChange={wizard.setStep}
      stepHasError={wizard.stepHasVisibleError}
      onClose={onCancel}
      onSubmit={wizard.onSubmitClick}
      onNext={wizard.onNext}
      onBack={wizard.onBack}
      submitLabel={isEdit ? 'Save changes' : 'Create redirection'}
      busy={busy}
      error={error}
      formAlert={formAlert}
    >
      {wizard.step === 0 ? (
        <>
          <section className="npm-section">
            <h3 className="npm-section-head">Source Domains</h3>
            <DomainNamesField
              idPrefix="npm-redirect"
              domains={domains}
              onChange={setDomains}
              error={wizard.currentErrors.domains}
              hint="Domains that should redirect to the destination below."
            />
          </section>

          <section className="npm-section">
            <h3 className="npm-section-head">Destination</h3>
            <div className="npm-form-grid">
              <Field id="npm-redirect-code" label="HTTP Status Code" required>
                <select
                  id="npm-redirect-code"
                  value={httpCode}
                  onChange={(event) => setHttpCode(event.target.value)}
                >
                  {HTTP_CODES.map((code) => (
                    <option key={code.value} value={code.value}>
                      {code.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field id="npm-redirect-scheme" label="Forward Scheme" required>
                <select
                  id="npm-redirect-scheme"
                  value={scheme}
                  onChange={(event) => setScheme(initialScheme(event.target.value))}
                >
                  <option value="https">https</option>
                  <option value="http">http</option>
                  <option value="auto">auto (match request)</option>
                </select>
              </Field>
              <Field
                id="npm-redirect-domain"
                label="Forward Domain Name"
                required
                error={wizard.currentErrors.forwardDomain}
                className="npm-span-2"
              >
                <input
                  id="npm-redirect-domain"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="new.example.com"
                  value={forwardDomain}
                  aria-invalid={wizard.currentErrors.forwardDomain ? true : undefined}
                  onChange={(event) => setForwardDomain(event.target.value)}
                />
              </Field>
            </div>
            <Toggle
              id="npm-redirect-preserve-path"
              label="Preserve Path"
              hint="Keep the original request path and query string in the redirect target."
              checked={preservePath}
              onChange={setPreservePath}
            />
          </section>

          <section className="npm-section">
            <h3 className="npm-section-head">Availability</h3>
            <Toggle
              id="npm-redirect-enabled"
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
              idPrefix="npm-redirect"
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
                id="npm-redirect-ssl-forced"
                label="Force SSL"
                hint="Redirect all HTTP traffic to HTTPS."
                checked={hasCert && sslForced}
                disabled={!hasCert}
                onChange={setSslForced}
              />
              <Toggle
                id="npm-redirect-hsts"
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
                id="npm-redirect-hsts-subdomains"
                label="HSTS Subdomains"
                hint="Include all subdomains in the HSTS policy."
                checked={hasCert && hstsEnabled && hstsSubdomains}
                disabled={!hasCert || !hstsEnabled}
                onChange={setHstsSubdomains}
              />
            </div>
          </section>

          <section className="npm-section">
            <h3 className="npm-section-head">Protection</h3>
            <div className="npm-toggle-grid">
              <Toggle
                id="npm-redirect-block-exploits"
                label="Block Common Exploits"
                hint="Enable NPM's built-in exploit and injection rules."
                checked={blockExploits}
                onChange={setBlockExploits}
              />
            </div>
          </section>
        </>
      ) : null}

      {wizard.step === 2 ? (
        <section className="npm-section">
          <h3 className="npm-section-head">Advanced Configuration</h3>
          <Field
            id="npm-redirect-advanced"
            label="Custom Nginx Configuration"
            hint="Inserted into the generated redirection server block. Leave empty unless you need custom directives."
          >
            <textarea
              id="npm-redirect-advanced"
              className="pmx-textarea"
              rows={8}
              spellCheck={false}
              placeholder="# custom nginx directives"
              value={advancedConfig}
              onChange={(event) => setAdvancedConfig(event.target.value)}
            />
          </Field>
        </section>
      ) : null}
    </WizardModal>
  );
}
