import { type ConversationChannel } from '../types';

/**
 * Which surface a thread arrived on.
 *
 * SHOWN ONLY FOR INSTAGRAM, deliberately. Almost every thread in this CRM is WhatsApp, so a
 * "WhatsApp" badge on all of them would be noise that makes the Instagram ones harder to spot —
 * which is the opposite of the point. The absence of a badge means WhatsApp, and that reads
 * correctly because it is also what every historical thread is.
 *
 * It matters that staff can tell at a glance: the reply box behaves differently (Instagram has a
 * hard 24-hour window with no template to reopen it), and so does the customer's expectation of
 * who they are talking to.
 */
const ChannelBadge = ({ channel }: { channel?: ConversationChannel | null }) => {
  if (channel !== 'instagram') {
    return null;
  }

  return (
    <span
      className="inline-flex h-5 items-center rounded-[5px] bg-ig-soft px-1.5 text-caption font-medium text-ig"
      title="This conversation arrived as an Instagram DM"
    >
      Instagram
    </span>
  );
};

export default ChannelBadge;
