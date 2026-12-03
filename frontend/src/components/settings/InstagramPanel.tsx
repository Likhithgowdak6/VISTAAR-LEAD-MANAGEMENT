import { useCallback, useEffect, useId, useState } from 'react';

import {
  connectInstagramAccount,
  disconnectInstagramAccount,
  listInstagramAccounts,
  listInstagramCandidates,
  updateInstagramAutomation,
  type InstagramAccount,
  type InstagramCandidate,
  type InstagramKeywordReply,
} from '../../api/instagram';
import { ApiError } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
import { Button, Input, Pill, Textarea } from '../../crm/ui/primitives';
import {
  Callout, PAD, PanelFooter, SettingRow, SettingsPanel, SettingsSkeleton, StatusLine, TOUCH,
} from '../../crm/settings/parts';
import ConfirmDialog from '../ConfirmDialog';
import { errorMessage } from '../types';

/**
 * Connecting Instagram and configuring its automatic replies.
 *
 * NO SECOND LOGIN. Instagram reuses the Facebook authorisation already stored for Lead Ads, so
 * this panel lists the Pages that authorisation can reach rather than opening another OAuth
 * window. When that authorisation is missing or lacks the Instagram permissions, the panel says
 * so and sends the admin to the one place that can fix it — rather than showing an empty list,
 * which reads as "we have no Pages" when it means "we were not allowed to ask".
 *
 * AUTOMATION IS OFF UNTIL SOMEBODY TURNS IT ON, and the copy is explicit that the switch is what
 * starts messaging customers — not connecting, and not writing a reply.
 */
const InstagramPanel = ({
  onNavigate,
}: {
  onNavigate?: (view: 'team-and-accounts' | 'ai-knowledge' | 'lead-sources') => void;
}) => {
  const { authedRequest } = useAuth();

  const [accounts, setAccounts] = useState<InstagramAccount[]>([]);
  const [candidates, setCandidates] = useState<InstagramCandidate[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  /**
   * Set when the stored Facebook authorisation cannot list Pages — missing, expired, or granted
   * without the Instagram permissions. All three need the same action and the same button.
   */
  const [reauthorizeReason, setReauthorizeReason] = useState<string | null>(null);

  const [welcome, setWelcome] = useState('');
  const [keywords, setKeywords] = useState<InstagramKeywordReply[]>([]);
  const [disconnectTarget, setDisconnectTarget] = useState<InstagramAccount | null>(null);

  const account = accounts[0] ?? null;

  const load = useCallback(async () => {
    try {
      const connected = await authedRequest((token) => listInstagramAccounts({ token }));

      setAccounts(connected.data ?? []);
      setWelcome(connected.data?.[0]?.welcomeReply ?? '');
      setKeywords(connected.data?.[0]?.keywordReplies ?? []);
      setError(null);

      try {
        const available = await authedRequest((token) => listInstagramCandidates({ token }));

        setCandidates(available.data ?? []);
        setReauthorizeReason(null);
      } catch (candidateError: unknown) {
        // A 409 or 502 here is the reauthorization case, not a broken panel — the connected
        // account above is still shown and still working.
        setCandidates([]);
        setReauthorizeReason(
          errorMessage(
            candidateError,
            'Your Facebook authorisation could not list Pages. Reconnect it to continue.',
          ),
        );
      }
    } catch (loadError: unknown) {
      setError(errorMessage(loadError, 'Unable to load Instagram settings.'));
    } finally {
      setLoading(false);
    }
  }, [authedRequest]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const run = async (action: () => Promise<unknown>, success: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);

    try {
      await action();
      setNotice(success);
      await load();
    } catch (actionError: unknown) {
      // Meta's own refusals are written for whoever is reading the screen — "You need the
      // Messages task on that Page" — so they are shown as written.
      setError(errorMessage(actionError, 'That did not work.'));

      if (actionError instanceof ApiError && actionError.code === 'META_NOT_CONNECTED') {
        setReauthorizeReason(actionError.message);
      }
    } finally {
      setBusy(false);
    }
  };

  const keywordsLabelId = useId();
  const title = 'Instagram DMs';

  if (loading) {
    return (
      <SettingsPanel title={title}>
        <SettingsSkeleton label="Loading Instagram settings…" rows={2} />
      </SettingsPanel>
    );
  }

  const connectable = candidates.filter((candidate) => candidate.instagram);
  const unattached = candidates.filter((candidate) => !candidate.instagram).length;
  const hasTopBlock = Boolean(error || notice || reauthorizeReason || account);

  return (
    <SettingsPanel
      title={title}
      description={
        'DMs arrive in your inbox and your team replies from there. Instagram uses the Facebook ' +
        'connection you already set up — there is no second login.'
      }
      actions={account ? (
        <>
          {account.status === 'needs_attention'
            ? <Pill tone="caution" icon="alert">Needs attention</Pill>
            : <Pill tone="positive" icon="checkCircle">Connected</Pill>}

          {account.automationEnabled
            ? <Pill tone="brand" icon="bot">Auto-replies on</Pill>
            : <Pill tone="neutral" icon="pause">Auto-replies off</Pill>}
        </>
      ) : null}
    >
      {hasTopBlock ? (
        <div className={cx('space-y-3 py-4', PAD, account ? 'border-b border-line' : null)}>
          {error ? <StatusLine tone="negative" role="alert">{error}</StatusLine> : null}
          {notice ? <StatusLine tone="positive" role="status">{notice}</StatusLine> : null}

          {/*
            THE REAUTHORIZATION PATH. An empty Page list reads as "we have no Pages" when it actually
            means "the stored authorisation could not ask" — a very different problem with a very
            different fix.
          */}
          {reauthorizeReason ? (
            <Callout
              tone="caution"
              title="Facebook needs reconnecting"
              actions={
                <Button size="sm" icon="facebook" onClick={() => onNavigate?.('lead-sources')} className={TOUCH}>
                  Reconnect Facebook
                </Button>
              }
            >
              <p>{reauthorizeReason}</p>
              <p>
                Instagram DMs also need the Instagram permissions, which an older authorisation may
                not have been granted.
              </p>
            </Callout>
          ) : null}

          {account?.lastError ? (
            <Callout tone="negative" title="Instagram reported a problem">
              {/* Meta's own words, verbatim: the wording is what gets searched for. */}
              <p>{account.lastError}</p>
            </Callout>
          ) : null}

          {account ? (
            <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-dense text-fg-muted">
              <Icon name="instagram" size={15} className="shrink-0 text-ig" />
              <span className="font-medium text-fg">
                @{account.username ?? account.instagramAccountId}
              </span>
              <span>via {account.pageName ?? `Page ${account.pageId}`}</span>
            </p>
          ) : null}
        </div>
      ) : null}

      {account ? (
        <>
          <div className="divide-y divide-line">
            <SettingRow
              label="Welcome reply"
              htmlFor="ig-welcome"
              hint={<>Sent once, on somebody&rsquo;s first message. Leave it empty for no welcome.</>}
            >
              <Textarea
                id="ig-welcome"
                rows={2}
                maxLength={1000}
                value={welcome}
                onChange={(e) => setWelcome(e.target.value)}
                placeholder="Thanks for getting in touch — what date are you looking at?"
              />
            </SettingRow>

            <SettingRow
              label="Keyword replies"
              labelId={keywordsLabelId}
              hint={
                'Matched anywhere in the message, ignoring case. The first one that matches wins, so ' +
                'put the most specific at the top. A keyword reply is sent instead of the welcome.'
              }
            >
              <fieldset aria-labelledby={keywordsLabelId} className="grid gap-2">
                {keywords.map((rule, index) => (
                  <div
                    key={index}
                    className="grid gap-2 rounded-card p-2 ring-1 ring-inset ring-line sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] sm:p-0 sm:ring-0"
                  >
                    <Input
                      aria-label={`Keyword ${index + 1}`}
                      value={rule.keyword}
                      onChange={(e) =>
                        setKeywords((current) =>
                          current.map((row, i) =>
                            i === index ? { ...row, keyword: e.target.value } : row,
                          ),
                        )
                      }
                      placeholder="price"
                      className={TOUCH}
                    />
                    <Input
                      aria-label={`Reply ${index + 1}`}
                      value={rule.reply}
                      maxLength={1000}
                      onChange={(e) =>
                        setKeywords((current) =>
                          current.map((row, i) =>
                            i === index ? { ...row, reply: e.target.value } : row,
                          ),
                        )
                      }
                      placeholder="Packages start at ₹1,50,000. What date?"
                      className={TOUCH}
                    />
                    <Button
                      variant="ghost"
                      icon="trash"
                      onClick={() =>
                        setKeywords((current) => current.filter((_, i) => i !== index))
                      }
                      className={cx('justify-self-start text-negative hover:text-negative', TOUCH)}
                    >
                      Remove
                    </Button>
                  </div>
                ))}

                <div>
                  <Button
                    size="sm"
                    icon="plus"
                    onClick={() => setKeywords((current) => [...current, { keyword: '', reply: '' }])}
                    className={TOUCH}
                  >
                    Add keyword
                  </Button>
                </div>
              </fieldset>
            </SettingRow>
          </div>

          <PanelFooter
            status={
              <Button
                variant="ghost"
                icon="logOut"
                onClick={() => setDisconnectTarget(account)}
                disabled={busy}
                className={cx('-ml-2 text-negative hover:text-negative', TOUCH)}
              >
                Disconnect
              </Button>
            }
          >
            <Button
              variant="secondary"
              onClick={() =>
                run(
                  () =>
                    authedRequest((token) =>
                      updateInstagramAutomation({
                        token,
                        accountId: account.id,
                        welcomeReply: welcome.trim() || null,
                        keywordReplies: keywords,
                      }),
                    ),
                  'Saved.',
                )
              }
              disabled={busy}
              className={TOUCH}
            >
              Save replies
            </Button>

            <Button
              variant={account.automationEnabled ? 'secondary' : 'primary'}
              icon={account.automationEnabled ? 'pause' : 'play'}
              onClick={() =>
                run(
                  () =>
                    authedRequest((token) =>
                      updateInstagramAutomation({
                        token,
                        accountId: account.id,
                        automationEnabled: !account.automationEnabled,
                      }),
                    ),
                  account.automationEnabled
                    ? 'Automatic replies paused. Your team still replies by hand.'
                    : 'Automatic replies on. New DMs will get a reply without anybody present.',
                )
              }
              disabled={busy}
              className={TOUCH}
            >
              {account.automationEnabled ? 'Pause automatic replies' : 'Turn on automatic replies'}
            </Button>
          </PanelFooter>
        </>
      ) : (
        <div className={cx('space-y-3 pb-4', PAD, hasTopBlock ? null : 'pt-4')}>
          {connectable.length === 0 ? (
            <p className="text-dense text-fg-muted">
              {reauthorizeReason
                ? 'Reconnect Facebook above to choose an account.'
                : 'None of your Facebook Pages has an Instagram professional account attached. Connect one in the Instagram app, then reload this page.'}
            </p>
          ) : (
            <ul className="divide-y divide-line overflow-hidden rounded-card border border-line">
              {connectable.map((candidate) => (
                <li
                  key={candidate.pageId}
                  className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5"
                >
                  <Icon name="instagram" size={16} className="shrink-0 text-ig" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-dense font-medium text-fg">
                      @{candidate.instagram?.username ?? candidate.instagram?.id}
                    </span>
                    <span className="block truncate text-meta text-fg-muted">
                      via {candidate.pageName ?? candidate.pageId}
                    </span>
                  </span>

                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() =>
                      run(
                        () =>
                          authedRequest((token) =>
                            connectInstagramAccount({
                              token,
                              pageId: candidate.pageId,
                              instagramAccountId: String(candidate.instagram?.id),
                              username: candidate.instagram?.username ?? null,
                              pageName: candidate.pageName,
                            }),
                          ),
                        'Connected. Automatic replies are off until you turn them on.',
                      )
                    }
                    disabled={busy}
                    className={TOUCH}
                  >
                    Connect
                  </Button>
                </li>
              ))}
            </ul>
          )}

          {/* Listed but not connectable, so "my Page isn't here" is answerable. */}
          {unattached > 0 ? (
            <p className="text-meta text-fg-muted">
              {unattached} other Page(s) have no Instagram professional account attached.
            </p>
          ) : null}
        </div>
      )}

      {disconnectTarget ? (
        <ConfirmDialog
          title="Disconnect Instagram?"
          message="New DMs stop arriving and automatic replies stop. Conversations already in your inbox stay. Reconnecting later needs the Facebook authorisation again."
          confirmLabel="Disconnect"
          tone="danger"
          busy={busy}
          onCancel={() => setDisconnectTarget(null)}
          onConfirm={() => {
            const target = disconnectTarget;
            setDisconnectTarget(null);

            void run(
              () =>
                authedRequest((token) =>
                  disconnectInstagramAccount({ token, accountId: target.id }),
                ),
              'Disconnected.',
            );
          }}
        />
      ) : null}
    </SettingsPanel>
  );
};

export default InstagramPanel;
