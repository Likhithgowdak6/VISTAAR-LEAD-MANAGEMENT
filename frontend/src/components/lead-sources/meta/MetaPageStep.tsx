import {
  choiceRowClass,
  choiceRowIdleClass,
  choiceRowSelectedClass,
  SkeletonRows,
} from '../../../crm/lead-sources/ui';
import { cx } from '../../../crm/ui/cx';
import { Icon } from '../../../crm/ui/icons';
import { Avatar, Button, EmptyState, ErrorState } from '../../../crm/ui/primitives';
import { type MetaConnectedPage } from './meta-wizard-types';

type Props = {
  loading: boolean;
  pages: readonly MetaConnectedPage[];
  selectedPageId: string | null;
  error: string | null;
  onSelect: (page: MetaConnectedPage) => void;
  onRetry: () => void;
};

/** Step 2. Which page's leads should reach the CRM. Exactly one. */
const MetaPageStep = ({ loading, pages, selectedPageId, error, onSelect, onRetry }: Props) => {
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
          {pages.length} page{pages.length === 1 ? '' : 's'} on this account.
        </p>
      </div>

      <ul className="grid gap-2">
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
    </div>
  );
};

export default MetaPageStep;
