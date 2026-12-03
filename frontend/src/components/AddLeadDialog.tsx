import { useEffect, useState } from 'react';

import { createManualLead, listAiCategories, listSendableAccounts } from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import { useBillingModalFocus as useModalFocus } from '../hooks/useBillingModalFocus';
import { useMobileBackLayer } from '../hooks/useMobileBackLayer';
import { OVERLAY_ROOT, PANEL, PANEL_BODY, PANEL_FOOTER, SCRIM, TOUCH } from '../crm/dialogs-extras/styles';
import { cx } from '../crm/ui/cx';
import { Icon } from '../crm/ui/icons';
import { Button, Field, Input, Select } from '../crm/ui/primitives';
import ToggleSwitch from './ToggleSwitch';
import { type AuthValue, errorMessage, type SendableAccount } from './types';

type Props = {
  onClose: () => void;
  /** Called with the new (or already-existing) conversation id so the inbox can open it. */
  onCreated: (conversationId: string) => void;
};

/** `half_saree` -> `Half saree`. */
const labelFor = (key: string): string => {
  const spaced = key.replace(/_/g, ' ');

  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

/**
 * Adding a lead the owner met offline - a number, what they need, and whether to message them.
 *
 * TWO DECISIONS, NOT ONE. Saving the lead and messaging a stranger first are separated on purpose,
 * and the messaging switch starts OFF. Everywhere else in this app the AI is replying to someone
 * who wrote in; this is the one screen that can make it speak first, to a person who never asked
 * to hear from the studio. That deserves a deliberate second action rather than a default.
 *
 * The service picker matters more than it looks: it decides which of the AI's playbooks runs, so
 * choosing "Wedding" here means the very first message asks about functions and guest counts
 * instead of spending three turns working out what the job is.
 */
const AddLeadDialog = ({ onClose, onCreated }: Props) => {
  // Mounted only while open, so `active: true` is the whole condition. On a phone the back
  // gesture now dismisses the dialog instead of the app, the same as every other layer.
  useMobileBackLayer({ active: true, onBack: onClose });

  const { authedRequest } = useAuth() as AuthValue;
  const [accounts, setAccounts] = useState<SendableAccount[]>([]);
  const [categories, setCategories] = useState<string[]>([]);

  const [phone, setPhone] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [whatsappAccountId, setWhatsappAccountId] = useState('');
  const [aiCategory, setAiCategory] = useState('unknown');
  const [eventDate, setEventDate] = useState('');
  const [originNote, setOriginNote] = useState('');
  const [greetNow, setGreetNow] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const dialogRef = useModalFocus(onClose, busy);

  useEffect(() => {
    authedRequest((token) => listSendableAccounts({ token }))
      .then((payload) => {
        const list = payload.data ?? [];
        setAccounts(list);
        // Preselect when there is only one number, which is the normal case - an extra required
        // dropdown with one option is just a step to forget.
        if (list.length === 1) {
          setWhatsappAccountId(list[0]!.id);
        }
      })
      .catch(() => setError('Could not load your WhatsApp numbers.'));

    authedRequest((token) => listAiCategories({ token }))
      .then((payload) => setCategories(payload.data ?? []))
      .catch(() => {});
  }, [authedRequest]);

  const handleSubmit = async () => {
    if (!phone.trim()) {
      setError('A phone number is needed.');
      return;
    }

    if (!whatsappAccountId) {
      setError('Choose which of your numbers this lead belongs to.');
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);

    try {
      const payload = await authedRequest((token) =>
        createManualLead({
          token,
          phone: phone.trim(),
          whatsappAccountId,
          displayName: displayName.trim() || undefined,
          aiCategory: aiCategory !== 'unknown' ? aiCategory : undefined,
          eventDate: eventDate.trim() || undefined,
          originNote: originNote.trim() || undefined,
          greetNow,
        }),
      );

      const conversationId = payload.data?.id;

      // `existing` is not a failure: the number was already in the inbox. Saying so and opening
      // that thread is the honest outcome - reporting success would imply the details just typed
      // were saved onto it, and they were not.
      if (payload.meta?.outcome === 'existing') {
        setNotice('That number is already in your inbox — opening it.');
      }

      if (conversationId) {
        onCreated(conversationId);
      }
    } catch (submitError: unknown) {
      setError(errorMessage(submitError, 'Could not add this lead.'));
    } finally {
      setBusy(false);
    }
  };

  const control = 'max-sm:h-10';

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-label="Add a lead"
      aria-modal="true"
      data-mobile-sheet-backdrop
      className={cx(OVERLAY_ROOT, 'z-[60]')}
    >
      <div className={SCRIM} aria-hidden="true" />
      <div className={cx(PANEL, 'lg:max-w-112')}>
        <div className="flex items-start gap-3 border-b border-line px-5 pb-4 pt-5">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-soft text-brand" aria-hidden="true">
            <Icon name="userPlus" size={16} />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-heading font-semibold text-fg">Add a lead</h3>
            <p className="mt-0.5 text-dense text-fg-muted">
              For someone who reached you off WhatsApp — a call, an expo, a referral.
            </p>
          </div>
        </div>

        <div className={cx(PANEL_BODY, 'grid gap-4')}>
          <Field label="Phone number" htmlFor="add-lead-phone"
            hint="Indian numbers don't need +91. Include the country code for anywhere else.">
            <Input id="add-lead-phone" type="tel" inputMode="tel" autoComplete="off" value={phone}
              onChange={(event) => setPhone(event.target.value)} placeholder="98765 43210"
              disabled={busy} className={control} />
          </Field>

          <Field label="Name" optional htmlFor="add-lead-name">
            <Input id="add-lead-name" type="text" value={displayName}
              onChange={(event) => setDisplayName(event.target.value)} placeholder="Priya"
              disabled={busy} className={control} />
          </Field>

          {accounts.length > 1 ? (
            <Field label="Your number" htmlFor="add-lead-account">
              <Select id="add-lead-account" value={whatsappAccountId}
                onChange={(event) => setWhatsappAccountId(event.target.value)} disabled={busy}>
                <option value="">Choose…</option>
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>{account.name}</option>
                ))}
              </Select>
            </Field>
          ) : null}

          <Field label="What do they need?" htmlFor="add-lead-service"
            hint="Decides which questions the AI asks first. Leave it if you don't know — it will work it out.">
            <Select id="add-lead-service" value={aiCategory}
              onChange={(event) => setAiCategory(event.target.value)} disabled={busy}>
              <option value="unknown">Not sure yet</option>
              {categories
                .filter((key) => key !== 'unknown')
                .map((key) => (
                  <option key={key} value={key}>{labelFor(key)}</option>
                ))}
            </Select>
          </Field>

          <Field label="Event date" optional htmlFor="add-lead-date"
            hint="Turns on the countdown reminders and stops follow-ups after the day.">
            <Input id="add-lead-date" type="text" value={eventDate}
              onChange={(event) => setEventDate(event.target.value)} placeholder="12 Dec 2026"
              disabled={busy} className={control} />
          </Field>

          <Field label="How do you know them?" optional htmlFor="add-lead-note"
            hint="The AI opens with this so they can place you. Without it, it introduces the studio plainly rather than inventing a reason.">
            <Input id="add-lead-note" type="text" value={originNote}
              onChange={(event) => setOriginNote(event.target.value)}
              placeholder="Met at the wedding expo on Sunday" disabled={busy} className={control} />
          </Field>

          <div className={cx(
            'flex items-start justify-between gap-3 rounded-card border p-3 transition-colors duration-150',
            greetNow ? 'border-[color-mix(in_oklch,var(--ai)_30%,transparent)] bg-ai-soft' : 'border-line bg-surface-sunken/40',
          )}>
            <div className="flex min-w-0 gap-2.5">
              <Icon name="sparkles" size={16} className={cx('mt-0.5 shrink-0', greetNow ? 'text-ai' : 'text-fg-subtle')} />
              <div className="min-w-0">
                <p className="text-dense font-medium text-fg">Message them now</p>
                <p className="mt-0.5 text-meta text-fg-muted">
                  The AI sends an opening message in about 5 minutes. Leave this off to just save
                  the lead and message them yourself.
                </p>
              </div>
            </div>
            <ToggleSwitch checked={greetNow} onChange={setGreetNow} disabled={busy} label="Message them now" />
          </div>

          {notice ? (
            <p className="flex items-start gap-2 rounded-ctl bg-notice-soft px-3 py-2 text-dense text-notice">
              <Icon name="info" size={15} className="mt-0.5 shrink-0" />
              {notice}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="flex items-start gap-2 rounded-ctl bg-negative-soft px-3 py-2 text-dense text-negative">
              <Icon name="alertCircle" size={15} className="mt-0.5 shrink-0" />
              {error}
            </p>
          ) : null}
        </div>

        <div className={cx(PANEL_FOOTER, 'max-sm:[&>button]:flex-1')}>
          <Button variant="secondary" onClick={onClose} disabled={busy} className={TOUCH}>
            Cancel
          </Button>
          <Button variant="primary" onClick={handleSubmit} disabled={busy} loading={busy}
            icon={greetNow && !busy ? 'send' : undefined} className={TOUCH}>
            {busy ? 'Adding…' : greetNow ? 'Add and message' : 'Add lead'}
          </Button>
        </div>
      </div>
    </div>
  );
};

export default AddLeadDialog;
