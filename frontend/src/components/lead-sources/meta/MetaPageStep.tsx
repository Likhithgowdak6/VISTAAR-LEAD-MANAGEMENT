import {
  choiceRowClass,
  choiceRowIdleClass,
  choiceRowSelectedClass,
  SkeletonRows,
  TOUCH,
} from '../../../crm/lead-sources/ui';
import { cx } from '../../../crm/ui/cx';
import { Icon } from '../../../crm/ui/icons';
import { Avatar, Button, EmptyState, ErrorState, Pill } from '../../../crm/ui/primitives';
import { type MetaConnectedPage } from './meta-wizard-types';

type Props = {
  loading: boolean;
  pages: readonly MetaConnectedPage[];
  selectedPageId: string | null;
  /** Pages that already have a form connected. Still selectable: a page can have several. */
  connectedPageIds: readonly (string | null)[];
  error: string | null;
  onSelect: (page: MetaConnectedPage) => void;
  onRetry: () => void;
  /** Back to the Facebook sign-in, which is where pages are granted. */
  onAddPages: () => void;
};

/** Step 2. Which page's leads should reach the CRM. One at a time; the last step offers another. */
const MetaPageStep = ({
  loading,
  pages,
  selectedPageId,
  connectedPageIds,
  error,
  onSelect,
  onRetry,
  onAddPages,
}: Props) => {
  if (loading) {
    return <SkeletonRows label="Loading your Facebook pages…" avatar />;
  }

  if (error) {
    return <ErrorState message={error} onRetry={onRetry} />;
  }

  if (pages.length === 0) {
    return (
      // Almost never a bug in this app: the signed-in account has no page role, or the Meta
      // app has not been granted access to it. Saying so beats "no results".
      <EmptyState
        compact
        icon="building"
        title="No pages on this Facebook account"
        body="The account you signed in with doesn’t manage any pages Aiware Os can see. Sign in with the account that admins your page, or ask for a page role on it."
        actions={
          <Button icon="refresh" onClick={onRetry}>
            Check again
          </Button>
        }
      />
    );
  }

  return (
    <div className="space-y-3">
      <div>
        <h3 className="text-body font-semibold text-fg">Choose a page</h3>
        <p className="tnum mt-0.5 text-dense text-fg-muted">
          {pages.length} page{pages.length === 1 ? '' : 's'} on this account. Start with one; you
          can connect the next page right after.
        </p>
      </div>

      <ul className="grid grid-cols-1 gap-2">
        {pages.map((page) => {
          const selected = page.id === selectedPageId;

          return (
            <li key={page.id}>
              <button
                type="button"
                aria-pressed={selected}
                onClick={() => onSelect(page)}
                className={cx(choiceRowClass, selected ? choiceRowSelectedClass : choiceRowIdleClass)}
              >
                <Avatar name={page.name ?? page.id} src={page.pictureUrl} size={32} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-dense font-medium text-fg">
                    {page.name ?? page.id}
                  </span>
                  <span className="block font-code text-caption text-fg-subtle">{page.id}</span>
                </span>
                {connectedPageIds.includes(page.id) ? (
                  <Pill tone="positive" icon="check">
                    Connected
                  </Pill>
                ) : null}
                {selected ? (
                  <Icon name="checkCircle" size={16} className="shrink-0 text-brand" />
                ) : (
                  <Icon name="chevronRight" size={16} className="shrink-0 text-fg-subtle" />
                )}
              </button>
            </li>
          );
        })}
      </ul>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 basis-56 text-dense text-fg-muted">
          Page missing? Reconnect Facebook and tick every page you want to use.
        </p>
        <Button onClick={onAddPages} className={TOUCH}>
          Reconnect Facebook
        </Button>
      </div>
    </div>
  );
};

export default MetaPageStep;
