import { useCallback, useEffect, useState } from 'react';

import { deleteTemplate, listTemplates } from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import TemplateGenerateDialog from '../components/templates/TemplateGenerateDialog';
import { type AuthValue, errorMessage } from '../components/types';
import { hasPermission, PERMISSIONS } from '../lib/permissions';
import { Button, EmptyState, ErrorState, Pill, Skeleton } from '../crm/ui/primitives';
import { type MessageTemplate } from '../types';

const TemplatesPage = () => {
  const { authedRequest, permissions } = useAuth() as AuthValue;
  const [templates, setTemplates] = useState<MessageTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [seedDetails, setSeedDetails] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const canManage = hasPermission(permissions, PERMISSIONS.TEMPLATES_MANAGE);

  const load = useCallback(async () => {
    try {
      const payload = await authedRequest((token) => listTemplates({ token }));
      setTemplates(payload.data ?? []);
      setError(null);
    } catch (loadError: unknown) {
      setError(errorMessage(loadError, 'Unable to load templates.'));
    } finally {
      setLoading(false);
    }
  }, [authedRequest]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const handleDelete = async (template: MessageTemplate) => {
    if (busyId || !window.confirm(`Delete "${template.title}"?`)) {
      return;
    }

    setBusyId(template.id);
    setError(null);

    try {
      await authedRequest((token) => deleteTemplate({ token, templateId: template.id }));
      await load();
    } catch (deleteError: unknown) {
      setError(errorMessage(deleteError, 'Unable to delete that template.'));
    } finally {
      setBusyId(null);
    }
  };

  const openFresh = () => {
    setSeedDetails('');
    setDialogOpen(true);
  };

  /** Same numbers, four new ways of putting them. */
  const openLike = (template: MessageTemplate) => {
    setSeedDetails(template.sourceDetails || template.body);
    setDialogOpen(true);
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4 xl:max-w-4xl py-5 sm:px-6 sm:py-6 lg:px-8">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="flex min-w-0 items-baseline gap-2 text-title font-semibold tracking-[-0.01em] text-fg">
            Templates
            {/* No count while loading, nor after a failed first load: "0" would read as "you have none". */}
            {!loading && !(error && templates.length === 0) ? (
              <span className="tnum text-dense font-normal text-fg-subtle">{templates.length}</span>
            ) : null}
          </h1>
          <p className="mt-0.5 text-dense text-fg-muted">
            Price messages written up ready to send. Pick one from the reply box in any
            conversation.
          </p>
        </div>

        {canManage ? (
          <Button variant="primary" icon="plus" onClick={openFresh} className="max-sm:h-10 max-sm:w-full">
            New price template
          </Button>
        ) : null}
      </header>

      {dialogOpen ? (
        <TemplateGenerateDialog
          initialDetails={seedDetails}
          onClose={() => setDialogOpen(false)}
          onSaved={load}
        />
      ) : null}

      {error ? (
        <div className="mt-5">
          <ErrorState message={error} />
        </div>
      ) : null}

      <section className="mt-5 overflow-hidden rounded-panel border border-line bg-surface shadow-[var(--shadow-1)]">
        {loading ? (
          <div role="status">
            <span className="sr-only">Loading templates…</span>
            <ul aria-hidden="true" className="divide-y divide-line">
              {[0, 1, 2].map((row) => (
                <li key={row} className="grid gap-2 px-4 py-3.5">
                  <Skeleton className="h-3.5 w-40" />
                  <Skeleton className="h-3 w-11/12" />
                  <Skeleton className="h-3 w-3/5" />
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {!loading && templates.length === 0 ? (
          <EmptyState
            icon="file"
            compact
            title="No templates yet"
            body="Type what you charge and the AI will write it up four ways."
          />
        ) : null}

        <ul className="divide-y divide-line">
          {templates.map((template) => (
            <li
              key={template.id}
              className="flex flex-col gap-3 px-4 py-3.5 transition-colors hover:bg-surface-hover sm:flex-row sm:items-start sm:justify-between"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-dense font-semibold text-fg">{template.title}</span>
                  <Pill className="capitalize">{template.kind}</Pill>
                </div>
                {/* Shown exactly as it will arrive on the customer's phone, line breaks included. */}
                <p className="mt-1 whitespace-pre-wrap break-words text-dense text-fg-muted">
                  {template.body}
                </p>
              </div>

              {canManage ? (
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    size="sm"
                    variant="secondary"
                    icon="sparkles"
                    onClick={() => openLike(template)}
                    disabled={busyId !== null}
                    className="max-sm:h-10"
                  >
                    More like this
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon="trash"
                    onClick={() => handleDelete(template)}
                    disabled={busyId !== null}
                    loading={busyId === template.id}
                    className="hover:bg-negative-soft hover:text-negative max-sm:h-10"
                  >
                    Delete
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
};

export default TemplatesPage;
