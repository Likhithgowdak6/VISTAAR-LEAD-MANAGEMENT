import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { workspaceDestinations } from '../crm/workspace/navigation';
import { WorkspaceChrome } from '../crm/workspace/WorkspaceChrome';
import { setTextSize } from '../lib/textSize';

const noop = () => {};
const show = (mobile = false) => render(
  <WorkspaceChrome view="overview" mobile={mobile} destinations={[...workspaceDestinations]} canReadConversations={false}
    onNavigate={noop} onOpenLead={noop} onChangePassword={noop} onSignOut={noop}>
    <p>Page</p>
  </WorkspaceChrome>,
);

afterEach(() => {
  act(() => setTextSize('normal'));
  localStorage.clear();
});

describe('WorkspaceChrome', () => {
  it('lets a keyboard user skip the navigation and land in the page', () => {
    show();
    fireEvent.click(screen.getByRole('link', { name: 'Skip to content' }));
    expect(screen.getByRole('main')).toHaveFocus();
    expect(within(screen.getByRole('main')).getByText('Page')).toBeInTheDocument();
  });

  it('marks the page as the main landmark on a phone too', () => {
    show(true);
    expect(within(screen.getByRole('main')).getByText('Page')).toBeInTheDocument();
  });

  it('changes the text size from the account menu', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Account and appearance' }));
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Large' }));
    expect(document.documentElement.dataset.textSize).toBe('large');

    fireEvent.click(screen.getByRole('button', { name: 'Account and appearance' }));
    expect(screen.getByRole('menuitemcheckbox', { name: 'Large' })).toBeChecked();
  });
});
