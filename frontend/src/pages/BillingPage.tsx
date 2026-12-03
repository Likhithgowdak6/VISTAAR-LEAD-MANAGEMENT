import { useState } from 'react';

import { useAuth } from '../auth/AuthContext';
import { useFeature } from '../lib/features';
import BillingSettingsPanel from '../components/billing/BillingSettingsPanel';
import InvoicesPanel from '../components/billing/InvoicesPanel';
import RecurringPanel from '../components/billing/RecurringPanel';
import { BillingTabs, type BillingTabOption } from '../crm/billing/ui';
import { EmptyState } from '../crm/ui/primitives';
import { hasPermission, PERMISSIONS } from '../lib/permissions';

export type BillingTab = 'invoices' | 'recurring' | 'settings';

interface Props {
  defaultTab?: BillingTab;
}

/**
 * Invoicing, payments and the provider connection, on one screen.
 *
 * TABS ARE FILTERED BY PERMISSION, following TeamAndAccountsPage rather than
 * StagesAndTagsPage. Billing splits across three genuinely different permissions - `invoices.read`
 * to look, `invoices.manage` to raise, `settings.manage` to connect a payment provider - and a
 * manager holds only the first. Rendering a Settings tab they cannot open would show them a
 * failing panel; rendering a Recurring tab would offer a schedule they cannot create.
 *
 * A caller with one tab sees no tab strip: a single tab is not a choice.
 */
const BillingPage = ({ defaultTab = 'invoices' }: Props) => {
  const { permissions } = useAuth();
  const recurringAllowed = useFeature('recurring_invoices');

  const canRead = hasPermission(permissions, PERMISSIONS.INVOICES_READ);
  const canManage = hasPermission(permissions, PERMISSIONS.INVOICES_MANAGE);
  const canManageSettings = hasPermission(permissions, PERMISSIONS.SETTINGS_MANAGE);

  /**
   * NULL UNTIL THE USER PICKS ONE, rather than seeding from the derived default.
   *
   * `permissions` arrives asynchronously, so the first render happens before the auth payload
   * resolves and every flag is false at that instant. Freezing that answer into `useState` is
   * the bug TeamAndAccountsPage documents - it landed every admin on the wrong tab.
   */
  const [chosenTab, setChosenTab] = useState<BillingTab | null>(null);

  const available: BillingTab[] = [
    ...(canRead ? (['invoices'] as const) : []),
    ...(canManage && recurringAllowed ? (['recurring'] as const) : []),
    ...(canManageSettings ? (['settings'] as const) : []),
  ];

  // Falls back to whichever tab the caller can actually open, so a deep link to `settings` from
  // somebody without `settings.manage` lands on Invoices rather than on a blank panel.
  const derived: BillingTab = available.includes(defaultTab) ? defaultTab : (available[0] ?? 'invoices');
  const tab = chosenTab && available.includes(chosenTab) ? chosenTab : derived;

  if (available.length === 0) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 xl:max-w-4xl py-5 sm:px-6 sm:py-6 lg:px-8">
        <EmptyState icon="lock" title="Billing is not available"
          body="You do not have access to billing in this workspace." />
      </div>
    );
  }

  const options: Record<BillingTab, BillingTabOption<BillingTab>> = {
    invoices: { value: 'invoices', label: 'Invoices', icon: 'receipt' },
    recurring: { value: 'recurring', label: 'Recurring', icon: 'refresh' },
    settings: { value: 'settings', label: 'Settings', icon: 'settings' },
  };

  return (
    <div className="mx-auto w-full max-w-6xl px-4 xl:max-w-7xl py-5 sm:px-6 sm:py-6 lg:px-8">
      <header className="min-w-0">
        <h1 className="text-title font-semibold tracking-[-0.01em] text-fg">Billing</h1>
        <p className="mt-0.5 max-w-2xl text-dense text-fg-muted">
          Invoices, payments and the payment provider connection.
        </p>
      </header>

      {available.length > 1 ? (
        <div className="mt-4">
          <BillingTabs label="Billing sections" value={tab} onChange={setChosenTab}
            tabs={available.map((value) => options[value])} />
        </div>
      ) : null}

      <div className="mt-5">
        {tab === 'invoices' ? <InvoicesPanel /> : null}
        {tab === 'recurring' ? <RecurringPanel /> : null}
        {tab === 'settings' ? <BillingSettingsPanel /> : null}
      </div>
    </div>
  );
};

export default BillingPage;
