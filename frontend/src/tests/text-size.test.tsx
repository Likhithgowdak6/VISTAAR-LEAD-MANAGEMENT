import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import MobileSectionMenu from '../components/MobileSectionMenu';
import { initTextSize, setTextSize } from '../lib/textSize';

const root = document.documentElement;

afterEach(() => {
  act(() => setTextSize('normal'));
  localStorage.clear();
});

describe('text size', () => {
  it('marks the page and remembers the choice for the next visit', () => {
    setTextSize('larger');
    expect(root.dataset.textSize).toBe('larger');

    delete root.dataset.textSize;
    initTextSize();
    expect(root.dataset.textSize).toBe('larger');
  });

  it('goes back to the ordinary size, leaving nothing on the page', () => {
    setTextSize('large');
    setTextSize('normal');
    expect(root.dataset.textSize).toBeUndefined();
  });

  it('ignores a saved value it does not know', () => {
    localStorage.setItem('aiware-text-size', 'gigantic');
    initTextSize();
    expect(root.dataset.textSize).toBeUndefined();
  });

  it('is offered in the phone menu, which shows the current choice', () => {
    render(
      <MobileSectionMenu items={[]} activeView="leads" onSelect={() => {}} onClose={() => {}}
        onChangePassword={() => {}} onSignOut={() => {}} />,
    );
    expect(screen.getByRole('button', { name: 'Normal' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Extra large' }));

    expect(root.dataset.textSize).toBe('larger');
    expect(screen.getByRole('button', { name: 'Extra large' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Normal' })).toHaveAttribute('aria-pressed', 'false');
  });
});
