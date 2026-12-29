/**
 * The four figures the page opens with: Leads, Qualified, Converted and Open pipeline.
 *
 * TWO CLOCKS, SAID ON THE CARDS. The first three count leads created in the selected period; Open
 * pipeline is every lead being worked right now and does not move with the date filter. A row of
 * four numbers invites being read as one period, so each card carries its own basis line.
 */
import type { AnalyticsOverview, LeadOverview as LeadOverviewData } from '../../types/analytics';

import { Icon, type IconName } from '../../crm/ui/icons';
import { Skeleton } from '../../crm/ui/primitives';
import { countValue, formatCount } from './AnalyticsFormat';
import { Card, DefinitionTip, StatValue } from './AnalyticsPrimitives';

type Metric = Exclude<keyof LeadOverviewData, 'asOf'>;

const CARDS: { key: Metric; label: string; icon: IconName; basis: string }[] = [
  { key: 'leads', label: 'Leads', icon: 'users', basis: 'Created in this period' },
  { key: 'qualified', label: 'Qualified', icon: 'target', basis: 'Of these, now in Qualified' },
  { key: 'converted', label: 'Converted', icon: 'checkCircle', basis: 'Of these, now in Won' },
  { key: 'openPipeline', label: 'Open pipeline', icon: 'kanban', basis: 'Right now, all dates' },
];

const LeadOverview = ({ overview, loading }: { overview: AnalyticsOverview | null; loading: boolean }) => (
  <section aria-label="Lead overview" aria-busy={loading}>
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {CARDS.map(({ key, label, icon, basis }) => {
        const count = overview?.leadOverview?.[key];

        return (
          <Card key={key} className="min-w-0 max-sm:p-3">
            <div data-metric={label} className="grid grid-cols-[minmax(0,1fr)_auto] items-center">
              <h2 className="flex min-w-0 items-center gap-1 text-meta font-medium text-fg-muted">
                <Icon name={icon} size={14} className="shrink-0 text-fg-subtle" />
                <span className="min-w-0 break-words">{label}</span>
              </h2>
              <DefinitionTip
                label={label}
                text={count?.definition ?? 'There is no number to show for this period yet.'}
              />
              <div className="col-span-full mt-1.5">
                {/* Not last period's number under this period's heading while the new one loads. */}
                {loading ? <Skeleton className="h-7 w-14" /> : <StatValue text={formatCount(countValue(count))} />}
                <p className="mt-1 text-meta text-fg-subtle">{basis}</p>
              </div>
            </div>
          </Card>
        );
      })}
    </div>
  </section>
);

export default LeadOverview;
