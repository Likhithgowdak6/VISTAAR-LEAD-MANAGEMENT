import { useState } from 'react';

import { Icon } from '../../crm/ui/icons';
import { Button } from '../../crm/ui/primitives';
import { TOUCH } from '../../crm/workspace-admin/layout';
import { AdminOverlay, OVERLAY_BODY, OVERLAY_FOOTER, OverlayHeader } from '../../crm/workspace-admin/overlay';
import { useMobileBackLayer } from '../../hooks/useMobileBackLayer';
import { type WhatsAppAccount } from '../types';
import ConnectMetaButton, { type ConnectedNumber } from './ConnectMetaButton';

type Props = {
  account: WhatsAppAccount;
  /** Resume an attempt already under way instead of offering a fresh Connect. */
  resumeAttemptId?: string | null;
  onClose: () => void;
  onConnected?: () => void;
};

const ConnectCloudModal = ({ account, resumeAttemptId = null, onClose, onConnected }: Props) => {
  useMobileBackLayer({ active: true, onBack: onClose });
  const [connected, setConnected] = useState<ConnectedNumber | null>(null);

  const renderConnected = () => {
    if (connected) {
      return (
        <div className="flex flex-col items-center py-6 text-center">
          <span className="mb-3 grid h-10 w-10 place-items-center rounded-full bg-positive-soft text-positive" aria-hidden="true">
            <Icon name="check" size={20} />
          </span>
          <p className="text-heading font-semibold text-fg">Connected</p>
          {/* The confirmation that matters: which number this actually is. */}
          {connected.verifiedName ? (
            <p className="mt-2 text-body font-medium text-fg">
              {connected.verifiedName}
            </p>
          ) : null}
          {connected.displayPhoneNumber ? (
            <p className="tnum font-code text-dense text-fg-muted">
              {connected.displayPhoneNumber}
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
    <AdminOverlay label={`Connect ${account.name} to the WhatsApp Cloud API`} width="lg:max-w-112">
      <OverlayHeader
        title={`Connect ${account.name}`}
        description={connected ? undefined : 'Official WhatsApp API'}
        onClose={onClose}
      />

      <div className={OVERLAY_BODY}>
        {!connected ? <ConnectMetaButton accountId={account.id} resumeAttemptId={resumeAttemptId} onConnected={(result) => {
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
  </>);
};

export default ConnectCloudModal;
