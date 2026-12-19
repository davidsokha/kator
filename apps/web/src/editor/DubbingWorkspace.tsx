import { useCallback, useEffect, useState } from 'react';
import type {
  DubbingCue,
  DubbingMode,
  DubbingSession,
  DubbingVoiceAssignment,
  UserVoicePreset,
} from '@kator/contracts';
import { DubbingClient } from './dubbing-client.js';
import { DubbingPanel } from './DubbingPanel.js';

export interface DubbingWorkspaceProps {
  readonly client: DubbingClient;
  readonly assetId: string;
  readonly onInstallModel?: (modelId: string) => void;
  readonly onAuditionCue?: (cueId: string, source: 'original' | 'dub') => void;
  readonly onStaged?: (proposalId: string, srtContent: string) => void;
}

export function formatDubbingErrorMessage(code: string): string {
  switch (code) {
    case 'PROVIDER_UNAVAILABLE':
      return 'No translation provider is configured. Connect a supported AI provider in Settings, or enter Khmer captions and dialogue manually before generating speech.';
    case 'PROVIDER_CONSENT_REQUIRED':
      return 'External translation requires explicit consent. Enable the translation consent checkbox before sending text to a provider.';
    case 'SEPARATION_WORKER_UNAVAILABLE':
      return 'Background separation worker (HTDemucs) is not installed in this build. Install or build the worker to preserve music and effects, or continue without separation.';
    case 'SEPARATION_MODEL_MISSING':
      return 'The HTDemucs separation model is missing. Download it from Settings → Local AI before separating background audio.';
    case 'TTS_REFERENCE_UNAUTHORIZED':
      return 'Voice generation requires an explicitly authorized project-local reference audio clip and matching transcript.';
    case 'STAGING_REJECTED':
      return 'Staging was rejected because the project changed since this dubbing session started. Refresh and stage again.';
    default:
      return `Dubbing error: ${code}`;
  }
}

export function DubbingWorkspace({
  client,
  assetId,
  onInstallModel,
  onAuditionCue,
  onStaged,
}: DubbingWorkspaceProps) {
  const [session, setSession] = useState<DubbingSession | null>(null);
  const [userPresets, setUserPresets] = useState<readonly UserVoicePreset[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof client.listVoices !== 'function') return;
    let active = true;
    void client
      .listVoices()
      .then((res) => {
        if (active) setUserPresets(res.userPresets);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [client]);

  useEffect(() => {
    let active = true;
    setError(null);
    void client
      .createSession({ assetId, mode: 'auto', targetLanguage: 'km' })
      .then((created) => {
        if (active) setSession(created);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      active = false;
    };
  }, [client, assetId]);

  const handleModeChange = useCallback(
    (mode: DubbingMode) => {
      void client
        .createSession({ assetId, mode, targetLanguage: 'km' })
        .then(setSession)
        .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
    },
    [client, assetId],
  );

  const handleGenerate = useCallback(
    (opts: { readonly externalTextConsent: boolean }) => {
      if (!session) return;
      setError(null);
      void client
        .generate(session.sessionId, { externalTextConsent: opts.externalTextConsent })
        .then(setSession)
        .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
    },
    [client, session],
  );

  const handleRegenerateCue = useCallback(
    (cueId: string) => {
      if (!session) return;
      setError(null);
      void client
        .generate(session.sessionId, {
          externalTextConsent: false,
          regenerateCueId: cueId,
        })
        .then(setSession)
        .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
    },
    [client, session],
  );

  const handleCancel = useCallback(() => {
    if (!session) return;
    void client
      .cancel(session.sessionId)
      .then(setSession)
      .catch(() => undefined);
  }, [client, session]);

  const handleUpdateCue = useCallback(
    (
      cueId: string,
      patch: Partial<Pick<DubbingCue, 'captionText' | 'spokenText' | 'speakerId' | 'locked'>>,
    ) => {
      if (!session) return;
      void client
        .updateCue(session.sessionId, cueId, patch)
        .then(setSession)
        .catch(() => undefined);
    },
    [client, session],
  );

  const handleUpdateVoice = useCallback(
    (
      speakerId: string,
      patch: Partial<Pick<DubbingVoiceAssignment, 'referenceId' | 'pitchRatio'>>,
    ) => {
      if (!session) return;
      void client
        .updateVoice(session.sessionId, speakerId, patch)
        .then(setSession)
        .catch(() => undefined);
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

  const handlePreviewUserVoice = useCallback(
    (voiceId: string) => {
      const audio = new Audio(client.getUserVoiceAudioUrl(voiceId));
      void audio.play().catch(() => undefined);
    },
    [client],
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

  if (!session) {
    if (error) {
      return (
        <div role="alert" className="kator-dubbing-error">
          {formatDubbingErrorMessage(error)}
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
      <DubbingPanel
        session={session}
        userPresets={userPresets}
        onModeChange={handleModeChange}
        onGenerateDub={handleGenerate}
        onCancel={handleCancel}
        onInstallMissingModel={(modelId) => onInstallModel?.(modelId)}
        onUpdateCue={handleUpdateCue}
        onRegenerateCue={handleRegenerateCue}
        onAuditionCue={(cueId, source) => onAuditionCue?.(cueId, source)}
        onUpdateVoice={handleUpdateVoice}
        onCreateUserVoice={handleCreateUserVoice}
        onDeleteUserVoice={handleDeleteUserVoice}
        onPreviewUserVoice={handlePreviewUserVoice}
        onStageDub={handleStage}
      />
    </div>
  );
}
