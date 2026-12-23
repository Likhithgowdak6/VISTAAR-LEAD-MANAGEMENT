import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ScreenErrorBoundary from '../components/ScreenErrorBoundary';

let failure: Error | null = null;
const Screen = () => {
  if (failure) throw failure;
  return <p>Calendar entries</p>;
};
const show = () => render(<><nav>Sections</nav><ScreenErrorBoundary title="Calendar"><Screen /></ScreenErrorBoundary></>);

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { failure = null; vi.restoreAllMocks(); });

describe('ScreenErrorBoundary', () => {
  it('keeps the rest of the app and brings the screen back on Try again', () => {
    failure = new Error('Cannot read properties of undefined');
    show();
    expect(screen.getByText('Sections')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Calendar could not be shown');

    failure = null;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('Calendar entries')).toBeInTheDocument();
  });

  it.each([
    'Failed to fetch dynamically imported module: https://example.test/assets/Calendar-1.js',
    'error loading dynamically imported module',
    'Importing a module script failed.',
  ])('offers only a reload when the app was updated under an open tab (%s)', (message) => {
    failure = new TypeError(message);
    show();
    expect(screen.getByRole('alert')).toHaveTextContent('This page needs a refresh');
    expect(screen.getByRole('button', { name: 'Reload the app' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });
});
