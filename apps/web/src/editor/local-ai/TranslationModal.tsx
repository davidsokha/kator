import { useEffect, useState } from 'react';
import { FileTextIcon, TerminalIcon, TranslateIcon } from '../../ui/icons.js';
import { Button, CheckField, Modal, Notice, Segmented, StatusBadge } from '../../ui/primitives.js';

export interface TranslationModalProps {
  readonly open: boolean;
  readonly lineCount: number;
  readonly onClose: () => void;
}

export function TranslationModal({ open, lineCount, onClose }: TranslationModalProps) {
  const [showConsent, setShowConsent] = useState(false);
  const [provider, setProvider] = useState<'codex' | 'claude'>('codex');
  const [consent, setConsent] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setShowConsent(false);
    setConsent(false);
    setNotice(null);
  }, [open]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Translate dialogue"
      description="General dialogue translation needs a workflow. Local models are not used for this step."
      size="md"
      footer={
        <Button variant="ghost" onClick={onClose}>
          Done
        </Button>
      }
    >
      <div className="kator-la-translate">
        <p className="kator-la-hint">
          Choose how to fill the Khmer column for these {lineCount} lines. Nothing is sent anywhere
          until you approve it.
        </p>

        <div className="kator-la-translate__option">
          <div className="kator-la-translate__option-head">
            <span className="kator-la-translate__option-title">
              <TerminalIcon size={16} />
              Use your agent
            </span>
            <StatusBadge tone="neutral" label="Explicit consent" />
          </div>
          <p className="kator-la-hint">
            Uses the Codex or Claude connection already configured in Kator. Only the dialogue text
            you approve is sent; no media or audio.
          </p>
          {!showConsent ? (
            <Button size="sm" variant="secondary" onClick={() => setShowConsent(true)}>
              Ask agent…
            </Button>
          ) : (
            <div className="kator-la-translate__consent">
              <Segmented
                ariaLabel="Agent provider"
                size="sm"
                fit="content"
                value={provider}
                options={[
                  { value: 'codex', label: 'Codex' },
                  { value: 'claude', label: 'Claude' },
                ]}
                onChange={setProvider}
              />
              <Notice tone="warning">
                Sending {lineCount} dialogue lines to {provider === 'codex' ? 'Codex' : 'Claude'}{' '}
                leaves this computer and uses your provider account. The original media, audio and
                voice references stay local.
              </Notice>
              <CheckField
                label={`I agree to send these ${lineCount} lines to ${provider === 'codex' ? 'Codex' : 'Claude'}.`}
                checked={consent}
                onChange={setConsent}
              />
              <div className="kator-la-translate__consent-actions">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setShowConsent(false);
                    setConsent(false);
                  }}
                >
                  Cancel
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!consent}
                  onClick={() =>
                    setNotice(
                      'Consent recorded. In Kator this opens the Agent panel with the translated dialogue as a staged proposal; this prototype sends nothing.',
                    )
                  }
                >
                  Start agent translation
                </Button>
              </div>
            </div>
          )}
        </div>

        <div className="kator-la-translate__option">
          <span className="kator-la-translate__option-title">
            <FileTextIcon size={16} />
            Import translated subtitles
          </span>
          <p className="kator-la-hint">
            Use a translated .srt, .vtt or .ass file with matching timecodes. The original text
            stays untouched.
          </p>
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              setNotice(
                'Import uses the existing subtitle file picker in Kator; this prototype reads no files.',
              )
            }
          >
            Import .srt…
          </Button>
        </div>

        <div className="kator-la-translate__option">
          <span className="kator-la-translate__option-title">
            <TranslateIcon size={16} />
            Translate manually
          </span>
          <p className="kator-la-hint">
            Type in the Khmer column beside each line, or edit the original text first.
          </p>
          <Button size="sm" variant="secondary" onClick={onClose}>
            Back to the table
          </Button>
        </div>

        {notice ? (
          <Notice tone="info" className="kator-la-translate__notice">
            {notice}
          </Notice>
        ) : null}
      </div>
    </Modal>
  );
}
