import { type ReactNode } from 'react';
import ThemeToggle from '../ThemeToggle';
import { hapticSelection } from '../../lib/haptics';
import { Icon } from '../../crm/ui/icons';

interface Props {
  /** Shown when there is somewhere to go back TO. Omit at a root tab. */
  onBack?: () => void;
  /** What the back control returns to, named for screen readers: "Back to inbox". */
  backLabel?: string;
  title: ReactNode;
  /** A second line under the title - the lead's number, a source's state. */
  subtitle?: ReactNode;
  /** Up to two controls. More than that belongs in the screen, not the bar. */
  actions?: ReactNode;
  /**
   * Render the title as the screen's `<h1>` rather than a paragraph.
   */
  asHeading?: boolean;
}

/**
 * The top bar every mobile screen uses: the desktop CRM's topbar on a phone. A flat surface
 * with a hairline under it, the screen's title (and an optional second line), a back control
 * on child views, and the screen's own actions plus the theme toggle as 40px icon buttons.
 *
 * Styled by the `.m-appbar*` rules in index.css. `.crm` is on the root because the shell does
 * not always wrap the phone layout in one, and the bar's colours come from the CRM tokens.
 */
const MobileAppBar = ({ onBack, backLabel, title, subtitle, actions, asHeading }: Props) => (
  <header className={`crm m-appbar ${onBack ? '' : 'm-appbar-root'}`}>
    {onBack ? (
      <button
        type="button"
        onClick={() => {
          hapticSelection();
          onBack();
        }}
        aria-label={backLabel ?? 'Go back'}
        className="m-appbar-action"
      >
        <Icon name="chevronLeft" size={22} />
      </button>
    ) : null}

    <div className="min-w-0 flex-1">
      {onBack && asHeading ? (
        <h1 className="m-appbar-title">{title}</h1>
      ) : (
        <p className="m-appbar-title">{title}</p>
      )}
      {subtitle ? <p className="m-appbar-subtitle">{subtitle}</p> : null}
    </div>

    <div className="m-appbar-group">
      {actions}
      <ThemeToggle className="m-appbar-toggle" />
    </div>
  </header>
);

export default MobileAppBar;
