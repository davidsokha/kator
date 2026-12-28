import { useEffect, useRef, useState } from 'react';
import {
  BUILTIN_KHMER_VOICE_PRESETS,
  KOKORO_DEFAULT_VOICE_ID,
  type TtsProgress,
  type TtsGenerationResult,
  type TtsReadiness,
} from '@kator/contracts';
import {
  MicrophoneIcon,
  RefreshIcon,
  StopIcon,
  DownloadIcon,
  CloseIcon,
  PasteIcon,
} from '../ui/icons.js';
import { KatorRpcError } from '../agent-client.js';
import {
  Button,
  Segmented,
  CheckField,
  ContextMenuGroup,
  ContextMenuTrigger,
  Field,
  InlineError,
  Input,
  Modal,
  Select,
  type ContextMenuEntry,
} from '../ui/primitives.js';
import { VOICES_UNREADABLE, type DubbingClient } from './dubbing-client.js';
import {
  englishVoiceInstalled,
  englishVoiceModels,
  isEnglishVoiceId,
  useVoiceList,
  voiceChoices,
  type SpeechLanguage,
} from './voice-catalog.js';
import type { LocalAiApi } from './local-models-store.js';
import { MissingModel } from './MissingModel.js';
import { FileBrowser, type ListFolder } from './FileBrowser.js';

const CUSTOM_VOICE_ID = '__custom__';
const DEFAULT_VOICE_ID = BUILTIN_KHMER_VOICE_PRESETS[0]?.id ?? CUSTOM_VOICE_ID;

/** Module-level cache so Speak state survives switching between right-panel tabs. */
interface PersistedSpeakState {
  text: string;
  selectedVoice: string;
  /** The Khmer voice to return to from English. */
  khmerVoice: string;
  /** The English voice to return to from Khmer. */
  englishVoice: string;
  referenceAudioPath: string;
  referenceText: string;
  referenceAuthorized: boolean;
  result: TtsGenerationResult | null;
  /** The words `result` speaks; the text may have been changed since. */
  spokenText: string;
  audioUrl: string | null;
}

const newSpeakState = (): PersistedSpeakState => ({
  text: '',
  selectedVoice: DEFAULT_VOICE_ID,
  khmerVoice: DEFAULT_VOICE_ID,
  englishVoice: KOKORO_DEFAULT_VOICE_ID,
  referenceAudioPath: '',
  referenceText: '',
  referenceAuthorized: false,
  result: null,
  spokenText: '',
  audioUrl: null,
});

/** One draft and take for each project, so a project never shows another one's words. */
const speakStates = new Map<string, PersistedSpeakState>();

function speakStateOf(projectId: string): PersistedSpeakState {
  const known = speakStates.get(projectId);
  if (known) return known;
  const created = newSpeakState();
  speakStates.set(projectId, created);
  return created;
}

/** Test helper to reset persisted state between isolated unit tests. */
export function resetPersistedVoicePanelState(): void {
  for (const state of speakStates.values()) {
    if (state.audioUrl) URL.revokeObjectURL(state.audioUrl);
  }
  speakStates.clear();
}

export interface VoiceGenerationApi {
  readonly listFolder: ListFolder;
  readonly readiness: () => Promise<TtsReadiness>;
  readonly generate: (
    input: {
      readonly text: string;
      readonly quality?: import('@kator/contracts').SpeechQuality;
      readonly voicePresetId?: string | undefined;
      readonly referenceAudioPath?: string | undefined;
      readonly referenceText?: string | undefined;
      readonly referenceAuthorized?: boolean | undefined;
    },
    options: { signal: AbortSignal; onProgress: (p: TtsProgress) => void },
  ) => Promise<{ readonly generation: TtsGenerationResult }>;
  /** Downloads the validated WAV with the session token; media elements cannot send it. */
  readonly fetchOutput: (generationId: string) => Promise<Blob>;
}

const TTS_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  TTS_MODEL_NOT_INSTALLED:
    'Install VoxCPM2 or VoxPocket in Settings → Local AI before generating Khmer voice.',
  TTS_WORKER_UNAVAILABLE: 'The native speech runtime is not available on this computer.',
  TTS_TEXT_INVALID: 'Enter Khmer text to generate speech.',
  TTS_REFERENCE_INVALID: 'Choose a valid local reference WAV file and enter its transcript.',
  TTS_REFERENCE_UNAUTHORIZED: 'Confirm that you have authorization to use this reference voice.',
  TTS_QUEUE_FULL: 'Another local AI task is already queued. Try again after it finishes.',
  TTS_TIMEOUT: 'Voice generation timed out and was stopped.',
  TTS_CANCELLED: 'Voice generation was cancelled.',
  TTS_INVALID_OUTPUT: 'Audio checks failed. Try a shorter phrase or a clearer voice reference.',
  TTS_FAILED: 'Voice generation failed.',
  TTS_STORAGE_UNAVAILABLE: 'Could not save the generated WAV file.',
};

function formatTtsError(error: unknown): string {
  if (error instanceof KatorRpcError) {
    return TTS_ERROR_MESSAGES[error.code] ?? 'Voice generation failed.';
  }
  return 'Voice generation failed.';
}

interface VoicePanelProps {
  /** Whose draft and take to show. */
  readonly projectId?: string | undefined;
  readonly api: VoiceGenerationApi;
  readonly dubbingClient?: DubbingClient | undefined;
  readonly onOpenVoices?: (() => void) | undefined;
  readonly disabled?: boolean | undefined;
  readonly onRepairEngine?: (() => Promise<void>) | undefined;
  readonly onOpenModels?: (() => void) | undefined;
  readonly onOpenUpdates?: (() => void) | undefined;
  readonly onStageSpeech?:
    ((generationId: string, spokenText: string) => Promise<void>) | undefined;
  /** A voice chosen elsewhere, such as in Assets, to select here once. */
  readonly requestedVoice?: string | undefined;
  readonly onRequestedVoiceTaken?: (() => void) | undefined;
  readonly modelRevision?: number | undefined;
  /** Downloads a missing voice model. */
  readonly localAiApi?: LocalAiApi | undefined;
}

/**
 * Standalone Khmer voice generation (Track B PR 3, ADR-LA-02).
 * Allows users to type or paste Khmer text, choose a built-in, My Voices, or authorized custom WAV
 * voice, generate speech with VoxPocket v6.3 Q8_0 (5-step), preview the WAV, and save WAV.
 */
export function VoicePanel(props: VoicePanelProps) {
  // Another project starts from its own draft, not from what this one had on screen.
  return <ProjectVoicePanel key={props.projectId ?? ''} {...props} />;
}

function ProjectVoicePanel({
  projectId = '',
  api,
  dubbingClient,
  onOpenVoices,
  disabled = false,
  modelRevision = 0,
  localAiApi,
  requestedVoice,
  onRequestedVoiceTaken,
  onStageSpeech,
  onRepairEngine,
  onOpenModels,
  onOpenUpdates,
}: VoicePanelProps) {
  const [persistedSpeak] = useState(() => speakStateOf(projectId));
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [readiness, setReadiness] = useState<TtsReadiness | null>(null);
  const [recheck, setRecheck] = useState(0);
  const [repairing, setRepairing] = useState(false);
  const [repairFailed, setRepairFailed] = useState(false);
  function retry() {
    setReadiness(null);
    setCheckFailed(false);
    setRecheck((n) => n + 1);
  }
  async function repair() {
    if (!onRepairEngine || repairing) return;
    setRepairing(true);
    setRepairFailed(false);
    try {
      await onRepairEngine();
      retry();
    } catch {
      setRepairFailed(true);
    } finally {
      setRepairing(false);
    }
  }
  const [checkFailed, setCheckFailed] = useState(false);
  const voiceList = useVoiceList(dubbingClient);
  const [quality, setQuality] = useState<import('@kator/contracts').SpeechQuality>('standard');
  const [selectedVoice, setSelectedVoice] = useState<string>(() => persistedSpeak.selectedVoice);
  const [text, setText] = useState(() => persistedSpeak.text);
  const [referenceAudioPath, setReferenceAudioPath] = useState(
    () => persistedSpeak.referenceAudioPath,
  );
  const [referenceText, setReferenceText] = useState(() => persistedSpeak.referenceText);
  const [referenceAuthorized, setReferenceAuthorized] = useState(
    () => persistedSpeak.referenceAuthorized,
  );
  const [pickingReference, setPickingReference] = useState(false);
  const [pickedPaths, setPickedPaths] = useState<readonly string[]>([]);
  const request = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<TtsProgress>({ stage: 'preparing' });
  const [staging, setStaging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<TtsGenerationResult | null>(() => persistedSpeak.result);
  const [audioUrl, setAudioUrl] = useState<string | null>(() => persistedSpeak.audioUrl);

  // Sync draft + last take to module-level store so switching tabs never loses work.
  useEffect(() => {
    persistedSpeak.text = text;
    persistedSpeak.selectedVoice = selectedVoice;
    persistedSpeak[isEnglishVoiceId(selectedVoice) ? 'englishVoice' : 'khmerVoice'] = selectedVoice;
    persistedSpeak.referenceAudioPath = referenceAudioPath;
    persistedSpeak.referenceText = referenceText;
    persistedSpeak.referenceAuthorized = referenceAuthorized;
    persistedSpeak.result = result;
    persistedSpeak.audioUrl = audioUrl;
  }, [
    persistedSpeak,
    text,
    selectedVoice,
    referenceAudioPath,
    referenceText,
    referenceAuthorized,
    result,
    audioUrl,
  ]);

  // Live elapsed timer while VoxPocket is synthesizing (honest elapsed time, no fake progress).
  useEffect(() => {
    if (!busy) {
      setElapsedMs(0);
      return undefined;
    }
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setElapsedMs(Date.now() - startedAt);
    }, 100);
    return () => window.clearInterval(timer);
  }, [busy]);

  // A voice that is gone gives way to the first one that is installed.
  useEffect(() => {
    if (voiceList.status !== 'ready') return;
    const { presets, userPresets } = voiceList;
    const known = (id: string) =>
      id === CUSTOM_VOICE_ID ||
      isEnglishVoiceId(id) ||
      userPresets.some((preset) => preset.id === id) ||
      presets.some((preset) => preset.id === id);
    const fallback = presets[0]?.id ?? CUSTOM_VOICE_ID;
    if (!known(persistedSpeak.khmerVoice)) persistedSpeak.khmerVoice = fallback;
    setSelectedVoice((current) => (known(current) ? current : fallback));
  }, [persistedSpeak, voiceList]);

  useEffect(() => {
    if (!requestedVoice) return;
    setSelectedVoice(requestedVoice);
    onRequestedVoiceTaken?.();
  }, [requestedVoice, onRequestedVoiceTaken]);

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
  }, [api, modelRevision, recheck]);

  const isCustomVoice = selectedVoice === CUSTOM_VOICE_ID;
  const isEnglishVoice = isEnglishVoiceId(selectedVoice);
  const khmerReady = readiness !== null && readiness.modelInstalled && readiness.workerAvailable;
  const englishReady =
    englishVoiceInstalled(readiness, selectedVoice) && readiness?.englishWorkerAvailable === true;
  const ready = isEnglishVoice ? englishReady : khmerReady;
  /** What is missing for this voice is then the engine, not the model. */
  const modelInstalled = isEnglishVoice
    ? englishVoiceInstalled(readiness, selectedVoice)
    : readiness?.modelInstalled === true;
  const anyReady =
    khmerReady ||
    (readiness?.englishInstalled === true && readiness.englishWorkerAvailable === true);
  const canGenerate =
    ready &&
    !disabled &&
    !busy &&
    text.trim().length > 0 &&
    (!isCustomVoice ||
      (referenceAudioPath.trim().length > 0 &&
        referenceText.trim().length > 0 &&
        referenceAuthorized));

  const language: SpeechLanguage = isEnglishVoice ? 'en' : 'km';
  const voiceOptions = [
    ...voiceChoices(voiceList)
      .filter((voice) => voice.language === language)
      .map(({ id, label }) => ({ value: id, label })),
    ...(language === 'km' ? [{ value: CUSTOM_VOICE_ID, label: 'Custom WAV reference…' }] : []),
  ];

  const activeVoiceLabel =
    voiceOptions.find((o) => o.value === selectedVoice)?.label ?? 'Khmer voice';

  async function pasteFromClipboard() {
    try {
      const clip = await navigator.clipboard.readText();
      if (!clip) return;
      const el = textareaRef.current;
      if (el && typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number') {
        const start = el.selectionStart;
        const end = el.selectionEnd;
        setText((prev) => `${prev.slice(0, start)}${clip}${prev.slice(end)}`);
      } else {
        setText((prev) => (prev ? `${prev}${clip}` : clip));
      }
    } catch {
      setError('Could not access the clipboard. Paste with Ctrl+V.');
    }
  }

  async function copySelection() {
    const el = textareaRef.current;
    const selected =
      el && el.selectionStart !== el.selectionEnd
        ? text.slice(el.selectionStart, el.selectionEnd)
        : text;
    if (!selected) return;
    try {
      await navigator.clipboard.writeText(selected);
    } catch {
      setError('Could not copy text. Try Ctrl+C.');
    }
  }

  async function cutSelection() {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = start !== end ? text.slice(start, end) : text;
    if (!selected) return;
    try {
      await navigator.clipboard.writeText(selected);
    } catch {
      setError('Could not cut text. Your text is unchanged. Try Ctrl+X.');
      return;
    }
    setText((prev) =>
      prev !== text ? prev : start === end ? '' : prev.slice(0, start) + prev.slice(end),
    );
  }

  const textContextMenu: readonly ContextMenuEntry[] = [
    {
      id: 'paste',
      label: 'Paste',
      shortcut: 'Ctrl+V',
      disabled: disabled || busy,
      onSelect: () => void pasteFromClipboard(),
    },
    {
      id: 'copy',
      label: 'Copy',
      shortcut: 'Ctrl+C',
      disabled: text.length === 0,
      onSelect: copySelection,
    },
    {
      id: 'cut',
      label: 'Cut',
      shortcut: 'Ctrl+X',
      disabled: disabled || busy || text.length === 0,
      onSelect: cutSelection,
    },
    { id: 'sep-1', type: 'separator' },
    {
      id: 'select-all',
      label: 'Select all',
      shortcut: 'Ctrl+A',
      disabled: text.length === 0,
      onSelect: () => {
        textareaRef.current?.focus();
        textareaRef.current?.select();
      },
    },
    {
      id: 'clear',
      label: 'Clear text',
      disabled: disabled || busy || text.length === 0,
      onSelect: () => setText(''),
    },
  ];

  async function runGenerate() {
    setError(null);
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const spokenText = text.trim();
    setProgress({ stage: 'preparing' });
    setBusy(true);
    try {
      const response = await api.generate(
        isCustomVoice
          ? {
              ...(quality === 'standard' ? {} : { quality }),
              text: text.trim(),
              referenceAudioPath: referenceAudioPath.trim(),
              referenceText: referenceText.trim(),
              referenceAuthorized,
            }
          : {
              ...(quality === 'standard' ? {} : { quality }),
              text: text.trim(),
              voicePresetId: selectedVoice,
            },
        { signal: controller.signal, onProgress: setProgress },
      );
      controller.signal.throwIfAborted();
      setProgress({ stage: 'loading' });
      const audio = await api.fetchOutput(response.generation.generationId);
      controller.signal.throwIfAborted();
      const nextUrl = URL.createObjectURL(audio);
      if (persistedSpeak.audioUrl && persistedSpeak.audioUrl !== nextUrl) {
        URL.revokeObjectURL(persistedSpeak.audioUrl);
      }
      persistedSpeak.audioUrl = nextUrl;
      persistedSpeak.result = response.generation;
      persistedSpeak.spokenText = spokenText;
      setAudioUrl(nextUrl);
      setResult(response.generation);
    } catch (err) {
      if (!controller.signal.aborted) setError(formatTtsError(err));
    } finally {
      request.current = null;
      setBusy(false);
    }
  }

  return (
    <div className="kator-transcript">
      <div className="kator-transcript__group">
        {checkFailed ? (
          <>
            <p className="kator-inspector-hint" role="alert">
              Could not check Khmer voice generation availability.
            </p>
            <Button size="sm" onClick={retry}>
              Retry
            </Button>
          </>
        ) : readiness === null ? (
          <p className="kator-inspector-hint" role="status">
            Checking Khmer voice generation availability…
          </p>
        ) : !anyReady && !readiness.modelInstalled ? (
          <>
            <p className="kator-inspector-hint">
              Install a voice model (VoxPocket, VoxCPM2, or Kokoro-82M) in Settings → Local AI to
              generate speech.
            </p>
            {onOpenModels && (
              <Button size="sm" onClick={onOpenModels}>
                Open Local AI
              </Button>
            )}
          </>
        ) : !anyReady && !readiness.workerAvailable ? (
          <>
            <strong>Voice engine missing</strong>
            <p className="kator-inspector-hint" role="status">
              {repairing
                ? 'Downloading and verifying the voice engine…'
                : repairFailed
                  ? 'Repair failed. Check your connection, update Kator or reinstall it. Your voice model is already installed.'
                  : onRepairEngine
                    ? 'Repair downloads the matching engine from GitHub. Your text and voices stay on this computer.'
                    : import.meta.env.DEV
                      ? 'Check the desktop:dev terminal for voice setup progress. Retry when the build finishes.'
                      : 'Update or reinstall Kator on the computer running the local server. Your voice model is already installed.'}
            </p>
            <div className="kator-row">
              {onRepairEngine && (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={repairing}
                  data-agent-confirm="Download and install the voice engine from GitHub"
                  onClick={() => void repair()}
                >
                  Repair voice engine
                </Button>
              )}
              <Button size="sm" disabled={repairing} onClick={retry}>
                Retry
              </Button>
              {repairFailed && onOpenUpdates && (
                <Button size="sm" variant="ghost" onClick={onOpenUpdates}>
                  Updates
                </Button>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="kator-dubbing-field">
              <span className="kator-dubbing-field-label">Language</span>
              <Segmented<SpeechLanguage>
                ariaLabel="Speech language"
                size="sm"
                disabled={disabled || busy}
                value={language}
                options={[
                  {
                    value: 'km',
                    label: 'Khmer',
                    icon: (
                      <span className="kator-language-letter" aria-hidden="true">
                        ក
                      </span>
                    ),
                  },
                  {
                    value: 'en',
                    label: 'English',
                    icon: (
                      <span className="kator-language-letter" aria-hidden="true">
                        A
                      </span>
                    ),
                  },
                ]}
                onChange={(next) =>
                  setSelectedVoice(
                    next === 'en' ? persistedSpeak.englishVoice : persistedSpeak.khmerVoice,
                  )
                }
              />
            </div>

            <div className="kator-dubbing-field">
              <div className="kator-dubbing-field-head">
                <span className="kator-dubbing-field-label">
                  {isEnglishVoice ? 'English text' : 'Khmer text'}
                </span>
                <div className="kator-voice-text-actions">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={disabled || busy}
                    onClick={() => void pasteFromClipboard()}
                  >
                    <PasteIcon size={14} /> Paste
                  </Button>
                  {text.length > 0 ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={disabled || busy}
                      onClick={() => setText('')}
                    >
                      <CloseIcon size={14} /> Clear
                    </Button>
                  ) : null}
                </div>
              </div>
              <ContextMenuGroup items={() => textContextMenu}>
                <ContextMenuTrigger payload="khmer-text" disabled={disabled || busy}>
                  <textarea
                    ref={textareaRef}
                    className="kator-textarea"
                    aria-label={
                      isEnglishVoice ? 'English text to synthesize' : 'Khmer text to synthesize'
                    }
                    rows={4}
                    placeholder={
                      isEnglishVoice
                        ? 'Type or paste English text here…'
                        : 'វាយអត្ថបទភាសាខ្មែរនៅទីនេះ…'
                    }
                    value={text}
                    disabled={disabled || busy}
                    onChange={(event) => setText(event.target.value)}
                  />
                </ContextMenuTrigger>
              </ContextMenuGroup>
            </div>

            <div className="kator-dubbing-field">
              <div className="kator-dubbing-field-head">
                <span className="kator-dubbing-field-label">Voice</span>
                {onOpenVoices ? (
                  <Button size="sm" variant="ghost" onClick={onOpenVoices}>
                    Manage voices
                  </Button>
                ) : null}
              </div>
              <Select
                ariaLabel={isEnglishVoice ? 'English voice' : 'Khmer voice'}
                size="sm"
                value={selectedVoice}
                options={voiceOptions}
                disabled={disabled || busy}
                onChange={setSelectedVoice}
              />
            </div>

            {!ready && modelInstalled ? (
              <>
                <InlineError>The voice engine is missing. Update Kator to get it.</InlineError>
                {onOpenUpdates ? (
                  <Button size="sm" onClick={onOpenUpdates}>
                    Open updates
                  </Button>
                ) : null}
              </>
            ) : isEnglishVoice ? (
              !englishReady ? (
                <MissingModel
                  api={localAiApi}
                  ids={englishVoiceModels(selectedVoice)}
                  message="Download this voice to generate English narration."
                  onOpenModels={onOpenModels}
                />
              ) : null
            ) : !khmerReady ? (
              <MissingModel
                api={localAiApi}
                ids={['voxpocket-v6.3']}
                message="Install VoxPocket to generate Khmer speech."
                onOpenModels={onOpenModels}
              />
            ) : (
              <SpeechQualitySelector
                readiness={readiness}
                disabled={busy || disabled}
                quality={quality}
                setQuality={setQuality}
              />
            )}
            {isCustomVoice ? (
              <>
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
              </>
            ) : null}

            <div className="kator-transcript__row">
              <Button
                size="md"
                variant="export"
                className="kator-full-btn"
                disabled={!busy && !canGenerate}
                onClick={() => (busy ? request.current?.abort() : void runGenerate())}
              >
                {busy ? (
                  <>
                    <StopIcon /> Cancel
                  </>
                ) : result ? (
                  <>
                    <RefreshIcon /> Regenerate
                  </>
                ) : (
                  <>
                    <MicrophoneIcon /> Generate speech
                  </>
                )}
              </Button>
              {result && audioUrl && !busy ? (
                <a
                  className="kator-button kator-button--sm"
                  href={audioUrl}
                  download={`${result.generationId}.wav`}
                >
                  <DownloadIcon /> Save WAV
                </a>
              ) : null}
            </div>

            {busy ? (
              <div className="kator-voice-generating" role="status" aria-live="polite">
                <div className="kator-voice-wave" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                  <span />
                  <span />
                </div>
                <div className="kator-voice-generating__copy">
                  <span className="kator-voice-generating__title">
                    {
                      {
                        preparing: 'Preparing voice…',
                        queued: 'Waiting for worker…',
                        synthesizing: `Synthesizing ${isEnglishVoice ? 'English' : 'Khmer'} speech…`,
                        validating: 'Checking audio…',
                        joining: 'Finishing audio…',
                        loading: 'Loading preview…',
                      }[progress.stage]
                    }
                  </span>
                  <span className="kator-muted">
                    {progress.total
                      ? (progress.completed ?? 0) + '/' + progress.total + ' complete · '
                      : null}
                    {(progress.attempt ?? 1) > 1 ? 'Take ' + progress.attempt + ' · ' : null}
                    {progress.backend
                      ? {
                          cuda: 'GPU (CUDA)',
                          vulkan: 'GPU (Vulkan)',
                          cpu: 'CPU',
                          'cpu-fallback': 'CPU fallback',
                        }[progress.backend]
                      : activeVoiceLabel}{' '}
                    · {(elapsedMs / 1000).toFixed(1)}s
                  </span>
                  <progress
                    value={progress.total && progress.total > 1 ? progress.completed : undefined}
                    max={progress.total ?? 1}
                    className="kator-dubbing-meter"
                    aria-label="Speech generation"
                  />
                </div>
              </div>
            ) : null}

            {onStageSpeech && result && audioUrl && !busy && (
              <Button
                variant="secondary"
                size="sm"
                disabled={disabled || staging}
                data-agent-confirm="Add speech to the timeline at the playhead"
                onClick={() => {
                  setStaging(true);
                  setError(null);
                  void onStageSpeech(result.generationId, persistedSpeak.spokenText)
                    .catch(() =>
                      setError(
                        'Could not add speech. Check the playhead position and speech track, then try again.',
                      ),
                    )
                    .finally(() => setStaging(false));
                }}
              >
                Add at playhead
              </Button>
            )}
            {voiceList.status === 'failed' ? (
              <InlineError>Could not load saved voices. Reopen Speak to retry.</InlineError>
            ) : null}
            {voiceList.unreadable ? (
              <p className="kator-inspector-hint" role="status">
                {VOICES_UNREADABLE}
              </p>
            ) : null}
            {error ? <InlineError>{error}</InlineError> : null}

            {result && audioUrl && !busy ? (
              <div className="kator-surface-card" role="status">
                <span className="kator-muted">
                  {(result.durationMs / 1000).toFixed(2)}s · {result.sampleRate} Hz ·{' '}
                  {result.channels === 1 ? 'Mono' : `${String(result.channels)}ch`}
                </span>
                <audio
                  className="kator-voice-take"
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

export function SpeechQualitySelector({
  readiness,
  disabled,
  quality,
  setQuality,
}: {
  readiness: Pick<TtsReadiness, 'premiumInstalled' | 'pocketInstalled'>;
  disabled: boolean;
  quality: import('@kator/contracts').SpeechQuality;
  setQuality: (value: import('@kator/contracts').SpeechQuality) => void;
}) {
  return (
    <div className="kator-stack">
      <Segmented
        ariaLabel="Speech quality"
        size="sm"
        disabled={disabled}
        value={quality}
        onChange={setQuality}
        options={[
          ...(readiness.pocketInstalled === false
            ? []
            : [
                { value: 'fast' as const, label: 'Fast' },
                { value: 'balanced' as const, label: 'Balanced' },
              ]),
          { value: 'standard' as const, label: 'Quality' },
          { value: 'studio' as const, label: 'Studio' },
        ]}
      />
      <span className="kator-muted">
        {readiness.premiumInstalled && quality !== 'fast' && quality !== 'balanced'
          ? 'VoxCPM2 · 10 steps'
          : quality === 'balanced'
            ? 'VoxPocket · 10 steps'
            : quality === 'studio'
              ? 'VoxPocket · 8 steps'
              : 'VoxPocket · 5 steps'}
        {quality === 'studio' ? ' · Two takes per segment' : ''}
      </span>
    </div>
  );
}
