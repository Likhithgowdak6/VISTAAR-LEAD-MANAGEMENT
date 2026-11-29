import { useState } from 'react';

import { installBanquetSetup, type WorkspaceDetails } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { errorMessage } from '../types';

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
    <section className="mt-4 space-y-2 border-t border-slate-200 pt-3" aria-label="Banquet sales setup">
      <h3 className="text-sm font-semibold text-slate-900">Banquet sales setup</h3>
      <ul className="space-y-1 text-xs text-slate-600">
        <li>Stages for site visits and date holds</li>
        <li>AI enquiry questions for date, guest count, location, and timing</li>
        <li>Follow-ups for new leads after 1, 3, and 7 days of silence when automation is enabled</li>
      </ul>
      {applied ? (
        <p role="status" className="text-xs font-medium text-green-600">Banquet setup applied.</p>
      ) : (
        <button type="button" disabled={applying} onClick={() => void apply()}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
          {applying ? 'Applying…' : 'Apply banquet setup'}
        </button>
      )}
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
    </section>
  );
}
