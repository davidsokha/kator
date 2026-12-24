import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  DubbingCue,
  DubbingMode,
  DubbingSession,
  DubbingVoiceAssignment,
  UserVoicePreset,
  KhmerVoicePreset,
} from '@kator/contracts';
import { Button } from '../ui/primitives.js';
import { DubFailure, DubbingClient, VOICES_UNREADABLE } from './dubbing-client.js';
import { VoiceLibrary, DubbingPanel, type DubbingPanelView } from './DubbingPanel.js';

// Keep identifiers only, scoped to the current server connection and project.
const runningStages = new Set<DubbingSession['stage']>([
  'separating',
  'extracting_cues',
  'translating',
  'synthesizing',
  'mixing',
]);
const recentSessions = new WeakMap<DubbingClient, Map<string, string>>();

export interface DubbingWorkspaceProps {
  readonly target?: import('@kator/contracts').DubTarget | undefined;
  readonly onSourceChange?: ((value: string) => void) | undefined;
  readonly onBusyChange?: (busy: boolean) => void;
  readonly projectId?: string;
  readonly onOpenAgentSettings?: (() => void) | undefined;
  readonly translationPicker?: import('./use-translation-model.js').TranslationModel;
  readonly client: DubbingClient;
  readonly assetId: string;
  readonly view?: DubbingPanelView | undefined;
  readonly onOpenVoices?: (() => void) | undefined;
  readonly onInstallModel?: (modelId: string) => void;
  readonly onAuditionCue?: (cueId: string, source: 'original' | 'dub') => void;
  readonly onSeekOriginal?: (seconds: number) => void;
  readonly onPauseOriginal?: () => void;
  readonly isPreviewPlaying?: boolean | undefined;
  readonly onStaged?: (proposalId: string, srtContent: string) => void;
}

export function formatDubbingErrorMessage(code: string): string {
  switch (code) {
    case 'DUBBING_SOURCE_CHANGED':
      return 'The source changed. Reopen Dub and choose the current text.';
    case 'DUBBING_INTERRUPTED':
      return 'Dubbing paused when Kator closed. Resume from the last saved step.';
    case 'DUBBING_MISSING_AUDIO':
      return 'Some saved audio is missing. Resume to rebuild the missing parts.';
    case 'DUBBING_CHECKPOINT_FAILED':
      return 'Could not save dubbing progress. Check available disk space before retrying.';
    case 'DUBBING_CHECKPOINT_INVALID':
      return 'This saved dub could not be read. The original project has not changed.';
    case 'TRANSLATION_INVALID_RESPONSE':
    case 'TRANSLATION_RESPONSE_TOO_LARGE':
      return 'The provider returned an incomplete or invalid translation. Your transcript is saved locally. Retry or change models.';
    case 'PROVIDER_USAGE_LIMIT':
      return 'Your translation provider reached its usage or rate limit. Your separation and transcript are saved locally — switch Translation model to another provider or wait for the limit to reset, then click Retry translation.';
    case 'PROVIDER_AUTH_REQUIRED':
      return 'Your translation provider is not signed in or its session expired. Reconnect it in Settings, then click Retry translation.';
    case 'PROVIDER_CONTEXT_LIMIT':
      return 'The transcript exceeded this model’s context limit. Switch to another Translation model and click Retry translation.';
    case 'PROVIDER_CONNECTION_FAILED':
      return 'Could not reach the translation provider. Your transcript is saved locally — check your connection or switch models, then click Retry translation.';
    case 'DUBBING_SPEECH_FAILED':
      return 'Some lines could not be voiced. Retry to generate only the missing lines.';
    case 'SERVER_UNREACHABLE':
    case 'INVALID_RESPONSE':
      return 'Kator’s local server is not responding. Restart Kator, then resume from the last saved step.';
    case 'ASR_OUTPUT_UNRELIABLE':
      return 'The speech model could not understand this clip. Transcribe it with the spoken language selected, or add subtitles, then dub from that text.';
    case 'ASR_MODEL_NOT_INSTALLED':
      return 'The speech model is not installed. Download it in Settings → Local AI, then try again.';
    case 'ASR_WORKER_UNAVAILABLE':
      return 'The speech engine is missing. Repair it from Transcript, then try again.';
    case 'DUBBING_CANCEL_FAILED':
      return 'Could not cancel dubbing. Check progress and try again.';
    case 'DUBBING_PLAY_FAILED':
      return 'Could not play the preview. Check audio output and try again.';
    case 'DUBBING_VOICES_FAILED':
      return 'Could not load saved voices. Reopen Voices to retry.';
    case 'USER_VOICE_LIST_UNREADABLE':
      return 'Your saved voices could not be read, so nothing was changed. Restart Kator and try again.';
    case 'DUBBING_AUDIO_NOT_FOUND':
      return 'Could not load the audio preview.';
    case 'DUBBING_BUSY':
      return 'A dub is already running for this session.';
    case 'DUBBING_NO_CUES':
      return 'No speech or subtitles were detected in this clip.';
    case 'PROVIDER_UNAVAILABLE':
      return 'No translation provider is configured. Connect Codex, Claude or OpenCode in Settings and try again.';
    case 'PROVIDER_CONSENT_REQUIRED':
      return 'External translation requires explicit consent. Choose a translation model before generating.';
    case 'SEPARATION_WORKER_UNAVAILABLE':
      return 'Background separation worker (HTDemucs) is not installed in this build. Install or build the worker to preserve music and effects, or continue without separation.';
    case 'SEPARATION_MODEL_MISSING':
      return 'The HTDemucs separation model is missing. Download it from Settings → Local AI before separating background audio.';
    case 'TTS_REFERENCE_UNAUTHORIZED':
      return 'Voice generation requires an explicitly authorized project-local reference audio clip and matching transcript.';
    case 'STAGING_REJECTED':
      return 'Staging was rejected because the project changed since this dubbing session started. Refresh and stage again.';
    default: {
      const providerName = /\bCodex\b/i.test(code)
        ? 'Codex'
        : /\bClaude\b/i.test(code)
          ? 'Claude'
          : /\bOpenCode\b/i.test(code)
            ? 'OpenCode'
            : 'Your translation provider';
      if (/usage.?limit|rate.?limit|quota|too.?many.?requests|429/i.test(code)) {
        return `${providerName} reached its usage or rate limit. Your separation and transcript are saved locally — switch Translation model to another provider or wait for the limit to reset, then click Retry translation.`;
      }
      if (
        /not signed in|codex login|claude.*login|unauthoriz|auth|invalid.?api.?key|401/i.test(code)
      ) {
        return `${providerName} is not signed in or its session expired. Reconnect it in Settings, then click Retry translation.`;
      }
      if (/context.?window|context.?length|max.?tokens|too.?long/i.test(code)) {
        return `The transcript exceeded ${providerName}’s context limit. Switch to another Translation model and click Retry translation.`;
      }
      if (
        /timeout|timed out|overloaded|econn|enotfound|network|502|503|exited with status/i.test(
          code,
        )
      ) {
        return `${providerName} could not finish the request. Your transcript is saved locally — retry or switch Translation models.`;
      }
      if (/turn failed|failed turn/i.test(code)) {
        return `${providerName} could not complete translation (${code}). Your transcript is saved locally — retry or switch Translation models.`;
      }
      return `Dubbing could not finish (${code}). Your saved progress is intact — try again or switch models.`;
    }
  }
}

export function DubbingWorkspace({
  client,
  onOpenAgentSettings,
  translationPicker,
  assetId,
  projectId,
  target,
  onSourceChange,
  onBusyChange,
  view = 'all',
  onOpenVoices,
  onInstallModel,
  onAuditionCue,
  onSeekOriginal,
  onPauseOriginal,
  isPreviewPlaying,
  onStaged,
}: DubbingWorkspaceProps) {
  const sessionKey = JSON.stringify([projectId, assetId, target]);
  const targetRef = useRef(target);
  targetRef.current = target;
  const [selection, setSelection] = useState<{
    id: string;
    quality: import('@kator/contracts').DubQuality;
  }>();
  const [session, setSession] = useState<DubbingSession | null>(null);
  const [builtinPresets, setBuiltinPresets] = useState<readonly KhmerVoicePreset[]>();
  const [userPresets, setUserPresets] = useState<readonly UserVoicePreset[]>([]);
  const [voicesUnreadable, setVoicesUnreadable] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof client.listVoices !== 'function') return;
    let active = true;
    void client
      .listVoices()
      .then((res) => {
        if (active) {
          setBuiltinPresets(res.presets);
          setUserPresets(res.userPresets);
          setVoicesUnreadable(res.userPresetsUnreadable === true);
        }
      })
      .catch(() => {
        if (active) setError('DUBBING_VOICES_FAILED');
      });
    return () => {
      active = false;
    };
  }, [client]);

  useEffect(() => {
    let active = true;
    setError(null);
    if (!assetId) return;
    const restore = async () => {
      const prior = recentSessions.get(client)?.get(sessionKey);
      if (prior && !targetRef.current) {
        try {
          return await client.getSession(prior);
        } catch (err) {
          if (!(err instanceof Error) || err.message !== 'DUBBING_SESSION_NOT_FOUND') throw err;
        }
      }
      return client.createSession({
        assetId,
        target: targetRef.current,
        mode: 'auto',
        targetLanguage: 'km',
        resume: true,
      });
    };
    void restore()
      .then((created) => {
        if (!active) return;
        setSession(created);
        if (created.stage === 'failed') setError(created.errorCode);
        if (runningStages.has(created.stage)) {
          setPending(created.sessionId);
          setStep(created.stage);
        }
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      active = false;
    };
  }, [client, assetId, sessionKey]);

  useEffect(() => {
    if (!session || targetRef.current || session.assetId !== assetId) return;
    let ids = recentSessions.get(client);
    if (!ids) {
      ids = new Map();
      recentSessions.set(client, ids);
    }
    ids.set(sessionKey, session.sessionId);
  }, [session, client, sessionKey, assetId]);

  const handleModeChange = useCallback(
    (mode: DubbingMode) => {
      void client
        .createSession({ assetId, target: targetRef.current, mode, targetLanguage: 'km' })
        .then(setSession)
        .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
    },
    [client, assetId],
  );

  const [pollFailed, setPollFailed] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => {
    onBusyChange?.(!!pending);
    return () => onBusyChange?.(false);
  }, [pending, onBusyChange]);
  const [snapshot, setSnapshot] = useState<DubbingSession | null>(null);
  const [mix, setMix] = useState<string | null>(null);
  const mixId = session?.mixAvailable && !pending ? session.sessionId : null;
  useEffect(() => {
    setMix(null);
    if (!mixId) return;
    const controller = new AbortController();
    let url: string | undefined;
    void client
      .loadMix(mixId, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setMix(url);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('DUBBING_AUDIO_NOT_FOUND');
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [client, mixId]);
  const [step, setStep] = useState<DubbingSession['stage'] | 'starting'>('starting');
  useEffect(() => {
    if (!pending) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const current = await client.getSession(pending);
        if (!active) return;
        setPollFailed(false);
        if (session && runningStages.has(session.stage) && !runningStages.has(current.stage)) {
          setSession(current);
          setError(current.errorCode);
          setPending(null);
          return;
        }
        setSnapshot(current);
        setStep(current.stage);
      } catch {
        if (active) setPollFailed(true);
      }
      if (active) timer = setTimeout(poll, 1500);
    };
    timer = setTimeout(poll, 400);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [client, pending, session]);

  const chosen =
    selection && selection.id === sessionKey
      ? selection.quality
      : (session?.speechQuality ?? 'standard');
  const speechQuality =
    session?.speechInventory?.pocketInstalled === false &&
    (chosen === 'fast' || chosen === 'balanced')
      ? 'standard'
      : chosen;
  const handleGenerate = useCallback(
    (opts: {
      readonly externalTextConsent: boolean;
      readonly regenerateCueId?: string;
      readonly repairOverflow?: boolean;
      readonly translationProvider?: string;
      readonly translationModel?: string;
      readonly reasoningEffort?: string;
    }) => {
      if (!session || pending) return;
      setError(null);
      setSnapshot(null);
      setStep('starting');
      setPending(session.sessionId);
      void client
        .generate(session.sessionId, { ...opts, speechQuality })
        .then(setSession)
        .catch((err: unknown) => {
          if (err instanceof DubFailure && err.session.sessionId === session.sessionId)
            setSession(err.session);
          setError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => setPending(null));
    },
    [client, session, pending, speechQuality],
  );

  const handleCancel = useCallback(() => {
    if (!session) return;
    void client
      .cancel(session.sessionId)
      .then(setSession)
      .catch(() => setError('DUBBING_CANCEL_FAILED'));
  }, [client, session]);

  const [playingAudition, setPlayingAudition] = useState<{
    readonly cueId: string;
    readonly source: 'original' | 'dub';
  } | null>(null);

  useEffect(() => {
    if (isPreviewPlaying === false) {
      setPlayingAudition((prev) => (prev?.source === 'original' ? null : prev));
    }
  }, [isPreviewPlaying]);

  const auditionRef = useRef<{
    audio: HTMLAudioElement;
    url: string;
    controller: AbortController;
  } | null>(null);

  const stopAudition = useCallback(() => {
    const current = auditionRef.current;
    if (current) {
      current.controller.abort();
      current.audio.pause();
      URL.revokeObjectURL(current.url);
      auditionRef.current = null;
    }
    setPlayingAudition(null);
    setPreviewingVoiceId(null);
  }, []);

  useEffect(() => stopAudition, [stopAudition]);

  const handleAuditionCue = useCallback(
    (cueId: string, source: 'original' | 'dub') => {
      onAuditionCue?.(cueId, source);
      if (!session) return;
      const cue = session.cues.find((c) => c.id === cueId);
      if (!cue) return;
      if (playingAudition?.cueId === cueId && playingAudition.source === source) {
        if (source === 'original') onPauseOriginal?.();
        stopAudition();
        return;
      }
      if (playingAudition?.source === 'original') {
        onPauseOriginal?.();
      }
      stopAudition();
      if (source === 'original') {
        const offset =
          (session.placement?.atMs ?? 0) -
          (session.target?.source === 'speech' ? (session.placement?.inMs ?? 0) : 0);
        onSeekOriginal?.((cue.startMs + offset) / 1000);
        setPlayingAudition({ cueId, source: 'original' });
        return;
      }
      if (typeof client.loadCueAudio !== 'function') return;
      setError(null);
      const controller = new AbortController();
      setPlayingAudition({ cueId, source: 'dub' });
      void client
        .loadCueAudio(session.sessionId, cueId, controller.signal)
        .then((blob) => {
          if (controller.signal.aborted) return;
          const url = URL.createObjectURL(blob);
          const audio = new Audio(url);
          auditionRef.current = { audio, url, controller };
          audio.addEventListener(
            'ended',
            () => {
              if (auditionRef.current?.audio === audio) {
                URL.revokeObjectURL(url);
                auditionRef.current = null;
                setPlayingAudition((prev) =>
                  prev?.cueId === cueId && prev.source === 'dub' ? null : prev,
                );
              }
            },
            { once: true },
          );
          void audio.play().catch(() => {
            if (auditionRef.current?.audio === audio) {
              stopAudition();
              setError('DUBBING_PLAY_FAILED');
            }
          });
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setPlayingAudition(null);
            setError('DUBBING_AUDIO_NOT_FOUND');
          }
        });
    },
    [
      client,
      session,
      playingAudition,
      onAuditionCue,
      onSeekOriginal,
      onPauseOriginal,
      stopAudition,
    ],
  );

  const handleUpdateCue = useCallback(
    (
      cueId: string,
      patch: Partial<Pick<DubbingCue, 'captionText' | 'spokenText' | 'speakerId' | 'locked'>>,
    ) => {
      if (!session) return;
      setError(null);
      void client
        .updateCue(session.sessionId, cueId, patch)
        .then(setSession)
        .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
    },
    [client, session],
  );

  const handleUpdateVoice = useCallback(
    (
      speakerId: string,
      patch: Partial<Pick<DubbingVoiceAssignment, 'referenceId' | 'pitchRatio'>>,
    ) => {
      if (!session) return;
      setError(null);
      void client
        .updateVoice(session.sessionId, speakerId, patch)
        .then(setSession)
        .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
    },
    [client, session],
  );

  const handleCreateUserVoice = useCallback(
    (input: {
      readonly label: string;
      readonly referenceText: string;
      readonly authorized: boolean;
      readonly audioBase64: string;
    }) => {
      setError(null);
      void client
        .createUserVoice(input)
        .then((created) => setUserPresets((prev) => [...prev, created]))
        .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
    },
    [client],
  );

  const handleDeleteUserVoice = useCallback(
    (voiceId: string) => {
      setError(null);
      void client
        .deleteUserVoice(voiceId)
        .then((deleted) => {
          if (deleted) setUserPresets((prev) => prev.filter((p) => p.id !== voiceId));
        })
        .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
    },
    [client],
  );

  const [previewingVoiceId, setPreviewingVoiceId] = useState<string | null>(null);

  const handlePreviewUserVoice = useCallback(
    (voiceId: string) => {
      if (previewingVoiceId === voiceId) {
        stopAudition();
        setPreviewingVoiceId(null);
        return;
      }
      stopAudition();
      setPreviewingVoiceId(voiceId);
      const controller = new AbortController();
      const load =
        typeof client.loadUserVoiceAudio === 'function'
          ? client.loadUserVoiceAudio(voiceId, controller.signal)
          : fetch(client.getUserVoiceAudioUrl(voiceId), { signal: controller.signal }).then((r) => {
              if (!r.ok) throw new Error('DUBBING_AUDIO_NOT_FOUND');
              return r.blob();
            });
      void load
        .then((blob) => {
          if (controller.signal.aborted) return;
          const url = URL.createObjectURL(blob);
          const audio = new Audio(url);
          auditionRef.current = { audio, url, controller };
          audio.addEventListener(
            'ended',
            () => {
              if (auditionRef.current?.audio === audio) {
                URL.revokeObjectURL(url);
                auditionRef.current = null;
                setPreviewingVoiceId((prev) => (prev === voiceId ? null : prev));
              }
            },
            { once: true },
          );
          void audio.play().catch(() => {
            if (auditionRef.current?.audio === audio) {
              stopAudition();
              setError('DUBBING_PLAY_FAILED');
              setPreviewingVoiceId(null);
            }
          });
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setPreviewingVoiceId(null);
            setError('DUBBING_AUDIO_NOT_FOUND');
          }
        });
    },
    [client, previewingVoiceId, stopAudition],
  );

  const handleStage = useCallback(() => {
    if (!session) return;
    setError(null);
    void client
      .stage(session.sessionId)
      .then(({ session: next, proposalId, srtContent }) => {
        setSession(next);
        onStaged?.(proposalId, srtContent);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, [client, session, onStaged]);

  if (view === 'voices')
    return (
      <div className="kator-dubbing-panel">
        {error && <div role="alert">{formatDubbingErrorMessage(error)}</div>}
        {voicesUnreadable ? (
          <p className="kator-inspector-hint" role="status">
            {VOICES_UNREADABLE}
          </p>
        ) : null}
        <VoiceLibrary
          userPresetsUnreadable={voicesUnreadable}
          userPresets={userPresets}
          builtinPresets={builtinPresets}
          onCreateUserVoice={handleCreateUserVoice}
          onDeleteUserVoice={handleDeleteUserVoice}
          onPreviewUserVoice={handlePreviewUserVoice}
          previewingVoiceId={previewingVoiceId}
        />
      </div>
    );
  if (!session) {
    if (error) {
      return (
        <div role="alert" className="kator-dubbing-error">
          {formatDubbingErrorMessage(error)}
          {onSourceChange && target && target.source !== 'auto' && (
            <Button size="sm" variant="secondary" onClick={() => onSourceChange('auto')}>
              Choose another source
            </Button>
          )}
        </div>
      );
    }
    return <div className="kator-muted">Preparing Khmer dubbing session…</div>;
  }

  return (
    <div className="kator-dubbing-workspace">
      {error ? (
        <div role="alert" className="kator-dubbing-error">
          <span>{formatDubbingErrorMessage(error)}</span>
        </div>
      ) : null}
      {voicesUnreadable ? (
        <p className="kator-inspector-hint" role="status">
          {VOICES_UNREADABLE}
        </p>
      ) : null}
      {pending && pollFailed && <p role="status">Progress unavailable. Retrying automatically…</p>}
      {mix ? (
        <audio className="kator-dubbing-mix" controls aria-label="Khmer dub preview" src={mix} />
      ) : null}
      <DubbingPanel
        snapshot={pending ? snapshot : null}
        onOpenAgentSettings={onOpenAgentSettings}
        translationPicker={translationPicker}
        session={session}
        onSourceChange={onSourceChange}
        pendingStep={pending ? step : null}
        view={view}
        onOpenVoices={onOpenVoices}
        builtinPresets={builtinPresets}
        userPresets={userPresets}
        onModeChange={handleModeChange}
        speechQuality={speechQuality}
        onSpeechQualityChange={(quality) => setSelection({ id: sessionKey, quality })}
        onGenerateDub={handleGenerate}
        onCancel={handleCancel}
        onInstallMissingModel={(modelId) => onInstallModel?.(modelId)}
        onUpdateCue={handleUpdateCue}
        onRegenerateCue={(regenerateCueId) =>
          handleGenerate({ externalTextConsent: false, regenerateCueId })
        }
        onAuditionCue={handleAuditionCue}
        playingAudition={playingAudition}
        onUpdateVoice={handleUpdateVoice}
        onCreateUserVoice={handleCreateUserVoice}
        onDeleteUserVoice={handleDeleteUserVoice}
        onPreviewUserVoice={handlePreviewUserVoice}
        previewingVoiceId={previewingVoiceId}
        onStageDub={handleStage}
      />
    </div>
  );
}
