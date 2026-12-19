import { useState } from 'react';
import {
  BUILTIN_KHMER_VOICE_PRESETS,
  type DubbingCue,
  type DubbingMode,
  type DubbingSession,
  type DubbingVoiceAssignment,
  type UserVoicePreset,
} from '@kator/contracts';
import { Button, Input, Select } from '../ui/primitives.js';

export interface DubbingPanelProps {
  readonly session: DubbingSession;
  readonly userPresets?: readonly UserVoicePreset[] | undefined;
  readonly onModeChange: (mode: DubbingMode) => void;
  readonly onGenerateDub: (options: { readonly externalTextConsent: boolean }) => void;
  readonly onCancel: () => void;
  readonly onInstallMissingModel: (modelId: string) => void;
  readonly onUpdateCue: (
    cueId: string,
    patch: Partial<Pick<DubbingCue, 'captionText' | 'spokenText' | 'speakerId' | 'locked'>>,
  ) => void;
  readonly onRegenerateCue: (cueId: string) => void;
  readonly onAuditionCue: (cueId: string, source: 'original' | 'dub') => void;
  readonly onUpdateVoice: (
    speakerId: string,
    patch: Partial<Pick<DubbingVoiceAssignment, 'referenceId' | 'pitchRatio'>>,
  ) => void;
  readonly onCreateUserVoice?: (input: {
    readonly label: string;
    readonly referenceText: string;
    readonly authorized: boolean;
    readonly audioBase64: string;
  }) => void;
  readonly onDeleteUserVoice?: (voiceId: string) => void;
  readonly onPreviewUserVoice?: (voiceId: string) => void;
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

export function DubbingPanel({
  session,
  userPresets = [],
  onModeChange,
  onGenerateDub,
  onCancel,
  onInstallMissingModel,
  onUpdateCue,
  onRegenerateCue,
  onAuditionCue,
  onUpdateVoice,
  onCreateUserVoice,
  onDeleteUserVoice,
  onPreviewUserVoice,
  onStageDub,
}: DubbingPanelProps) {
  const [externalTextConsent, setExternalTextConsent] = useState(false);
  const [voiceName, setVoiceName] = useState('');
  const [voiceTranscript, setVoiceTranscript] = useState('');
  const [voiceAudioBase64, setVoiceAudioBase64] = useState('');
  const [voiceAuthorized, setVoiceAuthorized] = useState(false);
  const isBusy =
    session.stage === 'separating' ||
    session.stage === 'extracting_cues' ||
    session.stage === 'translating' ||
    session.stage === 'synthesizing' ||
    session.stage === 'mixing';

  const requiredMissing = session.missingModels.filter((m) => m.required);

  return (
    <section className="kator-dubbing-panel" aria-label="Khmer Dubbing">
      <header className="kator-dubbing-header">
        <div>
          <h3>Khmer Dub</h3>
          <p className="kator-muted">
            Source: {session.sourceLanguage.toUpperCase()} → Target:{' '}
            {session.targetLanguage.toUpperCase()} ({session.resolvedMode})
          </p>
        </div>

        <div className="kator-dubbing-mode" role="group" aria-label="Dubbing mode">
          {(['auto', 'narration', 'dialogue'] as const).map((mode) => (
            <Button
              key={mode}
              variant={session.mode === mode ? 'primary' : 'secondary'}
              size="sm"
              aria-pressed={session.mode === mode}
              disabled={isBusy}
              onClick={() => onModeChange(mode)}
            >
              {mode === 'auto' ? 'Auto' : mode === 'narration' ? 'Narration' : 'Dialogue'}
            </Button>
          ))}
        </div>
      </header>

      {session.missingModels.length > 0 && (
        <div className="kator-dubbing-missing" role="region" aria-label="Missing local models">
          <h4>Local models needed</h4>
          <ul>
            {session.missingModels.map((model) => (
              <li key={model.id}>
                <span>
                  <strong>{model.name}</strong> ({formatBytes(model.totalBytes)}) — {model.reason}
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

      <div className="kator-dubbing-actions">
        <label className="kator-dubbing-consent">
          <input
            type="checkbox"
            checked={externalTextConsent}
            onChange={(e) => setExternalTextConsent(e.target.checked)}
          />
          <span>Allow sending subtitle text to translation provider (no audio/video sent)</span>
        </label>

        <div className="kator-dubbing-action-buttons">
          {isBusy ? (
            <Button variant="danger" size="sm" onClick={onCancel}>
              Cancel ({session.stage})
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              disabled={requiredMissing.length > 0}
              data-agent-confirm="Generate Khmer dub for this clip"
              onClick={() => onGenerateDub({ externalTextConsent })}
            >
              Generate Khmer Dub
            </Button>
          )}

          <Button
            variant="export"
            size="sm"
            disabled={isBusy || session.cues.length === 0}
            data-agent-confirm="Stage Khmer dub and subtitles to timeline proposal"
            onClick={onStageDub}
          >
            Stage to Timeline
          </Button>
        </div>
      </div>

      {isBusy && (
        <div className="kator-dubbing-progress" role="status" aria-live="polite">
          <span>
            Stage: {session.stage}
            {session.progress !== null ? ` (${Math.round(session.progress * 100)}%)` : ''}
          </span>
        </div>
      )}

      {session.voices.length > 0 && (
        <div className="kator-dubbing-voices" role="region" aria-label="Voice assignments">
          <h4>Authorized Voices</h4>
          <ul>
            {session.voices.map((voice) => {
              const builtinOptions = BUILTIN_KHMER_VOICE_PRESETS.map((preset) => ({
                value: preset.id,
                label: preset.label,
              }));
              const userOptions = userPresets.map((preset) => ({
                value: preset.id,
                label: `My Voice: ${preset.label}`,
              }));
              const allOptions = [...userOptions, ...builtinOptions];
              const hasPreset = allOptions.some((p) => p.value === voice.referenceId);
              const options = hasPreset
                ? allOptions
                : [{ value: voice.referenceId, label: voice.referenceId }, ...allOptions];
              return (
                <li key={voice.speakerId}>
                  <span>
                    {voice.label} ({voice.role})
                  </span>
                  <Select
                    ariaLabel={`Voice preset for ${voice.label}`}
                    size="sm"
                    value={voice.referenceId}
                    options={options}
                    disabled={isBusy}
                    onChange={(presetId) => {
                      const chosenBuiltin = BUILTIN_KHMER_VOICE_PRESETS.find(
                        (p) => p.id === presetId,
                      );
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

      {(onCreateUserVoice || userPresets.length > 0) && (
        <div className="kator-dubbing-my-voices" role="region" aria-label="My Voices">
          <h4>My Voices</h4>
          {userPresets.length > 0 && (
            <ul>
              {userPresets.map((preset) => (
                <li key={preset.id}>
                  <span>
                    {preset.label} ({Math.round(preset.durationMs / 100) / 10}s)
                  </span>
                  {onPreviewUserVoice && (
                    <Button size="sm" variant="ghost" onClick={() => onPreviewUserVoice(preset.id)}>
                      Preview {preset.label}
                    </Button>
                  )}
                  {onDeleteUserVoice && (
                    <Button
                      size="sm"
                      variant="danger"
                      data-agent-confirm={`Delete saved voice ${preset.label}`}
                      onClick={() => onDeleteUserVoice(preset.id)}
                    >
                      Delete {preset.label}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {onCreateUserVoice && (
            <div className="kator-dubbing-add-voice">
              <Input
                aria-label="My voice name"
                placeholder="Voice name (e.g. My Narrator)"
                value={voiceName}
                onValueChange={setVoiceName}
              />
              <Input
                aria-label="Khmer reference transcript"
                placeholder="Exact Khmer words spoken in the clip"
                value={voiceTranscript}
                onValueChange={setVoiceTranscript}
              />
              <input
                type="file"
                aria-label="Voice sample audio file"
                accept="audio/*"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const reader = new FileReader();
                  reader.onload = () => {
                    if (typeof reader.result === 'string') {
                      setVoiceAudioBase64(reader.result);
                    }
                  };
                  reader.readAsDataURL(file);
                }}
              />
              <label>
                <input
                  type="checkbox"
                  checked={voiceAuthorized}
                  onChange={(e) => setVoiceAuthorized(e.target.checked)}
                />
                <span>I own this voice or have explicit permission to use it</span>
              </label>
              <Button
                size="sm"
                variant="secondary"
                disabled={
                  !voiceAuthorized ||
                  !voiceName.trim() ||
                  !voiceTranscript.trim() ||
                  !voiceAudioBase64
                }
                data-agent-confirm="Save authorized voice preset locally"
                onClick={() => {
                  onCreateUserVoice({
                    label: voiceName.trim(),
                    referenceText: voiceTranscript.trim(),
                    authorized: voiceAuthorized,
                    audioBase64: voiceAudioBase64,
                  });
                  setVoiceName('');
                  setVoiceTranscript('');
                  setVoiceAudioBase64('');
                  setVoiceAuthorized(false);
                }}
              >
                Save Voice
              </Button>
            </div>
          )}
        </div>
      )}

      <div className="kator-dubbing-summary" aria-label="Quality summary">
        <span>
          Cues: {session.quality.readyCues}/{session.quality.totalCues} ready
        </span>
        {session.quality.flaggedCues > 0 && <span> · {session.quality.flaggedCues} flagged</span>}
        {session.quality.hallucinatedSilenceFiltered > 0 && (
          <span>
            {' '}
            · {session.quality.hallucinatedSilenceFiltered} silence hallucinations filtered
          </span>
        )}
      </div>

      {session.cues.length > 0 && (
        <div className="kator-dubbing-cues" role="region" aria-label="Synchronized Khmer cues">
          {session.cues.map((cue) => (
            <div key={cue.id} className="kator-dubbing-cue-row" data-status={cue.status}>
              <div className="kator-dubbing-cue-meta">
                <span>
                  #{cue.index + 1} · {formatTimeMs(cue.startMs)}–{formatTimeMs(cue.endMs)} ·{' '}
                  {cue.speakerId}
                </span>
                <span>{cue.status}</span>
                {cue.warnings.length > 0 && <span role="alert">{cue.warnings.join(', ')}</span>}
              </div>

              <div className="kator-dubbing-cue-fields">
                <Input
                  aria-label={`Khmer caption for cue ${cue.index + 1}`}
                  value={cue.captionText}
                  disabled={cue.locked}
                  onValueChange={(value) => onUpdateCue(cue.id, { captionText: value })}
                />
                <Input
                  aria-label={`Spoken Khmer for cue ${cue.index + 1}`}
                  value={cue.spokenText}
                  disabled={cue.locked}
                  onValueChange={(value) => onUpdateCue(cue.id, { spokenText: value })}
                />
              </div>

              <div className="kator-dubbing-cue-controls">
                <Button size="sm" variant="ghost" onClick={() => onAuditionCue(cue.id, 'original')}>
                  Audition Original
                </Button>
                <Button size="sm" variant="ghost" onClick={() => onAuditionCue(cue.id, 'dub')}>
                  Audition Dub
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={cue.locked || isBusy}
                  onClick={() => onRegenerateCue(cue.id)}
                >
                  Regenerate
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-pressed={cue.locked}
                  onClick={() => onUpdateCue(cue.id, { locked: !cue.locked })}
                >
                  {cue.locked ? 'Unlock' : 'Lock'}
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
