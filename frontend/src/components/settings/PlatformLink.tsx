import { useEffect, useState } from 'react';
import { operatorAccess } from '../../api/platform';
import { useAuth } from '../../auth/AuthContext';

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
  return <a className="inline-block rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium dark:border-slate-700"
    href="/platform">Open SaaS owner dashboard</a>;
}
