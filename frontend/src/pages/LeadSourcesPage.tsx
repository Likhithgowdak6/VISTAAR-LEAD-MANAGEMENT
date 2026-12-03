import { useCallback, useEffect, useState } from 'react';

import { listAccounts, listLeadSources } from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import AddMetaLeadSourceForm from '../components/lead-sources/AddMetaLeadSourceForm';
import LeadSourceRow from '../components/lead-sources/LeadSourceRow';
import MetaConnectWizard from '../components/lead-sources/meta/MetaConnectWizard';
import { cx } from '../crm/ui/cx';
import { Button, EmptyState, ErrorState, Section, Skeleton } from '../crm/ui/primitives';
import { MetaMark, Notice, TOUCH } from '../crm/lead-sources/ui';
import {
  clearMetaConnectReturn,
  readMetaConnectReturn,
  type MetaConnectReturn,
} from '../lib/meta-connect';
import { type LeadSource, type WhatsAppAccount } from '../components/types';

/*
 * ONE WAY IN, plus a fallback.
 *
 * The Google Sheet CREATION form is deliberately no longer offered here. Routing lead ads through
 * a spreadsheet was a workaround for not having Meta's API; now that Facebook Login does the job
 * directly, offering the sheet as a peer choice invites people into the slower, lossier path for
 * no reason.
 *
 * Nothing about sheets has been deleted. AddLeadSourceForm still exists, the API still accepts
 * `kind: 'google_sheet'`, the importer still polls, and every sheet source already configured
 * keeps rendering and syncing in the list below - see LeadSourceRow, which still links out to the
 * spreadsheet. This is a change to what is OFFERED, not to what is SUPPORTED.
 *
 * The pasted Page-access-token form stays too, but behind a disclosure: it is the way out when
 * Facebook Login cannot be used (an unpublished app, a Page the signed-in account has no role
 * on), not a second front door.
 */
const LeadSourcesPage = () => {
  const { authedRequest } = useAuth();
  const [leadSources, setLeadSources] = useState<LeadSource[]>([]);
  const [accounts, setAccounts] = useState<WhatsAppAccount[]>([]);
  // Collapsed by default. Open, it would read as "two equal options".
  const [tokenFallbackOpen, setTokenFallbackOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Read once, on the first render, and wiped from the address bar immediately - otherwise a
  // refresh would reopen the wizard on a "connected" that happened an hour ago.
  const [metaReturn] = useState<MetaConnectReturn | null>(() => readMetaConnectReturn());
  const [wizardOpen, setWizardOpen] = useState(() => readMetaConnectReturn() !== null);
  // Distinguishes "add a form" (skip ahead if Facebook is already connected) from "reconnect"
  // (hold on step one, which is the button they asked for).
  const [wizardAtConnect, setWizardAtConnect] = useState(false);

  const load = useCallback(async () => {
    try {
      const [sourcesPayload, accountsPayload] = await Promise.all([
        authedRequest((token) => listLeadSources({ token })),
        authedRequest((token) => listAccounts({ token })),
      ]);

      setLeadSources(sourcesPayload.data ?? []);
      // A removed number can't receive new leads, so it is not offered as a destination.
      setAccounts((accountsPayload.data ?? []).filter((account) => account.status !== 'removed'));
      setError(null);
    } catch (loadError: unknown) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load lead sources.');
    } finally {
      setLoading(false);
    }
  }, [authedRequest]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  useEffect(() => {
    clearMetaConnectReturn();
  }, []);

  const openWizard = () => {
    setWizardAtConnect(false);
    setWizardOpen(true);
  };

  return (
    <div className="mx-auto w-full max-w-4xl px-4 xl:max-w-5xl py-5 sm:px-6 sm:py-6 lg:px-8">
      <header className="min-w-0">
        <h1 className="flex min-w-0 items-baseline gap-2 text-title font-semibold tracking-[-0.01em] text-fg">
          Lead sources
          {!loading && !error ? (
            <span className="tnum text-dense font-normal text-fg-subtle">{leadSources.length}</span>
          ) : null}
        </h1>
        <p className="mt-0.5 max-w-2xl text-dense text-fg-muted">
          Where your Facebook lead ads reach the CRM. New leads arrive in the inbox as unassigned,
          ready to be picked up — nothing is messaged automatically.
        </p>
      </header>

      <div className="mt-5 space-y-5">
        {accounts.length === 0 && !loading ? (
          <Notice tone="caution">
            Add a WhatsApp number on the Accounts page first — imported leads need a number to
            open against.
          </Notice>
        ) : (
          <section
            aria-label="Add a lead source"
            className="rounded-panel border border-line bg-surface shadow-[var(--shadow-1)]"
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-3 px-4 py-3.5">
              <MetaMark size={36} />
              <div className="min-w-0 flex-1 basis-56">
                <h2 className="text-dense font-semibold text-fg">Connect Facebook leads</h2>
                <p className="mt-0.5 text-meta text-fg-muted">
                  Sign in with Facebook and pick your lead form. Nothing to copy or paste.
                </p>
              </div>
              <Button variant="primary" onClick={openWizard} className={cx('max-sm:w-full', TOUCH)}>
                Connect Facebook
              </Button>
            </div>

            <div className="border-t border-line px-4 py-2.5">
              <Button
                variant="ghost"
                size="sm"
                aria-expanded={tokenFallbackOpen}
                iconRight={tokenFallbackOpen ? 'chevronUp' : 'chevronDown'}
                onClick={() => setTokenFallbackOpen((open) => !open)}
                className={cx('-ml-2', TOUCH)}
              >
                {tokenFallbackOpen ? 'Hide' : 'Use a Page access token instead'}
              </Button>
              {/* Named for when you need it, not for what it is: nobody goes looking for "the
                  manual path", they go looking for why Facebook sign-in did not work. */}
              {tokenFallbackOpen ? (
                <div className="anim-fade pb-2 pt-1">
                  <p className="mb-4 max-w-xl text-meta text-fg-muted">
                    For a Page the signed-in Facebook account has no role on, or while the Meta app
                    is still unpublished.
                  </p>
                  <AddMetaLeadSourceForm accounts={accounts} onCreated={load} />
                </div>
              ) : null}
            </div>
          </section>
        )}

        <Section title="Connected sources">
          {loading ? <SourceListSkeleton /> : null}
          {error ? (
            <div className="p-4">
              <ErrorState message={error} onRetry={() => void load()} />
            </div>
          ) : null}
          {!loading && !error && leadSources.length === 0 ? (
            <div className="px-4">
              <EmptyState
                compact
                icon="plug"
                title="No lead sources yet"
                body="Connect Facebook and pick the lead form your ads point at."
              />
            </div>
          ) : null}
          {leadSources.length > 0 ? (
            <ul className="divide-y divide-line">
              {leadSources.map((leadSource) => (
                <LeadSourceRow
                  key={leadSource.id}
                  leadSource={leadSource}
                  accounts={accounts}
                  onChanged={load}
                  onReconnectMeta={() => {
                    setWizardAtConnect(true);
                    setWizardOpen(true);
                  }}
                />
              ))}
            </ul>
          ) : null}
        </Section>
      </div>

      {wizardOpen ? (
        <MetaConnectWizard
          accounts={accounts}
          returned={metaReturn}
          startAtConnect={wizardAtConnect}
          onClose={() => setWizardOpen(false)}
          onCreated={load}
        />
      ) : null}
    </div>
  );
};

/** Rows shaped like a lead source: a tile, a name with its status, two lines of detail. */
const SourceListSkeleton = () => (
  <div role="status" className="divide-y divide-line">
    <span className="sr-only">Loading lead sources…</span>
    {[0, 1].map((row) => (
      <div key={row} className="flex items-start gap-3 px-4 py-3.5">
        <Skeleton className="h-8 w-8 rounded-[8px]" />
        <div className="grid flex-1 gap-2">
          <Skeleton className="h-3.5 w-1/3 rounded" />
          <Skeleton className="h-3 w-3/5 rounded" />
          <Skeleton className="h-3 w-2/5 rounded" />
        </div>
      </div>
    ))}
  </div>
);

export default LeadSourcesPage;
