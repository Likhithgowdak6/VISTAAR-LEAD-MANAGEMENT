import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import MobileSectionMenu from '../components/MobileSectionMenu';
import MobileAppBar from '../components/mobile/MobileAppBar';
import MobileBottomNav from '../components/mobile/MobileBottomNav';
import { ThemeProvider } from '../context/ThemeContext';

/**
 * The phone chrome after its move onto the CRM design system: the names, current-tab marks and
 * section order other code and assistive tech rely on are unchanged by the restyle.
 */
describe('mobile chrome', () => {
  it('names the back control and renders the title as the heading when asked', () => {
    const onBack = vi.fn();
    render(
      <ThemeProvider>
        <MobileAppBar onBack={onBack} backLabel="Back to leads" title="Asha Rao" subtitle="+91 98450 00000" asHeading />
      </ThemeProvider>,
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Asha Rao' })).toBeInTheDocument();
    expect(screen.getByText('+91 98450 00000')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back to leads' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('marks the current tab and hides Tasks without permission', () => {
    const onInbox = vi.fn();
    render(
      <MobileBottomNav active="inbox" onLeads={vi.fn()} onInbox={onInbox} onAnalytics={vi.fn()}
        onTasks={vi.fn()} onMore={vi.fn()} canManageTasks={false} />,
    );

    const nav = screen.getByRole('navigation', { name: 'Primary' });
    expect(within(nav).getByRole('button', { name: 'Inbox' })).toHaveAttribute('aria-current', 'true');
    expect(within(nav).getByRole('button', { name: 'Leads' })).toHaveAttribute('aria-current', 'false');
    expect(within(nav).queryByRole('button', { name: 'Tasks' })).not.toBeInTheDocument();
    fireEvent.click(within(nav).getByRole('button', { name: 'Inbox' }));
    expect(onInbox).toHaveBeenCalledTimes(1);
  });

  it('lists every section in the order given and selects one', () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    render(
      <ThemeProvider>
        <MobileSectionMenu
          items={[
            { view: 'overview', label: 'Home' },
            { view: 'assistant', label: 'Assistant' },
            { view: 'settings', label: 'Settings' },
          ]}
          activeView="assistant"
          onSelect={onSelect}
          onClose={onClose}
          userName="Asha Rao"
          organizationName="Lotus Banquets"
          onChangePassword={vi.fn()}
          onSignOut={vi.fn()}
        />
      </ThemeProvider>,
    );

    const sections = screen.getByRole('navigation', { name: 'All sections' });
    expect(within(sections).getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Home',
      'Assistant',
      'Settings',
    ]);
    expect(within(sections).getByRole('button', { name: 'Assistant' })).toHaveAttribute('aria-current', 'true');

    fireEvent.click(within(sections).getByRole('button', { name: 'Settings' }));
    expect(onSelect).toHaveBeenCalledWith('settings');
    expect(onClose).toHaveBeenCalled();
    expect(screen.getAllByRole('button', { name: 'Close menu' }).length).toBeGreaterThan(0);
  });
});
