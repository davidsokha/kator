import { useCallback, useEffect, useState } from 'react';
import type { DubbingCue, DubbingMode, DubbingSession } from '@kator/contracts';
import { DubbingClient } from './dubbing-client.js';
import { DubbingPanel } from './DubbingPanel.js';

export interface DubbingWorkspaceProps {
  readonly client: DubbingClient;
  readonly assetId: string;
  readonly onInstallModel?: (modelId: string) => void;
  readonly onAuditionCue?: (cueId: string, source: 'original' | 'dub') => void;
  readonly onStaged?: (proposalId: string, srtContent: string) => void;
}

export function DubbingWorkspace({
  client,
  assetId,
  onInstallModel,
  onAuditionCue,
  onStaged,
}: DubbingWorkspaceProps) {
  const [session, setSession] = useState<DubbingSession | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  const handleStage = useCallback(() => {
    if (!session) return;
    void client
      .stage(session.sessionId)
      .then(({ session: next, proposalId, srtContent }) => {
        setSession(next);
        onStaged?.(proposalId, srtContent);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, [client, session, onStaged]);

  if (error) {
    return (
      <div role="alert" className="kator-dubbing-error">
        Dubbing error: {error}
      </div>
    );
  }
  if (!session) {
    return <div className="kator-muted">Preparing Khmer dubbing session…</div>;
  }

  return (
    <DubbingPanel
      session={session}
      onModeChange={handleModeChange}
      onGenerateDub={handleGenerate}
      onCancel={handleCancel}
      onInstallMissingModel={(modelId) => onInstallModel?.(modelId)}
      onUpdateCue={handleUpdateCue}
      onRegenerateCue={() => handleGenerate({ externalTextConsent: false })}
      onAuditionCue={(cueId, source) => onAuditionCue?.(cueId, source)}
      onUpdateVoice={() => undefined}
      onStageDub={handleStage}
    />
  );
}
