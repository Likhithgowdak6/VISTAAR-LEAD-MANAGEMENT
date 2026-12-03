import { useEffect, useState } from 'react';
import { operatorAccess } from '../../api/platform';
import { useAuth } from '../../auth/AuthContext';
import { Icon } from '../../crm/ui/icons';
import { LINK_BUTTON } from '../../crm/settings/parts';

export default function PlatformLink() {
  const { authedRequest, user } = useAuth();
  const [allowedFor, setAllowedFor] = useState<string | null>(null);
  const userId = user?.id;

  useEffect(() => {
    if (!userId) return;
    let active = true;
    void authedRequest(operatorAccess).then((result) => {
      if (active) setAllowedFor(result.data?.allowed ? userId : null);
    }).catch(() => {
      if (active) setAllowedFor(null);
    });
    return () => { active = false; };
  }, [authedRequest, userId]);

  if (!userId || userId !== allowedFor) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-panel border border-line bg-surface px-4 py-3 shadow-[var(--shadow-1)] sm:px-5">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-ctl bg-surface-sunken text-fg-muted ring-1 ring-inset ring-line">
        <Icon name="shield" size={15} />
      </span>
      <p className="min-w-0 flex-1 text-dense font-medium text-fg">Platform admin</p>
      <a className={LINK_BUTTON} href="/admin">
        Open SaaS owner dashboard
        <Icon name="arrowUpRight" size={14} className="opacity-70" />
      </a>
    </div>
  );
}
