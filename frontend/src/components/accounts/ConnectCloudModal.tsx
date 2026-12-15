import { useState } from 'react';
import { createPortal } from 'react-dom';

import { Icon } from '../../crm/ui/icons';
import { Button } from '../../crm/ui/primitives';
import { TOUCH } from '../../crm/workspace-admin/layout';
import { AdminOverlay, OVERLAY_BODY, OVERLAY_FOOTER, OverlayHeader } from '../../crm/workspace-admin/overlay';
import { useMobileBackLayer } from '../../hooks/useMobileBackLayer';
import { type WhatsAppAccount } from '../types';
import ConnectMetaButton from './ConnectMetaButton';

type Props = {
  account: WhatsAppAccount;
  onClose: () => void;
  onConnected?: () => void;
};

const ConnectCloudModal = ({ account, onClose, onConnected }: Props) => {
  useMobileBackLayer({ active: true, onBack: onClose });
  const [connected, setConnected] = useState<WhatsAppAccount | null>(null);
  const [waitingForMeta, setWaitingForMeta] = useState(false);

  const renderConnected = () => {
    if (connected) {
      return (
        <div className="flex flex-col items-center py-6 text-center">
          <span className="mb-3 grid h-10 w-10 place-items-center rounded-full bg-positive-soft text-positive" aria-hidden="true">
            <Icon name="check" size={20} />
          </span>
          <p className="text-heading font-semibold text-fg">Connected</p>
          {/* The confirmation that matters: which number this actually is. */}
          {connected.cloud?.verifiedName ? (
            <p className="mt-2 text-body font-medium text-fg">
              {connected.cloud.verifiedName}
            </p>
          ) : null}
          {connected.cloud?.displayPhoneNumber ? (
            <p className="tnum font-code text-dense text-fg-muted">
              {connected.cloud.displayPhoneNumber}
            </p>
          ) : null}
          <p className="mt-3 text-meta text-fg-muted">
            Check that this is the number you intended to connect. Add a payment method in WhatsApp Manager if Meta requests one.
          </p>
        </div>
      );
    }
    return null;
  };

  return (<>
    <AdminOverlay label={`Connect ${account.name} to the WhatsApp Cloud API`} width="lg:max-w-112"
      hidden={waitingForMeta}>
      <OverlayHeader
        title={`Connect ${account.name}`}
        description={connected ? undefined : 'Official WhatsApp API'}
        onClose={onClose}
      />

      <div className={OVERLAY_BODY}>
        {!connected ? <ConnectMetaButton accountId={account.id} onWaitingForMeta={setWaitingForMeta} onConnected={(result) => {
          setConnected(result);
          onConnected?.();
        }} /> : null}
        {renderConnected()}
      </div>

      <div className={OVERLAY_FOOTER}>
        <Button variant="secondary" onClick={onClose} className={TOUCH}>
          {connected ? 'Done' : 'Cancel'}
        </Button>
      </div>
    </AdminOverlay>
    {waitingForMeta ? createPortal(
      <aside aria-label="WhatsApp signup" className="crm fixed inset-x-4 top-4 z-[60] ml-auto max-w-96 rounded-panel border border-line bg-surface-raised p-4 text-fg shadow-[var(--shadow-3)]">
        <div role="status">
          <p className="text-body font-semibold">Waiting for Meta sign-in…</p>
          <p className="mt-1 text-dense text-fg-muted">
            Complete signup in the Facebook window. If it’s behind the CRM, switch windows through your taskbar.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={onClose} className={`mt-3 ${TOUCH}`}>
          Cancel signup
        </Button>
      </aside>,
      document.body,
    ) : null}
  </>);
};

export default ConnectCloudModal;
