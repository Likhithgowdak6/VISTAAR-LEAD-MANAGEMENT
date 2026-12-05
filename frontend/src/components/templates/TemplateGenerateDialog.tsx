import { useEffect, useRef, useState } from 'react';

import { createTemplate, generateTemplates } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { type GeneratedTemplate } from '../../types';
import { type AuthValue, errorMessage } from '../types';
import { useMobileBackLayer } from '../../hooks/useMobileBackLayer';
import { DialogHeader, FormField } from '../../crm/dialogs-extras/parts';
import { OVERLAY_ROOT, PANEL, PANEL_BODY, PANEL_FOOTER, SCRIM, TOUCH } from '../../crm/dialogs-extras/styles';
import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
import { Button, Pill, Skeleton, Textarea } from '../../crm/ui/primitives';
import AiCostNote from '../ai/AiCostNote';

/**
 * Four ways of saying the same prices, and the owner keeps one.
 *
 * He types what he charges the way he'd say it out loud. What comes back is four presentations of
 * that - one offer, four registers - because a quote that reads well is the difference between
 * being compared on price alone and being compared on the work.
 *
 * Regenerating sends back the four he rejected. Without that the model reliably returns the same
 * ideas with the sentences shuffled, which reads as the button being broken.
 */

type Props = {
  onClose: () => void;
  onSaved: () => void;
  /** Pre-fills the box, for "make more like this one" from a saved template. */
  initialDetails?: string;
};

const EXAMPLE =
  '300 edited photos one day 45k\nphoto + video one day 85k, includes a reel and full edit\nextra day 20k';

const TemplateGenerateDialog = ({ onClose, onSaved, initialDetails = '' }: Props) => {
  // Mounted only while open, so `active: true` is the whole condition. On a phone the back
  // gesture dismisses this layer instead of leaving the app.
  useMobileBackLayer({ active: true, onBack: onClose });
  const { authedRequest } = useAuth() as AuthValue;
  const detailsRef = useRef<HTMLTextAreaElement>(null);

  const [details, setDetails] = useState(initialDetails);
  const [options, setOptions] = useState<GeneratedTemplate[]>([]);
  const [chosen, setChosen] = useState<number | null>(null);
  const [busy, setBusy] = useState<'generate' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Everything he has already turned down, across rounds, so round three does not circle back
  // to round one's wording.
  const [rejected, setRejected] = useState<string[]>([]);

  useEffect(() => {
    detailsRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const runGenerate = async (previous: GeneratedTemplate[]) => {
    if (busy || details.trim() === '') {
      return;
    }

    setBusy('generate');
    setError(null);
    setChosen(null);

    // Carried forward before the call so a failed regenerate does not lose what was rejected.
    const avoid = [...rejected, ...previous.map((option) => option.body)];

    try {
      const payload = await authedRequest((token) =>
        generateTemplates({
          token,
          rawDetails: details.trim(),
          rejected: avoid.slice(-8),
        }),
      );

      setOptions(payload.data?.templates ?? []);
      setRejected(avoid);
    } catch (generateError: unknown) {
      setError(errorMessage(generateError, 'Could not write the templates. Try again.'));
    } finally {
      setBusy(null);
    }
  };

  const handleSave = async () => {
    const option = chosen === null ? null : options[chosen];
    if (busy || !option) {
      return;
    }

    setBusy('save');
    setError(null);

    try {
      await authedRequest((token) =>
        createTemplate({
          token,
          title: option.title,
          body: option.body,
          kind: 'pricing',
          // Kept so he can come back and generate more from the same numbers.
          sourceDetails: details.trim(),
        }),
      );
      onSaved();
      onClose();
    } catch (saveError: unknown) {
      setError(errorMessage(saveError, 'Unable to save this template.'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      data-mobile-sheet-backdrop
      className={cx(OVERLAY_ROOT, 'z-[60]')}
      onClick={onClose}
    >
      <div className={SCRIM} aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Write a price template"
        onClick={(event) => event.stopPropagation()}
        className={cx(PANEL, 'lg:max-w-168')}
      >
        <DialogHeader
          title="Write a price template"
          description="Type what you charge, however you'd say it. You'll get four ways to send it."
          onClose={onClose}
        />

        <div className={cx(PANEL_BODY, 'grid gap-5')}>
          <div className="grid gap-3">
            <FormField
              label="Your prices"
              htmlFor="template-details"
              hint="Your figures are used exactly as written — nothing is rounded, and no package, discount or offer is added."
            >
              <Textarea
                id="template-details"
                ref={detailsRef}
                rows={4}
                placeholder={EXAMPLE}
                value={details}
                onChange={(event) => setDetails(event.target.value)}
                className="resize-none"
              />
            </FormField>

            {error ? (
              <p role="alert" className="flex items-start gap-2 rounded-card bg-negative-soft px-3 py-2 text-dense text-fg">
                <Icon name="alertCircle" size={15} className="mt-0.5 shrink-0 text-negative" />
                {error}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant={options.length > 0 ? 'secondary' : 'primary'}
                icon="sparkles"
                onClick={() => runGenerate(options)}
                disabled={busy !== null || details.trim() === ''}
                loading={busy === 'generate'}
                className={TOUCH}
              >
                {busy === 'generate'
                  ? 'Writing…'
                  : options.length > 0
                    ? 'Show me four more'
                    : 'Write four versions'}
              </Button>
              <AiCostNote feature="template_generation" />
              <Button variant="ghost" onClick={onClose} className={cx('ml-auto', TOUCH)}>
                Cancel
              </Button>
            </div>
          </div>

          {busy === 'generate' && options.length === 0 ? (
            <ul aria-hidden="true" className="grid gap-2">
              {[0, 1, 2, 3].map((row) => (
                <li key={row} className="grid gap-2 rounded-card border border-line p-3">
                  <Skeleton className="h-3.5 w-1/4" />
                  <Skeleton className="h-3 w-11/12" />
                  <Skeleton className="h-3 w-3/5" />
                </li>
              ))}
            </ul>
          ) : null}

          {options.length > 0 ? (
            <section className="grid gap-3 border-t border-line pt-4">
              <div>
                <h3 className="text-dense font-semibold text-fg">Pick one</h3>
                <p className="mt-0.5 text-meta text-fg-subtle">
                  Not happy with any of them? Ask for four more — these ones won't come back.
                </p>
              </div>

              <ul className="grid gap-2">
                {options.map((option, index) => {
                  const isChosen = chosen === index;

                  return (
                    <li key={`${option.title}-${index}`}>
                      <button
                        type="button"
                        onClick={() => setChosen(index)}
                        aria-pressed={isChosen}
                        className={cx(
                          'pressable w-full rounded-card border p-3 text-left',
                          isChosen
                            ? 'border-brand bg-brand-soft shadow-[0_0_0_1px_var(--brand)]'
                            : 'border-line bg-surface hover:border-line-strong hover:bg-surface-hover',
                        )}
                      >
                        <span className="flex items-center justify-between gap-2">
                          <span className="text-dense font-semibold text-fg">{option.title}</span>
                          {isChosen ? (
                            <Pill tone="brand" icon="check">Selected</Pill>
                          ) : null}
                        </span>
                        {/* Pre-wrap: the line breaks are the formatting, and they are what it will
                            look like in WhatsApp. */}
                        <span className="mt-1.5 block whitespace-pre-wrap break-words text-dense text-fg-muted">
                          {option.body}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </div>

        {options.length > 0 ? (
          <div className={PANEL_FOOTER}>
            <Button
              variant="primary"
              icon="check"
              onClick={handleSave}
              disabled={busy !== null || chosen === null}
              loading={busy === 'save'}
              className={cx('max-sm:w-full', TOUCH)}
            >
              {busy === 'save' ? 'Saving…' : 'Save this one'}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
};

export default TemplateGenerateDialog;
