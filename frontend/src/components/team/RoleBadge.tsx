import { Pill, type Tone } from '../../crm/ui/primitives';
import { ROLE_LABELS } from '../../lib/permissions';

// Restrained on purpose: the people who can change the workspace (owner, admin) carry the brand
// tint, managers a quiet blue, and staff - the majority - stay neutral so the list does not shout.
const ROLE_TONES: Record<string, Tone> = {
  super_admin: 'brand',
  admin: 'brand',
  manager: 'notice',
  staff: 'neutral',
};

type Props = {
  role: string;
};

const RoleBadge = ({ role }: Props) => {
  const roleLabels = ROLE_LABELS as Record<string, string>;

  return <Pill tone={ROLE_TONES[role] ?? ROLE_TONES.staff}>{roleLabels[role] ?? role}</Pill>;
};

export default RoleBadge;
