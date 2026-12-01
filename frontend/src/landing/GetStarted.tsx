/** The "Get started" call to action, honest about whether sign-up is open. */
import type { ReactNode } from 'react';

import { registerHref, requestAccess, signupOpen } from './access';
import { type InterestedPlan, useLanding } from './store';
import { Arrow, Button, LinkButton } from './ui';

export default function GetStarted({
  plan, size, variant = 'primary', magnetic = false, className, label = 'Get started', arrow = true, children,
}: {
  plan?: InterestedPlan; size?: 'sm'; variant?: 'primary' | 'ghost'; magnetic?: boolean; className?: string;
  label?: string; arrow?: boolean; children?: ReactNode;
}) {
  const signup = useLanding((s) => s.signup);
  const tail = arrow ? <span className={size === 'sm' ? 'hidden sm:contents' : 'contents'}><Arrow /></span> : null;
  if (signupOpen(signup)) {
    return <LinkButton href={registerHref(plan)} size={size} variant={variant} magnetic={magnetic} className={className}>{children ?? label} {tail}</LinkButton>;
  }
  return <Button size={size} variant={variant} magnetic={magnetic} className={className} onClick={() => requestAccess(plan)}>Request access {tail}</Button>;
}
