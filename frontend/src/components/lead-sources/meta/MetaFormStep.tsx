import {
  choiceRowClass,
  choiceRowIdleClass,
  choiceRowSelectedClass,
  SkeletonRows,
} from '../../../crm/lead-sources/ui';
import { cx } from '../../../crm/ui/cx';
import { Icon } from '../../../crm/ui/icons';
import { Button, EmptyState, ErrorState, Pill } from '../../../crm/ui/primitives';
import { type MetaLeadFormSummary } from './meta-wizard-types';

type Props = {
  loading: boolean;
  pageName: string;
  forms: readonly MetaLeadFormSummary[];
  selectedFormId: string | null;
  /** Forms on this page that already have a lead source. Each form can be connected once. */
  connectedFormIds: readonly (string | null)[];
  error: string | null;
  onSelect: (form: MetaLeadFormSummary) => void;
  onRetry: () => void;
};

/** Step 3. One lead form. Archived ones are shown but called out, not hidden. */
const MetaFormStep = ({
  loading,
  pageName,
  forms,
  selectedFormId,
  connectedFormIds,
  error,
  onSelect,
  onRetry,
}: Props) => {
  if (loading) {
    return <SkeletonRows label="Loading lead forms…" />;
  }

  if (error) {
    return <ErrorState message={error} onRetry={onRetry} />;
  }

  if (forms.length === 0) {
    return (
      <EmptyState
        compact
        icon="form"
        title={`No lead forms on ${pageName}`}
        body="Create an instant form for this page in Meta Business Suite, then come back and check again."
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
        <h3 className="text-body font-semibold text-fg">Choose a lead form</h3>
        <p className="tnum mt-0.5 text-dense text-fg-muted">
          {forms.length} form{forms.length === 1 ? '' : 's'} on{' '}
          <span className="font-medium text-fg">{pageName}</span>.
        </p>
      </div>

      <ul className="grid grid-cols-1 gap-2">
        {forms.map((form) => {
          const selected = form.id === selectedFormId;
          const connected = connectedFormIds.includes(form.id);
          const archived = Boolean(form.status) && form.status !== 'ACTIVE';

          return (
            <li key={form.id}>
              <button
                type="button"
                aria-pressed={selected}
                onClick={() => onSelect(form)}
                disabled={connected}
                className={cx(
                  choiceRowClass,
                  selected ? choiceRowSelectedClass : choiceRowIdleClass,
                  connected && 'cursor-not-allowed opacity-70',
                )}
              >
                <Icon name="form" size={16} className="shrink-0 text-fg-subtle" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-dense font-medium text-fg">
                    {form.name ?? form.id}
                  </span>
                  <span className="block font-code text-caption text-fg-subtle">{form.id}</span>
                </span>
                {/* An archived form collects nothing new. Selectable anyway — it is a legitimate
                    choice when backfilling old leads — but never silently. */}
                {archived ? <Pill icon="archive">{form.status?.toLowerCase()}</Pill> : null}
                {connected ? (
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
    </div>
  );
};

export default MetaFormStep;
