import { SpeechQualitySelector } from './VoicePanel.js';
import { ModelPicker } from './AgentChatPanel.js';
import { useEffect, useState } from 'react';
import {
  BUILTIN_KHMER_VOICE_PRESETS,
  type DubbingCue,
  type DubbingCueWarning,
  type DubbingMode,
  type DubbingSession,
  type DubbingVoiceAssignment,
  type UserVoicePreset,
  type KhmerVoicePreset,
} from '@kator/contracts';
import { khmerVoiceChoices, voiceLabel } from './voice-catalog.js';
import { Button, Input, Segmented, Select, StatusBadge } from '../ui/primitives.js';
import {
  AudioWaveformIcon,
  CheckIcon,
  LockIcon,
  PauseIcon,
  PlayIcon,
  RefreshIcon,
  UnlockIcon,
} from '../ui/icons.js';

const dubSteps = [
  ['separating', 'Separating dialogue from music and effects…'],
  ['extracting_cues', 'Transcribing speech and reading subtitles…'],
  ['translating', 'Translating subtitles into Khmer…'],
  ['synthesizing', 'Generating Khmer speech…'],
  ['mixing', 'Mixing the dubbed audio…'],
] as const;

const retryLabels: Partial<Record<DubbingSession['stage'], string>> = {
  separating: 'Retry separation',
  extracting_cues: 'Retry transcription',
  translating: 'Retry translation',
  synthesizing: 'Retry missing voices',
  mixing: 'Retry audio mix',
};
function DubProgress({
  snapshot,
  stage,
  onCancel,
}: {
  snapshot: DubbingSession | null;
  stage: DubbingSession['stage'] | 'starting';
  onCancel: () => void;
}) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    setElapsed(0);
    const started = performance.now();
    const timer = window.setInterval(
      () => setElapsed(Math.floor((performance.now() - started) / 1000)),
      1000,
    );
    return () => window.clearInterval(timer);
  }, [stage]);
  const total = snapshot?.cues.length ?? 0;
  const voiced =
    snapshot?.cues.filter((c) => c.generationId && c.cacheKey && c.status !== 'failed').length ?? 0;
  const fraction =
    stage === 'synthesizing' && total
      ? voiced / total
      : stage === 'extracting_cues' || stage === 'separating'
        ? snapshot?.workFraction
        : null;
  const backend = snapshot?.voiceBackend;
  const activity = snapshot?.activity;
  const detail =
    stage === 'translating'
      ? activity === 'tightening'
        ? snapshot?.translatedCharacters
          ? 'Shortening overflowing lines · ' +
            snapshot.translatedCharacters.toLocaleString() +
            ' characters received'
          : 'Shortening overflowing lines to fit available pauses'
        : snapshot?.translatedCharacters
          ? total +
            ' lines · ' +
            snapshot.translatedCharacters.toLocaleString() +
            ' characters received'
          : total + ' lines · Waiting for provider'
      : stage === 'synthesizing'
        ? voiced +
          ' of ' +
          total +
          ' lines voiced' +
          (backend
            ? ' · ' +
              (
                {
                  cuda: 'GPU (CUDA)',
                  vulkan: 'GPU (Vulkan)',
                  cpu: 'CPU',
                  'cpu-fallback': 'CPU fallback',
                } as const
              )[backend]
            : '')
        : stage === 'mixing'
          ? activity === 'verifying'
            ? 'Checking final audio'
            : voiced + ' voice clips · Music and effects'
          : stage === 'extracting_cues'
            ? activity === 'ocr'
              ? 'Scanning for burned-in subtitles'
              : activity === 'asr'
                ? 'Recognizing speech'
                : 'Finding pauses'
            : stage === 'separating'
              ? activity === 'checking'
                ? 'Verifying both tracks'
                : activity === 'decoding'
                  ? 'Preparing stereo audio'
                  : 'Isolating voices · HTDemucs'
              : 'Starting local processing';
  const index = dubSteps.findIndex(([id]) => id === stage);
  const step = dubSteps[index];
  return (
    <div className="kator-dubbing-progress">
      <div className="kator-dubbing-progress__head">
        <div className="kator-voice-wave" aria-hidden="true">
          <span />
          <span />
          <span />
          <span />
          <span />
        </div>
        <strong>Khmer dub</strong>
        <span role="timer" aria-label="Elapsed time" className="kator-num">
          {String(Math.floor(elapsed / 60)).padStart(2, '0')}:
          {String(elapsed % 60).padStart(2, '0')}
        </span>
        <Button variant="secondary" size="sm" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      <div className="kator-dubbing-progress__track" aria-hidden="true">
        {dubSteps.map(([id], i) => (
          <span key={id} data-current={i === index} />
        ))}
      </div>
      <div role="status" className="kator-dubbing-progress__detail">
        <span>
          {stage === 'translating' && activity === 'tightening'
            ? 'Tightening overflowing lines…'
            : stage === 'synthesizing' && snapshot?.speechModel
              ? snapshot.speechModel + ' · Generating speech…'
              : (step?.[1] ?? 'Preparing dub…')}
        </span>
        {step && (
          <span className="kator-num">
            {index + 1} / {dubSteps.length}
          </span>
        )}
      </div>
      <div className="kator-dubbing-progress__detail kator-muted">
        <span>{detail}</span>
        {fraction != null && <span className="kator-num">{Math.round(fraction * 100)}%</span>}
      </div>
      <progress
        className="kator-dubbing-meter"
        aria-label="Current step progress"
        max={1}
        value={fraction ?? undefined}
      />
    </div>
  );
}

export interface DubbingPanelProps {
  readonly snapshot?: DubbingSession | null;
  readonly translationPicker?: import('./use-translation-model.js').TranslationModel;
  readonly pendingStep?: DubbingSession['stage'] | 'starting' | null;
  readonly session: DubbingSession;
  readonly onOpenVoices?: (() => void) | undefined;
  readonly builtinPresets?: readonly KhmerVoicePreset[] | undefined;
  readonly userPresets?: readonly UserVoicePreset[] | undefined;
  readonly onModeChange: (mode: DubbingMode) => void;
  readonly speechQuality?: import('@kator/contracts').DubQuality;
  readonly onSpeechQualityChange?: (quality: import('@kator/contracts').DubQuality) => void;
  readonly onSourceChange?: ((source: string) => void) | undefined;
  readonly onGenerateDub: (options: {
    readonly externalTextConsent: boolean;
    readonly repairOverflow?: boolean;
    readonly translationProvider?: string;
    readonly translationModel?: string;
    readonly reasoningEffort?: string;
  }) => void;
  readonly onCancel: () => void;
  readonly onInstallMissingModel: (modelId: string) => void;
  readonly onUpdateCue: (
    cueId: string,
    patch: Partial<Pick<DubbingCue, 'captionText' | 'spokenText' | 'speakerId' | 'locked'>>,
  ) => void;
  readonly onRegenerateCue: (cueId: string) => void;
  readonly onAuditionCue: (cueId: string, source: 'original' | 'dub') => void;
  readonly playingAudition?:
    { readonly cueId: string; readonly source: 'original' | 'dub' } | null | undefined;
  readonly onUpdateVoice: (
    speakerId: string,
    patch: Partial<Pick<DubbingVoiceAssignment, 'referenceId' | 'pitchRatio'>>,
  ) => void;
  readonly onStageDub: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
  return `${Math.round(bytes / 1_000_000)} MB`;
}

function formatTimeMs(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  const m = Math.floor(s / 60);
  const rem = (s % 60).toFixed(1).padStart(4, '0');
  return `${m}:${rem}`;
}

function formatCueStatus(status: DubbingCue['status']): {
  readonly label: string;
  readonly tone: 'neutral' | 'success' | 'warning' | 'danger';
} {
  switch (status) {
    case 'ready':
      return { label: 'Ready', tone: 'success' };
    case 'locked':
      return { label: 'Locked', tone: 'neutral' };
    case 'pending':
      return { label: 'Pending', tone: 'neutral' };
    case 'needs_review':
      return { label: 'Needs review', tone: 'warning' };
    case 'flagged_duration':
      return { label: 'Too long', tone: 'warning' };
    case 'flagged_quality':
      return { label: 'Check audio', tone: 'warning' };
    case 'failed':
      return { label: 'Failed', tone: 'danger' };
  }
}

function formatCueWarning(warning: DubbingCueWarning, cue: DubbingCue): string {
  switch (warning) {
    case 'duration_overflow': {
      const slotSec = ((cue.endMs - cue.startMs) / 1000).toFixed(1);
      if (cue.generatedDurationMs !== null) {
        const genSec = (cue.generatedDurationMs / 1000).toFixed(1);
        return `Spoken audio (${genSec}s) is longer than this ${slotSec}s line. Shorten the spoken Khmer text and click Regenerate.`;
      }
      return 'Spoken audio is longer than this line. Shorten the spoken Khmer text and click Regenerate.';
    }
    case 'runaway_tts':
      return 'Generated voice clip ran much longer than expected. Simplify the spoken text and click Regenerate.';
    case 'repetition_suspected':
      return 'Possible repeated words in generated audio. Audition and regenerate if needed.';
    case 'clipping_detected':
      return 'Audio volume peaked. Audition this line to check for distortion.';
    case 'short_audio':
      return 'Generated audio was too short or silent. Check the spoken text and click Regenerate.';
    case 'overlap_detected':
      return 'This line overlaps the next line. Shorten the spoken text or adjust timing.';
    case 'duration_underflow':
      return 'Spoken audio is much shorter than the slot. Audition to verify pacing.';
    case 'worker_retry':
      return 'Regenerated automatically after a voice worker retry.';
    case 'silence_hallucination_filtered':
      return 'Filtered out speech detected during silence.';
  }
}

export function DubbingPanel({
  session,
  onOpenVoices,
  builtinPresets = BUILTIN_KHMER_VOICE_PRESETS,
  userPresets = [],
  onModeChange,
  translationPicker,
  snapshot,
  pendingStep,
  speechQuality = 'standard',
  onSpeechQualityChange,
  onGenerateDub,
  onSourceChange,
  onCancel,
  onInstallMissingModel,
  onUpdateCue,
  onRegenerateCue,
  onAuditionCue,
  playingAudition = null,
  onUpdateVoice,
  onStageDub,
}: DubbingPanelProps) {
  const selected = translationPicker?.model ? translationPicker : null;
  const effort = selected?.reasoningEffort;
  const hint = selected
    ? `Generate sends subtitle text to ${selected.destination}. Audio and video stay local.${selected.mayTrain ? ' This free model may use the text for training.' : ''}`
    : 'Enter a custom model or choose another provider to translate subtitles.';
  const overflowingCount = session.cues.filter(
    (c) => !c.locked && c.status === 'flagged_duration',
  ).length;
  const needsConsent =
    session.cues.length === 0 || session.cues.some((c) => !c.captionText || !c.spokenText);
  const showModelPicker = needsConsent || overflowingCount > 0;
  const isBusy =
    Boolean(pendingStep) ||
    session.stage === 'separating' ||
    session.stage === 'extracting_cues' ||
    session.stage === 'translating' ||
    session.stage === 'synthesizing' ||
    session.stage === 'mixing';

  const styleLocked = Boolean(
    session.target &&
    (session.stage !== 'idle' || session.cues.some((c) => c.locked || c.status !== 'pending')),
  );
  const requiredMissing = session.missingModels.filter((m) => m.required);

  return (
    <section className="kator-dubbing-panel" aria-label="Khmer Dubbing">
      {
        <>
          {session.target && session.placement && onSourceChange && (
            <div className="kator-dubbing-field">
              <span className="kator-dubbing-field-label">Text source</span>
              <Select
                ariaLabel="Dub text source"
                size="sm"
                disabled={isBusy}
                value={session.target.source}
                options={session.placement.options}
                onChange={onSourceChange}
              />
              {session.target.source !== 'speech' && (
                <span className="kator-muted">
                  {needsConsent
                    ? 'Uses existing text. No transcription needed.'
                    : 'Uses Khmer text locally. No translation needed.'}
                </span>
              )}
            </div>
          )}
          <div className="kator-dubbing-field">
            <div className="kator-dubbing-field-head">
              <span className="kator-dubbing-field-label">Style</span>
              <span className="kator-muted">
                {session.sourceLanguage === 'auto'
                  ? 'Auto-detect'
                  : session.sourceLanguage.toUpperCase()}{' '}
                → Khmer
              </span>
            </div>
            <Segmented
              ariaLabel="Dubbing mode"
              size="md"
              disabled={isBusy || styleLocked}
              value={session.mode}
              options={[
                { value: 'auto' as const, label: 'Auto' },
                { value: 'narration' as const, label: 'Narration' },
                { value: 'dialogue' as const, label: 'Dialogue' },
              ]}
              onChange={(mode) => {
                if (!isBusy && !styleLocked) onModeChange(mode);
              }}
            />
          </div>

          {session.missingModels.length > 0 && (
            <div className="kator-dubbing-missing" role="region" aria-label="Missing local models">
              <h4>Local models needed</h4>
              <ul>
                {session.missingModels.map((model) => (
                  <li key={model.id}>
                    <span>
                      <strong>{model.name}</strong> ({formatBytes(model.totalBytes)}) —{' '}
                      {model.reason}
                      {model.required ? ' (Required)' : ' (Optional)'}
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      data-agent-confirm={`Install ${model.name} (${formatBytes(model.totalBytes)})`}
                      onClick={() => onInstallMissingModel(model.id)}
                    >
                      Install ({formatBytes(model.totalBytes)})
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {session.voices.length > 0 && (
            <div className="kator-dubbing-voices" role="region" aria-label="Voice assignments">
              <div className="kator-dubbing-field-head">
                <h4>Voice</h4>
                {onOpenVoices ? (
                  <Button size="sm" variant="ghost" onClick={onOpenVoices}>
                    Manage voices
                  </Button>
                ) : null}
              </div>
              <ul>
                {session.voices.map((voice) => {
                  const allOptions = khmerVoiceChoices({
                    presets: builtinPresets,
                    userPresets,
                  }).map(({ id, label }) => ({ value: id, label }));
                  const hasPreset = allOptions.some((p) => p.value === voice.referenceId);
                  const options = hasPreset
                    ? allOptions
                    : [
                        { value: voice.referenceId, label: voiceLabel(voice.referenceId) },
                        ...allOptions,
                      ];
                  return (
                    <li key={voice.speakerId}>
                      {session.voices.length > 1 ? (
                        <span className="kator-muted">
                          {voice.label} ({voice.role})
                        </span>
                      ) : null}
                      <Select
                        ariaLabel={`Voice preset for ${voice.label}`}
                        size="sm"
                        value={voice.referenceId}
                        options={options}
                        disabled={isBusy}
                        onChange={(presetId) => {
                          const chosenBuiltin = builtinPresets.find((p) => p.id === presetId);
                          const chosenUser = userPresets.find((p) => p.id === presetId);
                          const pitchRatio = chosenBuiltin?.pitchRatio ?? chosenUser?.pitchRatio;
                          onUpdateVoice(voice.speakerId, {
                            referenceId: presetId,
                            ...(pitchRatio !== undefined ? { pitchRatio } : {}),
                          });
                        }}
                      />
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {onSpeechQualityChange &&
            session.speechInventory &&
            (session.speechInventory.pocketInstalled ||
              session.speechInventory.premiumInstalled) && (
              <SpeechQualitySelector
                readiness={session.speechInventory}
                quality={speechQuality}
                disabled={isBusy}
                setQuality={(q) => {
                  if (q !== 'draft') onSpeechQualityChange(q);
                }}
              />
            )}
          <div className="kator-dubbing-actions">
            {showModelPicker && (
              <div className="kator-dubbing-field">
                <span className="kator-dubbing-field-label">Translation model</span>
                {translationPicker ? (
                  <ModelPicker {...translationPicker} isRunning={isBusy} hint={hint} />
                ) : null}
                <span className="kator-muted">
                  {translationPicker
                    ? hint
                    : 'Connect Codex, Claude or OpenCode in Settings to translate subtitles.'}
                </span>
              </div>
            )}
            <div className="kator-dubbing-action-buttons">
              {isBusy ? (
                <DubProgress
                  snapshot={snapshot ?? null}
                  stage={pendingStep ?? session.stage}
                  onCancel={onCancel}
                />
              ) : (
                <Button
                  variant="primary"
                  size="md"
                  disabled={requiredMissing.length > 0 || (needsConsent && !selected)}
                  data-agent-confirm="Generate Khmer dub for this clip"
                  onClick={() =>
                    onGenerateDub(
                      needsConsent && selected
                        ? {
                            externalTextConsent: true,
                            translationProvider: selected.provider,
                            translationModel: selected.model,
                            ...(effort ? { reasoningEffort: effort } : {}),
                          }
                        : { externalTextConsent: false },
                    )
                  }
                >
                  <AudioWaveformIcon size={16} />
                  <span>
                    {session.errorCode === 'DUBBING_INTERRUPTED' ||
                    session.errorCode === 'DUBBING_MISSING_AUDIO'
                      ? 'Resume Khmer dub'
                      : session.stage === 'failed' && session.failedStep
                        ? (retryLabels[session.failedStep] ?? 'Retry dub')
                        : 'Generate Khmer Dub'}
                  </span>
                </Button>
              )}

              {!isBusy && session.stage !== 'failed' && overflowingCount > 0 ? (
                <Button
                  variant="secondary"
                  size="md"
                  disabled={requiredMissing.length > 0 || !selected}
                  data-agent-confirm={`Automatically shorten and regenerate ${overflowingCount} overflowing Khmer ${overflowingCount === 1 ? 'line' : 'lines'}`}
                  onClick={() =>
                    onGenerateDub(
                      selected
                        ? {
                            externalTextConsent: true,
                            repairOverflow: true,
                            translationProvider: selected.provider,
                            translationModel: selected.model,
                            ...(effort ? { reasoningEffort: effort } : {}),
                          }
                        : { externalTextConsent: false, repairOverflow: true },
                    )
                  }
                >
                  <RefreshIcon size={16} />
                  <span>
                    Fix {overflowingCount} overflowing {overflowingCount === 1 ? 'line' : 'lines'}
                  </span>
                </Button>
              ) : null}

              {!isBusy &&
              session.stage !== 'failed' &&
              session.cues.length > 0 &&
              (!session.target || session.mixAvailable) ? (
                <Button
                  variant="primary"
                  size="md"
                  disabled={isBusy}
                  data-agent-confirm={
                    session.target
                      ? 'Stage dubbed audio for review'
                      : 'Stage Khmer dub and subtitles to timeline proposal'
                  }
                  onClick={onStageDub}
                >
                  <CheckIcon size={16} />
                  <span>{session.target ? 'Review audio on timeline' : 'Stage to Timeline'}</span>
                </Button>
              ) : null}
            </div>
          </div>
        </>
      }

      {!isBusy && session.stage !== 'failed' && session.cues.length > 0 && (
        <div className="kator-dubbing-summary" aria-label="Quality summary">
          <span>
            Cues: {session.quality.readyCues}/{session.quality.totalCues} ready
          </span>
          {session.quality.flaggedCues > 0 && (
            <span> · {session.quality.flaggedCues} need review</span>
          )}
          {session.quality.hallucinatedSilenceFiltered > 0 && (
            <span>
              {' '}
              · {session.quality.hallucinatedSilenceFiltered} silence hallucinations filtered
            </span>
          )}
          {session.sourceNotices?.includes('ocr_failed') && (
            <span role="status"> · On-screen text could not be read. Used speech only.</span>
          )}
          {session.sourceNotices?.includes('edge_lines_skipped') && (
            <span role="status">
              {' '}
              · Lines cut off at the clip edge were skipped. Extend the clip to include them.
            </span>
          )}
        </div>
      )}

      {!isBusy && session.stage !== 'failed' && session.cues.length > 0 && (
        <div className="kator-dubbing-cues" role="region" aria-label="Synchronized Khmer cues">
          {session.cues.map((cue) => {
            const badge = formatCueStatus(cue.status);
            return (
              <div key={cue.id} className="kator-dubbing-cue-row" data-status={cue.status}>
                <div className="kator-dubbing-cue-meta">
                  <span>
                    #{cue.index + 1} · {formatTimeMs(cue.startMs)}–{formatTimeMs(cue.endMs)} ·{' '}
                    {cue.speakerId}
                  </span>
                  <StatusBadge tone={badge.tone} label={badge.label} />
                  {cue.warnings.length > 0 && (
                    <span role="alert">
                      {cue.warnings.map((w) => formatCueWarning(w, cue)).join(' ')}
                    </span>
                  )}
                </div>

                <div className="kator-dubbing-cue-fields">
                  {cue.sourceText !== cue.captionText && (
                    <span className="kator-muted">{cue.sourceText}</span>
                  )}
                  <Input
                    aria-label={`Khmer caption for cue ${cue.index + 1}`}
                    value={cue.captionText}
                    disabled={cue.locked}
                    onValueChange={(value) =>
                      onUpdateCue(cue.id, {
                        captionText: value,
                        ...(cue.spokenText === cue.captionText ? { spokenText: value } : {}),
                      })
                    }
                  />
                  <Input
                    aria-label={`Spoken Khmer for cue ${cue.index + 1}`}
                    value={cue.spokenText}
                    disabled={cue.locked}
                    onValueChange={(value) => onUpdateCue(cue.id, { spokenText: value })}
                  />
                </div>

                <div className="kator-dubbing-cue-controls">
                  {(() => {
                    const origPlaying =
                      playingAudition?.cueId === cue.id && playingAudition.source === 'original';
                    const dubPlaying =
                      playingAudition?.cueId === cue.id && playingAudition.source === 'dub';
                    return (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-pressed={origPlaying}
                          onClick={() => onAuditionCue(cue.id, 'original')}
                        >
                          {origPlaying ? <PauseIcon size={12} /> : <PlayIcon size={12} />}
                          <span>Original</span>
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!cue.generationId}
                          aria-pressed={dubPlaying}
                          onClick={() => onAuditionCue(cue.id, 'dub')}
                        >
                          {dubPlaying ? <PauseIcon size={12} /> : <PlayIcon size={12} />}
                          <span>Dub</span>
                        </Button>
                      </>
                    );
                  })()}
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={
                      cue.locked || isBusy || !cue.spokenText.trim() || requiredMissing.length > 0
                    }
                    onClick={() => onRegenerateCue(cue.id)}
                  >
                    <RefreshIcon size={12} />
                    <span>{cue.generationId ? 'Regenerate' : 'Generate line'}</span>
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!cue.generationId && !cue.locked}
                    aria-pressed={cue.locked}
                    onClick={() => onUpdateCue(cue.id, { locked: !cue.locked })}
                  >
                    {cue.locked ? <UnlockIcon size={12} /> : <LockIcon size={12} />}
                    <span>{cue.locked ? 'Unlock' : 'Lock'}</span>
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
