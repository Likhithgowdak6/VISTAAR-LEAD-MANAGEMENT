import { useEffect, useState } from 'react';

import {
  disconnectAccount,
  pauseAccount,
  removeAccount,
  resetAccount,
  resumeAccount,
  syncAccountTemplates,
  testCloudAccount,
} from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { Icon } from '../../crm/ui/icons';
import { Button, IconButton, Menu, type MenuItem, Pill } from '../../crm/ui/primitives';
import { TOUCH } from '../../crm/workspace-admin/layout';
import { hasPermission, PERMISSIONS } from '../../lib/permissions';
import {
  type AccountRemoval,
  type AuthValue,
  type AuthedRequest,
  type WhatsAppAccount,
} from '../types';
import AccountStatusBadge from './AccountStatusBadge';
import RemoveAccountDialog from './RemoveAccountDialog';

type Props = {
  account: WhatsAppAccount;
  onConnect: (account: WhatsAppAccount) => void;
  onChanged?: () => void;
  /** Called with what the server actually did, so the page can say which of the two it was. */
  onRemoved?: (removal: AccountRemoval) => void;
};

const AccountRow = ({ account, onConnect, onChanged, onRemoved }: Props) => {
  const { authedRequest, permissions } = useAuth() as AuthValue;
  const [busy, setBusy] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [localStatus, setLocalStatus] = useState<string | null>(null);
  const canManage = hasPermission(permissions, PERMISSIONS.ACCOUNTS_MANAGE);

  useEffect(() => {
    // A fresh status from the list supersedes the one the last action returned.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLocalStatus(null);
  }, [account.status]);

  const run = async (makeRequest: Parameters<AuthedRequest>[0]) => {
    setBusy(true);
    try {
      // The actions return different payloads; only an optional `data.status` is read here.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const payload: any = await authedRequest(makeRequest);
      if (payload?.data?.status) {
        setLocalStatus(payload.data.status);
      }
      onChanged?.();
    } catch {
      onChanged?.();
    } finally {
      setBusy(false);
    }
  };

  // Not folded into `run`: this is the one action whose response says something the list cannot
  // show afterwards - the row is gone either way, deleted or merely hidden.
  const confirmRemove = async (purgeHistory: boolean) => {
    setBusy(true);
    try {
      const payload = await authedRequest((token) =>
        removeAccount({ token, accountId: account.id, purgeHistory }),
      );
      setConfirmingRemove(false);
      if (payload?.data) {
        onRemoved?.(payload.data);
      }
      onChanged?.();
    } catch {
      setConfirmingRemove(false);
      onChanged?.();
    } finally {
      setBusy(false);
    }
  };

  const status = localStatus ?? account.status;
  const canConnect = ['pending', 'disconnected', 'reconnecting'].includes(status);
  const isCloud = account.provider === 'cloud';

  // A Cloud number has no stored WhatsApp Web login, so Reset has nothing to clear; the server
  // refuses it. Hidden rather than shown disabled, so nobody tries it when a number stops working
  // and concludes the product is broken.
  const canReset = !isCloud && status !== 'pending';

  // Meta's own warning that a number is about to be limited. There is nowhere else in the product
  // this surfaces, and by the time it shows in Meta's dashboard the limiting has usually started.
  const qualityWarning =
    isCloud && (account.cloud?.qualityRating === 'RED' || account.cloud?.qualityRating === 'YELLOW')
      ? account.cloud.qualityRating
      : null;

  // The less frequent actions sit behind one menu so the row leads with the action that matters
  // for the number's current state (connect, pause or resume) and Remove.
  const moreActions: MenuItem[] = [
    ...(status === 'active' || status === 'connecting'
      ? [{
        label: 'Disconnect',
        icon: 'plug' as const,
        disabled: busy,
        onSelect: () => { void run((token) => disconnectAccount({ token, accountId: account.id })); },
      }]
      : []),
    ...(canReset
      ? [{
        label: 'Reset',
        icon: 'refresh' as const,
        description: 'Clears the stored WhatsApp login.',
        disabled: busy,
        onSelect: () => { void run((token) => resetAccount({ token, accountId: account.id })); },
      }]
      : []),
    ...(isCloud && account.cloud?.phoneNumberId
      ? [
        {
          // "Is this still working?" — the only way to find out before a customer does.
          label: 'Test',
          icon: 'checkCircle' as const,
          disabled: busy,
          onSelect: () => { void run((token) => testCloudAccount({ token, accountId: account.id })); },
        },
        {
          label: 'Sync templates',
          icon: 'refresh' as const,
          disabled: busy,
          onSelect: () => { void run((token) => syncAccountTemplates({ token, accountId: account.id })); },
        },
      ]
      : []),
  ];

  return (
    <li className="flex flex-col gap-3 px-4 py-3 transition-colors duration-100 hover:bg-surface-hover sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-center gap-3">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-card bg-wa-soft text-wa" aria-hidden="true">
          <Icon name="whatsapp" size={16} />
        </span>
        <div className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="truncate text-dense font-medium text-fg">{account.name}</span>
            <AccountStatusBadge status={status} />
            {isCloud ? <Pill icon="shield">Official API</Pill> : <Pill>Legacy WhatsApp</Pill>}
            {qualityWarning ? (
              <Pill
                tone={qualityWarning === 'RED' ? 'negative' : 'caution'}
                icon="alert"
                title="Meta rates this number's quality. A low rating is the warning before it limits how many people you can message."
              >
                Quality {qualityWarning.toLowerCase()}
              </Pill>
            ) : null}
          </div>
          <p className="truncate text-meta text-fg-muted">
            <span className="font-code">{account.brandKey}</span>
            {isCloud && account.cloud?.displayPhoneNumber ? (
              <span className="tnum"> · {account.cloud.displayPhoneNumber}</span>
            ) : null}
          </p>
        </div>
      </div>

      {canManage ? (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 pl-11 sm:justify-end sm:pl-0">
          {canConnect && isCloud ? (
            <Button size="sm" variant="primary" icon="link" onClick={() => onConnect(account)} disabled={busy} className={TOUCH}>
              Connect
            </Button>
          ) : null}
          {status === 'active' ? (
            <Button
              size="sm"
              variant="secondary"
              icon="pause"
              onClick={() => run((token) => pauseAccount({ token, accountId: account.id }))}
              disabled={busy}
              className={TOUCH}
            >
              Pause
            </Button>
          ) : null}
          {status === 'paused' ? (
            <Button
              size="sm"
              variant="secondary"
              icon="play"
              onClick={() => run((token) => resumeAccount({ token, accountId: account.id }))}
              disabled={busy}
              className={TOUCH}
            >
              Resume
            </Button>
          ) : null}
          {moreActions.length > 0 ? (
            <Menu
              label={`More actions for ${account.name}`}
              align="end"
              width={200}
              items={moreActions}
              trigger={({ toggle, ref, 'aria-expanded': expanded, 'aria-haspopup': hasPopup }) => (
                <IconButton
                  ref={ref}
                  icon="moreH"
                  label={`More actions for ${account.name}`}
                  size="sm"
                  variant="ghost"
                  onClick={toggle}
                  disabled={busy}
                  className="max-sm:h-10 max-sm:w-10"
                  aria-expanded={expanded}
                  aria-haspopup={hasPopup}
                />
              )}
            />
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setConfirmingRemove(true)}
            disabled={busy}
            className={`text-negative hover:bg-negative-soft hover:text-negative ${TOUCH}`}
          >
            Remove
          </Button>
        </div>
      ) : null}

      {confirmingRemove ? (
        <RemoveAccountDialog
          account={account}
          busy={busy}
          onCancel={() => setConfirmingRemove(false)}
          onConfirm={confirmRemove}
        />
      ) : null}
    </li>
  );
};

export default AccountRow;
