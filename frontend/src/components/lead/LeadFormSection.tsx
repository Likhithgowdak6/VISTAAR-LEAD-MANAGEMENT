import { useCallback, useEffect, useState } from 'react';

import { getLeadSubmissions } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { TAP } from '../../crm/lead-panel/tap';
import { InlineError, SectionHeader, SkeletonRows } from '../../crm/lead-panel/ui';
import { cx } from '../../crm/ui/cx';
import { Button } from '../../crm/ui/primitives';
import RelativeTime from '../RelativeTime';
import { type AuthValue, errorMessage, type LeadSubmission } from '../types';

type Props = {
  conversationId: string;
};

const PLATFORM_LABELS: Readonly<Record<string, string>> = {
  fb: 'Facebook',
  ig: 'Instagram',
  msg: 'Messenger',
  website: 'Website',
};

/**
 * What the lead told us on the Meta enquiry form.
 *
 * Renders nothing at all for a lead that arrived over WhatsApp rather than a form, so the panel
 * does not grow an empty section for the majority of leads. Name, email and phone are absent by
 * design — the API withholds them, and the phone stays behind the audited reveal above.
 */
const LeadFormSection = ({ conversationId }: Props) => {
  const { authedRequest } = useAuth() as AuthValue;
  const [submissions, setSubmissions] = useState<LeadSubmission[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(async () => {
    try {
      const payload = await authedRequest((token) => getLeadSubmissions({ token, conversationId }));
      setSubmissions(payload.data ?? []);
      setError(null);
    } catch (loadError: unknown) {
      setError(errorMessage(loadError, 'Unable to load lead details.'));
    } finally {
      setLoading(false);
    }
  }, [authedRequest, conversationId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  if (loading) {
    return <SkeletonRows label="Loading lead details…" />;
  }

  if (error) {
    return <InlineError>{error}</InlineError>;
  }

  if (submissions.length === 0) {
    return null;
  }

  const visible = showAll ? submissions : submissions.slice(0, 1);

  return (
    <section>
      <SectionHeader title="Enquiry form" meta={submissions.length > 1 ? submissions.length : null} />

      <ul className="divide-y divide-line">
        {visible.map((submission) => (
          <li key={submission.id} className="py-2.5 first:pt-0 last:pb-0">
            <div className="mb-2 flex flex-wrap items-center gap-x-1.5 text-meta text-fg-subtle">
              {submission.submittedAt ? <RelativeTime value={submission.submittedAt} /> : null}
              {submission.platform ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{PLATFORM_LABELS[submission.platform] ?? submission.platform}</span>
                </>
              ) : null}
              {submission.campaignName ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="min-w-0 truncate">{submission.campaignName}</span>
                </>
              ) : null}
            </div>

            <dl className="space-y-2">
              {(submission.fields ?? []).map((field) => (
                <div key={field.key}>
                  <dt className="text-meta text-fg-subtle">{field.label}</dt>
                  <dd className="break-words text-dense text-fg">{field.value}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>

      {submissions.length > 1 ? (
        <Button
          size="xs"
          variant="ghost"
          iconRight={showAll ? 'chevronUp' : 'chevronDown'}
          onClick={() => setShowAll((open) => !open)}
          className={cx('-ml-2 mt-2', TAP)}
        >
          {showAll
            ? 'Show latest only'
            : `Show ${submissions.length - 1} earlier submission${
                submissions.length > 2 ? 's' : ''
              }`}
        </Button>
      ) : null}
    </section>
  );
};

export default LeadFormSection;
