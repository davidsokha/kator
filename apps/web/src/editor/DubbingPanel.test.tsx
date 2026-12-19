// @vitest-environment jsdom
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { createAgent } from '@ui-sdk/react/agent';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DubbingSession } from '@kator/contracts';
import { DubbingPanel } from './DubbingPanel.js';
import { DubbingWorkspace, formatDubbingErrorMessage } from './DubbingWorkspace.js';
import type { DubbingClient } from './dubbing-client.js';

beforeAll(() => {
  Element.prototype.scrollIntoView = function () {};
  Element.prototype.checkVisibility = () => true;
  Element.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

afterEach(() => {
  cleanup();
});

if (typeof Element !== 'undefined' && !Element.prototype.getAnimations) {
  Element.prototype.getAnimations = () => [];
}

function makeSession(overrides: Partial<DubbingSession> = {}): DubbingSession {
  return {
    sessionId: 'dub-1',
    assetId: 'asset-1',
    mode: 'auto',
    resolvedMode: 'narration',
    sourceLanguage: 'en',
    targetLanguage: 'km',
    stage: 'review',
    progress: null,
    separation: null,
    voices: [
      {
        speakerId: 'narrator',
        label: 'Khmer Narrator',
        role: 'narrator',
        referenceId: 'authorized-km-narrator',
        referenceAuthorized: true,
        pitchRatio: 1.0,
      },
    ],
    cues: [
      {
        id: 'c1',
        index: 0,
        startMs: 0,
        endMs: 4350,
        speakerId: 'narrator',
        sourceText: 'The king had three daughters.',
        sourceOrigin: 'asr',
        captionText: 'ស្ដេចមានបុត្រីបីអង្គ។',
        spokenText: 'ស្ដេចមានបុត្រីបីអង្គ។',
        status: 'ready',
        locked: false,
        generationId: 'g1',
        generatedDurationMs: 2800,
        appliedTempo: 1,
        appliedPitch: 1,
        warnings: [],
        cacheKey: 'k1',
      },
    ],
    context: {},
    quality: {
      totalCues: 1,
      readyCues: 1,
      flaggedCues: 0,
      lockedCues: 0,
      hallucinatedSilenceFiltered: 0,
      runawayTtsPrevented: 0,
      overlappingCues: 0,
      clippingCues: 0,
    },
    missingModels: [],
    stagedProposalId: null,
    errorCode: null,
    updatedAt: '2026-12-19T00:00:00.000Z',
    ...overrides,
  };
}

describe('DubbingPanel', () => {
  it('renders named controls, data-agent-confirm on persistent actions, and per-line review', () => {
    const onGenerateDub = vi.fn();
    const onStageDub = vi.fn();
    const onAuditionCue = vi.fn();
    const onUpdateCue = vi.fn();

    render(
      <DubbingPanel
        session={makeSession()}
        onModeChange={vi.fn()}
        onGenerateDub={onGenerateDub}
        onCancel={vi.fn()}
        onInstallMissingModel={vi.fn()}
        onUpdateCue={onUpdateCue}
        onRegenerateCue={vi.fn()}
        onAuditionCue={onAuditionCue}
        onUpdateVoice={vi.fn()}
        onStageDub={onStageDub}
      />,
    );

    const generateBtn = screen.getByRole('button', { name: 'Generate Khmer Dub' });
    expect(generateBtn.getAttribute('data-agent-confirm')).toBeTruthy();

    const stageBtn = screen.getByRole('button', { name: 'Stage to Timeline' });
    expect(stageBtn.getAttribute('data-agent-confirm')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Audition Dub' }));
    expect(onAuditionCue).toHaveBeenCalledWith('c1', 'dub');

    fireEvent.click(screen.getByRole('button', { name: 'Lock' }));
    expect(onUpdateCue).toHaveBeenCalledWith('c1', { locked: true });

    fireEvent.click(stageBtn);
    expect(onStageDub).toHaveBeenCalledTimes(1);
  });

  it('disables Generate Khmer Dub when required models are missing and shows sizes', () => {
    render(
      <DubbingPanel
        session={makeSession({
          missingModels: [
            {
              id: 'htdemucs',
              name: 'HTDemucs FP32 ONNX',
              totalBytes: 335_508_274,
              required: true,
              reason: 'Separate dialogue from music and effects',
            },
          ],
        })}
        onModeChange={vi.fn()}
        onGenerateDub={vi.fn()}
        onCancel={vi.fn()}
        onInstallMissingModel={vi.fn()}
        onUpdateCue={vi.fn()}
        onRegenerateCue={vi.fn()}
        onAuditionCue={vi.fn()}
        onUpdateVoice={vi.fn()}
        onStageDub={vi.fn()}
      />,
    );

    expect(
      (screen.getByRole('button', { name: 'Generate Khmer Dub' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByRole('button', { name: 'Install (336 MB)' })).toBeTruthy();
  });

  it('renders built-in Khmer voice presets in Select and invokes onUpdateVoice with preset ID and pitchRatio', () => {
    const onUpdateVoice = vi.fn();
    render(
      <DubbingPanel
        session={makeSession({
          voices: [
            {
              speakerId: 'narrator',
              label: 'Warm Narrator',
              role: 'narrator',
              referenceId: 'km-narrator-warm',
              referenceAuthorized: true,
              pitchRatio: 1.0,
            },
          ],
        })}
        onModeChange={vi.fn()}
        onGenerateDub={vi.fn()}
        onCancel={vi.fn()}
        onInstallMissingModel={vi.fn()}
        onUpdateCue={vi.fn()}
        onRegenerateCue={vi.fn()}
        onAuditionCue={vi.fn()}
        onUpdateVoice={onUpdateVoice}
        onStageDub={vi.fn()}
      />,
    );

    const trigger = screen.getByRole('combobox', { name: 'Voice preset for Warm Narrator' });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('option', { name: /Deep Male/, hidden: true }));
    expect(onUpdateVoice).toHaveBeenCalledWith('narrator', {
      referenceId: 'km-male-deep',
      pitchRatio: 0.8,
    });
  });

  it('renders My Voices section, keeps Save disabled until authorized, and marks Save/Delete with data-agent-confirm', () => {
    const onDeleteUserVoice = vi.fn();
    render(
      <DubbingPanel
        session={makeSession({
          voices: [
            {
              speakerId: 'narrator',
              label: 'Warm Narrator',
              role: 'narrator',
              referenceId: 'km-narrator-warm',
              referenceAuthorized: true,
              pitchRatio: 1.0,
            },
          ],
        })}
        userPresets={[
          {
            id: 'uv-0123456789ab',
            label: 'Dara Voice',
            gender: 'male',
            style: 'Custom',
            pitchRatio: 1.0,
            referenceText: 'សួស្ដី',
            durationMs: 3200,
            createdAt: '2026-12-19T00:00:00.000Z',
            authorized: true,
            provenance: 'user-local-voice',
          },
        ]}
        onModeChange={vi.fn()}
        onGenerateDub={vi.fn()}
        onCancel={vi.fn()}
        onInstallMissingModel={vi.fn()}
        onUpdateCue={vi.fn()}
        onRegenerateCue={vi.fn()}
        onAuditionCue={vi.fn()}
        onUpdateVoice={vi.fn()}
        onCreateUserVoice={vi.fn()}
        onDeleteUserVoice={onDeleteUserVoice}
        onPreviewUserVoice={vi.fn()}
        onStageDub={vi.fn()}
      />,
    );

    const saveBtn = screen.getByRole('button', { name: 'Save Voice' }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    expect(saveBtn.getAttribute('data-agent-confirm')).toBeTruthy();

    const deleteBtn = screen.getByRole('button', { name: 'Delete Dara Voice' });
    expect(deleteBtn.getAttribute('data-agent-confirm')).toBeTruthy();
    fireEvent.click(deleteBtn);
    expect(onDeleteUserVoice).toHaveBeenCalledWith('uv-0123456789ab');

    // User voice also appears in the speaker Select dropdown
    fireEvent.click(screen.getByRole('combobox', { name: 'Voice preset for Warm Narrator' }));
    expect(screen.getByRole('option', { name: 'My Voice: Dara Voice', hidden: true })).toBeTruthy();
  });

  it('enforces ui-sdk agent-readiness confirmation on persistent actions', async () => {
    const onGenerateDub = vi.fn();
    const onStageDub = vi.fn();
    let approveConfirms = false;
    const agent = createAgent({ allow: (step) => !step.confirm || approveConfirms });

    render(
      <DubbingPanel
        session={makeSession()}
        onModeChange={vi.fn()}
        onGenerateDub={onGenerateDub}
        onCancel={vi.fn()}
        onInstallMissingModel={vi.fn()}
        onUpdateCue={vi.fn()}
        onRegenerateCue={vi.fn()}
        onAuditionCue={vi.fn()}
        onUpdateVoice={vi.fn()}
        onStageDub={onStageDub}
      />,
    );

    const snapshot = agent.snapshot();
    const stageEntry = snapshot.find((c) => c.label === 'Stage to Timeline');
    const generateEntry = snapshot.find((c) => c.label === 'Generate Khmer Dub');
    expect(stageEntry?.confirm).toBeTruthy();
    expect(generateEntry?.confirm).toBeTruthy();

    const refused = await agent.act({
      steps: [{ ref: 'Stage to Timeline', action: 'press' }],
    });
    expect(refused.ok).toBe(false);
    expect(onStageDub).not.toHaveBeenCalled();

    approveConfirms = true;
    const approved = await agent.act({
      steps: [{ ref: 'Stage to Timeline', action: 'press' }],
    });
    expect(approved.ok, approved.error?.message).toBe(true);
    expect(onStageDub).toHaveBeenCalledTimes(1);
  });

  it('shows actionable UI messages for missing translation provider and separation worker while keeping controls mounted', async () => {
    expect(formatDubbingErrorMessage('PROVIDER_UNAVAILABLE')).toMatch(
      /No translation provider is configured/i,
    );
    expect(formatDubbingErrorMessage('SEPARATION_WORKER_UNAVAILABLE')).toMatch(/HTDemucs/i);

    const fakeClient = {
      createSession: vi.fn().mockResolvedValue(makeSession()),
      generate: vi.fn().mockRejectedValue(new Error('PROVIDER_UNAVAILABLE')),
      cancel: vi.fn(),
      updateCue: vi.fn(),
      stage: vi.fn(),
    } as unknown as DubbingClient;

    render(<DubbingWorkspace client={fakeClient} assetId="asset-1" />);

    const generateBtn = await screen.findByRole('button', { name: 'Generate Khmer Dub' });
    fireEvent.click(generateBtn);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/No translation provider is configured/i);
    // Panel remains mounted and actionable
    expect(screen.getByRole('button', { name: 'Stage to Timeline' })).toBeTruthy();
  });
});
