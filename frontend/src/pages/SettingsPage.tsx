import WorkspaceSettings from '../components/WorkspaceSettings';
import ConversionsApiPanel from '../components/settings/ConversionsApiPanel';
import InstagramPanel from '../components/settings/InstagramPanel';
import WorkspaceOperations from '../components/settings/WorkspaceOperations';
import WebsiteEnquirySettings from '../components/venue/WebsiteEnquirySettings';
import PlatformLink from '../components/settings/PlatformLink';
import AiCreditsPanel from '../components/settings/AiCreditsPanel';
import { type FormEvent, useCallback, useEffect, useState } from 'react';

import {
  callOwnerForTest,
  clearTestData,
  getSettings,
  getTestCallOutcome,
  getTestModeStatus,
  updateSettings,
} from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import { errorMessage } from '../components/types';
import { hasPermission, PERMISSIONS } from '../lib/permissions';
import { useFeatures } from '../lib/features';
import { cx } from '../crm/ui/cx';
import { Icon, type IconName } from '../crm/ui/icons';
import { Button, Input } from '../crm/ui/primitives';
import {
  Callout, PAD, PanelFooter, SettingsPanel, SettingsSkeleton, StatusLine, TOUCH,
} from '../crm/settings/parts';

/** One entry in the wide-screen section index. */
interface IndexEntry { id: string; label: string; icon: IconName }

/**
 * The section index beside the page on wide screens. It lists only what this person can see,
 * using the same conditions that render each panel, and scrolls rather than changing the URL.
 */
const SectionIndex = ({ entries }: { entries: IndexEntry[] }) => (
  <nav aria-label="Settings sections" className="hidden xl:block">
    <ul className="sticky top-6 grid gap-0.5">
      {entries.map((entry) => (
        <li key={entry.id}>
          <button type="button"
            onClick={() => document.getElementById(entry.id)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })}
            className="flex h-8 w-full items-center gap-2 rounded-ctl px-2 text-left text-dense text-fg-muted transition-colors duration-150 hover:bg-surface-hover hover:text-fg">
            <Icon name={entry.icon} size={15} className="shrink-0 text-fg-subtle" />
            <span className="truncate">{entry.label}</span>
          </button>
        </li>
      ))}
    </ul>
  </nav>
);

const SettingsPage = ({
  onNavigate,
}: {
  // 'lead-sources' is here because the Instagram panel sends an admin there to reconnect
  // Facebook - Instagram reuses that one authorisation, so that screen is the only place
  // that can fix a missing or under-scoped grant.
  onNavigate?: (view: 'team-and-accounts' | 'ai-knowledge' | 'lead-sources') => void;
}) => {
  const { authedRequest, permissions } = useAuth();
  const [ownerWhatsappNumber, setOwnerWhatsappNumber] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canManage = hasPermission(permissions, PERMISSIONS.SETTINGS_MANAGE);
  // Each panel is its own feature as well as a settings permission; a locked one is not rendered.
  const can = useFeatures();

  const [testModeNumbers, setTestModeNumbers] = useState<string[]>([]);
  const [clearing, setClearing] = useState(false);
  const [clearResult, setClearResult] = useState<string | null>(null);
  const [clearError, setClearError] = useState<string | null>(null);

  const [calling, setCalling] = useState(false);
  const [callId, setCallId] = useState<string | null>(null);
  const [callStatus, setCallStatus] = useState<string | null>(null);
  const [callError, setCallError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const payload = await authedRequest((token) => getSettings({ token }));
      setOwnerWhatsappNumber(payload.data?.ownerWhatsappNumber ?? '');
      setError(null);
    } catch (loadError: unknown) {
      setError(errorMessage(loadError, 'Unable to load settings.'));
    } finally {
      setLoading(false);
    }
  }, [authedRequest]);

  const loadTestMode = useCallback(async () => {
    try {
      const payload = await authedRequest((token) => getTestModeStatus({ token }));
      setTestModeNumbers(payload.data?.active ? (payload.data.allowedNumbers ?? []) : []);
    } catch {
      // TEST-PHASE ONLY panel: a failed lookup just hides it, no need to surface an error here.
      setTestModeNumbers([]);
    }
  }, [authedRequest]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    loadTestMode();
  }, [load, loadTestMode]);

  const handleClearTestData = async () => {
    if (clearing) {
      return;
    }

    if (
      !window.confirm(
        'Delete ALL lead and conversation data for this organization (contacts, conversations, ' +
          'messages, drafts, approvals, follow-ups, notes)? This cannot be undone.',
      )
    ) {
      return;
    }

    setClearing(true);
    setClearResult(null);
    setClearError(null);

    try {
      const payload = await authedRequest((token) => clearTestData({ token }));
      const result = payload.data;
      setClearResult(
        result
          ? `Cleared ${result.totalDeleted} document(s). The dashboard is now empty.`
          : 'Cleared.',
      );
    } catch (clearErr: unknown) {
      setClearError(errorMessage(clearErr, 'Unable to clear test data.'));
    } finally {
      setClearing(false);
    }
  };

  const handleCallOwner = async () => {
    if (calling) {
      return;
    }

    setCalling(true);
    setCallId(null);
    setCallStatus(null);
    setCallError(null);

    try {
      const payload = await authedRequest((token) => callOwnerForTest({ token }));
      const call = payload.data;

      setCallId(call?.callId ?? null);
      setCallStatus(
        call?.callId
          ? `Calling ${call.dialed} — answer your phone. Status: ${call.status ?? 'queued'}.`
          : 'Call placed.',
      );
    } catch (error: unknown) {
      setCallError(errorMessage(error, 'Unable to place the call.'));
    } finally {
      setCalling(false);
    }
  };

  /**
   * Read back what became of the call. Separate click rather than polling on a timer: a call
   * takes tens of seconds to resolve, and "accepted by Vapi" has already proved itself a
   * misleading thing to report as success.
   */
  const handleCheckOutcome = async () => {
    if (!callId) {
      return;
    }

    setCallError(null);

    try {
      const payload = await authedRequest((token) => getTestCallOutcome({ token, callId }));
      const outcome = payload.data;

      if (!outcome?.settled) {
        setCallStatus(`Still in progress (${outcome?.status ?? 'unknown'}). Check again shortly.`);
        return;
      }

      setCallStatus(
        outcome.connected
          ? `Connected for ${outcome.durationSeconds}s (${outcome.endedReason ?? 'ended'}).`
          : `Never connected: ${outcome.endedReason ?? outcome.status ?? 'unknown'}.`,
      );
    } catch (error: unknown) {
      setCallError(errorMessage(error, 'Unable to read the call outcome.'));
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) {
      return;
    }
    setSaving(true);
    setSaved(false);
    setError(null);

    try {
      const trimmed = ownerWhatsappNumber.trim();
      const payload = await authedRequest((token) =>
        updateSettings({ token, ownerWhatsappNumber: trimmed === '' ? null : trimmed }),
      );
      setOwnerWhatsappNumber(payload.data?.ownerWhatsappNumber ?? '');
      setSaved(true);
    } catch (saveError: unknown) {
      setError(errorMessage(saveError, 'Unable to save settings.'));
    } finally {
      setSaving(false);
    }
  };

  const showOperations = canManage && can('sales_reports');
  const showWebsite = canManage && can('website_enquiries') && hasPermission(permissions, PERMISSIONS.ACCOUNTS_MANAGE);
  const showCapi = canManage && can('conversions_api');
  const showInstagram = canManage && can('instagram');
  const showTestMode = testModeNumbers.length > 0;

  const index: IndexEntry[] = [
    ...(canManage ? [{ id: 'settings-workspace', label: 'Workspace', icon: 'building' as const }] : []),
    { id: 'settings-owner', label: 'Owner WhatsApp', icon: 'whatsapp' },
    ...(canManage ? [
      { id: 'settings-ai', label: 'AI credits', icon: 'zap' as const },
      { id: 'settings-ai-key', label: 'AI API key', icon: 'key' as const },
    ] : []),
    ...(showOperations ? [{ id: 'settings-operations', label: 'Operations', icon: 'chart' as const }] : []),
    ...(showWebsite ? [{ id: 'settings-website', label: 'Website enquiries', icon: 'globe' as const }] : []),
    ...(showCapi ? [{ id: 'settings-capi', label: 'Conversions API', icon: 'target' as const }] : []),
    ...(showInstagram ? [{ id: 'settings-instagram', label: 'Instagram', icon: 'instagram' as const }] : []),
    ...(showTestMode ? [{ id: 'settings-test-mode', label: 'Test mode', icon: 'alert' as const }] : []),
  ];

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-5 sm:px-6 sm:py-6 lg:px-8 xl:max-w-5xl 2xl:max-w-6xl">
      <header className="min-w-0">
        <h1 className="text-title font-semibold tracking-[-0.01em] text-fg">Settings</h1>
        <p className="mt-1 text-dense text-fg-muted">
          Organization-wide settings for the AI sales agent.
        </p>
      </header>

      <div className="mt-6 xl:grid xl:grid-cols-[calc(var(--spacing)*44)_minmax(0,1fr)] xl:gap-10">
        <SectionIndex entries={index} />

        <div className="grid min-w-0 max-w-192 gap-5">
          {canManage ? (
            <div id="settings-workspace" className="grid scroll-mt-6 gap-5">
              <WorkspaceSettings onNavigate={onNavigate} />
            </div>
          ) : null}

          {/* Rendered by this page rather than a child, so where it sits changes no request order. */}
          <SettingsPanel id="settings-owner" title="Owner WhatsApp">
            {loading ? (
              <SettingsSkeleton label="Loading settings…" rows={1} />
            ) : (
              <form onSubmit={handleSubmit} aria-label="Owner WhatsApp settings">
                <div className={cx('grid gap-x-8 gap-y-2.5 py-4 md:grid-cols-[minmax(0,calc(var(--spacing)*56))_minmax(0,1fr)]', PAD)}>
                  <div className="min-w-0">
                    <label htmlFor="owner-whatsapp-number" className="text-dense font-medium text-fg">
                      Owner WhatsApp number
                    </label>
                    <p className="mt-1 text-meta text-fg-muted">
                      The phone that receives new-lead alerts, approval cards and escalations, and whose
                      replies the AI reads as your decisions. The country code is optional. Leave it empty
                      to fall back to the server default.
                    </p>
                  </div>
                  <div className="min-w-0">
                    <Input
                      id="owner-whatsapp-number"
                      inputMode="tel"
                      placeholder="+91 81830 03081"
                      disabled={!canManage || saving}
                      value={ownerWhatsappNumber}
                      onChange={(event) => {
                        setOwnerWhatsappNumber(event.target.value);
                        setSaved(false);
                      }}
                      aria-invalid={error ? true : undefined}
                      className={cx('tnum max-w-96', TOUCH)}
                    />
                    <p className="mt-2 text-meta text-fg-muted">
                      A second phone, separate from the one the agent is connected as, keeps the two roles
                      apart cleanly. Putting the agent&apos;s own number here also works and is a perfectly
                      normal setup when there is only one phone — the agent then writes to its own
                      &ldquo;message yourself&rdquo; chat, and you answer it there.
                    </p>
                  </div>
                </div>

                <PanelFooter
                  status={
                    error ? (
                      <StatusLine tone="negative" role="alert">{error}</StatusLine>
                    ) : saved ? (
                      <StatusLine tone="positive" role="status">Saved.</StatusLine>
                    ) : null
                  }
                >
                  {canManage ? (
                    <Button type="submit" variant="primary" loading={saving} className={TOUCH}>
                      {saving ? 'Saving…' : 'Save'}
                    </Button>
                  ) : (
                    <p className="text-meta text-fg-subtle">An admin can change this.</p>
                  )}
                </PanelFooter>
              </form>
            )}
          </SettingsPanel>

          {/* How AI is paid for. Every write behind it is checked by crm-api (settings.manage). */}
          {canManage ? <AiCreditsPanel /> : null}

          {showOperations ? (
            <div id="settings-operations" className="scroll-mt-6"><WorkspaceOperations /></div>
          ) : null}
          {showWebsite ? (
            <div id="settings-website" className="scroll-mt-6"><WebsiteEnquirySettings /></div>
          ) : null}
          <PlatformLink />

          {/* Gated on the same permission as the rest of this page's workspace configuration:
              connecting a dataset decides where a business's conversion data is reported. */}
          {showCapi ? (
            <div id="settings-capi" className="scroll-mt-6"><ConversionsApiPanel /></div>
          ) : null}

          {showInstagram ? (
            <div id="settings-instagram" className="scroll-mt-6"><InstagramPanel onNavigate={onNavigate} /></div>
          ) : null}

          {showTestMode ? (
            <SettingsPanel id="settings-test-mode" title="Test mode — clear test data">
              <div className={cx('space-y-3 py-4', PAD)}>
                <Callout tone="caution">
                  <p>
                    <code className="font-code text-fg">WHATSAPP_TEST_ALLOWED_NUMBERS</code> is set to{' '}
                    <span className="tnum text-fg">{testModeNumbers.join(', ')}</span>, so every
                    inbound message not from that list is already dropped before it reaches the
                    dashboard — everything here is test data. This wipes all of it (contacts,
                    conversations, messages, drafts, approvals, follow-ups, notes) for a fresh dashboard.
                    Remove WHATSAPP_TEST_ALLOWED_NUMBERS before production and this panel disappears.
                  </p>
                </Callout>

                {callError ? (
                  <StatusLine tone="negative" role="alert">{callError}</StatusLine>
                ) : null}
                {callStatus && !callError ? (
                  <StatusLine tone="neutral" role="status">{callStatus}</StatusLine>
                ) : null}

                {clearError ? (
                  <StatusLine tone="negative" role="alert">{clearError}</StatusLine>
                ) : null}
                {clearResult && !clearError ? (
                  <StatusLine tone="positive" role="status">{clearResult}</StatusLine>
                ) : null}
              </div>

              {canManage ? (
                <PanelFooter>
                  {/* Rings the owner number on demand: the automatic escalation only fires after a
                      real lead has gone unanswered for the configured delay, which is a slow way to
                      test a trunk setting. */}
                  <Button variant="secondary" icon="phone" onClick={handleCallOwner} loading={calling} className={TOUCH}>
                    {calling ? 'Calling…' : 'Call the owner now'}
                  </Button>
                  {callId ? (
                    <Button variant="ghost" icon="refresh" onClick={handleCheckOutcome} className={TOUCH}>
                      Check outcome
                    </Button>
                  ) : null}
                  <Button variant="danger" icon="trash" onClick={handleClearTestData} loading={clearing} className={TOUCH}>
                    {clearing ? 'Clearing…' : 'Clear all test data'}
                  </Button>
                </PanelFooter>
              ) : null}
            </SettingsPanel>
          ) : null}
        </div>
      </div>
    </div>
  );
};

export default SettingsPage;
