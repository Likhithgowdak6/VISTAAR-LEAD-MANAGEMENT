import { Notice, SummaryList, SummaryRow, TOUCH } from '../../../crm/lead-sources/ui';
import { cx } from '../../../crm/ui/cx';
import { Icon } from '../../../crm/ui/icons';
import { Button } from '../../../crm/ui/primitives';
import {
  type FieldChoice,
  type MetaActivationResult,
  type MetaConnection,
  type MetaConnectedPage,
  type MetaFormField,
  type MetaLeadFormSummary,
  type MetaWizardSettings,
  type Stage,
  type Tag,
  type User,
  type WhatsAppAccount,
} from './meta-wizard-types';
import { prettyFactKey } from './meta-wizard-ui';

type Props = {
  connection: MetaConnection | null;
  page: MetaConnectedPage | null;
  form: MetaLeadFormSummary | null;
  fields: readonly MetaFormField[];
  choices: Readonly<Record<string, FieldChoice>>;
  settings: MetaWizardSettings;
  accounts: readonly WhatsAppAccount[];
  stages: readonly Stage[];
  tags: readonly Tag[];
  users: readonly User[];
  /** Set once activation has returned, success or partial. */
  result: MetaActivationResult | null;
  error: string | null;
  retrying: boolean;
  onRetrySubscription: () => void;
  onConnectAnother: () => void;
};

/**
 * Step 6. Everything that is about to happen, on one screen, before it happens.
 *
 * After activation this same screen becomes the result, rather than closing on success: a
 * subscription that failed leaves a working source with slower delivery, and that is a state the
 * owner needs to see and be able to retry — not one to hide behind a closing modal.
 */
const MetaReviewStep = ({
  connection,
  page,
  form,
  fields,
  choices,
  settings,
  accounts,
  stages,
  tags,
  users,
  result,
  error,
  retrying,
  onRetrySubscription,
  onConnectAnother,
}: Props) => {
  const accountName = accounts.find((account) => account.id === settings.whatsappAccountId)?.name;
  const stageLabel =
    settings.defaultStage === null
      ? 'New'
      : (stages.find((stage) => stage.key === settings.defaultStage)?.label ??
        prettyFactKey(settings.defaultStage));
  const assigneeName = settings.defaultAssigneeId
    ? (users.find((user) => user.id === settings.defaultAssigneeId)?.name ?? 'Someone')
    : 'Nobody';
  const tagNames = tags
    .filter((tag) => settings.defaultTagIds.includes(tag.id))
    .map((tag) => tag.name);

  const mapped = fields.filter((field) => choices[field.key]?.mode === 'fact');
  const ignored = fields.filter((field) => choices[field.key]?.mode === 'ignore');
  const extra = fields.filter((field) => choices[field.key]?.mode === 'extra');

  if (result) {
    const { leadSource, webhookSubscribed, webhookError } = result;

    return (
      <div className="space-y-4">
        <div
          className={cx(
            'rounded-card p-4',
            webhookSubscribed ? 'bg-positive-soft' : 'bg-caution-soft',
          )}
        >
          <div className="flex items-start gap-3">
            <Icon
              name={webhookSubscribed ? 'checkCircle' : 'alert'}
              size={20}
              className={cx('mt-0.5 shrink-0', webhookSubscribed ? 'text-positive' : 'text-caution')}
            />
            <div className="min-w-0 flex-1">
              <p className="text-body font-semibold text-fg">
                {webhookSubscribed
                  ? `${leadSource.name} is live.`
                  : `${leadSource.name} was created, but isn’t live yet.`}
              </p>
              <p className="mt-0.5 text-dense text-fg-muted">
                {webhookSubscribed
                  ? 'New leads from this form arrive in your inbox within seconds.'
                  : 'Your settings and mapping are saved. Facebook refused the instant-delivery subscription, so the source is paused. Retry below.'}
              </p>

              {webhookError ? (
                <p className="mt-2 rounded-ctl bg-surface px-2.5 py-1.5 text-dense text-fg ring-1 ring-inset ring-line">
                  {webhookError}
                </p>
              ) : null}

              {!webhookSubscribed ? (
                <Button
                  icon="refresh"
                  onClick={onRetrySubscription}
                  disabled={retrying}
                  loading={retrying}
                  className={cx('mt-3', TOUCH)}
                >
                  {retrying ? 'Retrying…' : 'Retry connection'}
                </Button>
              ) : null}
            </div>
          </div>
        </div>

        <SummaryList>
          <SummaryRow label="Status">{leadSource.status === 'active' ? 'Active' : 'Paused'}</SummaryRow>
          <SummaryRow label="Page">{leadSource.meta.pageName ?? leadSource.meta.pageId ?? '—'}</SummaryRow>
          <SummaryRow label="Form">{leadSource.meta.formName ?? leadSource.meta.formId ?? '—'}</SummaryRow>
          <SummaryRow label="Instant delivery">{webhookSubscribed ? 'On' : 'Off'}</SummaryRow>
        </SummaryList>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-card border border-line bg-surface p-4">
          <p className="min-w-0 flex-1 basis-56 text-dense text-fg-muted">
            Have another Facebook page or form? Connect it now. Your settings are kept.
          </p>
          <Button icon="plus" onClick={onConnectAnother} disabled={retrying} className={TOUCH}>
            Connect another page
          </Button>
        </div>

        {error ? (
          <Notice role="alert" tone="negative">
            {error}
          </Notice>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-body font-semibold text-fg">Review and activate</h3>
        <p className="mt-0.5 text-dense text-fg-muted">
          Nothing is created until you press Activate.
        </p>
      </div>

      <section className="grid gap-1.5" aria-label="Facebook">
        <h4 className="text-meta font-medium text-fg-muted">Facebook</h4>
        <SummaryList>
          <SummaryRow label="Facebook account">{connection?.metaUserName ?? '—'}</SummaryRow>
          <SummaryRow label="Page">{page?.name ?? page?.id ?? '—'}</SummaryRow>
          <SummaryRow label="Lead form">{form?.name ?? form?.id ?? '—'}</SummaryRow>
        </SummaryList>
      </section>

      <section className="grid gap-1.5" aria-label="New leads">
        <h4 className="text-meta font-medium text-fg-muted">New leads</h4>
        <SummaryList>
          <SummaryRow label="Name">{settings.name.trim() || '—'}</SummaryRow>
          <SummaryRow label="Replies from">{accountName ?? '—'}</SummaryRow>
          <SummaryRow label="Country code">
            <span className="tnum">+{settings.defaultCountryCode}</span>
          </SummaryRow>
          <SummaryRow label="Starting stage">{stageLabel}</SummaryRow>
          <SummaryRow label="Assign to">{assigneeName}</SummaryRow>
          <SummaryRow label="Tags">{tagNames.length > 0 ? tagNames.join(', ') : 'None'}</SummaryRow>
          <SummaryRow label="Backfill old leads">{settings.importExisting ? 'Yes' : 'No'}</SummaryRow>
          <SummaryRow label="AI reads answers">{settings.aiContextEnabled ? 'On' : 'Off'}</SummaryRow>
          <SummaryRow label="AI messages first">
            <span className={settings.autoGreetEnabled ? 'text-caution' : undefined}>
              {settings.autoGreetEnabled ? 'On' : 'Off'}
            </span>
          </SummaryRow>
        </SummaryList>
      </section>

      <section className="grid gap-1.5" aria-label="Field mapping">
        <h4 className="tnum text-meta font-medium text-fg-muted">
          Field mapping — {mapped.length} mapped
          {extra.length > 0 ? `, ${extra.length} kept as extra detail` : ''}
          {ignored.length > 0 ? `, ${ignored.length} ignored` : ''}
        </h4>
        {mapped.length > 0 || ignored.length > 0 ? (
          <ul className="divide-y divide-line rounded-card border border-line bg-surface">
            {mapped.map((field) => (
              <li key={field.key} className="flex items-center justify-between gap-3 px-3 py-2 text-dense">
                <span className="truncate text-fg-muted">{field.label}</span>
                <span className="shrink-0 font-medium text-fg">
                  {prettyFactKey(choices[field.key]?.factKey ?? '')}
                </span>
              </li>
            ))}
            {ignored.map((field) => (
              <li key={field.key} className="flex items-center justify-between gap-3 px-3 py-2 text-dense">
                <span className="truncate text-fg-subtle line-through">{field.label}</span>
                <span className="shrink-0 text-fg-subtle">Ignored</span>
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      {error ? (
        <Notice role="alert" tone="negative">
          {error}
        </Notice>
      ) : null}
    </div>
  );
};

export default MetaReviewStep;
