import React, { lazy, Suspense } from 'react';
import BrandLoader from '../components/BrandLoader';
import { ScheduleSettings } from '../components/LeadStudio';
import { GoogleCalendarIntegrationCard } from '../components/google-calendar/GoogleCalendarIntegrationCard';
import { useAuth } from '../auth/AuthContext';
import { Icon, type IconName } from '../crm/ui/icons';
import { Section } from '../crm/ui/primitives';
import { useFeature } from '../lib/features';
import { hasPermission, PERMISSIONS } from '../lib/permissions';

const VenueCalendar = lazy(() => import('../components/venue/VenueCalendar'));

/** What the Google Calendar connection does once it is on, in three lines. */
const HOW_IT_WORKS: { icon: IconName; title: string; body: string }[] = [
  {
    icon: 'refresh',
    title: 'Real-time push sync',
    body: 'Changes in Google Calendar trigger instant incremental synchronization via webhooks.',
  },
  {
    icon: 'sparkles',
    title: 'Smart classification',
    body: 'Events are matched to leads automatically. Personal events never receive customer reminders.',
  },
  {
    icon: 'bell',
    title: 'Automated WhatsApp reminders',
    body: 'Scheduled WhatsApp alerts go out before confirmed meetings, so consultations are not missed.',
  },
];

const CalendarPage: React.FC<{onOpen?:(id:string)=>void}> = ({onOpen}) => {
  const { permissions } = useAuth();
  const venueAllowed = useFeature('venue_bookings');
  const canViewBookings = venueAllowed && hasPermission(permissions, PERMISSIONS.CONVERSATIONS_READ_ALL)
    && hasPermission(permissions, PERMISSIONS.INVOICES_READ);
  return (
    <div className="mx-auto w-full max-w-4xl px-4 xl:max-w-5xl py-5 sm:px-6 sm:py-6 lg:px-8">
      {/* Page title & overview */}
      <header>
        <h1 className="text-title font-semibold tracking-[-0.01em] text-fg">Calendar &amp; schedule</h1>
        <p className="mt-1 max-w-2xl text-dense text-fg-muted">
          Manage your connected Google Calendars, monitor two-way sync, and configure automated WhatsApp meeting reminders and handset alarms.
        </p>
      </header>

      <div className="mt-5 grid gap-5">
        {canViewBookings && (
          <Suspense
            fallback={
              <div className="min-h-64 rounded-panel border border-line bg-surface">
                <BrandLoader label="Loading venue bookings…" />
              </div>
            }
          >
            <VenueCalendar />
          </Suspense>
        )}

        {/* Primary integration card */}
        <GoogleCalendarIntegrationCard />
        {hasPermission(permissions, PERMISSIONS.CRM_TASKS_MANAGE) && <ScheduleSettings onOpen={onOpen} />}

        {/* How sync works */}
        <Section title="How calendar sync works">
          <ul className="divide-y divide-line">
            {HOW_IT_WORKS.map((item) => (
              <li key={item.title} className="flex items-start gap-3 px-4 py-3">
                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-ctl bg-surface-sunken text-fg-muted ring-1 ring-inset ring-line">
                  <Icon name={item.icon} size={14} />
                </span>
                <div className="min-w-0">
                  <h3 className="text-dense font-medium text-fg">{item.title}</h3>
                  <p className="mt-0.5 text-dense text-fg-muted">{item.body}</p>
                </div>
              </li>
            ))}
          </ul>
        </Section>
      </div>
    </div>
  );
};

export default CalendarPage;
