import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import AdminLoginPage from '../pages/AdminLoginPage';
import { parseRoute } from '../components/platform/routing';
import { apiFetch } from '../api/client';

const { acceptSession } = vi.hoisted(() => ({ acceptSession: vi.fn() }));
vi.mock('../api/client', () => ({ apiFetch: vi.fn() }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ acceptSession }) }));
vi.mock('../components/ThemeToggle', () => ({ ThemeToggle: () => null }));

it('submits the admin alias and accepts the authenticated session', async () => {
  const session = { data: { accessToken: 'fixture-token' } };
  vi.mocked(apiFetch).mockResolvedValue(session);
  render(<AdminLoginPage />);
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'admin' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'operator-test-password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in to Admin' }));
  await waitFor(() => expect(acceptSession).toHaveBeenCalledWith(session));
  expect(apiFetch).toHaveBeenCalledWith('/platform/login', {
    method: 'POST', body: { username: 'ADMIN', password: 'operator-test-password' },
  });
});

it.each(['/admin', '/platform'])('keeps filters and workspace links under %s', (base) => {
  const route = parseRoute({ pathname: base + '/workspaces/studio', search: '?view=team', hash: '#features' });
  expect(route).toMatchObject({ section: 'workspace', id: 'studio', hash: 'features' });
  expect(route.params.get('view')).toBe('team');
});
