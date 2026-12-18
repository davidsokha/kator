import { useEffect, useState } from 'react';
import type { TtsGenerationResult, TtsReadiness } from '@kator/contracts';
import { KatorRpcError } from '../agent-client.js';
import {
  Button,
  CheckField,
  Field,
  InlineError,
  Input,
  Modal,
  Segmented,
  StatusBadge,
} from '../ui/primitives.js';
import { FileBrowser, type ListFolder } from './FileBrowser.js';

export interface VoiceGenerationApi {
  readonly listFolder: ListFolder;
  readonly readiness: () => Promise<TtsReadiness>;
  readonly generate: (input: {
    readonly text: string;
    readonly referenceAudioPath: string;
    readonly referenceText: string;
    readonly referenceAuthorized: boolean;
  }) => Promise<{ readonly generation: TtsGenerationResult }>;
  /** Downloads the validated WAV with the session token; media elements cannot send it. */
  readonly fetchOutput: (generationId: string) => Promise<Blob>;
}

const TTS_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  TTS_MODEL_NOT_INSTALLED:
    'Install VoxPocket v6.3 Q8_0 in Settings → Local AI before generating Khmer voice.',
  TTS_WORKER_UNAVAILABLE: 'The native VoxPocket runtime is not available on this computer.',
  TTS_TEXT_INVALID: 'Enter Khmer text to generate speech.',
  TTS_REFERENCE_INVALID: 'Choose a valid local reference WAV file and enter its transcript.',
  TTS_REFERENCE_UNAUTHORIZED: 'Confirm that you have authorization to use this reference voice.',
  TTS_QUEUE_FULL: 'Another local AI task is already queued. Try again after it finishes.',
  TTS_TIMEOUT: 'Voice generation timed out and was stopped.',
  TTS_CANCELLED: 'Voice generation was cancelled.',
  TTS_INVALID_OUTPUT: 'The generated WAV file did not pass validation.',
  TTS_FAILED: 'Voice generation failed.',
  TTS_STORAGE_UNAVAILABLE: 'Could not save the generated WAV file.',
};

function formatTtsError(error: unknown): string {
  if (error instanceof KatorRpcError) {
    return TTS_ERROR_MESSAGES[error.code] ?? 'Voice generation failed.';
  }
  return 'Voice generation failed.';
}

/**
 * Standalone Khmer voice generation (Track B PR 3, ADR-LA-02).
 * Allows users to type Khmer text, choose an authorized reference voice, generate speech
 * with VoxPocket v6.3 Q8_0 (5-step), preview the validated WAV, regenerate, and save WAV
 * without requiring a drama transcript or character roster first.
 */
export function VoicePanel({
  api,
  disabled = false,
  modelRevision = 0,
}: {
  readonly api: VoiceGenerationApi;
  readonly disabled?: boolean | undefined;
  readonly modelRevision?: number | undefined;
}) {
  const [entryPoint, setEntryPoint] = useState<'text' | 'subtitles' | 'dialogue'>('text');
  const [readiness, setReadiness] = useState<TtsReadiness | null>(null);
  const [checkFailed, setCheckFailed] = useState(false);
  const [text, setText] = useState('');
  const [referenceAudioPath, setReferenceAudioPath] = useState('');
  const [referenceText, setReferenceText] = useState('');
  const [referenceAuthorized, setReferenceAuthorized] = useState(false);
  const [pickingReference, setPickingReference] = useState(false);
  const [pickedPaths, setPickedPaths] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<TtsGenerationResult | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);

  // Free the previous take's object URL when it is replaced or the panel closes.
  useEffect(() => {
    if (!audioUrl) return undefined;
    return () => URL.revokeObjectURL(audioUrl);
  }, [audioUrl]);

  useEffect(() => {
    let cancelled = false;
    setCheckFailed(false);
    api.readiness().then(
      (next) => {
        if (!cancelled) setReadiness(next);
      },
      () => {
        if (!cancelled) {
          setReadiness(null);
          setCheckFailed(true);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, modelRevision]);

  const ready = readiness !== null && readiness.modelInstalled && readiness.workerAvailable;
  const canGenerate =
    ready &&
    !disabled &&
    !busy &&
    text.trim().length > 0 &&
    referenceAudioPath.trim().length > 0 &&
    referenceText.trim().length > 0 &&
    referenceAuthorized;

  async function runGenerate() {
    setError(null);
    setBusy(true);
    try {
      const response = await api.generate({
        text: text.trim(),
        referenceAudioPath: referenceAudioPath.trim(),
        referenceText: referenceText.trim(),
        referenceAuthorized,
      });
      const audio = await api.fetchOutput(response.generation.generationId);
      setAudioUrl(URL.createObjectURL(audio));
      setResult(response.generation);
    } catch (err) {
      setError(formatTtsError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="kator-transcript">
      <div className="kator-transcript__group">
        <div className="kator-transcript__row">
          <StatusBadge tone="neutral" label="Khmer Voice · Experimental" />
        </div>

        <Segmented<'text' | 'subtitles' | 'dialogue'>
          ariaLabel="Voice generation mode"
          size="md"
          value={entryPoint}
          options={[
            { value: 'text', label: 'Text' },
            { value: 'subtitles', label: 'Subtitles', disabled: true, title: 'Coming soon' },
            { value: 'dialogue', label: 'Dialogue', disabled: true, title: 'Coming soon' },
          ]}
          onChange={setEntryPoint}
        />

        {checkFailed ? (
          <p className="kator-inspector-hint" role="status">
            Could not check Khmer voice generation availability.
          </p>
        ) : readiness === null ? (
          <p className="kator-inspector-hint" role="status">
            Checking Khmer voice generation availability…
          </p>
        ) : !readiness.modelInstalled ? (
          <p className="kator-inspector-hint">
            Install the Khmer voice model in Settings → Local AI to generate speech.
          </p>
        ) : !readiness.workerAvailable ? (
          <p className="kator-inspector-hint">
            The local Khmer voice runtime is not available on this computer.
          </p>
        ) : (
          <>
            <Field label="Khmer text">
              <textarea
                className="kator-textarea"
                aria-label="Khmer text to synthesize"
                rows={3}
                placeholder="វាយអត្ថបទភាសាខ្មែរនៅទីនេះ…"
                value={text}
                disabled={disabled || busy}
                onChange={(event) => setText(event.target.value)}
              />
            </Field>

            <Field label="Reference voice (WAV)">
              <div className="kator-voice__picker">
                <Input
                  className="kator-voice__path"
                  ariaLabel="Reference audio path"
                  placeholder="Select a local WAV reference…"
                  value={referenceAudioPath}
                  onValueChange={setReferenceAudioPath}
                  disabled={disabled || busy}
                />
                <Button
                  size="sm"
                  disabled={disabled || busy}
                  onClick={() => setPickingReference(true)}
                >
                  Browse…
                </Button>
              </div>
            </Field>

            <Field label="What the reference says">
              <Input
                ariaLabel="Reference audio transcript"
                placeholder="Exact spoken text of the reference WAV"
                value={referenceText}
                onValueChange={setReferenceText}
                disabled={disabled || busy}
              />
            </Field>

            <CheckField
              label="I have authorization to use this reference voice"
              checked={referenceAuthorized}
              disabled={disabled || busy}
              onChange={setReferenceAuthorized}
            />

            <div className="kator-transcript__row">
              <Button
                size="sm"
                variant="primary"
                className="kator-full-btn"
                disabled={!canGenerate}
                onClick={() => void runGenerate()}
              >
                {busy ? 'Generating…' : result ? 'Regenerate' : 'Generate speech'}
              </Button>
              {result && audioUrl ? (
                <a
                  className="kator-button kator-button--sm"
                  href={audioUrl}
                  download={`${result.generationId}.wav`}
                >
                  Save WAV
                </a>
              ) : null}
            </div>

            {error ? <InlineError>{error}</InlineError> : null}

            {result && audioUrl ? (
              <div className="kator-surface-card" role="status">
                <span className="kator-muted">
                  {(result.durationMs / 1000).toFixed(2)}s · {result.sampleRate} Hz ·{' '}
                  {result.channels === 1 ? 'Mono' : `${String(result.channels)}ch`}
                </span>
                <audio
                  controls
                  aria-label="Generated Khmer voice preview"
                  src={audioUrl}
                />
              </div>
            ) : null}
          </>
        )}
      </div>

      {pickingReference ? (
        <Modal
          open
          title="Choose authorized reference WAV"
          onClose={() => setPickingReference(false)}
        >
          <FileBrowser
            listFolder={api.listFolder}
            mode="media"
            selected={pickedPaths}
            onSelectedChange={setPickedPaths}
            disabled={busy}
          />
          <div className="kator-transcript__row">
            <Button
              size="sm"
              variant="primary"
              disabled={pickedPaths.length === 0}
              onClick={() => {
                if (pickedPaths[0]) setReferenceAudioPath(pickedPaths[0]);
                setPickingReference(false);
              }}
            >
              Use selected WAV
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPickingReference(false)}>
              Cancel
            </Button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
