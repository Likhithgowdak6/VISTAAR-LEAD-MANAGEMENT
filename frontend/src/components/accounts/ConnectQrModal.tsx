import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';

import { connectAccount, getAccount, getAccountQr, resetAccount } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { Icon } from '../../crm/ui/icons';
import { Button, Field, Input, Spinner } from '../../crm/ui/primitives';
import { TOUCH } from '../../crm/workspace-admin/layout';
import { AdminOverlay, OVERLAY_BODY, OVERLAY_FOOTER, OverlayHeader } from '../../crm/workspace-admin/overlay';
import { useMobileBackLayer } from '../../hooks/useMobileBackLayer';
import { type AuthValue, errorMessage, type WhatsAppAccount } from '../types';

const POLL_MS = 2000;
const SLOW_HINT_MS = 15000;

type ConnectMode = 'qr' | 'phone';

type Props = {
  account: WhatsAppAccount;
  onClose: () => void;
  onConnected?: () => void;
};

const ConnectQrModal = ({ account, onClose, onConnected }: Props) => {
  // Mounted only while open, so `active: true` is the whole condition. On a phone the back
  // gesture dismisses this layer instead of leaving the app.
  useMobileBackLayer({ active: true, onBack: onClose });
  const { authedRequest } = useAuth() as AuthValue;
  const [mode, setMode] = useState<ConnectMode>('qr');
  const [phone, setPhone] = useState('');
  const [phoneSubmitted, setPhoneSubmitted] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(account.status);
  const [error, setError] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const startedAt = useRef(0);

  const initiate = useCallback(
    async (pairingPhoneNumber?: string) => {
      setError(null);
      try {
        await authedRequest((token) =>
          connectAccount({ token, accountId: account.id, pairingPhoneNumber }),
        );
      } catch (connectError: unknown) {
        setError(errorMessage(connectError, 'Unable to start the connection.'));
      }
    },
    [authedRequest, account.id],
  );

  // Start in QR mode when the modal opens.
  useEffect(() => {
    startedAt.current = Date.now();
    // Kick off the connection; state updates happen after the awaited request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    initiate(undefined);
  }, [initiate]);

  const poll = useCallback(async () => {
    try {
      const [accountPayload, connPayload] = await Promise.all([
        authedRequest((token) => getAccount({ token, accountId: account.id })),
        authedRequest((token) => getAccountQr({ token, accountId: account.id })),
      ]);
      setStatus((accountPayload?.data?.status as string | undefined) ?? null);
      setQrDataUrl((connPayload?.data?.qrDataUrl as string | undefined) ?? null);
      setPairingCode((connPayload?.data?.pairingCode as string | undefined) ?? null);
      if (Date.now() - startedAt.current > SLOW_HINT_MS) {
        setSlow(true);
      }
    } catch (pollError: unknown) {
      setError(errorMessage(pollError, 'Unable to load the connection.'));
    }
  }, [authedRequest, account.id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    poll();
    const timer = setInterval(poll, POLL_MS);
    return () => clearInterval(timer);
  }, [poll]);

  useEffect(() => {
    if (status === 'active') {
      onConnected?.();
    }
  }, [status, onConnected]);

  const switchToPhone = async () => {
    setError(null);
    setQrDataUrl(null);
    setPairingCode(null);
    setPhoneSubmitted(false);
    // Drop the QR session so the phone-pairing attempt starts fresh.
    await authedRequest((token) => resetAccount({ token, accountId: account.id })).catch(() => {});
    setMode('phone');
  };

  const switchToQr = async () => {
    setError(null);
    setQrDataUrl(null);
    setPairingCode(null);
    await authedRequest((token) => resetAccount({ token, accountId: account.id })).catch(() => {});
    setMode('qr');
    startedAt.current = Date.now();
    initiate(undefined);
  };

  const submitPhone = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (phone.trim() === '') {
      return;
    }
    setPhoneSubmitted(true);
    startedAt.current = Date.now();
    await initiate(phone.trim());
  };

  const statusLine = (value: string | null) => (
    <p className="text-meta text-fg-subtle">
      Status: <span className="font-code">{value ?? 'starting'}</span>
    </p>
  );

  const renderBody = () => {
    if (status === 'active') {
      return (
        <div className="flex flex-col items-center py-8 text-center">
          <span className="mb-3 grid h-10 w-10 place-items-center rounded-full bg-positive-soft text-positive" aria-hidden="true">
            <Icon name="check" size={20} />
          </span>
          <p className="text-heading font-semibold text-fg">Connected</p>
          <p className="mt-1 text-dense text-fg-muted">This number is now live.</p>
        </div>
      );
    }

    if (mode === 'phone') {
      if (!phoneSubmitted) {
        return (
          <form onSubmit={submitPhone} className="space-y-3">
            <Field
              label="WhatsApp number"
              htmlFor="pair-phone"
              hint={
                <>
                  Full international format: country code + number, digits only, no leading zero (e.g.
                  India <span className="font-code">91</span> + your 10-digit number). It must be the
                  exact WhatsApp number on the phone you&apos;re linking.
                </>
              }
            >
              <Input
                id="pair-phone"
                type="tel"
                placeholder="919876543210"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className={`tnum ${TOUCH}`}
              />
            </Field>
            <Button
              type="submit"
              variant="primary"
              disabled={phone.trim() === ''}
              className={`w-full ${TOUCH}`}
            >
              Get code
            </Button>
          </form>
        );
      }

      if (pairingCode) {
        return (
          <div className="text-center">
            <p className="text-dense text-fg-muted">
              Code for <span className="font-code font-medium text-fg">{phone}</span>
            </p>
            <p className="my-3 select-all rounded-card border border-line bg-surface-sunken px-3 py-3 font-code text-display font-semibold tracking-[0.2em] text-fg">
              {pairingCode}
            </p>
            <p className="text-meta text-fg-muted">
              On <strong className="font-semibold text-fg">that exact</strong> WhatsApp number: Settings → Linked devices → Link a
              device → <em>Link with phone number instead</em> → enter the code above. If it says
              &ldquo;check the phone number&rdquo;, the number above doesn&rsquo;t match this
              phone&rsquo;s WhatsApp — go back and fix it.
            </p>
            <div className="mt-2">{statusLine(status)}</div>
          </div>
        );
      }

      return (
        <div className="flex flex-col items-center gap-2 py-8 text-dense text-fg-muted">
          <span className="inline-flex items-center gap-2" role="status">
            <Spinner />
            Requesting code…
          </span>
          {statusLine(status)}
        </div>
      );
    }

    if (qrDataUrl) {
      return (
        <div className="text-center">
          {/* The QR image carries its own light quiet zone, which scanners need in either theme. */}
          <img src={qrDataUrl} alt="WhatsApp QR code" className="mx-auto h-64 w-64 rounded-card border border-line" />
          <p className="mt-3 text-dense text-fg-muted">
            Scan with the <strong className="font-semibold text-fg">disposable</strong> WhatsApp number — never a personal or client
            number.
          </p>
          <p className="mt-1 inline-flex items-center gap-1.5 text-meta text-fg-subtle">
            <Spinner size={12} />
            Waiting for the scan… Status: <span className="font-code">{status}</span>
          </p>
        </div>
      );
    }

    return (
      <div className="flex flex-col items-center gap-2 py-8 text-dense text-fg-muted">
        <span className="inline-flex items-center gap-2" role="status">
          <Spinner />
          Generating QR…
        </span>
        {statusLine(status)}
        {slow ? (
          <p className="mt-2 flex max-w-xs items-start gap-1.5 text-left text-meta text-caution">
            <Icon name="alert" size={13} className="mt-0.5 shrink-0" />
            <span>
              Still waiting for a QR. Check the backend terminal for a WhatsApp/Baileys error, and
              confirm the backend was restarted with WHATSAPP_ENABLED=true.
            </span>
          </p>
        ) : null}
      </div>
    );
  };

  return (
    <AdminOverlay label={`Connect ${account.name}`} width="lg:max-w-sm">
      {/* The footer keeps the one button named "Close"; the corner control gets a distinct name so
          the two never collide for screen readers or tests. */}
      <OverlayHeader title={`Connect ${account.name}`} onClose={onClose} closeLabel="Close dialog" />

      <div className={OVERLAY_BODY}>
        {renderBody()}

        {status !== 'active' ? (
          <div className="mt-4 text-center">
            {mode === 'qr' ? (
              <Button size="sm" variant="ghost" icon="phone" onClick={switchToPhone} className={TOUCH}>
                Link with phone number instead
              </Button>
            ) : (
              <Button size="sm" variant="ghost" icon="grid" onClick={switchToQr} className={TOUCH}>
                Use QR code instead
              </Button>
            )}
          </div>
        ) : null}

        {error ? (
          <p role="alert" className="mt-2 text-center text-meta text-negative">
            {error}
          </p>
        ) : null}
      </div>

      <div className={OVERLAY_FOOTER}>
        <Button variant="secondary" onClick={onClose} className={TOUCH}>
          Close
        </Button>
      </div>
    </AdminOverlay>
  );
};

export default ConnectQrModal;
