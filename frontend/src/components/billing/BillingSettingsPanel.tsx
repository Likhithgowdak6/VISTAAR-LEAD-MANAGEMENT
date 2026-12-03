import { useCallback, useEffect, useState } from 'react';

import {
  connectRazorpay,
  getBillingProfile,
  getRazorpayConnection,
  updateBillingProfile,
} from '../../api/billing';
import { useAuth } from '../../auth/AuthContext';
import { formatDate } from '../../lib/money';
import { SkeletonRows, TOUCH } from '../../crm/billing/ui';
import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
import { Button, Field, Input, Pill, Section } from '../../crm/ui/primitives';
import { errorMessage } from '../types';
import { type BillingProfile, type RazorpayConnection } from '../../types';

const EMPTY: BillingProfile = {
  companyName: null,
  gstin: null,
  state: null,
  address: null,
  bankName: null,
  bankAccountName: null,
  bankAccountNumber: null,
  bankIfsc: null,
  upiId: null,
  invoicePrefix: null,
};

/**
 * The business's own billing identity, and the payment provider connection.
 *
 * THE PROFILE SAVE IS A WHOLE-PROFILE REPLACE, matching the API: clearing a field means sending
 * it empty, so the form always submits every field. A partial save would make removing a GSTIN
 * impossible to express, and an invoice would keep printing one the admin believed they had
 * deleted.
 *
 * NEITHER RAZORPAY SECRET IS EVER READ BACK. The connection panel can say whether it is
 * connected and which key id, and nothing else - rotating means pasting a new pair. There is no
 * endpoint that returns a secret, so there is nothing here to accidentally render.
 */
const BillingSettingsPanel = () => {
  const { authedRequest } = useAuth();

  const [profile, setProfile] = useState<BillingProfile>(EMPTY);
  const [connection, setConnection] = useState<RazorpayConnection | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [keyId, setKeyId] = useState('');
  const [keySecret, setKeySecret] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      const [profilePayload, connectionPayload] = await Promise.all([
        authedRequest((token) => getBillingProfile({ token })),
        authedRequest((token) => getRazorpayConnection({ token })).catch(() => null),
      ]);

      setProfile({ ...EMPTY, ...(profilePayload.data ?? {}) });
      setConnection(connectionPayload?.data ?? null);
      setError(null);
    } catch (loadError: unknown) {
      setError(errorMessage(loadError, 'Unable to load billing settings.'));
    } finally {
      setLoading(false);
    }
  }, [authedRequest]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const update = (key: keyof BillingProfile) => (value: string) =>
    setProfile((current) => ({ ...current, [key]: value === '' ? null : value }));

  const save = async () => {
    setSaving(true);
    setError(null);
    setSaved(false);

    try {
      const payload = await authedRequest((token) => updateBillingProfile({ token, ...profile }));

      setProfile({ ...EMPTY, ...(payload.data ?? {}) });
      setSaved(true);
    } catch (saveError: unknown) {
      // The server's validation messages are written for whoever is reading the screen - "That
      // is not a valid GSTIN. It is 15 characters, like 29ABCDE1234F1Z5." - so they are shown
      // as written rather than replaced.
      setError(errorMessage(saveError, 'Unable to save.'));
    } finally {
      setSaving(false);
    }
  };

  const connect = async () => {
    setConnecting(true);
    setConnectError(null);

    try {
      const payload = await authedRequest((token) =>
        connectRazorpay({
          token,
          keyId: keyId.trim(),
          keySecret: keySecret.trim(),
          webhookSecret: webhookSecret.trim(),
        }),
      );

      setConnection(payload.data);
      // Cleared the moment the request resolves - there is no reason for a key secret to sit in
      // component state while a success panel is on screen.
      setKeyId('');
      setKeySecret('');
      setWebhookSecret('');
    } catch (connectFailure: unknown) {
      setConnectError(errorMessage(connectFailure, 'Unable to connect Razorpay.'));
    } finally {
      setConnecting(false);
    }
  };

  if (loading) {
    return (
      <div className="max-w-3xl overflow-hidden rounded-panel border border-line bg-surface shadow-[var(--shadow-1)]">
        <SkeletonRows rows={4} label="Loading billing settings…" />
      </div>
    );
  }

  const webhookUrl = connection?.webhookUrl ?? null;

  return (
    <div className="max-w-3xl space-y-4">
      <Section title="Your billing details" description="Printed on every invoice you issue.">
        <div className="grid gap-4 p-4 sm:grid-cols-2">
          <Field label="Business name" htmlFor="bp-company">
            <Input
              id="bp-company"
              value={profile.companyName ?? ''}
              onChange={(e) => update('companyName')(e.target.value)}
              className={TOUCH}
            />
          </Field>

          <Field
            label="GSTIN"
            htmlFor="bp-gstin"
            hint={<>Without one, invoices are headed &ldquo;Invoice&rdquo; rather than &ldquo;Tax Invoice&rdquo;.</>}
          >
            <Input
              id="bp-gstin"
              value={profile.gstin ?? ''}
              onChange={(e) => update('gstin')(e.target.value)}
              placeholder="29ABCDE1234F1Z5"
              className={cx('font-code', TOUCH)}
            />
          </Field>

          <Field label="State" htmlFor="bp-state" hint="Decides CGST + SGST or IGST on every invoice. Not cosmetic.">
            <Input
              id="bp-state"
              value={profile.state ?? ''}
              onChange={(e) => update('state')(e.target.value)}
              placeholder="Karnataka"
              className={TOUCH}
            />
          </Field>

          <Field label="Invoice prefix" htmlFor="bp-prefix" hint="Numbers look like PREFIX-2026-0001.">
            <Input
              id="bp-prefix"
              value={profile.invoicePrefix ?? ''}
              onChange={(e) => update('invoicePrefix')(e.target.value.toUpperCase())}
              placeholder="INV"
              className={cx('font-code', TOUCH)}
            />
          </Field>

          <div className="sm:col-span-2">
            <Field label="Address" htmlFor="bp-address">
              <Input
                id="bp-address"
                value={profile.address ?? ''}
                onChange={(e) => update('address')(e.target.value)}
                className={TOUCH}
              />
            </Field>
          </div>
        </div>

        <div className="grid gap-4 border-t border-line p-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <h3 className="text-dense font-semibold text-fg">Bank and UPI</h3>
          </div>

          <Field label="Bank name" htmlFor="bp-bank">
            <Input
              id="bp-bank"
              value={profile.bankName ?? ''}
              onChange={(e) => update('bankName')(e.target.value)}
              className={TOUCH}
            />
          </Field>

          <Field label="Account name" htmlFor="bp-acct-name">
            <Input
              id="bp-acct-name"
              value={profile.bankAccountName ?? ''}
              onChange={(e) => update('bankAccountName')(e.target.value)}
              className={TOUCH}
            />
          </Field>

          <Field label="Account number" htmlFor="bp-acct">
            <Input
              id="bp-acct"
              inputMode="numeric"
              value={profile.bankAccountNumber ?? ''}
              onChange={(e) => update('bankAccountNumber')(e.target.value)}
              className={cx('tnum font-code', TOUCH)}
            />
          </Field>

          <Field label="IFSC" htmlFor="bp-ifsc">
            <Input
              id="bp-ifsc"
              value={profile.bankIfsc ?? ''}
              onChange={(e) => update('bankIfsc')(e.target.value.toUpperCase())}
              placeholder="HDFC0001234"
              className={cx('font-code', TOUCH)}
            />
          </Field>

          <div className="sm:col-span-2">
            <Field label="UPI id" htmlFor="bp-upi">
              <Input
                id="bp-upi"
                value={profile.upiId ?? ''}
                onChange={(e) => update('upiId')(e.target.value)}
                placeholder="business@okbank"
                className={TOUCH}
              />
            </Field>
          </div>
        </div>

        <footer className="flex flex-wrap items-center justify-end gap-3 border-t border-line bg-surface-sunken/50 px-4 py-3">
          {error ? (
            <p role="alert" className="mr-auto flex min-w-0 items-start gap-1.5 text-dense text-negative">
              <Icon name="alertCircle" size={15} className="mt-0.5 shrink-0" />
              {error}
            </p>
          ) : null}

          {saved ? (
            <p role="status" className="mr-auto flex items-center gap-1.5 text-dense text-positive">
              <Icon name="checkCircle" size={15} className="shrink-0" />
              Saved.
            </p>
          ) : null}

          <Button variant="primary" onClick={save} disabled={saving} loading={saving} className={TOUCH}>
            {saving ? 'Saving…' : 'Save billing details'}
          </Button>
        </footer>
      </Section>

      <Section
        title="Razorpay"
        description={
          connection?.connected ? (
            <span className="tnum">
              <span className="font-code">{connection.keyId}</span>
              {connection.connectedAt ? <span> · since {formatDate(connection.connectedAt)}</span> : null}
            </span>
          ) : (
            'Connect Razorpay to give clients a link they can pay through. Without it, invoices and payments still work; you record what arrives by hand.'
          )
        }
        actions={
          connection?.connected ? (
            <span className="flex shrink-0 items-center gap-1.5">
              <Pill tone="positive" icon="check">Connected</Pill>
              {/* Live and test keys look identical; saying which avoids somebody believing
                  they have taken real money when they have not, or the reverse. */}
              <Pill tone={connection.isLive ? 'brand' : 'caution'}>
                {connection.isLive ? 'Live' : 'Test mode'}
              </Pill>
            </span>
          ) : null
        }
      >
        {webhookUrl ? (
          <div className="border-b border-line p-4">
            <p className="text-meta font-medium text-fg-muted">Webhook URL</p>
            <div className="mt-1.5 flex flex-wrap items-center gap-2 rounded-ctl border border-line bg-surface-sunken px-2.5 py-1.5">
              <code className="min-w-0 flex-1 break-all font-code text-meta text-fg">
                {webhookUrl}
              </code>
              <Button
                size="xs"
                variant="ghost"
                icon={copied ? 'check' : 'copy'}
                onClick={() => {
                  void navigator.clipboard?.writeText(webhookUrl);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                }}
                className="max-sm:h-10"
              >
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </div>
            <p className="mt-1.5 text-meta text-fg-subtle">
              Paste this into Razorpay&rsquo;s webhook settings and subscribe to payment events.
              Until you do, payments will not be recorded automatically.
            </p>
          </div>
        ) : null}

        <div className="grid gap-4 p-4 sm:grid-cols-3">
          <Field label="Key ID" htmlFor="rz-key">
            <Input
              id="rz-key"
              value={keyId}
              onChange={(e) => setKeyId(e.target.value)}
              placeholder="rzp_live_XXXXXXXX"
              autoComplete="off"
              className={cx('font-code', TOUCH)}
            />
          </Field>

          <Field label="Key secret" htmlFor="rz-secret">
            <Input
              id="rz-secret"
              type="password"
              value={keySecret}
              onChange={(e) => setKeySecret(e.target.value)}
              autoComplete="off"
              className={cx('font-code', TOUCH)}
            />
          </Field>

          <Field label="Webhook secret" htmlFor="rz-webhook">
            <Input
              id="rz-webhook"
              type="password"
              value={webhookSecret}
              onChange={(e) => setWebhookSecret(e.target.value)}
              autoComplete="off"
              className={cx('font-code', TOUCH)}
            />
          </Field>

          <p className="flex items-start gap-1.5 text-meta text-fg-subtle sm:col-span-3">
            <Icon name="lock" size={13} className="mt-px shrink-0" />
            Both secrets are encrypted before they are stored and are never shown again. To change
            them, paste a new pair.
          </p>
        </div>

        <footer className="flex flex-wrap items-center justify-end gap-3 border-t border-line bg-surface-sunken/50 px-4 py-3">
          {connectError ? (
            <p role="alert" className="mr-auto flex min-w-0 items-start gap-1.5 text-dense text-negative">
              <Icon name="alertCircle" size={15} className="mt-0.5 shrink-0" />
              {connectError}
            </p>
          ) : null}

          <Button
            variant="primary"
            onClick={connect}
            disabled={
              connecting ||
              keyId.trim() === '' ||
              keySecret.trim() === '' ||
              webhookSecret.trim() === ''
            }
            className={TOUCH}
          >
            {connecting ? 'Checking…' : connection?.connected ? 'Replace credentials' : 'Connect'}
          </Button>
        </footer>
      </Section>
    </div>
  );
};

export default BillingSettingsPanel;
