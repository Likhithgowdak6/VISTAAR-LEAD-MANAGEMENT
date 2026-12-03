import { useState } from 'react';

import { installBanquetSetup, type WorkspaceDetails } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
import { Button } from '../../crm/ui/primitives';
import { PAD, PanelFooter, SettingsPanel, StatusLine, TOUCH } from '../../crm/settings/parts';
import { errorMessage } from '../types';

const INCLUDES = [
  'Stages for site visits and date holds',
  'AI enquiry questions for date, guest count, location, and timing',
  'Follow-ups for new leads after 1, 3, and 7 days of silence when automation is enabled',
];

export default function BanquetSetup({ applied, onApplied }: {
  applied: boolean;
  onApplied: (workspace: WorkspaceDetails) => void;
}) {
  const { authedRequest } = useAuth();
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const apply = async () => {
    setApplying(true);
    setError(null);
    try {
      const result = await authedRequest((token) => installBanquetSetup({ token }));
      onApplied(result.data);
    } catch (err) {
      setError(errorMessage(err, 'Could not apply the banquet setup.'));
    } finally {
      setApplying(false);
    }
  };

  return (
    <SettingsPanel title="Banquet sales setup">
      <ul className={cx('grid gap-2 py-4', PAD)}>
        {INCLUDES.map((item) => (
          <li key={item} className="flex items-start gap-2 text-dense text-fg-muted">
            <Icon name="check" size={15} className="mt-0.5 shrink-0 text-fg-subtle" />
            <span>{item}</span>
          </li>
        ))}
      </ul>
      <PanelFooter status={applied || error ? <div className="grid gap-1">
        {applied ? <StatusLine tone="positive" role="status">Banquet setup applied.</StatusLine> : null}
        {error ? <StatusLine tone="negative" role="alert">{error}</StatusLine> : null}
      </div> : null}>
        {applied ? null : (
          <Button variant="primary" loading={applying} onClick={() => void apply()} className={TOUCH}>
            {applying ? 'Applying…' : 'Apply banquet setup'}
          </Button>
        )}
      </PanelFooter>
    </SettingsPanel>
  );
}
