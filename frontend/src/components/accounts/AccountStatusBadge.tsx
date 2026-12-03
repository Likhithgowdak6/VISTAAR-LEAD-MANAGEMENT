import { Pill, type Tone } from '../../crm/ui/primitives';

// Colour follows what the status means for sending: live is positive, in-between states are a
// caution, a stopped number is neutral, a paused one is a notice and a dead one is negative.
const STATUS_TONES: Record<string, Tone> = {
  pending: 'neutral',
  connecting: 'caution',
  active: 'positive',
  reconnecting: 'caution',
  disconnected: 'neutral',
  paused: 'notice',
  removed: 'negative',
  blocked: 'negative',
};

type Props = {
  status?: string | null;
};

const AccountStatusBadge = ({ status }: Props) => {
  if (!status) {
    return null;
  }

  return (
    <Pill tone={STATUS_TONES[status] ?? 'neutral'} className="capitalize">
      {status}
    </Pill>
  );
};

export default AccountStatusBadge;
