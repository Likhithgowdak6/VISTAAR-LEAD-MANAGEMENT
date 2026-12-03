import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { hapticSelection } from '../../lib/haptics';
import { pushBackLayer, removeBackLayer, type BackLayer } from '../../lib/mobile-back-stack';
import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
import { Button } from '../../crm/ui/primitives';

/**
 * The option picker for every `<select>` in the app, on phone-sized screens: the CRM's menu
 * surface rising from the bottom edge, in the same tokens as the rest of the app.
 *
 * WHY A HOST INSTEAD OF A <Select> COMPONENT. The app has ~30 native selects across 19 files,
 * each controlled by React with its own onChange, and the tests drive them as real comboboxes.
 * Replacing them all would touch every form and every test for a purely visual change. Instead
 * this listens at the document for a tap on a select, keeps the browser's own picker from opening
 * (on Android that is a dated Material dialog that ignores the app's theme), and shows this sheet.
 * Choosing a row writes the value back INTO THE REAL SELECT and fires the same `change` event a
 * native pick would, so every component's onChange runs exactly as before.
 *
 * Desktop widths, keyboard use and jsdom are untouched: the sheet only takes over a pointer or
 * touch tap while the mobile layout is showing, so the native control remains the source of
 * truth everywhere else.
 */

const MOBILE_QUERY = '(max-width: 1023.98px)';
/** A touch that travels further than this was a scroll, not a tap. */
const TAP_SLOP_PX = 10;

interface SheetOption {
  value: string;
  label: string;
  disabled: boolean;
  group: string | null;
}

interface SheetState {
  select: HTMLSelectElement;
  title: string;
  options: SheetOption[];
  value: string;
}

const isEligible = (target: EventTarget | null): HTMLSelectElement | null => {
  if (!(target instanceof HTMLSelectElement)) return null;
  if (target.disabled || target.multiple || target.size > 1) return null;
  if (typeof window.matchMedia !== 'function' || !window.matchMedia(MOBILE_QUERY).matches) {
    return null;
  }
  return target;
};

const titleFor = (select: HTMLSelectElement): string => {
  const fromLabel = select.labels?.[0]?.textContent ?? '';
  const raw = fromLabel || select.getAttribute('aria-label') || select.title || 'Choose an option';
  return raw.replace(/\(optional\)/i, '').replace(/\s+/g, ' ').trim();
};

const readOptions = (select: HTMLSelectElement): SheetOption[] =>
  Array.from(select.options).map((option) => ({
    value: option.value,
    label: option.textContent?.trim() || option.value,
    disabled: option.disabled,
    group: option.parentElement instanceof HTMLOptGroupElement ? option.parentElement.label : null,
  }));

/** Sets a React-controlled select the way a real pick does, so its onChange fires. */
const commitValue = (select: HTMLSelectElement, value: string) => {
  if (select.value === value) return;
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
  setter?.call(select, value);
  select.dispatchEvent(new Event('input', { bubbles: true }));
  select.dispatchEvent(new Event('change', { bubbles: true }));
};

const SelectSheetHost = () => {
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const layerRef = useRef<BackLayer | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const selectedRef = useRef<HTMLButtonElement | null>(null);

  const open = useCallback((select: HTMLSelectElement) => {
    select.blur();
    void hapticSelection();
    setSheet({
      select,
      title: titleFor(select),
      options: readOptions(select),
      value: select.value,
    });
  }, []);

  const close = useCallback(() => {
    setSheet(null);
  }, []);

  // Take over taps on selects. Capture phase, so this runs before the browser opens its picker.
  useEffect(() => {
    const onTouchStart = (event: TouchEvent) => {
      if (!isEligible(event.target)) return;
      const touch = event.touches[0];
      touchStartRef.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
    };

    const onTouchEnd = (event: TouchEvent) => {
      const select = isEligible(event.target);
      if (!select) return;
      const start = touchStartRef.current;
      const touch = event.changedTouches[0];
      touchStartRef.current = null;
      if (start && touch) {
        const moved = Math.hypot(touch.clientX - start.x, touch.clientY - start.y);
        if (moved > TAP_SLOP_PX) return; // a scroll that happened to start on a select
      }
      // Cancelling touchend suppresses the synthesized mousedown/click, which is what would
      // otherwise open the native picker.
      event.preventDefault();
      open(select);
    };

    const onMouseDown = (event: MouseEvent) => {
      const select = isEligible(event.target);
      if (!select) return;
      event.preventDefault();
      open(select);
    };

    document.addEventListener('touchstart', onTouchStart, { capture: true, passive: true });
    document.addEventListener('touchend', onTouchEnd, { capture: true, passive: false });
    document.addEventListener('mousedown', onMouseDown, { capture: true });
    return () => {
      document.removeEventListener('touchstart', onTouchStart, { capture: true });
      document.removeEventListener('touchend', onTouchEnd, { capture: true });
      document.removeEventListener('mousedown', onMouseDown, { capture: true });
    };
  }, [open]);

  // While open: Android back and Escape close it, and the chosen row starts in view.
  useEffect(() => {
    if (!sheet) return undefined;
    const layer = pushBackLayer(() => {
      layerRef.current = null;
      setSheet(null);
    });
    layerRef.current = layer;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSheet(null);
    };
    document.addEventListener('keydown', onKey);
    selectedRef.current?.scrollIntoView({ block: 'center' });
    return () => {
      document.removeEventListener('keydown', onKey);
      removeBackLayer(layerRef.current);
      layerRef.current = null;
    };
  }, [sheet]);

  if (!sheet) return null;

  const choose = (option: SheetOption) => {
    if (option.disabled) return;
    void hapticSelection();
    commitValue(sheet.select, option.value);
    close();
    sheet.select.focus({ preventScroll: true });
  };

  return createPortal(
    <div className="crm fixed inset-0 z-[var(--z-toast)] flex items-end bg-transparent" onClick={close} role="presentation">
      {/* The backdrop is its own layer so it can fade while the sheet rises; a tap on it bubbles
          to the root above and closes, as before. */}
      <div aria-hidden="true" className="anim-fade absolute inset-0 bg-overlay" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={sheet.title}
        onClick={(event) => event.stopPropagation()}
        className="anim-sheet-up relative flex max-h-[78dvh] w-full flex-col rounded-t-[var(--r-xl)] border border-b-0 border-line bg-surface-raised pb-[calc(0.5rem+env(safe-area-inset-bottom))] shadow-[var(--shadow-3)]"
      >
        <div aria-hidden="true" className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-line-strong" />

        <div className="flex shrink-0 items-center gap-3 border-b border-line py-1.5 pl-4 pr-2">
          <p className="min-w-0 flex-1 truncate text-heading font-semibold text-fg">{sheet.title}</p>
          <Button variant="ghost" size="lg" onClick={close} className="shrink-0">
            Cancel
          </Button>
        </div>

        <div className="min-h-0 overflow-y-auto overscroll-contain px-2 py-1.5">
          <div role="listbox" aria-label={sheet.title}>
            {sheet.options.map((option, index) => {
              const selected = option.value === sheet.value;
              const startsGroup =
                option.group !== null &&
                (index === 0 || sheet.options[index - 1].group !== option.group);
              const header =
                startsGroup ? (
                  <p
                    key={`group-${option.group}`}
                    className="px-3 pb-1 pt-3 text-meta font-medium text-fg-subtle"
                  >
                    {option.group}
                  </p>
                ) : null;
              return (
                <div key={`${option.value}-${index}`}>
                  {header}
                  <button
                    ref={selected ? selectedRef : undefined}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    disabled={option.disabled}
                    onClick={() => choose(option)}
                    className={cx(
                      'flex h-12 w-full items-center gap-3 rounded-ctl px-3 text-left text-body transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50',
                      selected
                        ? 'bg-brand-soft font-medium text-brand-fg'
                        : 'text-fg hover:bg-surface-hover active:bg-surface-active',
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">{option.label}</span>
                    {selected ? <Icon name="check" size={18} className="shrink-0 text-brand" /> : null}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default SelectSheetHost;
