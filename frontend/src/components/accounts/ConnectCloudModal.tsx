/**
 * Connecting a number through Meta's official Cloud API.
 *
 * The QR modal next door polls and waits, because pairing is something the phone does. This one
 * is a form, because the Cloud API has no handshake: three values are pasted, the server spends
 * them on a real Graph call, and either the number is connected or it is not.
 *
 * The verified name coming back is the point of that round trip. The most likely mistake here is
 * not a bad token - that fails loudly - but the RIGHT token with the WRONG phone number id, which
 * otherwise connects cleanly and sends from somebody else's number. Showing the name Meta
 * returned is what lets an admin catch it in the two seconds before anybody notices.
 */
import { type FormEvent, useState } from 'react';
import { createPortal } from 'react-dom';

import { connectCloudAccount } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { Icon } from '../../crm/ui/icons';
import { Button, Field, Input, Textarea } from '../../crm/ui/primitives';
import { TOUCH } from '../../crm/workspace-admin/layout';
import { AdminOverlay, OVERLAY_BODY, OVERLAY_FOOTER, OverlayHeader } from '../../crm/workspace-admin/overlay';
import { useMobileBackLayer } from '../../hooks/useMobileBackLayer';
import { type AuthValue, errorMessage, type WhatsAppAccount } from '../types';
import ConnectMetaButton from './ConnectMetaButton';

type Props = {
  account: WhatsAppAccount;
  onClose: () => void;
  onConnected?: () => void;
};

type CloudForm = {
  phoneNumberId: string;
  wabaId: string;
  accessToken: string;
};

const EMPTY: CloudForm = { phoneNumberId: '', wabaId: '', accessToken: '' };

/** Meta shows these as digit strings; anything else is a paste that picked up extra characters. */
const isMetaId = (value: string): boolean => /^\d{5,32}$/.test(value.trim());

const ConnectCloudModal = ({ account, onClose, onConnected }: Props) => {
  useMobileBackLayer({ active: true, onBack: onClose });
  const { authedRequest } = useAuth() as AuthValue;

  const [form, setForm] = useState<CloudForm>(EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState<WhatsAppAccount | null>(null);
  const [waitingForMeta, setWaitingForMeta] = useState(false);

  const update = (field: keyof CloudForm) => (value: string) =>
    setForm((current) => ({ ...current, [field]: value }));

  const idsLookValid = isMetaId(form.phoneNumberId) && isMetaId(form.wabaId);
  const canSubmit = idsLookValid && form.accessToken.trim().length >= 20 && !saving;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!canSubmit) {
      return;
    }

    setSaving(true);
    setError(null);

    try {
      const response = await authedRequest((token) =>
        connectCloudAccount({
          token,
          accountId: account.id,
          phoneNumberId: form.phoneNumberId.trim(),
          wabaId: form.wabaId.trim(),
          accessToken: form.accessToken.trim(),
        }),
      );

      // Cleared the moment the request resolves. The token has done its job and there is no
      // reason for it to sit in component state while the success panel is on screen.
      setForm(EMPTY);
      setConnected(response.data);
      onConnected?.();
    } catch (submitError: unknown) {
      setError(errorMessage(submitError, 'Unable to connect this number.'));
    } finally {
      setSaving(false);
    }
  };

  const renderBody = () => {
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

    return (
      <form onSubmit={handleSubmit} className="space-y-4">
        <Field
          label="Phone number ID"
          htmlFor="cloud-phone-number-id"
          hint="Meta dashboard → WhatsApp → API Setup. It is the long number under your test or live number, not the phone number itself."
        >
          <Input
            id="cloud-phone-number-id"
            inputMode="numeric"
            autoComplete="off"
            placeholder="109876543210987"
            value={form.phoneNumberId}
            onChange={(event) => update('phoneNumberId')(event.target.value)}
            aria-invalid={form.phoneNumberId.trim() !== '' && !isMetaId(form.phoneNumberId) ? true : undefined}
            className={`font-code ${TOUCH}`}
          />
        </Field>

        <Field
          label="WhatsApp Business Account ID"
          htmlFor="cloud-waba-id"
          hint="On the same screen. This is what lets the app list your message templates."
        >
          <Input
            id="cloud-waba-id"
            inputMode="numeric"
            autoComplete="off"
            placeholder="102233445566778"
            value={form.wabaId}
            onChange={(event) => update('wabaId')(event.target.value)}
            className={`font-code ${TOUCH}`}
          />
        </Field>

        <Field
          label="Access token"
          htmlFor="cloud-token"
          hint={
            <>
              <span className="block">
                Use a <strong className="font-semibold text-fg-muted">permanent</strong> System User token. The temporary one on the API Setup
                screen expires in 24 hours and messages will stop without warning.
              </span>
              <span className="mt-1 block">
                It is encrypted before it is stored and is never shown again — only its last four
                characters.
              </span>
            </>
          }
        >
          <Textarea
            id="cloud-token"
            rows={3}
            autoComplete="off"
            spellCheck={false}
            value={form.accessToken}
            onChange={(event) => update('accessToken')(event.target.value)}
            className="font-code text-meta"
          />
        </Field>

        {form.phoneNumberId.trim() !== '' && !isMetaId(form.phoneNumberId) ? (
          <p className="flex items-start gap-1.5 text-meta text-caution">
            <Icon name="alert" size={13} className="mt-0.5 shrink-0" />
            <span>A phone number ID is digits only. Check for a stray space or line break in the paste.</span>
          </p>
        ) : null}

        {error ? (
          <p role="alert" className="text-meta text-negative">
            {error}
          </p>
        ) : null}

        <Button
          type="submit"
          variant="primary"
          disabled={!canSubmit}
          loading={saving}
          className={`w-full ${TOUCH}`}
        >
          {saving ? 'Checking with Meta…' : 'Connect'}
        </Button>
      </form>
    );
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
          setForm(EMPTY);
          setConnected(result);
          onConnected?.();
        }} /> : null}
        {!connected ? (
          <details className="group mt-4 border-t border-line pt-3">
            <summary className="flex min-h-8 cursor-pointer list-none items-center gap-1.5 rounded-ctl text-dense font-medium text-fg-muted hover:text-fg max-sm:min-h-10 [&::-webkit-details-marker]:hidden">
              <Icon name="chevronRight" size={14} className="transition-transform duration-150 group-open:rotate-90" />
              Connect manually with API credentials
            </summary>
            <div className="pt-3">{renderBody()}</div>
          </details>
        ) : renderBody()}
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
