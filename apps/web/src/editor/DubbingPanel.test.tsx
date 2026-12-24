import { useTranslationModel } from './use-translation-model.js';
// @vitest-environment jsdom
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { createAgent } from '@ui-sdk/react/agent';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DubbingSession } from '@kator/contracts';
import { DubbingPanel } from './DubbingPanel.js';
import { DubbingWorkspace, formatDubbingErrorMessage } from './DubbingWorkspace.js';
import { DubFailure, type DubbingClient } from './dubbing-client.js';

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
  it.each([
    ['cuda', 'GPU (CUDA)'],
    ['vulkan', 'GPU (Vulkan)'],
    ['cpu', 'CPU'],
    ['cpu-fallback', 'CPU fallback'],
  ] as const)('reports %s during speech synthesis', (voiceBackend, label) => {
    const session = makeSession({ stage: 'synthesizing', voiceBackend });
    render(
      <DubbingPanel
        session={session}
        snapshot={session}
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
    expect(screen.getByText(/lines voiced/).textContent).toContain('· ' + label);
  });
  it('says which source text the dub left out', () => {
    render(
      <DubbingPanel
        session={makeSession({ sourceNotices: ['ocr_failed', 'edge_lines_skipped'] })}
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
    expect(screen.getByText(/On-screen text could not be read/)).toBeTruthy();
    expect(screen.getByText(/Lines cut off at the clip edge were skipped/)).toBeTruthy();
  });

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

    fireEvent.click(screen.getByRole('button', { name: 'Dub' }));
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

  it('uses the advertised default on Generate and displays the active worker step', async () => {
    const client = {
      createSession: vi.fn().mockResolvedValue(
        makeSession({
          cues: [],
          speechInventory: { premiumInstalled: true, pocketInstalled: true },
        }),
      ),
      generate: vi.fn().mockReturnValue(new Promise(() => {})),
      getSession: vi
        .fn()
        .mockResolvedValue(makeSession({ stage: 'separating', workFraction: 0.35 })),
    } as unknown as DubbingClient;
    function Harness() {
      const translationPicker = useTranslationModel([
        {
          provider: 'codex',
          models: [
            { id: 'first', label: 'First', reasoningEfforts: [] },
            {
              id: 'custom',
              label: 'Test model',
              isDefault: true,
              reasoningEfforts: [{ id: 'medium', label: 'Medium' }],
            },
          ],
        },
      ]);
      return (
        <DubbingWorkspace client={client} assetId="asset-1" translationPicker={translationPicker} />
      );
    }
    render(<Harness />);
    const button = await screen.findByRole('button', { name: 'Generate Khmer Dub' });
    expect(screen.getByRole('button', { name: /Test model.*Medium/i })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Speech quality' })).toBeTruthy();
    expect(screen.getByText('VoxCPM2 · 10 steps')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Balanced' }));
    expect(screen.getByText('VoxPocket · 10 steps')).toBeTruthy();
    expect(client.generate).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(client.generate).toHaveBeenCalledWith('dub-1', {
      speechQuality: 'balanced',
      externalTextConsent: true,
      translationProvider: 'codex',
      translationModel: 'custom',
      reasoningEffort: 'medium',
    });
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    expect(screen.getByRole('timer', { name: 'Elapsed time' })).toBeTruthy();
    expect(await screen.findByText(/Separating dialogue/)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('1 / 5');
    expect(screen.getByText('35%')).toBeTruthy();
  });

  it('reopens a failed mix and retries on the same session without translation', async () => {
    const failed = makeSession({
      stage: 'failed',
      failedStep: 'mixing',
      errorCode: 'DUBBING_FAILED',
    });
    const client = {
      createSession: vi.fn().mockResolvedValue(makeSession()),
      getSession: vi.fn().mockResolvedValue(failed),
      generate: vi
        .fn()
        .mockRejectedValueOnce(new DubFailure('DUBBING_FAILED', failed))
        .mockResolvedValue(makeSession()),
    } as unknown as DubbingClient;
    const view = <DubbingWorkspace client={client} assetId={failed.assetId} projectId="p" />;
    const first = render(view);
    fireEvent.click(await screen.findByRole('button', { name: 'Generate Khmer Dub' }));
    expect(await screen.findByRole('button', { name: 'Retry audio mix' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stage to Timeline' })).toBeNull();
    first.unmount();
    render(view);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry audio mix' }));
    expect(await screen.findByRole('button', { name: 'Stage to Timeline' })).toBeTruthy();
    expect(client.createSession).toHaveBeenCalledTimes(1);
    expect(client.generate).toHaveBeenLastCalledWith(failed.sessionId, {
      speechQuality: 'standard',
      externalTextConsent: false,
    });
  });

  it('shows actionable UI messages for missing translation provider and separation worker while keeping controls mounted', async () => {
    expect(formatDubbingErrorMessage('PROVIDER_UNAVAILABLE')).toMatch(
      /No translation provider is configured/i,
    );
    expect(formatDubbingErrorMessage('SEPARATION_WORKER_UNAVAILABLE')).toMatch(/HTDemucs/i);
    expect(formatDubbingErrorMessage('PROVIDER_USAGE_LIMIT')).toMatch(
      /usage or rate limit.*saved locally.*Retry translation/i,
    );
    expect(formatDubbingErrorMessage('Codex turn failed (usageLimitExceeded)')).toMatch(
      /Codex reached its usage or rate limit.*saved locally.*Retry translation/i,
    );
    expect(formatDubbingErrorMessage('PROVIDER_AUTH_REQUIRED')).toMatch(/not signed in.*Settings/i);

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

  it('replaces technical flagged_duration warnings with clear review instructions and a repair action', () => {
    const onGenerateDub = vi.fn();
    const session = makeSession({
      cues: [
        {
          id: 'c1',
          index: 0,
          startMs: 0,
          endMs: 2000,
          speakerId: 'narrator',
          sourceText: 'Long line',
          sourceOrigin: 'asr',
          captionText: 'ប្រយោគវែង',
          spokenText: 'ប្រយោគវែងពេកសម្រាប់ពេលខ្លីនេះ។',
          status: 'flagged_duration',
          locked: false,
          generationId: 'g1',
          generatedDurationMs: 3400,
          appliedTempo: 1.12,
          appliedPitch: 1,
          warnings: ['duration_overflow'],
          cacheKey: 'k1',
        },
      ],
      quality: {
        totalCues: 1,
        readyCues: 0,
        flaggedCues: 1,
        lockedCues: 0,
        hallucinatedSilenceFiltered: 0,
        runawayTtsPrevented: 0,
        overlappingCues: 0,
        clippingCues: 0,
      },
    });

    const picker: NonNullable<import('./use-translation-model.js').TranslationModel> = {
      provider: 'codex',
      destination: 'Codex',
      mayTrain: false,
      model: 'gpt-5',
      reasoningEffort: 'low',
      providerOptions: [{ value: 'codex', label: 'Codex' }],
      modelOptions: [
        {
          id: 'gpt-5',
          label: 'GPT-5',
          reasoningEfforts: [{ id: 'low', label: 'Low' }],
        },
      ],
      onProviderChange: vi.fn(),
      onModelChange: vi.fn(),
      onReasoningChange: vi.fn(),
    };

    render(
      <DubbingPanel
        session={session}
        translationPicker={picker}
        onModeChange={vi.fn()}
        onGenerateDub={onGenerateDub}
        onCancel={vi.fn()}
        onInstallMissingModel={vi.fn()}
        onUpdateCue={vi.fn()}
        onRegenerateCue={vi.fn()}
        onAuditionCue={vi.fn()}
        onUpdateVoice={vi.fn()}
        onStageDub={vi.fn()}
      />,
    );

    expect(screen.queryByText('flagged_duration')).toBeNull();
    expect(screen.queryByText('duration_overflow')).toBeNull();
    expect(screen.getByText('Too long')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/3\.4s.*2\.0s.*Shorten/i);

    const fixBtn = screen.getByRole('button', { name: 'Fix 1 overflowing line' });
    expect(fixBtn.getAttribute('data-agent-confirm')).toBeTruthy();
    fireEvent.click(fixBtn);
    expect(onGenerateDub).toHaveBeenCalledWith({
      externalTextConsent: true,
      repairOverflow: true,
      translationProvider: 'codex',
      translationModel: 'gpt-5',
      reasoningEffort: 'low',
    });
  });
});
