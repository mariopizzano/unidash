import { useState } from 'react';
import {
  asRecord,
  bool,
  cleanBase,
  cleanDomains,
  domainsError,
  str,
  strArray,
  validateNewCertificate,
  type NewCertState,
  type NpmRecord,
  type NpmWizardProps,
} from './types';
import { useWizard, type StepErrors } from './wizard';
import { WizardModal, type WizardStep } from './WizardModal';
import { DomainNamesField, Field, Toggle } from './fields';

type CertProvider = 'letsencrypt' | 'other';

export function CertificateWizard({
  initial,
  busy,
  error,
  onCancel,
  onSubmit,
}: NpmWizardProps): JSX.Element {
  const isEdit = initial !== null;
  const base = initial ?? {};
  const baseMeta = asRecord(base.meta);

  const [provider, setProvider] = useState<CertProvider>(() =>
    isEdit || str(base.provider, 'letsencrypt') === 'other' ? 'other' : 'letsencrypt',
  );

  const [domains, setDomains] = useState<string[]>(() => {
    const existing = strArray(base.domain_names);
    return existing.length > 0 ? existing : [''];
  });
  const [email, setEmail] = useState(() => str(baseMeta.letsencrypt_email));
  const [agree, setAgree] = useState(() => bool(baseMeta.letsencrypt_agree, false));
  const [dnsChallenge, setDnsChallenge] = useState(() => bool(baseMeta.dns_challenge, false));
  const [dnsProvider, setDnsProvider] = useState(() => str(baseMeta.dns_provider));
  const [dnsCredentials, setDnsCredentials] = useState(() =>
    str(baseMeta.dns_provider_credentials),
  );

  const [niceName, setNiceName] = useState(() => str(base.nice_name));
  const [certificate, setCertificate] = useState('');
  const [certificateKey, setCertificateKey] = useState('');
  const [intermediateCertificate, setIntermediateCertificate] = useState('');

  const existingCertText =
    str(base.certificate).trim() || str(baseMeta.certificate).trim();
  const hasExistingCert = existingCertText !== '';
  const hasExistingIntermediate =
    str(base.intermediate_certificate).trim() !== '' ||
    str(baseMeta.intermediate_certificate).trim() !== '';

  const cleanDomainList = cleanDomains(domains);

  const leErrors: StepErrors = {};
  if (!isEdit && provider === 'letsencrypt') {
    const domainErr = domainsError(domains);
    if (domainErr) leErrors.domains = domainErr;
    const newCertState: NewCertState = {
      email,
      agree,
      dnsChallenge,
      dnsProvider,
      dnsCredentials,
    };
    const certErrors = validateNewCertificate(newCertState, cleanDomainList);
    if (certErrors.email) leErrors.email = certErrors.email;
    if (certErrors.agree) leErrors.agree = certErrors.agree;
    if (certErrors.dnsChallenge) leErrors.dnsChallenge = certErrors.dnsChallenge;
    if (certErrors.dnsProvider) leErrors.dnsProvider = certErrors.dnsProvider;
  }

  const customErrors: StepErrors = {};
  if (isEdit || provider === 'other') {
    if (!niceName.trim()) customErrors.niceName = 'Certificate name is required.';
    const certText = certificate.trim();
    const keyText = certificateKey.trim();
    const intermediateText = intermediateCertificate.trim();
    if (!isEdit && !certText) {
      customErrors.certificate = 'Certificate PEM is required.';
    } else if (certText && !certText.includes('-----BEGIN CERTIFICATE-----')) {
      customErrors.certificate = 'Paste a PEM encoded certificate (BEGIN CERTIFICATE).';
    } else if (isEdit && !certText && (keyText || intermediateText)) {
      customErrors.certificate =
        'Provide the certificate together with a replacement key or intermediate chain.';
    }
    if (!isEdit && !keyText) {
      customErrors.certificateKey = 'Private key PEM is required.';
    } else if (keyText && !keyText.includes('PRIVATE KEY-----')) {
      customErrors.certificateKey = 'Paste a PEM encoded private key (PRIVATE KEY).';
    }
    if (intermediateText && !intermediateText.includes('-----BEGIN CERTIFICATE-----')) {
      customErrors.intermediateCertificate =
        'Paste a PEM encoded intermediate certificate (BEGIN CERTIFICATE).';
    }
  }

  const stepsErrors: StepErrors[] = isEdit
    ? [customErrors]
    : [{}, provider === 'letsencrypt' ? leErrors : customErrors];

  const steps: WizardStep[] = isEdit
    ? [{ id: 'custom', label: 'Custom Certificate' }]
    : [
        { id: 'type', label: 'Type' },
        { id: 'details', label: provider === 'letsencrypt' ? "Let's Encrypt" : 'Custom Certificate' },
      ];

  const buildPayload = (): NpmRecord => {
    const cleanRecord = cleanBase(base);
    if (isEdit) {
      const certText = certificate.trim();
      const keyText = certificateKey.trim();
      const intermediateText = intermediateCertificate.trim();
      const meta = { ...asRecord(cleanRecord.meta) };
      const payload: NpmRecord = {
        ...cleanRecord,
        provider: 'other',
        nice_name: niceName.trim(),
      };
      if (certText) {
        payload.certificate = certText;
        meta.certificate = certText;
      }
      if (keyText) {
        payload.certificate_key = keyText;
        meta.certificate_key = keyText;
      }
      if (intermediateText) {
        payload.intermediate_certificate = intermediateText;
        meta.intermediate_certificate = intermediateText;
      }
      if (Object.keys(meta).length > 0) payload.meta = meta;
      return payload;
    }

    if (provider === 'letsencrypt') {
      const meta: NpmRecord = {
        letsencrypt_email: email.trim(),
        letsencrypt_agree: agree,
        dns_challenge: dnsChallenge,
      };
      if (dnsChallenge) {
        if (dnsProvider.trim()) meta.dns_provider = dnsProvider.trim();
        if (dnsCredentials.trim()) meta.dns_provider_credentials = dnsCredentials;
      }
      return {
        provider: 'letsencrypt',
        domain_names: cleanDomainList,
        meta,
      };
    }

    return {
      provider: 'other',
      nice_name: niceName.trim(),
      certificate: certificate.trim(),
      certificate_key: certificateKey.trim(),
      intermediate_certificate: intermediateCertificate.trim(),
    };
  };

  const wizard = useWizard(stepsErrors, () => onSubmit(buildPayload()));
  const formAlert =
    wizard.submitAttempted && wizard.hasAnyErrors
      ? 'Please fix the highlighted fields before saving.'
      : null;

  const customFields = (
    <>
      <Field
        id="npm-cert-nice-name"
        label="Nice Name"
        required
        error={wizard.currentErrors.niceName}
        hint="Friendly name shown in the certificate list."
      >
        <input
          id="npm-cert-nice-name"
          type="text"
          autoComplete="off"
          placeholder="My Custom Certificate"
          value={niceName}
          aria-invalid={wizard.currentErrors.niceName ? true : undefined}
          onChange={(event) => setNiceName(event.target.value)}
        />
      </Field>
      <Field
        id="npm-cert-pem"
        label="Certificate"
        required={!isEdit}
        error={wizard.currentErrors.certificate}
        hint={
          isEdit && hasExistingCert
            ? 'A certificate is already stored. Leave this blank to keep it, or paste a replacement PEM certificate.'
            : 'Paste the PEM encoded certificate (leaf certificate first).'
        }
      >
        <textarea
          id="npm-cert-pem"
          className="pmx-textarea"
          rows={8}
          spellCheck={false}
          placeholder={
            isEdit && hasExistingCert
              ? 'Leave blank to keep the existing certificate'
              : '-----BEGIN CERTIFICATE-----'
          }
          value={certificate}
          aria-invalid={wizard.currentErrors.certificate ? true : undefined}
          onChange={(event) => setCertificate(event.target.value)}
        />
      </Field>
      <Field
        id="npm-cert-key"
        label="Private Key"
        required={!isEdit}
        error={wizard.currentErrors.certificateKey}
        hint={
          isEdit
            ? 'Leave blank to keep the existing private key. The key is never shown again after saving.'
            : 'Paste the PEM encoded private key. It is never displayed in the certificate list.'
        }
      >
        <textarea
          id="npm-cert-key"
          className="pmx-textarea"
          rows={6}
          spellCheck={false}
          autoComplete="off"
          placeholder={
            isEdit
              ? 'Leave blank to keep the existing private key'
              : '-----BEGIN PRIVATE KEY-----'
          }
          value={certificateKey}
          aria-invalid={wizard.currentErrors.certificateKey ? true : undefined}
          onChange={(event) => setCertificateKey(event.target.value)}
        />
      </Field>
      <Field
        id="npm-cert-chain"
        label="Intermediate Certificate"
        error={wizard.currentErrors.intermediateCertificate}
        hint={
          isEdit && hasExistingIntermediate
            ? 'Leave blank to keep the existing intermediate certificate.'
            : 'Optional PEM encoded intermediate / chain certificate.'
        }
      >
        <textarea
          id="npm-cert-chain"
          className="pmx-textarea"
          rows={4}
          spellCheck={false}
          placeholder={
            isEdit && hasExistingIntermediate
              ? 'Leave blank to keep the existing intermediate certificate'
              : 'Optional — -----BEGIN CERTIFICATE-----'
          }
          value={intermediateCertificate}
          aria-invalid={wizard.currentErrors.intermediateCertificate ? true : undefined}
          onChange={(event) => setIntermediateCertificate(event.target.value)}
        />
      </Field>
    </>
  );

  return (
    <WizardModal
      kicker="Nginx Proxy Manager"
      title={isEdit ? `Edit Custom Certificate #${str(base.id)}` : 'New Certificate'}
      subtitle={
        isEdit
          ? 'Update a custom certificate. Leave fields blank to preserve existing values.'
          : 'Request a Let’s Encrypt certificate or upload a custom certificate.'
      }
      steps={steps}
      currentStep={wizard.step}
      onStepChange={wizard.setStep}
      stepHasError={wizard.stepHasVisibleError}
      onClose={onCancel}
      onSubmit={wizard.onSubmitClick}
      onNext={wizard.onNext}
      onBack={wizard.onBack}
      submitLabel={
        isEdit
          ? 'Save changes'
          : provider === 'letsencrypt'
            ? 'Request certificate'
            : 'Create certificate'
      }
      busy={busy}
      error={error}
      formAlert={formAlert}
    >
      {!isEdit && wizard.step === 0 ? (
        <section className="npm-section">
          <h3 className="npm-section-head">Certificate Type</h3>
          <div className="npm-choice-grid" role="radiogroup" aria-label="Certificate provider">
            <label className={`npm-choice${provider === 'letsencrypt' ? ' is-selected' : ''}`}>
              <input
                type="radio"
                name="npm-cert-provider"
                value="letsencrypt"
                checked={provider === 'letsencrypt'}
                onChange={() => setProvider('letsencrypt')}
              />
              <span className="npm-choice-head">
                <span className="npm-choice-radio" aria-hidden="true" />
                <span className="npm-choice-title">Let&apos;s Encrypt</span>
                <span className="npm-tag">Automatic</span>
              </span>
              <span className="npm-choice-desc">
                Request a free, automatically renewed certificate using an HTTP or DNS challenge.
              </span>
            </label>
            <label className={`npm-choice${provider === 'other' ? ' is-selected' : ''}`}>
              <input
                type="radio"
                name="npm-cert-provider"
                value="other"
                checked={provider === 'other'}
                onChange={() => setProvider('other')}
              />
              <span className="npm-choice-head">
                <span className="npm-choice-radio" aria-hidden="true" />
                <span className="npm-choice-title">Custom Certificate</span>
                <span className="npm-tag">Manual</span>
              </span>
              <span className="npm-choice-desc">
                Bring your own PEM certificate, private key and optional intermediate chain.
              </span>
            </label>
          </div>
          <p className="npm-note">
            Let&apos;s Encrypt certificates can be renewed from the certificate list. Custom
            certificates must be replaced manually when they expire.
          </p>
        </section>
      ) : null}

      {!isEdit && wizard.step === 1 && provider === 'letsencrypt' ? (
        <section className="npm-section">
          <h3 className="npm-section-head">Let&apos;s Encrypt Certificate</h3>
          <DomainNamesField
            idPrefix="npm-cert-le"
            domains={domains}
            onChange={setDomains}
            error={wizard.currentErrors.domains}
            hint="Domains covered by this certificate. Wildcards (*.example.com) require a DNS challenge."
          />
          <Field
            id="npm-cert-le-email"
            label="Let's Encrypt Email"
            required
            error={wizard.currentErrors.email}
            hint="Used for account registration and expiry notices."
          >
            <input
              id="npm-cert-le-email"
              type="email"
              autoComplete="email"
              placeholder="admin@example.com"
              value={email}
              aria-invalid={wizard.currentErrors.email ? true : undefined}
              onChange={(event) => setEmail(event.target.value)}
            />
          </Field>
          <Toggle
            id="npm-cert-le-dns"
            label="Use DNS Challenge"
            hint="Required for wildcard domains and hosts that are not reachable over HTTP."
            checked={dnsChallenge}
            onChange={setDnsChallenge}
          />
          {wizard.currentErrors.dnsChallenge ? (
            <p className="npm-error" role="alert">
              {wizard.currentErrors.dnsChallenge}
            </p>
          ) : null}
          {dnsChallenge ? (
            <>
              <Field
                id="npm-cert-le-dns-provider"
                label="DNS Provider"
                required
                error={wizard.currentErrors.dnsProvider}
                hint="Certbot DNS plugin id, for example cloudflare, route53 or digitalocean."
              >
                <input
                  id="npm-cert-le-dns-provider"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="cloudflare"
                  value={dnsProvider}
                  aria-invalid={wizard.currentErrors.dnsProvider ? true : undefined}
                  onChange={(event) => setDnsProvider(event.target.value)}
                />
              </Field>
              <Field
                id="npm-cert-le-dns-creds"
                label="DNS Provider Credentials"
                hint="Credentials content passed to the DNS plugin (for example dns_cloudflare_api_token = ...)."
              >
                <textarea
                  id="npm-cert-le-dns-creds"
                  className="pmx-textarea"
                  rows={4}
                  spellCheck={false}
                  placeholder="dns_cloudflare_api_token = ..."
                  value={dnsCredentials}
                  onChange={(event) => setDnsCredentials(event.target.value)}
                />
              </Field>
            </>
          ) : null}
          <Toggle
            id="npm-cert-le-agree"
            label="I agree to the Let's Encrypt Terms of Service"
            hint="Let's Encrypt certificates are requested and renewed automatically by NPM."
            checked={agree}
            onChange={setAgree}
          />
          {wizard.currentErrors.agree ? (
            <p className="npm-error" role="alert">
              {wizard.currentErrors.agree}
            </p>
          ) : null}
        </section>
      ) : null}

      {!isEdit && wizard.step === 1 && provider === 'other' ? (
        <>
          <section className="npm-section">
            <h3 className="npm-section-head">Custom Certificate</h3>
            {customFields}
          </section>
          <p className="npm-note npm-note-warn">
            Only paste certificates and keys you own or are authorized to use. Key material is
            sent to NPM and is never displayed in the certificate list.
          </p>
        </>
      ) : null}

      {isEdit ? (
        <>
          <section className="npm-section">
            <h3 className="npm-section-head">Custom Certificate</h3>
            {customFields}
          </section>
          <p className="npm-note">
            Blank certificate, key and chain fields keep the values currently stored in NPM.
          </p>
        </>
      ) : null}
    </WizardModal>
  );
}
