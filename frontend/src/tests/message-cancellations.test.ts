import { describe, expect, it } from 'vitest';
import { outboundStatus } from '../components/MessageThread';

describe('delivery status', () => {
  it.each(['automation_paused_before_send', 'superseded_by_staff', 'superseded_by_inbound',
    'recipient_opted_out', 'lead_rejected_service', 'stale_ai_message_dropped', 'HUMAN_TAKEOVER'])(
    'shows intentional stop %s as unsent', (lastDeliveryError) => {
      const status = outboundStatus({ status: 'failed_permanent', lastDeliveryError });
      expect(status.tone).toBe('cancelled');
      expect(status.label).toContain('Not sent');
    });
  it('keeps real failures visible without leaking provider details', () => {
    expect(outboundStatus({ status: 'failed_permanent', lastDeliveryError: 'private' }).label).toBe('Failed');
    expect(outboundStatus({ status: 'failed', lastDeliveryError: null }).label).toContain('retry');
  });
});
