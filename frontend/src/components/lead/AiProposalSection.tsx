import { useState } from 'react';

import { generateAiProposal, renderAiProposal, reviseAiProposal } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { TAP } from '../../crm/lead-panel/tap';
import { InlineError, SectionHeader } from '../../crm/lead-panel/ui';
import { Button, Textarea } from '../../crm/ui/primitives';
import AiCostNote from '../ai/AiCostNote';
import { type AiBrainProposalContent, type AuthValue, errorMessage } from '../types';

type Props = {
  conversationId: string;
  displayName?: string;
};

const base64ToBlob = (base64: string, mimeType: string): Blob => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
};

const downloadBlob = (blob: Blob, fileName: string): void => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
};

const asText = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * Draft -> revise by instruction -> render to a downloadable file. Sending the result to the
 * lead is still a manual step (attach the download from WhatsApp or email) - this only covers
 * getting from "facts we've learned" to "a document a human can send".
 */
const AiProposalSection = ({ conversationId, displayName }: Props) => {
  const { authedRequest } = useAuth() as AuthValue;
  const [content, setContent] = useState<AiBrainProposalContent | null>(null);
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleGenerate = async () => {
    setBusy(true);
    setError(null);

    try {
      const payload = await authedRequest((token) =>
        generateAiProposal({ token, conversationId, clientName: displayName }),
      );
      setContent(payload?.data ?? null);
    } catch (generateError: unknown) {
      setError(errorMessage(generateError, 'Unable to draft a proposal right now.'));
    } finally {
      setBusy(false);
    }
  };

  const handleRevise = async () => {
    if (!content || instruction.trim() === '') {
      return;
    }

    setBusy(true);
    setError(null);

    try {
      const payload = await authedRequest((token) =>
        reviseAiProposal({ token, content, instruction }),
      );
      setContent(payload?.data ?? content);
      setInstruction('');
    } catch (reviseError: unknown) {
      setError(errorMessage(reviseError, 'Unable to revise the proposal.'));
    } finally {
      setBusy(false);
    }
  };

  const handleDownload = async () => {
    if (!content) {
      return;
    }

    setBusy(true);
    setError(null);

    try {
      const payload = await authedRequest((token) =>
        renderAiProposal({ token, conversationId, content }),
      );
      const rendered = payload?.data;

      if (rendered?.pdf_base64) {
        downloadBlob(base64ToBlob(rendered.pdf_base64, 'application/pdf'), 'proposal.pdf');
      }
      if (rendered?.docx_base64) {
        downloadBlob(
          base64ToBlob(
            rendered.docx_base64,
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          ),
          'proposal.docx',
        );
      }
    } catch (renderError: unknown) {
      setError(errorMessage(renderError, 'Unable to render the proposal document.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <SectionHeader title="Proposal" />

      {!content ? (
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <Button variant="secondary" size="sm" icon="file" onClick={handleGenerate} disabled={busy} loading={busy} className={TAP}>
            {busy ? 'Drafting…' : 'Draft proposal'}
          </Button>
          <AiCostNote feature="proposal" />
        </div>
      ) : (
        <div className="space-y-2.5">
          <div className="rounded-card border border-line bg-surface-sunken px-3 py-2.5">
            <p className="text-dense font-semibold text-fg">
              {asText(content.title) || 'Proposal'}
            </p>
            {content.total_amount !== undefined ? (
              <p className="tnum mt-0.5 text-meta text-fg-muted">
                Total: {String(content.total_amount)}
              </p>
            ) : null}
            {asText(content.intro) ? (
              <p className="mt-1 line-clamp-3 text-meta text-fg-muted">{asText(content.intro)}</p>
            ) : null}
          </div>

          <Textarea
            aria-label="Revision instruction"
            value={instruction}
            onChange={(event) => setInstruction(event.target.value)}
            placeholder="e.g. add a discovery-call line item"
            rows={2}
            className="min-h-16 resize-none"
          />

          <div className="flex flex-wrap gap-1.5">
            <Button
              variant="secondary"
              size="sm"
              onClick={handleRevise}
              disabled={busy || instruction.trim() === ''}
              className={TAP}
            >
              Revise
            </Button>
            <Button variant="primary" size="sm" icon="download" onClick={handleDownload} disabled={busy} className={TAP}>
              Download
            </Button>
            <Button variant="ghost" size="sm" icon="refresh" onClick={handleGenerate} disabled={busy} className={TAP}>
              Start over
            </Button>
          </div>
          {/* Revise and Start over are each one proposal action on the rate card. */}
          <AiCostNote feature="proposal" variant="line" />
        </div>
      )}

      {error ? <InlineError alert={false}>{error}</InlineError> : null}
    </div>
  );
};

export default AiProposalSection;
