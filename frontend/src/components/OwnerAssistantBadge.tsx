import { Icon } from '../crm/ui/icons';

type Props = {
  kind?: string | null;
};

/**
 * Marks the studio owner's own thread with the AI as internal.
 *
 * WHY A BADGE AND NOT A SEPARATE SCREEN. This conversation uses the same messages, the same
 * bubbles and the same composer as a customer thread, so a second interface would be a copy
 * that drifts. What it needs is one unmistakable signal that nobody is reading these words on
 * the other end except the owner — otherwise a teammate glancing at the Inbox sees "Owner
 * Assistant" at the top of the list and reasonably assumes it is a client called that.
 *
 * Renders nothing for a customer thread, which is every conversation that exists today:
 * `kind` is absent on all of them and is never backfilled.
 */
const OwnerAssistantBadge = ({ kind }: Props) => {
  if (kind !== 'owner_assistant') {
    return null;
  }

  return (
    <span
      // Not aria-hidden: "internal" is the whole meaning of the row and a screen-reader user
      // needs it as much as a sighted one. The icon beside it IS decorative and is hidden.
      aria-label="Internal assistant conversation"
      // Caution (amber) rather than the brand colour used for selection, so it reads as a
      // property of the conversation and not as a selected state. The tokens are designed per
      // theme, so the label keeps 4.5:1 against its own fill in light and dark alike.
      className="inline-flex h-5 shrink-0 items-center gap-1 rounded-[5px] bg-caution-soft px-1.5 text-caption font-medium text-caution ring-1 ring-inset ring-[color-mix(in_oklch,var(--caution)_22%,transparent)]"
    >
      <Icon name="bot" size={11} strokeWidth={2} />
      Internal
    </span>
  );
};

export default OwnerAssistantBadge;
