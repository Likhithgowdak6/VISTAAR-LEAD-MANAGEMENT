import { describeAiCost, useAiCredits } from '../../lib/ai-credits';
import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';

type Props = {
  /** The rate-card key of the action the nearby button runs (e.g. 'summary', 'proposal'). */
  feature: string;
  /** 'short' fits beside a button ("Costs 1 credit"); 'line' adds what is left. */
  variant?: 'short' | 'line';
  className?: string;
  id?: string;
};

/**
 * The price of an AI action, shown before the click, from the server's rate card.
 *
 * Renders nothing when there is nothing to say: outside the credits provider, for a workspace that
 * predates credits, or for a feature the rate card does not list. It never blocks anything; the
 * server reserves credits (or refuses) on every request, and a refusal arrives as the action's own
 * error. Point the button's aria-describedby at `id` so a screen reader hears the price with it.
 */
const AiCostNote = ({ feature, variant = 'short', className, id }: Props) => {
  const { summary } = useAiCredits();
  const cost = describeAiCost(summary, feature);
  if (!cost) return null;
  const warn = cost.shortOfCredits || cost.keyProblem;
  return (
    <span
      id={id}
      data-testid="ai-cost-note"
      className={cx('inline-flex min-w-0 items-center gap-1 text-meta tnum', warn ? 'text-caution' : 'text-fg-subtle', className)}
    >
      <Icon name={warn ? 'pause' : 'zap'} size={12} className={cx('shrink-0', warn ? 'text-caution' : 'text-ai')} />
      <span className="truncate">{variant === 'line' || warn ? cost.line : cost.short}</span>
    </span>
  );
};

export default AiCostNote;
