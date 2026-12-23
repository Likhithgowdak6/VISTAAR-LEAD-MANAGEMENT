import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

import { useMobileBackLayer } from '../hooks/useMobileBackLayer';
import { getInitials } from '../lib/format';
import ThemeToggle from './ThemeToggle';
import { cx } from '../crm/ui/cx';
import { Icon, type IconName } from '../crm/ui/icons';
import { IconButton } from '../crm/ui/primitives';
import { NAV_GROUPS, workspaceDestinations } from '../crm/workspace/navigation';
import { TEXT_SIZES, useTextSize } from '../lib/textSize';

/** Everything inside the sheet a Tab can land on. Queried live - the list changes with role. */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface MobileNavItem<TView extends string = string> {
  view: TView;
  label: string;
}

interface Props<TView extends string> {
  /** Already filtered by permission upstream - this component does not decide who sees what. */
  items: readonly MobileNavItem<TView>[];
  activeView: TView;
  onSelect: (view: TView) => void;
  /** Controlled: the bottom bar's More tab owns the open state now. */
  onClose: () => void;
  userName?: string | null;
  organizationName?: string | null;
  onChangePassword: () => void;
  onSignOut: () => void;
}

/**
 * The phone's way into every section, and into the account controls.
 *
 * WHY THIS EXISTS. The masthead nav is a single scrolling strip of nine letterspaced labels. It
 * needs about 790px; a 360px phone shows four of them and hides Lead sources, Knowledge and
 * Settings behind a sideways scroll nobody discovers. The account row above it - the
 * avatar, Password, Sign out - costs a second line for controls used once a week. Together they
 * took a sixth of the screen before a single lead was visible.
 *
 * So on a phone the bottom bar carries the two sections used all day, and everything else -
 * the other seven, plus the password change and sign-out - lives in here. Desktop
 * keeps the full masthead strip exactly as it was and never renders this.
 *
 * CONTROLLED, NOT SELF-OPENING. It used to own both a trigger button and its open state, which
 * made sense when the trigger sat in the masthead. The trigger is now the More tab in the
 * bottom bar, so the shell owns `open` and this renders only while it is true - one component
 * with one job, and no second button competing with the tab that opens it.
 *
 * The sheet registers a back layer, so the phone's back gesture closes it rather than leaving
 * the app - the same rule every other dismissible thing in the app now follows.
 */
const MobileSectionMenu = <TView extends string>({
  items,
  activeView,
  onSelect,
  onClose,
  userName,
  organizationName,
  onChangePassword,
  onSignOut,
}: Props<TView>) => {
  const close = onClose;
  const [textSize, setTextSize] = useTextSize();
  const sheetRef = useRef<HTMLDivElement>(null);

  useMobileBackLayer({ active: true, onBack: close });

  /**
   * MAKING `aria-modal="true"` TRUE.
   *
   * The sheet declared itself a modal dialog but did none of what that promises: focus stayed
   * on whatever was behind it, Tab walked the inbox underneath, Escape did nothing, and
   * closing left focus nowhere. For a keyboard or screen-reader user that is a dialog in name
   * only - worse than no role at all, because the role tells assistive tech the rest of the
   * page is inert when it is not.
   *
   * Mounted only while open, so the whole effect is the open/close lifecycle.
   */
  useEffect(() => {
    const sheet = sheetRef.current;
    if (!sheet) {
      return;
    }

    // Remembered before focus moves, so it can go back exactly where it came from - the More
    // tab - rather than to the top of the document.
    const previouslyFocused = document.activeElement as HTMLElement | null;

    // The panel itself takes focus rather than the first section: landing on "Reminders" would
    // read as if that row were selected, and the sheet's own label is the useful announcement.
    sheet.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }

      if (event.key !== 'Tab') {
        return;
      }

      const focusable = [...sheet.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (element) => element.offsetParent !== null,
      );

      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;

      // Wrap at both ends, and treat "focus is on the panel itself" as being before the first
      // item so the very first Tab goes inward rather than escaping to the page behind.
      if (event.shiftKey && (active === first || active === sheet)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      // Guard the restore: the element can be gone if closing unmounted it.
      if (previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus();
      }
    };
  }, [close]);

  const choose = (view: TView) => {
    onSelect(view);
    close();
  };

  // The desktop rail's grouping (daily work, intelligence, workspace admin), read from the shared
  // destination list by view. Runs of consecutive items form a group, so the order of `items`
  // is kept exactly; a view the list does not know stays with its neighbours.
  const sections: { id: string; label: string | null; entries: { item: MobileNavItem<TView>; icon: IconName }[] }[] = [];
  for (const item of items) {
    const destination = workspaceDestinations.find(({ view }) => view === item.view);
    const groupId = destination?.group ?? sections[sections.length - 1]?.id ?? 'work';
    const entry = { item, icon: destination?.icon ?? ('circle' as IconName) };
    const current = sections[sections.length - 1];
    if (current && current.id === groupId) {
      current.entries.push(entry);
    } else {
      const label = NAV_GROUPS.find(({ id }) => id === groupId)?.label ?? null;
      sections.push({ id: groupId, label, entries: [entry] });
    }
  }

  return (
    <>
      {/* PORTALLED TO THE BODY, and it has to be. The trigger lives inside the masthead, which
          carries `backdrop-blur` - and an element with a backdrop-filter becomes the containing
          block for any `position: fixed` descendant. Rendered in place, `fixed inset-0` resolved
          against the 65px header instead of the viewport: the sheet appeared pinned under the
          wordmark with no backdrop and no visible section list. */}
      {createPortal(
        <div className="crm fixed inset-0 z-50 flex flex-col justify-end bg-transparent lg:hidden">
          {/* Tapping away closes, which is the gesture people try before the back swipe. */}
          <button
            type="button"
            aria-label="Close menu"
            onClick={close}
            className="anim-fade absolute inset-0 bg-overlay"
          />

          {/* max-h + scroll so nine sections plus the account block still fit a 320px-tall
              landscape phone rather than running off the bottom. */}
          <div
            ref={sheetRef}
            role="dialog"
            aria-modal="true"
            aria-label="Sections"
            // -1 so the panel can hold focus on open without becoming a Tab stop of its own.
            tabIndex={-1}
            className="m-sheet-panel anim-sheet-up relative max-h-[85dvh] overflow-y-auto overscroll-contain rounded-t-[var(--r-xl)] border border-b-0 pb-[calc(0.5rem+env(safe-area-inset-bottom))] shadow-[var(--shadow-3)] focus:outline-none focus-visible:outline-none"
          >
            <div className="m-sheet-header sticky top-0 z-10">
              {/* Drag handle: the affordance that says this panel came up from the bottom. */}
              <div aria-hidden="true" className="flex justify-center pb-1 pt-2">
                <span className="h-1 w-9 rounded-full bg-line-strong" />
              </div>

              <div className="flex items-center gap-3 pb-2.5 pl-4 pr-2 pt-1">
                {/* The initials moved here with the rest of the account block when the masthead
                    trigger gave way to the bottom bar - this sheet is now the only place on a
                    phone that answers "who am I signed in as". */}
                <span
                  aria-hidden="true"
                  className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand-soft text-meta font-semibold text-brand-fg"
                >
                  {getInitials(userName)}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body font-semibold text-fg">
                    {userName ?? 'Signed in'}
                  </p>
                  {organizationName ? (
                    <p className="truncate text-meta text-fg-subtle">
                      {organizationName}
                    </p>
                  ) : null}
                </div>
                <IconButton icon="x" label="Close menu" size="lg" onClick={close} />
              </div>
            </div>

            <nav aria-label="All sections" className="px-2 pb-1 pt-1">
              {sections.map((section, index) => (
                <div
                  key={`${section.id}-${index}`}
                  className={cx(index > 0 && 'mt-1 border-t border-line pt-1')}
                >
                  {section.label ? (
                    <p className="px-3 pb-1 pt-2 text-meta font-medium text-fg-subtle">{section.label}</p>
                  ) : null}
                  {section.entries.map(({ item, icon }) => {
                    const isActive = item.view === activeView;

                    return (
                      <button
                        key={item.view}
                        type="button"
                        onClick={() => choose(item.view)}
                        aria-current={isActive}
                        className={cx(
                          'flex h-12 w-full items-center gap-3 rounded-ctl px-3 text-left text-body',
                          isActive ? 'm-sheet-item-active' : 'm-sheet-item',
                        )}
                      >
                        <Icon name={icon} size={18} />
                        <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </nav>

            <div className="mx-2 border-t border-line pt-1">
              <div role="group" aria-label="Text size" className="flex items-center gap-2 px-3 pb-1 pt-2">
                <span aria-hidden="true" className="shrink-0 text-body text-fg">Text size</span>
                <span className="ml-auto grid grid-cols-3 gap-1.5">
                  {TEXT_SIZES.map(({ value, label }, index) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={textSize === value}
                      aria-label={label}
                      onClick={() => setTextSize(value)}
                      className={cx(
                        'grid h-11 w-14 place-items-center rounded-ctl border font-semibold',
                        ['text-dense', 'text-heading', 'text-title'][index],
                        textSize === value ? 'border-brand-solid bg-brand-soft text-brand-fg' : 'border-line text-fg-muted',
                      )}
                    >
                      A
                    </button>
                  ))}
                </span>
              </div>
              <ThemeToggle showLabel className="m-sheet-item m-sheet-toggle" />
              <button
                type="button"
                onClick={() => {
                  close();
                  onChangePassword();
                }}
                className="m-sheet-item flex h-12 w-full items-center gap-3 rounded-ctl px-3 text-left text-body"
              >
                <Icon name="key" size={18} />
                <span className="min-w-0 flex-1 truncate">Change password</span>
              </button>
              <button
                type="button"
                onClick={onSignOut}
                className="flex h-12 w-full items-center gap-3 rounded-ctl px-3 text-left text-body font-medium text-negative transition-colors duration-150 hover:bg-negative-soft active:bg-negative-soft"
              >
                <Icon name="logOut" size={18} className="shrink-0" />
                <span className="min-w-0 flex-1 truncate">Sign out</span>
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
};

export default MobileSectionMenu;
