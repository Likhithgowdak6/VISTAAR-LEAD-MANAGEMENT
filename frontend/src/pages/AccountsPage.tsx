import { useCallback, useEffect, useRef, useState } from 'react';

import { listAccounts } from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import AccountRow from '../components/accounts/AccountRow';
import AddAccountForm from '../components/accounts/AddAccountForm';
import ConnectCloudModal from '../components/accounts/ConnectCloudModal';
import ConnectQrModal from '../components/accounts/ConnectQrModal';
import { type AccountRemoval, type RealtimeValue, type WhatsAppAccount } from '../components/types';
import { EmptyState, ErrorState, Section } from '../crm/ui/primitives';
import { AdminPage, InlineNotice, ListSkeleton } from '../crm/workspace-admin/layout';
import { describeAccountRemoval } from '../lib/account-removal';
import { hasPermission, PERMISSIONS } from '../lib/permissions';
import { clearPendingSignup, clearSignupReturn, signupToResume } from '../lib/whatsapp-signup';
import { useRealtime } from '../realtime/RealtimeProvider';

interface AccountsPageProps {
  /** Rendered inside the Team & Accounts tabs, which supply their own heading and padding. */
  embedded?: boolean;
}

const AccountsPage = ({ embedded = false }: AccountsPageProps) => {
  const { authedRequest, permissions } = useAuth();
  const { subscribe } = useRealtime() as RealtimeValue;
  const [accounts, setAccounts] = useState<WhatsAppAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<WhatsAppAccount | null>(null);
  const [resumeAttemptId, setResumeAttemptId] = useState<string | null>(null);
  // Back from Meta (web) or reopened mid-signup (Android): read once, then wiped from the URL.
  const resume = useRef(signupToResume());
  const [removalNotice, setRemovalNotice] = useState<string | null>(null);
  // Defaults to false so a stale or older API, which sends no such flag, simply does not offer
  // the Cloud option - rather than offering one the server would refuse.
  const [cloudAvailable, setCloudAvailable] = useState(false);
  const canManage = hasPermission(permissions, PERMISSIONS.ACCOUNTS_MANAGE);

  const load = useCallback(async () => {
    try {
      const payload = await authedRequest((token) => listAccounts({ token }));
      // The API already leaves removed accounts out of the default list; this is belt and braces
      // so a soft-removed number can never reappear here with a grey "Removed" badge.
      setAccounts((payload.data ?? []).filter((account) => account.status !== 'removed'));
      setCloudAvailable(payload.meta?.cloudAvailable === true);
      setError(null);
    } catch (loadError: unknown) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load accounts.');
    } finally {
      setLoading(false);
    }
  }, [authedRequest]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  // Realtime: refetch when any account status changes.
  useEffect(
    () => subscribe((event) => event?.type === 'account.changed' && load()),
    [subscribe, load],
  );

  // Reopen the connect dialog on the attempt that was under way, once the account is known.
  useEffect(() => {
    const pending = resume.current;
    if (!pending || loading) return;
    resume.current = null;
    clearSignupReturn();
    if (pending === 'expired') {
      clearPendingSignup();
      setRemovalNotice('That Meta sign-in link expired or was already used. Open the number and choose Connect again.');
      return;
    }
    const account = accounts.find((candidate) => candidate.id === pending.accountId);
    if (!account || account.provider !== 'cloud' || !canManage) {
      clearPendingSignup();
      return;
    }
    setResumeAttemptId(pending.attemptId);
    setConnecting(account);
  }, [accounts, loading, canManage]);

  // The modal owns the connect call + polling so it can surface any error.
  const startConnect = (account: WhatsAppAccount) => { setResumeAttemptId(null); setConnecting(account); };

  // The row is gone by the time this runs, so the page is the only place left to say whether the
  // number was deleted for good or just hidden.
  const handleRemoved = (removal: AccountRemoval) =>
    setRemovalNotice(describeAccountRemoval(removal));

  const content = (
    <div className="space-y-5">
      {removalNotice ? (
        <InlineNotice onDismiss={() => setRemovalNotice(null)}>
          <p role="status" className="text-dense text-fg">
            {removalNotice}
          </p>
        </InlineNotice>
      ) : null}

      <Section
        title="Numbers"
        description="Connect a WhatsApp Business number through Meta."
        actions={!loading && !error ? <span className="tnum text-meta text-fg-subtle">{accounts.length}</span> : null}
      >
        {loading ? <ListSkeleton rows={2} avatar label="Loading accounts…" /> : null}
        {error ? (
          <div className="px-4 py-3">
            <ErrorState message={error} onRetry={load} />
          </div>
        ) : null}
        {!loading && !error && accounts.length === 0 ? (
          <EmptyState
            compact
            icon="whatsapp"
            title="No numbers yet"
            body={canManage ? 'Add a WhatsApp number below to get started.' : 'An admin can add a WhatsApp number.'}
          />
        ) : null}
        {accounts.length > 0 ? (
          <ul className="divide-y divide-line">
            {accounts.map((account) => (
              <AccountRow
                key={account.id}
                account={account}
                onConnect={startConnect}
                onChanged={load}
                onRemoved={handleRemoved}
              />
            ))}
          </ul>
        ) : null}
      </Section>

      {canManage ? (
        <AddAccountForm cloudAvailable={cloudAvailable} onCreated={(account) => {
          setResumeAttemptId(null);
          setConnecting(account);
          void load();
        }} />
      ) : null}

      {/* The two connect flows have nothing in common: one polls for a QR scan, the other signs in
          with Meta. Chosen by the account's own provider, so a number is never offered a flow it
          cannot complete. */}
      {connecting && connecting.provider !== 'cloud' ? (
        <ConnectQrModal
          account={connecting}
          onClose={() => {
            setConnecting(null);
            void load();
          }}
          onConnected={load}
        />
      ) : null}
      {connecting && connecting.provider === 'cloud' ? (
        <ConnectCloudModal
          account={connecting}
          resumeAttemptId={resumeAttemptId}
          onClose={() => {
            setConnecting(null);
            setResumeAttemptId(null);
            void load();
          }}
          onConnected={load}
        />
      ) : null}
    </div>
  );

  if (embedded) {
    return content;
  }

  return (
    <AdminPage
      width="wide"
      title="WhatsApp numbers"
      count={loading || error ? null : accounts.length}
      description="Connect and manage the numbers this workspace uses."
    >
      {content}
    </AdminPage>
  );
};

export default AccountsPage;
