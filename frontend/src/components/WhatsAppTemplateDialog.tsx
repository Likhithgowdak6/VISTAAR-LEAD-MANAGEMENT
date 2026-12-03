/**
 * Choosing an approved WhatsApp template and filling in its blanks.
 *
 * This is the only way to reach a customer outside the 24-hour service window, which makes it the
 * most consequential dialog in the Cloud API feature. Three decisions shape it:
 *
 *   1. THE WORDING IS NOT EDITABLE. Meta approved a specific sentence and performs the
 *      substitution on its side; what travels is the template's name and the values. Offering a
 *      text box here would imply an edit that cannot happen, and the customer would receive the
 *      approved text regardless.
 *
 *   2. THE PREVIEW IS LIVE. An agent should read the message as the customer will receive it
 *      before sending, because they cannot correct it afterwards and because a template with the
 *      wrong name in it is worse than no message.
 *
 *   3. ONLY APPROVED TEMPLATES ARE OFFERED. A pending one would be refused by WhatsApp. The
 *      Accounts page shows the full list including rejected ones, which is where somebody
 *      debugging "why is my template not here" should be looking.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';

import { listAccountTemplates } from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import { useMobileBackLayer } from '../hooks/useMobileBackLayer';
import { type AuthValue, errorMessage } from './types';
import { type WhatsAppTemplate } from '../types';
import { DialogHeader, FormField } from '../crm/dialogs-extras/parts';
import { OVERLAY_ROOT, PANEL, PANEL_BODY, PANEL_FOOTER, SCRIM, TOUCH } from '../crm/dialogs-extras/styles';
import { cx } from '../crm/ui/cx';
import { Icon } from '../crm/ui/icons';
import { Button, EmptyState, Input, Pill, Skeleton } from '../crm/ui/primitives';

/** Mirrors backend/src/modules/whatsapp-templates/whatsapp-template.parser.ts. */
const PLACEHOLDER_PATTERN = /\{\{\s*(\d+)\s*\}\}/g;

/**
 * Deliberately not exported: this file exports a component, and a second export would break Fast
 * Refresh for it. Nothing outside needs it - the preview exists only to be read here, and the
 * server renders the body that is actually stored on the message.
 */
const renderPreview = (text: string | null, values: readonly string[]): string => {
  if (!text) {
    return '';
  }

  return text.replace(PLACEHOLDER_PATTERN, (match, rawIndex: string) => {
    const value = values[Number(rawIndex) - 1];

    // An unfilled placeholder stays visible as itself rather than vanishing, so the agent can
    // see at a glance which blank is still empty.
    return value && value.trim() !== '' ? value : match;
  });
};

export type TemplateSelection = {
  name: string;
  language: string;
  bodyParameters: string[];
  headerParameters: string[];
};

type Props = {
  accountId: string;
  onClose: () => void;
  onSend: (selection: TemplateSelection) => Promise<void>;
};

const WhatsAppTemplateDialog = ({ accountId, onClose, onSend }: Props) => {
  useMobileBackLayer({ active: true, onBack: onClose });
  const { authedRequest } = useAuth() as AuthValue;

  const [templates, setTemplates] = useState<WhatsAppTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [bodyValues, setBodyValues] = useState<string[]>([]);
  const [headerValues, setHeaderValues] = useState<string[]>([]);
  const [sending, setSending] = useState(false);

  const load = useCallback(async () => {
    try {
      const payload = await authedRequest((token) =>
        listAccountTemplates({ token, accountId, approvedOnly: true }),
      );

      setTemplates(payload.data ?? []);
      setError(null);
    } catch (loadError: unknown) {
      setError(errorMessage(loadError, 'Unable to load templates.'));
    } finally {
      setLoading(false);
    }
  }, [authedRequest, accountId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const selected = useMemo(
    () => templates.find((template) => template.id === selectedId) ?? null,
    [templates, selectedId],
  );

  const choose = (template: WhatsAppTemplate) => {
    setSelectedId(template.id);
    // Sized to the template, so the send carries exactly as many values as it declares - the
    // server refuses a mismatch and so does Meta.
    setBodyValues(Array.from({ length: template.bodyVariableCount }, () => ''));
    setHeaderValues(Array.from({ length: template.headerVariableCount }, () => ''));
    setError(null);
  };

  const allFilled =
    selected !== null &&
    bodyValues.every((value) => value.trim() !== '') &&
    headerValues.every((value) => value.trim() !== '');

  const handleSend = async () => {
    if (!selected || !allFilled || sending) {
      return;
    }

    setSending(true);
    setError(null);

    try {
      await onSend({
        name: selected.name,
        language: selected.language,
        bodyParameters: bodyValues.map((value) => value.trim()),
        headerParameters: headerValues.map((value) => value.trim()),
      });

      onClose();
    } catch (sendError: unknown) {
      setError(errorMessage(sendError, 'Unable to send this template.'));
      setSending(false);
    }
  };

  const renderVariableInputs = (
    label: string,
    values: string[],
    setValues: (values: string[]) => void,
  ) =>
    values.map((value, index) => (
      <FormField key={`${label}-${index}`} label={`${label} value ${index + 1}`} htmlFor={`tpl-${label}-${index}`}>
        <Input
          id={`tpl-${label}-${index}`}
          value={value}
          onChange={(event) => {
            const next = [...values];
            next[index] = event.target.value;
            setValues(next);
          }}
          className={TOUCH}
        />
      </FormField>
    ));

  const renderBody = () => {
    if (loading) {
      return (
        <div role="status">
          <span className="sr-only">Loading templates…</span>
          <ul aria-hidden="true" className="divide-y divide-line rounded-card border border-line">
            {[0, 1, 2].map((row) => (
              <li key={row} className="grid gap-2 px-3 py-3">
                <Skeleton className="h-3.5 w-2/5" />
                <Skeleton className="h-3 w-11/12" />
              </li>
            ))}
          </ul>
        </div>
      );
    }

    if (templates.length === 0) {
      return (
        <EmptyState
          compact
          icon="whatsapp"
          title="No supported approved text templates on this number yet."
          body={
            <>
              Create one in the Meta dashboard, wait for it to be approved, then press{' '}
              <strong className="font-semibold text-fg">Sync templates</strong> on the Accounts page.
              {' '}Use text templates with numbered placeholders. Media, button and named-parameter templates are not supported yet.
            </>
          }
        />
      );
    }

    if (!selected) {
      return (
        <ul className="divide-y divide-line overflow-hidden rounded-card border border-line">
          {templates.map((template) => (
            <li key={template.id}>
              <button
                type="button"
                onClick={() => choose(template)}
                className="focus-inset block w-full px-3 py-2.5 text-left transition-colors duration-100 hover:bg-surface-hover"
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate font-code text-dense font-medium text-fg">
                    {template.name}
                  </span>
                  <Pill>{template.language}</Pill>
                </span>
                {template.bodyText ? (
                  <span className="mt-1 block line-clamp-2 text-meta text-fg-muted">
                    {template.bodyText}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      );
    }

    return (
      <div className="grid gap-4">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex min-w-0 items-center gap-2">
            <Icon name="whatsapp" size={15} className="shrink-0 text-wa" />
            <span className="truncate font-code text-dense font-medium text-fg">
              {selected.name}
            </span>
          </span>
          <Button size="xs" variant="ghost" icon="arrowLeft" onClick={() => setSelectedId(null)} className="max-sm:h-10">
            Change
          </Button>
        </div>

        {renderVariableInputs('Header', headerValues, setHeaderValues)}
        {renderVariableInputs('Message', bodyValues, setBodyValues)}

        {/* What the customer will actually receive. The whole reason the wording is not editable
            is that this preview is the only chance to catch a wrong value. */}
        <div className="grid gap-1.5">
          <p className="text-meta font-medium text-fg-muted">Preview</p>
          <div className="rounded-card bg-surface-sunken p-3 ring-1 ring-inset ring-line">
            <div className="max-w-[34rem] rounded-[12px] rounded-tl-[4px] bg-surface px-3 py-2 shadow-[var(--shadow-1)] ring-1 ring-inset ring-line">
              {selected.headerText ? (
                <p className="text-dense font-semibold text-fg">
                  {renderPreview(selected.headerText, headerValues)}
                </p>
              ) : null}
              <p className="whitespace-pre-wrap text-dense text-fg">
                {renderPreview(selected.bodyText, bodyValues)}
              </p>
              {selected.footerText ? (
                <p className="mt-1 text-meta text-fg-subtle">{selected.footerText}</p>
              ) : null}
            </div>
          </div>
        </div>

        <p className="flex items-center gap-1.5 text-meta text-fg-subtle">
          <Icon name="lock" size={12} />
          The wording was approved by WhatsApp and cannot be edited here.
        </p>
      </div>
    );
  };

  return (
    <div
      role="dialog"
      aria-label="Send an approved WhatsApp template"
      data-mobile-sheet-backdrop
      className={cx(OVERLAY_ROOT, 'z-[60]')}
    >
      <div className={SCRIM} aria-hidden="true" />
      <div className={cx(PANEL, 'lg:max-w-112')}>
        <DialogHeader
          title="Send a template"
          onClose={onClose}
        />

        <div className={cx(PANEL_BODY, 'grid gap-3')}>
          {renderBody()}

          {error ? (
            <p role="alert" className="flex items-start gap-2 rounded-card bg-negative-soft px-3 py-2 text-dense text-fg">
              <Icon name="alertCircle" size={15} className="mt-0.5 shrink-0 text-negative" />
              {error}
            </p>
          ) : null}
        </div>

        <div className={cx(PANEL_FOOTER, 'max-sm:[&>button]:flex-1')}>
          <Button variant="secondary" onClick={onClose} className={TOUCH}>
            Cancel
          </Button>
          {selected ? (
            <Button
              variant="primary"
              icon="send"
              onClick={handleSend}
              disabled={!allFilled || sending}
              className={TOUCH}
            >
              {sending ? 'Sending…' : 'Send'}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
};

export default WhatsAppTemplateDialog;
