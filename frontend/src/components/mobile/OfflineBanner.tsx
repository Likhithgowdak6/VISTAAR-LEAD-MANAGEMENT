import { useEffect, useState } from 'react';
import { hapticNotification } from '../../lib/haptics';
import { Icon } from '../../crm/ui/icons';

export const OfflineBanner = () => {
  const [online, setOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [justRestored, setJustRestored] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleOnline = () => {
      setOnline(true);
      setJustRestored(true);
      void hapticNotification('success');
      const timer = setTimeout(() => setJustRestored(false), 3000);
      return () => clearTimeout(timer);
    };

    const handleOffline = () => {
      setOnline(false);
      setJustRestored(false);
      void hapticNotification('warning');
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  if (online && !justRestored) {
    return null;
  }

  return (
    <div
      role="alert"
      aria-live="polite"
      className="crm fixed left-1/2 top-[calc(env(safe-area-inset-top)+0.5rem)] z-50 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-2 rounded-full border border-line bg-surface-raised py-1.5 pl-2.5 pr-3.5 text-meta font-medium text-fg shadow-[var(--shadow-2)]"
    >
      {justRestored ? (
        <Icon name="checkCircle" size={16} className="shrink-0 text-positive" />
      ) : (
        <Icon name="alertCircle" size={16} className="shrink-0 text-negative" />
      )}
      <span className="min-w-0 truncate">
        {justRestored ? 'Connection restored' : 'Offline — waiting for connection…'}
      </span>
    </div>
  );
};

export default OfflineBanner;

