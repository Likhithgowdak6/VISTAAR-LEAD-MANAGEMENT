import { useCallback, useEffect, useRef, useState } from 'react';

import {
  createMetaOauthLeadSource,
  disconnectMeta,
  getMetaConnection,
  listConnectedMetaFormFields,
  listConnectedMetaForms,
  listConnectedMetaPages,
  listMetaFieldKeys,
  listStages,
  listTags,
  listUsers,
  retryMetaWebhookSubscription,
  startMetaOauth,
} from '../../../api/endpoints';
import { useAuth } from '../../../auth/AuthContext';
import { type MetaConnectReturn } from '../../../lib/meta-connect';
import { errorMessage, type AuthValue } from '../../types';
import MetaConnectStep from './MetaConnectStep';
import MetaFormStep from './MetaFormStep';
import MetaMappingStep from './MetaMappingStep';
import MetaPageStep from './MetaPageStep';
import MetaReviewStep from './MetaReviewStep';
import MetaSettingsStep from './MetaSettingsStep';
import { useMobileBackLayer } from '../../../hooks/useMobileBackLayer';
import {
  type FieldChoice,
  type MetaActivationResult,
  type MetaConnectedPage,
  type MetaConnection,
  type MetaFieldKey,
  type MetaFieldMapping,
  type MetaFormField,
  type MetaLeadFormSummary,
  type MetaWizardSettings,
  type Stage,
  type Tag,
  type User,
  type WhatsAppAccount,
} from './meta-wizard-types';
import { MetaMark, OverlayDialog, TOUCH } from '../../../crm/lead-sources/ui';
import { cx } from '../../../crm/ui/cx';
import { Icon } from '../../../crm/ui/icons';
import { Button, IconButton } from '../../../crm/ui/primitives';

type Props = {
  accounts: readonly WhatsAppAccount[];
  /** Forms already connected, so a second page is never mistaken for one still to do. */
  connected?: readonly { pageId: string | null; formId: string | null }[];
  /** The outcome of the redirect we have just come back from, when there was one. */
  returned: MetaConnectReturn | null;
  /**
   * Hold on step one even when Facebook is already connected.
   *
   * Set when someone pressed "Reconnect" on an existing source: skipping ahead because a
   * connection exists would skip past the very button they came for.
   */
  startAtConnect?: boolean;
  onClose: () => void;
  /** Refreshes the lead-source list behind the wizard. */
  onCreated: () => void;
};

const STEPS = [
  { key: 'connect', label: 'Facebook' },
  { key: 'page', label: 'Page' },
  { key: 'form', label: 'Form' },
  { key: 'mapping', label: 'Fields' },
  { key: 'settings', label: 'Settings' },
  { key: 'review', label: 'Review' },
] as const;

type StepKey = (typeof STEPS)[number]['key'];

const stepIndex = (key: StepKey): number => STEPS.findIndex((step) => step.key === key);

const DEFAULT_SETTINGS: MetaWizardSettings = {
  name: '',
  whatsappAccountId: '',
  defaultCountryCode: '91',
  defaultStage: null,
  defaultTagIds: [],
  defaultAssigneeId: null,
  aiContextEnabled: false,
  // Cold outbound is never a default. See MetaSettingsStep.
  autoGreetEnabled: false,
  importExisting: false,
};

/**
 * Connecting a Facebook lead form, end to end, without anyone meeting a Meta concept.
 *
 * Six steps, one modal, and all of the state lives here rather than in the steps — so Back is
 * free, and so a failed activation can put the owner back on the review screen with the mapping
 * they spent time on still intact. The only thing that can lose work is the OAuth redirect, and
 * that is step one precisely because there is nothing to lose yet.
 *
 * The manual Page-access-token form next door is untouched and still works; this is a second way
 * in, not a replacement.
 */
/** How often the waiting screen asks whether the Facebook sign-in has finished. */
const SIGN_IN_POLL_MS = 3000;

/** Changes with every completed sign-in, including a reconnect of the same account. */
const signInStamp = (connection: MetaConnection | null): string | null =>
  connection?.status === 'active' ? connection.accessTokenSetAt : null;

const MetaConnectWizard = ({
  accounts,
  connected = [],
  returned,
  startAtConnect = false,
  onClose,
  onCreated,
}: Props) => {
  // Mounted only while open, so `active: true` is the whole condition. On a phone the back
  // gesture dismisses this layer instead of leaving the app.
  useMobileBackLayer({ active: true, onBack: onClose });
  const { authedRequest } = useAuth() as AuthValue;

  const [step, setStep] = useState<StepKey>('connect');

  const [connection, setConnection] = useState<MetaConnection | null>(null);
  const [configured, setConfigured] = useState(false);
  const [loadingConnection, setLoadingConnection] = useState(true);
  const [startingOauth, setStartingOauth] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  // What the connection looked like when Facebook was opened, to tell a finished sign-in from the
  // connection that was already there.
  const stampBeforeSignIn = useRef<string | null>(null);

  const [pages, setPages] = useState<MetaConnectedPage[]>([]);
  const [loadingPages, setLoadingPages] = useState(false);
  const [pagesError, setPagesError] = useState<string | null>(null);
  const [page, setPage] = useState<MetaConnectedPage | null>(null);

  const [forms, setForms] = useState<MetaLeadFormSummary[]>([]);
  const [loadingForms, setLoadingForms] = useState(false);
  const [formsError, setFormsError] = useState<string | null>(null);
  const [form, setForm] = useState<MetaLeadFormSummary | null>(null);

  const [fields, setFields] = useState<MetaFormField[]>([]);
  const [fieldKeys, setFieldKeys] = useState<MetaFieldKey[]>([]);
  const [choices, setChoices] = useState<Record<string, FieldChoice>>({});
  const [loadingFields, setLoadingFields] = useState(false);
  const [fieldsError, setFieldsError] = useState<string | null>(null);

  const [stages, setStages] = useState<Stage[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [settings, setSettings] = useState<MetaWizardSettings>(DEFAULT_SETTINGS);

  const [activating, setActivating] = useState(false);
  const [activationError, setActivationError] = useState<string | null>(null);
  const [result, setResult] = useState<MetaActivationResult | null>(null);
  const [retrying, setRetrying] = useState(false);

  const loadPages = useCallback(async () => {
    setLoadingPages(true);
    setPagesError(null);

    try {
      const payload = await authedRequest((token) => listConnectedMetaPages({ token }));
      setPages(payload.data ?? []);
    } catch (error: unknown) {
      setPagesError(errorMessage(error, 'Could not load your Facebook pages.'));
    } finally {
      setLoadingPages(false);
    }
  }, [authedRequest]);

  // The connection decides where the wizard opens: coming back from Facebook, step one has
  // already been satisfied and stopping there to admire it would just be an extra click.
  useEffect(() => {
    let active = true;

    authedRequest((token) => getMetaConnection({ token }))
      .then((payload) => {
        if (!active) {
          return;
        }

        const state = payload.data;
        setConnection(state?.connection ?? null);
        setConfigured(Boolean(state?.configured));

        if (!startAtConnect && state?.connection && state.connection.status === 'active') {
          setStep('page');
          void loadPages();
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setConnectError(errorMessage(error, 'Could not check your Facebook connection.'));
        }
      })
      .finally(() => {
        if (active) {
          setLoadingConnection(false);
        }
      });

    return () => {
      active = false;
    };
  }, [authedRequest, loadPages, startAtConnect]);

  // Facebook does not always come back to THIS screen. An app saved to the phone's home screen
  // opens it in a browser on top, the sign-in finishes there, and this one would wait forever. So
  // while waiting, ask the server, and ask at once when the person returns here.
  useEffect(() => {
    if (!startingOauth) {
      return undefined;
    }

    let active = true;

    const check = () => {
      if (document.visibilityState !== 'visible') {
        return;
      }

      authedRequest((token) => getMetaConnection({ token }))
        .then((payload) => {
          const latest = payload.data?.connection ?? null;
          const stamp = signInStamp(latest);

          if (!active || !stamp || stamp === stampBeforeSignIn.current) {
            return;
          }

          active = false;
          setConnection(latest);
          setStartingOauth(false);
          setStep('page');
          void loadPages();
        })
        // A missed check is not a failed sign-in; the next one asks again.
        .catch(() => {});
    };

    const timer = window.setInterval(check, SIGN_IN_POLL_MS);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    window.addEventListener('pageshow', check);

    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
      window.removeEventListener('pageshow', check);
    };
  }, [authedRequest, loadPages, startingOauth]);

  // The settings step needs these and they never change mid-wizard, so they are fetched once
  // rather than on every visit to step five.
  useEffect(() => {
    authedRequest((token) => listStages({ token, status: 'active' }))
      .then((payload) => setStages(payload.data ?? []))
      .catch(() => {});
    authedRequest((token) => listTags({ token }))
      .then((payload) => setTags(payload.data ?? []))
      .catch(() => {});
    authedRequest((token) => listUsers({ token, status: 'active' }))
      .then((payload) => setUsers(payload.data ?? []))
      .catch(() => {});
  }, [authedRequest]);

  // One number is the normal case, so the first is preselected. DERIVED rather than written into
  // state on mount: state would have to be corrected in an effect every time `accounts` arrived,
  // and this reads the same without the extra render.
  const selectedAccountId = settings.whatsappAccountId || (accounts[0]?.id ?? '');
  const effectiveSettings: MetaWizardSettings = {
    ...settings,
    whatsappAccountId: selectedAccountId,
  };

  const handleConnect = async () => {
    if (startingOauth) {
      return;
    }

    stampBeforeSignIn.current = signInStamp(connection);
    setStartingOauth(true);
    setConnectError(null);

    try {
      const payload = await authedRequest((token) => startMetaOauth({ token }));
      const url = payload.data?.authorizeUrl;

      if (!url) {
        throw new Error('The server did not return a Facebook sign-in link.');
      }

      // Leaves the app. The signed `state` in this URL is short-lived, so it is followed
      // immediately rather than stored and offered as a link.
      window.location.assign(url);
    } catch (error: unknown) {
      setStartingOauth(false);
      setConnectError(errorMessage(error, 'Could not start Facebook sign-in.'));
    }
  };

  const handleDisconnect = async () => {
    setConnectError(null);

    try {
      await authedRequest((token) => disconnectMeta({ token }));
      setConnection(null);
      setPages([]);
      setPage(null);
      setStep('connect');
    } catch (error: unknown) {
      setConnectError(errorMessage(error, 'Could not disconnect.'));
    }
  };

  const loadForms = useCallback(
    async (pageId: string) => {
      setLoadingForms(true);
      setFormsError(null);

      try {
        const payload = await authedRequest((token) => listConnectedMetaForms({ token, pageId }));
        setForms(payload.data ?? []);
      } catch (error: unknown) {
        setFormsError(errorMessage(error, 'Could not load this page’s lead forms.'));
      } finally {
        setLoadingForms(false);
      }
    },
    [authedRequest],
  );

  /** Back to the page list for the next one, keeping the answers that will be the same again. */
  const handleConnectAnother = () => {
    setResult(null);
    setActivationError(null);
    setPage(null);
    setForm(null);
    setForms([]);
    setFields([]);
    setChoices({});
    // The name came from the last form. Everything else on that screen is worth keeping.
    setSettings((current) => ({ ...current, name: '' }));
    setStep('page');
    void loadPages();
  };

  const handleSelectPage = (nextPage: MetaConnectedPage) => {
    // Everything downstream belonged to the old page. Keeping a form or a mapping across a page
    // change would submit a form id the new page does not own.
    setPage(nextPage);
    setForm(null);
    setForms([]);
    setFields([]);
    setChoices({});
    setStep('form');
    void loadForms(nextPage.id);
  };

  const loadFields = useCallback(
    async (pageId: string, formId: string) => {
      setLoadingFields(true);
      setFieldsError(null);

      try {
        // The questions are required; the override vocabulary is NOT.
        //
        // These were one Promise.all until a browser test against a backend that predated
        // /meta/field-keys turned a 404 on the optional call into a dead step — the questions had
        // arrived and every one of them carried a suggestion, but the whole screen showed an
        // error. A frontend newer than its backend is an ordinary deploy race, and so is a
        // transient 5xx; neither should cost the owner the work.
        const fieldsPayload = await authedRequest((token) =>
          listConnectedMetaFormFields({ token, pageId, formId }),
        );

        const nextFields = fieldsPayload.data ?? [];
        setFields(nextFields);

        const keysPayload = await authedRequest((token) => listMetaFieldKeys({ token })).catch(
          () => null,
        );

        // Degraded, not broken: offer the keys this form's own suggestions already use, so the
        // owner can still re-point one question at another question's key, drop an answer, or
        // keep it as free text. Deriving from the data in hand beats a hardcoded copy of the
        // backend's table, which would be a second vocabulary to keep in step.
        setFieldKeys(
          keysPayload?.data ??
            [...new Set(nextFields.map((field) => field.suggestedFactKey).filter(Boolean))]
              .sort()
              .map((key) => ({
                key: key as string,
                // The identity triple is fixed and tiny; it is the one thing the fallback has to
                // assert so name/email/phone still render as locked contact fields.
                isContact: ['name', 'email', 'phone'].includes(key as string),
              })),
        );

        // Pre-answered from the importer's own rules. A question with no rule defaults to
        // `extra` (kept as free text), never to `ignore` — defaulting to discarding an answer
        // nobody has looked at would lose data silently.
        setChoices(
          Object.fromEntries(
            nextFields.map((field) => [
              field.key,
              field.suggestedFactKey
                ? ({ mode: 'fact', factKey: field.suggestedFactKey } satisfies FieldChoice)
                : ({ mode: 'extra', factKey: null } satisfies FieldChoice),
            ]),
          ),
        );
      } catch (error: unknown) {
        setFieldsError(errorMessage(error, 'Could not read this form’s questions.'));
      } finally {
        setLoadingFields(false);
      }
    },
    [authedRequest],
  );

  const handleSelectForm = (nextForm: MetaLeadFormSummary) => {
    setForm(nextForm);
    setStep('mapping');

    // A sensible name saves a step; the owner can still change it.
    setSettings((current) =>
      current.name.trim() === ''
        ? { ...current, name: (nextForm.name ?? 'Facebook leads').slice(0, 120) }
        : current,
    );

    if (page) {
      void loadFields(page.id, nextForm.id);
    }
  };

  /**
   * The mappings to persist.
   *
   * `extra` is deliberately absent rather than sent as null: absent means "the rules decide",
   * which is what keeping an answer as free text already is, while an explicit null means
   * "drop it". Sending null for both would start discarding answers.
   */
  const buildFieldMappings = (): MetaFieldMapping[] =>
    fields
      .map((field) => ({ field, choice: choices[field.key] }))
      .filter(({ choice }) => choice?.mode === 'fact' || choice?.mode === 'ignore')
      .map(({ field, choice }) => ({
        metaKey: field.key,
        metaLabel: field.label,
        factKey: choice?.mode === 'fact' ? choice.factKey : null,
      }));

  const handleActivate = async () => {
    if (activating || !page || !form) {
      return;
    }

    setActivating(true);
    setActivationError(null);

    try {
      const payload = await authedRequest((token) =>
        createMetaOauthLeadSource({
          token,
          name: settings.name.trim(),
          pageId: page.id,
          pageName: page.name,
          formId: form.id,
          formName: form.name,
          whatsappAccountId: selectedAccountId,
          defaultCountryCode: settings.defaultCountryCode.trim(),
          aiContextEnabled: settings.aiContextEnabled,
          autoGreetEnabled: settings.autoGreetEnabled,
          importExisting: settings.importExisting,
          fieldMappings: buildFieldMappings(),
          defaultStage: settings.defaultStage,
          defaultTagIds: settings.defaultTagIds,
          defaultAssigneeId: settings.defaultAssigneeId,
          subscribeWebhook: true,
        }),
      );

      if (payload.data) {
        setResult(payload.data);
        // The list behind the modal is refreshed now, not on close: the source exists either
        // way, including when the subscription failed.
        onCreated();
      }
    } catch (error: unknown) {
      // Stays on Review with every selection intact.
      setActivationError(errorMessage(error, 'Could not connect this form.'));
    } finally {
      setActivating(false);
    }
  };

  const handleRetrySubscription = async () => {
    const leadSourceId = result?.leadSource.id;

    if (retrying || !leadSourceId) {
      return;
    }

    setRetrying(true);
    setActivationError(null);

    try {
      const payload = await authedRequest((token) =>
        retryMetaWebhookSubscription({ token, leadSourceId }),
      );

      const retried = payload.data;

      if (retried?.leadSource) {
        setResult({
          leadSource: retried.leadSource,
          webhookSubscribed: retried.webhookSubscribed,
          webhookError: retried.webhookError,
        });
        onCreated();
      }
    } catch (error: unknown) {
      setActivationError(errorMessage(error, 'Could not retry the connection.'));
    } finally {
      setRetrying(false);
    }
  };

  const currentIndex = stepIndex(step);
  const settingsComplete =
    settings.name.trim() !== '' &&
    selectedAccountId !== '' &&
    /^\d{1,4}$/.test(settings.defaultCountryCode.trim());

  const canAdvance = (): boolean => {
    switch (step) {
      case 'connect':
        return connection !== null && connection.status === 'active';
      case 'page':
        return page !== null;
      case 'form':
        return form !== null;
      case 'mapping':
        return fields.length > 0;
      case 'settings':
        return settingsComplete;
      default:
        return false;
    }
  };

  const goBack = () => {
    const previous = STEPS[currentIndex - 1];

    if (previous) {
      setStep(previous.key);
    }
  };

  const goNext = () => {
    const next = STEPS[currentIndex + 1];

    if (next && canAdvance()) {
      setStep(next.key);
    }
  };

  return (
    <OverlayDialog label="Connect a Facebook lead form" width={672}>
        <header className="border-b border-line px-5 pb-3 pt-4 sm:px-6">
          <div className="flex items-start gap-3">
            <MetaMark size={32} className="mt-0.5" />
            <div className="min-w-0 flex-1">
              <h2 className="text-heading font-semibold text-fg">Connect Facebook leads</h2>
              <p className="mt-0.5 text-dense text-fg-muted">
                Your lead form, straight into the inbox. No tokens to copy.
              </p>
            </div>
            <IconButton icon="x" label="Close" size="sm" onClick={onClose} className="max-sm:h-10 max-sm:w-10" />
          </div>

          <ol className="mt-4 flex items-center gap-1.5 max-sm:gap-1" aria-label="Steps">
            {STEPS.map((entry, index) => {
              const done = index < currentIndex;
              const active = index === currentIndex;

              return (
                <li
                  key={entry.key}
                  // `shrink-0` with a growing basis, not `min-w-0 flex-1`: equal shares are
                  // narrower than the current step's label on a phone, which then ran over the
                  // next number.
                  className={cx(
                    'relative flex shrink-0 items-center gap-1.5 max-sm:gap-1',
                    index < STEPS.length - 1 && 'grow',
                  )}
                >
                  <span
                    aria-current={active ? 'step' : undefined}
                    className={cx(
                      'inline-flex shrink-0 items-center gap-1.5 text-meta',
                      active ? 'font-semibold text-fg' : done ? 'text-fg-muted' : 'text-fg-subtle',
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cx(
                        'tnum grid h-5 w-5 shrink-0 place-items-center rounded-full text-caption font-semibold transition-colors duration-150',
                        active
                          ? 'bg-brand-solid text-fg-on-solid'
                          : done
                            ? 'bg-brand-soft text-brand-fg'
                            : 'bg-surface-sunken text-fg-subtle ring-1 ring-inset ring-line',
                      )}
                    >
                      {done ? <Icon name="check" size={11} strokeWidth={2.5} /> : index + 1}
                    </span>
                    {/* Every label on a wide screen; on a phone only the current one, so six
                        steps fit one line without wrapping. */}
                    <span className={cx(!active && 'max-sm:sr-only')}>
                      <span className="sr-only">Step {index + 1}: </span>
                      {entry.label}
                    </span>
                  </span>
                  {index < STEPS.length - 1 ? (
                    <span
                      aria-hidden="true"
                      className={cx('h-px min-w-2 flex-1', done ? 'bg-brand' : 'bg-line')}
                    />
                  ) : null}
                </li>
              );
            })}
          </ol>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">
          {step === 'connect' ? (
            <MetaConnectStep
              loading={loadingConnection}
              configured={configured}
              connection={connection}
              returned={returned}
              starting={startingOauth}
              error={connectError}
              onConnect={handleConnect}
              onDisconnect={handleDisconnect}
              onStopWaiting={() => setStartingOauth(false)}
            />
          ) : null}

          {step === 'page' ? (
            <MetaPageStep
              loading={loadingPages}
              pages={pages}
              selectedPageId={page?.id ?? null}
              connectedPageIds={connected.map((source) => source.pageId)}
              error={pagesError}
              onSelect={handleSelectPage}
              onRetry={() => void loadPages()}
              onAddPages={() => setStep('connect')}
            />
          ) : null}

          {step === 'form' ? (
            <MetaFormStep
              loading={loadingForms}
              pageName={page?.name ?? page?.id ?? 'this page'}
              forms={forms}
              selectedFormId={form?.id ?? null}
              connectedFormIds={connected
                .filter((source) => source.pageId === page?.id)
                .map((source) => source.formId)}
              error={formsError}
              onSelect={handleSelectForm}
              onRetry={() => page && void loadForms(page.id)}
            />
          ) : null}

          {step === 'mapping' ? (
            <MetaMappingStep
              loading={loadingFields}
              fields={fields}
              fieldKeys={fieldKeys}
              choices={choices}
              error={fieldsError}
              onChange={(metaKey, choice) =>
                setChoices((current) => ({ ...current, [metaKey]: choice }))
              }
              onRetry={() => page && form && void loadFields(page.id, form.id)}
            />
          ) : null}

          {step === 'settings' ? (
            <MetaSettingsStep
              settings={effectiveSettings}
              accounts={accounts}
              stages={stages}
              tags={tags}
              users={users}
              onChange={(patch) => setSettings((current) => ({ ...current, ...patch }))}
            />
          ) : null}

          {step === 'review' ? (
            <MetaReviewStep
              connection={connection}
              page={page}
              form={form}
              fields={fields}
              choices={choices}
              settings={effectiveSettings}
              accounts={accounts}
              stages={stages}
              tags={tags}
              users={users}
              result={result}
              error={activationError}
              retrying={retrying}
              onRetrySubscription={handleRetrySubscription}
              onConnectAnother={handleConnectAnother}
            />
          ) : null}
        </div>

        <footer className="flex items-center justify-between gap-2 border-t border-line bg-surface-sunken/50 px-5 py-3 sm:px-6">
          <Button
            icon="arrowLeft"
            onClick={goBack}
            // Once the source exists, Back would offer to create a second one.
            disabled={currentIndex === 0 || activating || result !== null}
            className={TOUCH}
          >
            Back
          </Button>

          <span className="tnum text-meta text-fg-subtle max-sm:hidden" aria-hidden="true">
            {currentIndex + 1} of {STEPS.length}
          </span>

          {result ? (
            <Button variant="primary" onClick={onClose} className={TOUCH}>
              Done
            </Button>
          ) : step === 'review' ? (
            <Button
              variant="primary"
              onClick={handleActivate}
              disabled={activating || !page || !form || !settingsComplete}
              loading={activating}
              className={TOUCH}
            >
              {activating ? 'Connecting…' : 'Activate'}
            </Button>
          ) : (
            <Button
              variant="primary"
              iconRight="arrowRight"
              onClick={goNext}
              disabled={!canAdvance()}
              className={TOUCH}
            >
              Next
            </Button>
          )}
        </footer>
    </OverlayDialog>
  );
};

export default MetaConnectWizard;
