import { useState } from 'react';

import { useAuth } from '../auth/AuthContext';
import { AdminPage, AdminTabPanel, AdminTabs } from '../crm/workspace-admin/layout';
import { useFeature } from '../lib/features';
import { hasPermission, PERMISSIONS } from '../lib/permissions';
import AccountsPage from './AccountsPage';
import TeamPage from './TeamPage';

export type TeamAndAccountsTab = 'team' | 'accounts';

interface Props {
  defaultTab?: TeamAndAccountsTab;
}

/**
 * The people in this workspace and the numbers they work from, on one screen.
 *
 * They were two top-level sections and are one question in practice — "who is set up here?" —
 * so splitting them meant two trips through the nav to answer it.
 *
 * TABS ARE FILTERED BY PERMISSION, which is the one place this deliberately differs from
 * StagesAndTagsPage. That page renders both tabs whenever the caller holds EITHER permission,
 * so somebody who may manage tags but not stages still sees a Stages tab and gets an empty or
 * failing panel when they press it. Team and Accounts are gated by two genuinely separate
 * permissions — `users.read` and `accounts.read` — and staff routinely hold neither, so the
 * same shortcut here would show a WhatsApp numbers tab to people who cannot read them.
 *
 * A caller with only one permission sees no tab strip at all: a single tab is not a choice,
 * and rendering one would imply there is somewhere else to go.
 */
const TeamAndAccountsPage = ({ defaultTab = 'team' }: Props) => {
  const { permissions } = useAuth();
  const canReadUsers = hasPermission(permissions, PERMISSIONS.USERS_READ);
  // The WhatsApp numbers tab is the WhatsApp feature; Team stays (the list is needed for
  // assignment), and its add / edit controls follow the Team management feature in TeamPage.
  const canReadAccounts = useFeature('whatsapp') && hasPermission(permissions, PERMISSIONS.ACCOUNTS_READ);

  // NULL UNTIL THE USER PICKS ONE, rather than seeding state with the derived default.
  //
  // `permissions` arrives asynchronously — the first render happens before the auth payload
  // resolves, so `canReadUsers` is false at that moment. Passing the derived value to
  // `useState` froze that first, permission-less answer forever and every admin landed on the
  // WhatsApp numbers tab. Deriving on each render and letting an explicit choice win keeps the
  // default correct once permissions land, without fighting the user afterwards.
  const [chosenTab, setChosenTab] = useState<TeamAndAccountsTab | null>(null);

  // Fall back to whichever tab the caller can actually open, so a deep link to `accounts` from
  // somebody without `accounts.read` lands on Team rather than on a blank panel.
  const derivedTab: TeamAndAccountsTab =
    defaultTab === 'accounts' && canReadAccounts
      ? 'accounts'
      : canReadUsers
        ? 'team'
        : 'accounts';

  const showTabs = canReadUsers && canReadAccounts;
  const tab = showTabs ? (chosenTab ?? derivedTab) : canReadUsers ? 'team' : 'accounts';

  return (
    <AdminPage
      width="wide"
      title="Team & accounts"
      description="The people in this workspace and the WhatsApp numbers they work from."
      tabs={
        showTabs ? (
          <AdminTabs
            id="team-and-accounts"
            label="Team and accounts"
            value={tab}
            onChange={setChosenTab}
            tabs={[
              { value: 'team', label: 'Team members', icon: 'users' },
              { value: 'accounts', label: 'WhatsApp numbers', icon: 'whatsapp' },
            ]}
          />
        ) : null
      }
    >
      <AdminTabPanel id="team-and-accounts" value={tab} tabless={!showTabs}>
        {tab === 'team' ? <TeamPage embedded /> : <AccountsPage embedded />}
      </AdminTabPanel>
    </AdminPage>
  );
};

export default TeamAndAccountsPage;
