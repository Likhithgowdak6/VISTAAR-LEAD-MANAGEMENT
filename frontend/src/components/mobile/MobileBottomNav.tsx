import { hapticSelection } from '../../lib/haptics';
import { Icon, type IconName } from '../../crm/ui/icons';

export type BottomNavKey = 'leads' | 'inbox' | 'analytics' | 'tasks' | 'more';

interface Props {
  active: BottomNavKey;
  onLeads: () => void;
  onInbox: () => void;
  onAnalytics?: () => void;
  onTasks?: () => void;
  onMore: () => void;
  canManageTasks?: boolean;
}

/** One tab: the rail's icon over a caption, with the brand-soft pill when it is current. */
const TabContent = ({ icon, label }: { icon: IconName; label: string }) => (
  <>
    <span className="m-bottomnav-icon">
      <Icon name={icon} size={20} />
    </span>
    <span className="m-bottomnav-label">{label}</span>
  </>
);

/**
 * The phone's primary navigation: the desktop rail translated to the bottom edge. A flat
 * surface with a hairline above, equal-width tabs (icon over caption), and the current tab
 * marked the way the rail marks it - brand colour with a brand-soft pill behind the icon.
 * Haptic feedback on tap, and safe-area padding for Android gesture navigation.
 *
 * Styled by the `.m-bottomnav*` rules in index.css; `.m-nav-clearance` there is sized to match.
 */
const MobileBottomNav = ({
  active,
  onLeads,
  onInbox,
  onAnalytics,
  onTasks,
  onMore,
  canManageTasks = true,
}: Props) => {
  const handleNav = (action?: () => void) => {
    if (action) {
      void hapticSelection();
      action();
    }
  };

  return (
    <nav aria-label="Primary" className="crm m-bottomnav fixed inset-x-0 bottom-0 z-40 flex items-stretch lg:hidden">
      {/* 1. Leads */}
      <button
        type="button"
        onClick={() => handleNav(onLeads)}
        aria-current={active === 'leads'}
        className="m-bottomnav-item"
      >
        <TabContent icon="users" label="Leads" />
      </button>

      {/* 2. Inbox */}
      <button
        type="button"
        onClick={() => handleNav(onInbox)}
        aria-current={active === 'inbox'}
        className="m-bottomnav-item"
      >
        <TabContent icon="inbox" label="Inbox" />
      </button>

      {/* 3. Analytics */}
      {onAnalytics ? (
        <button
          type="button"
          onClick={() => handleNav(onAnalytics)}
          aria-current={active === 'analytics'}
          className="m-bottomnav-item"
        >
          <TabContent icon="chart" label="Analytics" />
        </button>
      ) : null}

      {/* 4. Tasks (if permitted) */}
      {canManageTasks && onTasks ? (
        <button
          type="button"
          onClick={() => handleNav(onTasks)}
          aria-current={active === 'tasks'}
          className="m-bottomnav-item"
        >
          <TabContent icon="tasks" label="Tasks" />
        </button>
      ) : null}

      {/* 5. More */}
      <button
        type="button"
        onClick={() => handleNav(onMore)}
        aria-current={active === 'more'}
        aria-haspopup="dialog"
        className="m-bottomnav-item"
      >
        <TabContent icon="moreH" label="More" />
      </button>
    </nav>
  );
};

export default MobileBottomNav;
