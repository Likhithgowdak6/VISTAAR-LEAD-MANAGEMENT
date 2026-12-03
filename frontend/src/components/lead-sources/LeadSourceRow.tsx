import { useState } from 'react';

import { deleteLeadSource, syncLeadSource, updateLeadSource } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { MetaMark, Notice, SourceTile, TOUCH } from '../../crm/lead-sources/ui';
import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
import { Button, Pill, type Tone } from '../../crm/ui/primitives';
import RelativeTime from '../RelativeTime';
import ToggleSwitch from '../ToggleSwitch';
import { type AuthValue, errorMessage, type LeadSource, type WhatsAppAccount } from '../types';
import MetaSourceDetails from './meta/MetaSourceDetails';

type Props = {
  leadSource: LeadSource;
  accounts: readonly WhatsAppAccount[];
  onChanged?: () => void;
  /** Opens the Facebook wizard at step one. Absent for callers that have no wizard. */
  onReconnectMeta?: () => void;
};

/**
 * What each sync state says and how loudly. `needs_attention` is deliberately not the same red
 * as a failed sync: this one will not fix itself.
 */
const SYNC_STATUS: Readonly<Record<string, { tone: Tone; label: string }>> = {
  ok: { tone: 'positive', label: 'Syncing' },
  failed: { tone: 'negative', label: 'Sync failed' },
  needs_attention: { tone: 'caution', label: 'Needs attention' },
  pending: { tone: 'neutral', label: 'Not synced yet' },
};

/** The switches and their warnings line up under the source name, past the 32px tile. */
const INDENT = 'sm:ml-11';

const LeadSourceRow = ({ leadSource, accounts, onChanged, onReconnectMeta }: Props) => {
  const { authedRequest } = useAuth() as AuthValue;
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const accountName =
    accounts.find((account) => account.id === leadSource.whatsappAccountId)?.name ??
    'Unknown number';
  const isPaused = leadSource.status === 'paused';
  // A source stored before the field existed has no `kind` on the wire: it is a sheet.
  const isMeta = leadSource.kind === 'meta_lead_ads';
  // Only a Facebook Login source has a connection to diagnose or re-subscribe. A manually-tokened
  // one has none, so the details panel would have nothing to say. The webhook fields are a
  // fallback for a source serialized before `usesFacebookLogin` existed.
  const isFacebookLogin =
    isMeta &&
    (leadSource.meta.usesFacebookLogin === true ||
      leadSource.meta.webhookSubscribedAt != null ||
      leadSource.meta.webhookError != null);

  const run = async (action: string, task: () => Promise<unknown>) => {
    setBusy(action);
    setError(null);

    try {
      await task();
      onChanged?.();
    } catch (actionError: unknown) {
      setError(errorMessage(actionError, 'Action failed.'));
    } finally {
      setBusy(null);
    }
  };

  const handleSync = () =>
    run('sync', () =>
      authedRequest((token) => syncLeadSource({ token, leadSourceId: leadSource.id })),
    );

  const handleTogglePause = () =>
    run('pause', () =>
      authedRequest((token) =>
        updateLeadSource({
          token,
          leadSourceId: leadSource.id,
          status: isPaused ? 'active' : 'paused',
        }),
      ),
    );

  const handleToggleAi = () =>
    run('ai', () =>
      authedRequest((token) =>
        updateLeadSource({
          token,
          leadSourceId: leadSource.id,
          aiContextEnabled: !leadSource.aiContextEnabled,
        }),
      ),
    );

  const handleToggleAutoGreet = () =>
    run('greet', () =>
      authedRequest((token) =>
        updateLeadSource({
          token,
          leadSourceId: leadSource.id,
          autoGreetEnabled: !leadSource.autoGreetEnabled,
        }),
      ),
    );

  const handleToggleCallScheduling = () =>
    run('call-scheduling', () =>
      authedRequest((token) =>
        updateLeadSource({
          token,
          leadSourceId: leadSource.id,
          callSchedulingEnabled: !leadSource.callSchedulingEnabled,
        }),
      ),
    );

  const handleRemove = () =>
    run('remove', () =>
      authedRequest((token) => deleteLeadSource({ token, leadSourceId: leadSource.id })),
    );

  const status = isPaused
    ? { tone: 'neutral' as Tone, label: 'Paused' }
    : (SYNC_STATUS[leadSource.lastSyncStatus] ?? { tone: 'neutral' as Tone, label: 'Unknown' });

  return (
    <li className="px-4 py-3.5">
      {/* Wraps below sm so the source name keeps a full line. Sharing one row with the status
          badge, Sync now and Remove left it about 70px wide on a 360px phone - "meta…" - which
          is no use at all when the whole question is which source you are looking at. From sm
          it is the single row it has always been. */}
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-3 sm:flex-nowrap">
        <div className="flex min-w-0 basis-full gap-3 sm:basis-auto">
          {isMeta ? <MetaMark size={32} /> : <SourceTile icon="sheet" size={32} />}

          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <h3 className="truncate text-dense font-semibold text-fg">{leadSource.name}</h3>
              <Pill tone={status.tone} icon={isPaused ? 'pause' : undefined}>
                {status.label}
              </Pill>
            </div>

            <p className="mt-0.5 text-meta text-fg-muted">
              New leads open on <span className="font-medium text-fg">{accountName}</span> ·
              default +{leadSource.defaultCountryCode}
              {leadSource.aiContextEnabled ? ' · AI context on' : null}
            </p>

            <p className="tnum mt-0.5 text-meta text-fg-subtle">
              {leadSource.totalImported} lead{leadSource.totalImported === 1 ? '' : 's'} imported
              {leadSource.lastSyncedAt ? (
                <>
                  {' · last checked '}
                  <RelativeTime value={leadSource.lastSyncedAt} />
                </>
              ) : null}
              {leadSource.lastSyncCounts.skipped > 0
                ? ` · ${leadSource.lastSyncCounts.skipped} skipped`
                : null}
            </p>

            {isMeta ? (
              <p className="mt-0.5 text-meta text-fg-muted">
                Meta Lead Ads ·{' '}
                <span className="font-medium text-fg">
                  {leadSource.meta.pageName ?? leadSource.meta.pageId ?? 'Unknown page'}
                </span>{' '}
                · {leadSource.meta.formName ?? (leadSource.meta.formId ? 'One form' : 'Every form')}
                {/* Four characters, so an admin rotating a token can tell which one is stored.
                    The token itself is never sent to the browser. */}
                {leadSource.meta.accessTokenLast4 ? (
                  <span className="text-fg-subtle">
                    {' '}
                    · token ····{leadSource.meta.accessTokenLast4}
                  </span>
                ) : null}
                {isFacebookLogin ? (
                  <span
                    className={leadSource.meta.webhookSubscribedAt ? 'text-positive' : 'text-caution'}
                  >
                    {leadSource.meta.webhookSubscribedAt
                      ? ' · instant delivery on'
                      : ' · instant delivery off'}
                  </span>
                ) : null}
              </p>
            ) : null}

            {!isMeta && leadSource.sheetUrl ? (
              <a
                href={leadSource.sheetUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-1 inline-flex items-center gap-1 rounded-ctl text-meta font-medium text-brand hover:underline"
              >
                Open sheet
                <Icon name="external" size={12} />
              </a>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap gap-1.5 max-sm:w-full sm:justify-end">
          {isFacebookLogin ? (
            <Button
              size="sm"
              variant="secondary"
              icon="plug"
              onClick={() => setDetailsOpen(true)}
              className={TOUCH}
            >
              Connection
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="secondary"
            icon="refresh"
            onClick={handleSync}
            disabled={busy !== null}
            loading={busy === 'sync'}
            className={TOUCH}
          >
            {busy === 'sync' ? 'Syncing…' : 'Sync now'}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon="trash"
            onClick={handleRemove}
            disabled={busy !== null}
            className={cx('text-negative hover:bg-negative-soft hover:text-negative', TOUCH)}
          >
            Remove
          </Button>
        </div>
      </div>

      {/* Per form, not per ad: several ads can point at one form, and a lead only ever carries the
          form it came from. Two ads sharing a form cannot be separated here because they cannot be
          separated in the data either. */}
      <div
        className={cx(
          'mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-line pt-2',
          INDENT,
        )}
      >
        <label className="flex min-h-9 items-center gap-2 text-meta text-fg-muted">
          <ToggleSwitch
            size="sm"
            checked={!isPaused}
            disabled={busy !== null}
            label={
              isPaused
                ? `Resume importing from ${leadSource.name}`
                : `Pause importing from ${leadSource.name}`
            }
            onChange={handleTogglePause}
          />
          <span>Importing</span>
        </label>

        <label className="flex min-h-9 items-center gap-2 text-meta text-fg-muted">
          <ToggleSwitch
            size="sm"
            tone="ai"
            checked={Boolean(leadSource.aiContextEnabled)}
            disabled={busy !== null}
            label={`Let the AI read the form answers for ${leadSource.name}`}
            onChange={handleToggleAi}
          />
          <span>AI reads answers</span>
        </label>

        <label className="flex min-h-9 items-center gap-2 text-meta text-fg-muted">
          <ToggleSwitch
            size="sm"
            tone="ai"
            checked={Boolean(leadSource.autoGreetEnabled)}
            disabled={busy !== null}
            label={`Let the AI message new leads from ${leadSource.name} first`}
            onChange={handleToggleAutoGreet}
          />
          <span>AI messages first</span>
        </label>

        {leadSource.autoGreetEnabled ? (
          // Said plainly, next to the switch that causes it. This is the only setting in the app
          // that makes the studio message a stranger.
          <span className="flex w-full items-start gap-1.5 pb-1 text-meta text-caution">
            <Icon name="alert" size={13} className="mt-0.5 shrink-0" />
            New leads get a WhatsApp from the AI 5 minutes after they fill this form.
          </span>
        ) : null}

        {/* META ONLY, AND ONLY ONCE THE AI IS ALLOWED TO SPEAK FIRST. The workflow keys on a
            verified Meta submission id, which a spreadsheet row cannot provide - and chasing
            someone who was never greeted would be a message out of nowhere. Hidden rather than
            disabled, because a switch that can never apply is just clutter on every other row. */}
        {leadSource.kind === 'meta_lead_ads' && leadSource.autoGreetEnabled ? (
          <>
            <label className="flex min-h-9 items-center gap-2 text-meta text-fg-muted">
              <ToggleSwitch
                size="sm"
                tone="ai"
                checked={Boolean(leadSource.callSchedulingEnabled)}
                disabled={busy !== null}
                label={`Ask new leads from ${leadSource.name} for a call time`}
                onChange={handleToggleCallScheduling}
              />
              <span>Ask for a call time</span>
            </label>

            {leadSource.callSchedulingEnabled ? (
              // The second unsolicited message is the part worth spelling out. Someone turning
              // this on should know it chases people who chose not to answer.
              <span className="flex w-full items-start gap-1.5 pb-1 text-meta text-caution">
                <Icon name="alert" size={13} className="mt-0.5 shrink-0" />
                The opening asks for a call today. If nobody replies within an hour, you get a
                reminder and they get one follow-up.
              </span>
            ) : null}
          </>
        ) : null}
      </div>

      {/* The importer's own failure message, written for an admin ("not link-shared", "the
          token has expired"). Never Meta's raw prose, and never a URL. */}
      {leadSource.lastError &&
      (leadSource.lastSyncStatus === 'failed' ||
        leadSource.lastSyncStatus === 'needs_attention') ? (
        <Notice
          tone={leadSource.lastSyncStatus === 'needs_attention' ? 'caution' : 'negative'}
          className={cx('mt-2', INDENT)}
        >
          {leadSource.lastError}
        </Notice>
      ) : null}

      {error ? (
        <p role="alert" className={cx('mt-2 flex items-center gap-1 text-meta text-negative', INDENT)}>
          <Icon name="alertCircle" size={13} />
          {error}
        </p>
      ) : null}

      {detailsOpen ? (
        <MetaSourceDetails
          leadSource={leadSource}
          onClose={() => setDetailsOpen(false)}
          onChanged={() => onChanged?.()}
          onReconnect={() => {
            setDetailsOpen(false);
            onReconnectMeta?.();
          }}
        />
      ) : null}
    </li>
  );
};

export default LeadSourceRow;
