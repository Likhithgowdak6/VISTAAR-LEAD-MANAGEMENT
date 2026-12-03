import React, { useState } from 'react';
import { confirmUncertainEvent, type UncertainEventItem } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { Icon } from '../../crm/ui/icons';
import { Button, Dialog, EmptyState, ErrorState, Pill } from '../../crm/ui/primitives';

interface Props {
  events: UncertainEventItem[];
  isOpen: boolean;
  onClose: () => void;
  onUpdated: () => void;
}

export const UncertainEventsReviewModal: React.FC<Props> = ({
  events,
  isOpen,
  onClose,
  onUpdated,
}) => {
  const { authedRequest } = useAuth();
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleConfirm = async (
    eventSyncId: string,
    classification: string,
    conversationId?: string | null,
    contactId?: string | null
  ) => {
    setLoadingId(eventSyncId);
    setError(null);
    try {
      await authedRequest((token) =>
        confirmUncertainEvent({
          token,
          eventSyncId,
          classification,
          conversationId,
          contactId,
        })
      );
      onUpdated();
    } catch (err: unknown) {
      setError((err as { message?: string } | null | undefined)?.message || 'Failed to update event review.');
    } finally {
      setLoadingId(null);
    }
  };

  return (
    <Dialog
      open={isOpen}
      onClose={onClose}
      title="Review calendar events"
      description="Confirm customer associations so WhatsApp reminders are only sent to the right people."
      width={640}
    >
      <div className="grid gap-3">
        {error && <ErrorState message={error} />}

        {events.length === 0 ? (
          <EmptyState
            compact
            icon="checkCircle"
            title="No pending reviews"
            body="All imported Google Calendar events are confirmed and categorized."
          />
        ) : (
          <ul className="-mx-5 -mb-4 divide-y divide-line first:-mt-4">
            {events.map((ev) => (
              <li key={ev.id} className="px-5 py-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-dense font-semibold text-fg">{ev.summary}</h3>
                    <p className="tnum mt-0.5 text-meta text-fg-muted">
                      {new Date(ev.startTime).toLocaleString(undefined, {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      })}
                    </p>
                    {ev.description && (
                      <p className="mt-1.5 line-clamp-2 text-meta text-fg-muted">{ev.description}</p>
                    )}
                  </div>
                  <Pill tone="caution">Needs review</Pill>
                </div>

                <p className="mt-2.5 flex items-start gap-1.5 text-meta text-fg-muted">
                  <Icon name="sparkles" size={13} className="mt-0.5 shrink-0 text-ai" />
                  <span>
                    <span className="font-medium text-fg">AI reason: </span>
                    {ev.classificationReason}
                  </span>
                </p>

                {/* Candidate leads */}
                {ev.candidateContacts && ev.candidateContacts.length > 0 && (
                  <div className="mt-3">
                    <p className="text-meta font-medium text-fg-muted">Suggested matching leads</p>
                    <ul className="mt-1.5 divide-y divide-line rounded-card border border-line">
                      {ev.candidateContacts.map((cand) => (
                        <li key={cand.conversationId} className="flex items-center gap-3 px-3 py-2">
                          <div className="min-w-0 flex-1">
                            <p className="text-dense text-fg">
                              <span className="font-medium">{cand.displayName}</span>
                              <span className="tnum ml-2 text-meta text-fg-muted">
                                ({Math.round(cand.confidence * 100)}% match)
                              </span>
                            </p>
                            <p className="text-meta text-fg-muted">{cand.reason}</p>
                          </div>
                          <Button
                            variant="secondary"
                            size="sm"
                            icon="link"
                            disabled={loadingId === ev.id}
                            onClick={() =>
                              handleConfirm(
                                ev.id,
                                'customer_meeting',
                                cand.conversationId,
                                cand.contactId
                              )
                            }
                            className="max-sm:h-10"
                          >
                            Link lead
                          </Button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Action buttons */}
                <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={loadingId === ev.id}
                    onClick={() => handleConfirm(ev.id, 'personal')}
                    className="max-sm:h-10"
                  >
                    Mark as personal
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    loading={loadingId === ev.id}
                    disabled={loadingId === ev.id}
                    onClick={() => handleConfirm(ev.id, 'customer_followup')}
                    className="max-sm:h-10"
                  >
                    Confirm follow-up
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
};
