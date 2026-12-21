import { useState } from 'react';
import {
  asRecord,
  bool,
  cleanBase,
  str,
  type NpmRecord,
  type NpmWizardProps,
} from './types';
import { useWizard, type StepErrors } from './wizard';
import { WizardModal, type WizardStep } from './WizardModal';
import { Field, Toggle } from './fields';

const STEPS: WizardStep[] = [
  { id: 'details', label: 'Details' },
  { id: 'users', label: 'Authorizations' },
  { id: 'rules', label: 'Access Rules' },
];

let rowCounter = 0;
function newRowKey(prefix: string): string {
  rowCounter += 1;
  return `${prefix}-${rowCounter}`;
}

interface UserRow {
  key: string;
  username: string;
  password: string;
  originalUsername: string | null;
  hint: string;
}

interface RuleRow {
  key: string;
  address: string;
  directive: 'allow' | 'deny';
}

/**
 * NPM 2.x access lists store Basic Auth users in `items` and IP rules in `clients`.
 * Older or unusual payloads have been seen with rules inside `items`, so the parser
 * detects each row by its shape instead of trusting the array name alone.
 */
function parseInitial(base: NpmRecord): { users: UserRow[]; rules: RuleRow[] } {
  const users: UserRow[] = [];
  const rules: RuleRow[] = [];

  const addUser = (raw: unknown): void => {
    const record = asRecord(raw);
    const username = str(record.username).trim();
    if (!username) return;
    users.push({
      key: newRowKey('user'),
      username,
      password: '',
      originalUsername: username,
      hint: str(record.hint),
    });
  };

  const addRule = (raw: unknown): void => {
    const record = asRecord(raw);
    const address = str(record.address).trim();
    if (!address) return;
    const directiveRaw = str(record.directive) || str(record.action);
    rules.push({
      key: newRowKey('rule'),
      address,
      directive: directiveRaw === 'deny' ? 'deny' : 'allow',
    });
  };

  const consume = (entry: unknown): void => {
    const record = asRecord(entry);
    if (str(record.username) !== '' || 'username' in record) addUser(entry);
    else if (str(record.address) !== '') addRule(entry);
  };

  if (Array.isArray(base.items)) {
    for (const entry of base.items) consume(entry);
  }
  if (Array.isArray(base.clients)) {
    for (const entry of base.clients) consume(entry);
  }
  return { users, rules };
}

export function AccessListWizard({
  initial,
  busy,
  error,
  onCancel,
  onSubmit,
}: NpmWizardProps): JSX.Element {
  const isEdit = initial !== null;
  const base = initial ?? {};

  const [name, setName] = useState(() => str(base.name));
  const [satisfyAny, setSatisfyAny] = useState(() => bool(base.satisfy_any, false));
  const [passAuth, setPassAuth] = useState(() => bool(base.pass_auth, false));
  const [users, setUsers] = useState<UserRow[]>(() => {
    const parsed = parseInitial(base);
    if (parsed.users.length > 0) return parsed.users;
    return isEdit
      ? []
      : [{ key: newRowKey('user'), username: '', password: '', originalUsername: null, hint: '' }];
  });
  const [rules, setRules] = useState<RuleRow[]>(() => {
    const parsed = parseInitial(base);
    if (parsed.rules.length > 0) return parsed.rules;
    return isEdit ? [] : [{ key: newRowKey('rule'), address: '', directive: 'allow' }];
  });

  const updateUser = (key: string, patch: Partial<UserRow>): void => {
    setUsers((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  };
  const addUser = (): void => {
    setUsers((prev) => [
      ...prev,
      { key: newRowKey('user'), username: '', password: '', originalUsername: null, hint: '' },
    ]);
  };
  const removeUser = (key: string): void => {
    setUsers((prev) => prev.filter((row) => row.key !== key));
  };

  const updateRule = (key: string, patch: Partial<RuleRow>): void => {
    setRules((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  };
  const addRule = (): void => {
    setRules((prev) => [
      ...prev,
      { key: newRowKey('rule'), address: '', directive: 'allow' },
    ]);
  };
  const removeRule = (key: string): void => {
    setRules((prev) => prev.filter((row) => row.key !== key));
  };

  const cleanName = name.trim();
  const activeUsers = users.filter((row) => row.username.trim() !== '' || row.password !== '');
  const activeRules = rules.filter((row) => row.address.trim() !== '');

  const nameErr = !cleanName ? 'Access list name is required.' : undefined;

  let usersErr: string | undefined;
  const seenUsernames = new Set<string>();
  for (const row of activeUsers) {
    const username = row.username.trim();
    if (!username) {
      usersErr = 'Every user row needs a username.';
      break;
    }
    if (/[\s:]/.test(username)) {
      usersErr = 'Usernames cannot contain colons or whitespace.';
      break;
    }
    if (seenUsernames.has(username)) {
      usersErr = `Username "${username}" is listed more than once.`;
      break;
    }
    seenUsernames.add(username);
    const keepExistingPassword = row.originalUsername !== null && row.originalUsername === username;
    if (!keepExistingPassword && row.password === '') {
      usersErr = `Password is required for "${username}".`;
      break;
    }
  }

  let rulesErr: string | undefined;
  for (const row of activeRules) {
    if (row.directive !== 'allow' && row.directive !== 'deny') {
      rulesErr = 'Choose allow or deny for every rule.';
      break;
    }
    const address = row.address.trim();
    if (/\s|[;{}"']/.test(address)) {
      rulesErr =
        'Enter an IP address, CIDR range or "all" without spaces or special characters.';
      break;
    }
  }

  if (activeUsers.length === 0 && activeRules.length === 0) {
    rulesErr = 'Add at least one authorized user or define an access rule.';
  }

  const stepsErrors: StepErrors[] = [
    nameErr ? { name: nameErr } : {},
    usersErr ? { users: usersErr } : {},
    rulesErr ? { rules: rulesErr } : {},
  ];

  const buildPayload = (): NpmRecord => {
    const cleanRecord = cleanBase(base);
    // NPM's access-list POST/PUT schemas do not accept a meta property.
    delete cleanRecord.meta;
    const usersPayload = activeUsers.map((row) => {
      const username = row.username.trim();
      const keepExistingPassword = row.originalUsername !== null && row.originalUsername === username;
      return {
        username,
        password: keepExistingPassword && row.password === '' ? '' : row.password,
      };
    });
    const clientsPayload = activeRules.map((row) => ({
      address: row.address.trim(),
      directive: row.directive,
    }));
    return {
      ...cleanRecord,
      name: cleanName,
      satisfy_any: satisfyAny,
      pass_auth: passAuth,
      items: usersPayload,
      clients: clientsPayload,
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
      title={isEdit ? `Edit Access List #${str(base.id)}` : 'New Access List'}
      subtitle={
        isEdit
          ? 'Changes are merged onto the full access list object; blank passwords keep existing credentials.'
          : 'Restrict hosts with Basic Auth users and/or allow-deny IP rules.'
      }
      steps={STEPS}
      currentStep={wizard.step}
      onStepChange={wizard.setStep}
      stepHasError={wizard.stepHasVisibleError}
      onClose={onCancel}
      onSubmit={wizard.onSubmitClick}
      onNext={wizard.onNext}
      onBack={wizard.onBack}
      submitLabel={isEdit ? 'Save changes' : 'Create access list'}
      busy={busy}
      error={error}
      formAlert={formAlert}
    >
      {wizard.step === 0 ? (
        <>
          <section className="npm-section">
            <h3 className="npm-section-head">Access List Details</h3>
            <Field
              id="npm-acl-name"
              label="Name"
              required
              error={wizard.currentErrors.name}
              hint="Used when attaching this list to proxy hosts and custom locations."
            >
              <input
                id="npm-acl-name"
                type="text"
                autoComplete="off"
                placeholder="new-list"
                value={name}
                aria-invalid={wizard.currentErrors.name ? true : undefined}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
          </section>

          <section className="npm-section">
            <h3 className="npm-section-head">Options</h3>
            <div className="npm-toggle-grid npm-toggle-grid-one">
              <Toggle
                id="npm-acl-satisfy-any"
                label="Satisfy Any"
                hint="Allow access when either a user credential OR an IP rule matches. Otherwise both requirements must be satisfied."
                checked={satisfyAny}
                onChange={setSatisfyAny}
              />
              <Toggle
                id="npm-acl-pass-auth"
                label="Pass Auth"
                hint="Forward the Authorization header to the upstream service after authentication."
                checked={passAuth}
                onChange={setPassAuth}
              />
            </div>
            <p className="npm-note">
              NPM access lists have no enabled flag; they apply wherever they are selected on a
              proxy host or custom location.
            </p>
          </section>
        </>
      ) : null}

      {wizard.step === 1 ? (
        <section className="npm-section">
          <h3 className="npm-section-head">Authorizations</h3>
          <p className="npm-section-desc">
            Basic Auth users are stored as NPM access-list items. Passwords are hashed by NPM;
            leave a password blank on an existing user to keep the stored hash.
          </p>
          {users.length === 0 ? (
            <p className="npm-empty-inline">No Basic Auth users yet.</p>
          ) : (
            <div className="npm-list-rows">
              {users.map((row, index) => {
                const username = row.username.trim();
                const unchanged =
                  row.originalUsername !== null && row.originalUsername === username;
                const placeholder =
                  unchanged && row.originalUsername
                    ? `Leave blank to keep${row.hint ? ` (${row.hint})` : ''}`
                    : 'Password';
                return (
                  <div className="npm-list-row npm-user-row" key={row.key}>
                    <input
                      className="pmx-input"
                      type="text"
                      placeholder="Username"
                      aria-label={`User ${index + 1} username`}
                      autoComplete="off"
                      spellCheck={false}
                      value={row.username}
                      onChange={(event) => updateUser(row.key, { username: event.target.value })}
                    />
                    <input
                      className="pmx-input"
                      type="password"
                      placeholder={placeholder}
                      aria-label={`User ${index + 1} password`}
                      autoComplete="new-password"
                      value={row.password}
                      onChange={(event) => updateUser(row.key, { password: event.target.value })}
                    />
                    <button
                      type="button"
                      className="pmx-btn pmx-btn-sm pmx-btn-danger"
                      onClick={() => removeUser(row.key)}
                      aria-label={`Remove user ${index + 1}`}
                    >
                      Remove
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          <div>
            <button type="button" className="pmx-btn pmx-btn-sm" onClick={addUser}>
              + Add user
            </button>
          </div>
          {wizard.currentErrors.users ? (
            <p className="npm-error" role="alert">
              {wizard.currentErrors.users}
            </p>
          ) : null}
        </section>
      ) : null}

      {wizard.step === 2 ? (
        <section className="npm-section">
          <h3 className="npm-section-head">Access Rules</h3>
          <p className="npm-section-desc">
            Allow or deny clients by IP address, CIDR range or <code>all</code>. Rules are stored
            as NPM access-list clients.
          </p>
          {rules.length === 0 ? (
            <p className="npm-empty-inline">No access rules yet.</p>
          ) : (
            <div className="npm-list-rows">
              {rules.map((row, index) => (
                <div className="npm-list-row npm-rule-row" key={row.key}>
                  <select
                    className="pmx-select"
                    aria-label={`Rule ${index + 1} action`}
                    value={row.directive}
                    onChange={(event) =>
                      updateRule(row.key, {
                        directive: event.target.value === 'deny' ? 'deny' : 'allow',
                      })
                    }
                  >
                    <option value="allow">Allow</option>
                    <option value="deny">Deny</option>
                  </select>
                  <input
                    className="pmx-input"
                    type="text"
                    placeholder="192.168.1.0/24 or all"
                    aria-label={`Rule ${index + 1} address`}
                    autoComplete="off"
                    spellCheck={false}
                    value={row.address}
                    onChange={(event) => updateRule(row.key, { address: event.target.value })}
                  />
                  <button
                    type="button"
                    className="pmx-btn pmx-btn-sm pmx-btn-danger"
                    onClick={() => removeRule(row.key)}
                    aria-label={`Remove rule ${index + 1}`}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
          <div>
            <button type="button" className="pmx-btn pmx-btn-sm" onClick={addRule}>
              + Add rule
            </button>
          </div>
          {wizard.currentErrors.rules ? (
            <p className="npm-error" role="alert">
              {wizard.currentErrors.rules}
            </p>
          ) : null}
        </section>
      ) : null}
    </WizardModal>
  );
}
