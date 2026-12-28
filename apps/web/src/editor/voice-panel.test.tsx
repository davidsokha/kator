// @vitest-environment jsdom
import { BUILTIN_KHMER_VOICE_PRESETS } from '@kator/contracts';
import { DubbingClient, VOICES_UNREADABLE } from './dubbing-client.js';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  resetPersistedVoicePanelState,
  VoicePanel,
  type VoiceGenerationApi,
} from './VoicePanel.js';

beforeAll(() => {
  Element.prototype.getAnimations = () => [];
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
});

afterEach(() => {
  cleanup();
  resetPersistedVoicePanelState();
  localStorage.clear();
});

function createApi(overrides: Partial<VoiceGenerationApi> = {}): VoiceGenerationApi {
  return {
    listFolder: vi.fn(async () => ({
      path: '/',
      name: '/',
      parent: null,
      entries: [],
      truncated: false,
      roots: [],
    })),
    readiness: vi.fn(async () => ({
      modelInstalled: true,
      workerAvailable: true,
      workerProblem: null,
      experimental: true as const,
    })),
    generate: vi.fn(async () => ({
      generation: {
        generationId: 'tts-0123456789abcdef',
        durationMs: 1450,
        sampleRate: 16000,
        channels: 1,
        bytes: 46444,
        sha256: 'a'.repeat(64),
      },
    })),
    fetchOutput: vi.fn(async () => new Blob([new Uint8Array(44)], { type: 'audio/wav' })),
    ...overrides,
  };
}

describe('VoicePanel', () => {
  it('repairs a missing engine and rechecks availability without generating speech', async () => {
    const api = createApi();
    vi.mocked(api.readiness).mockResolvedValueOnce({
      modelInstalled: true,
      workerAvailable: false,
      workerProblem: 'worker-missing',
      experimental: true,
    });
    const repair = vi.fn().mockResolvedValue(undefined);
    render(<VoicePanel api={api} onRepairEngine={repair} />);
    const button = await screen.findByRole('button', { name: 'Repair voice engine' });
    expect(button.hasAttribute('data-agent-confirm')).toBe(true);
    expect(repair).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(await screen.findByLabelText('Khmer text to synthesize')).toBeTruthy();
    expect(api.readiness).toHaveBeenCalledTimes(2);
    expect(api.generate).not.toHaveBeenCalled();
  });
  it('keeps the draft of each project to that project', async () => {
    const api = createApi();
    const box = () => screen.findByLabelText<HTMLTextAreaElement>('Khmer text to synthesize');
    const view = render(<VoicePanel api={api} projectId="one" />);
    fireEvent.change(await box(), { target: { value: 'មួយ' } });
    view.rerender(<VoicePanel api={api} projectId="two" />);
    expect((await box()).value).toBe('');
    view.rerender(<VoicePanel api={api} projectId="one" />);
    expect((await box()).value).toBe('មួយ');
  });
  it('offers update and retry after failed repair', async () => {
    const api = createApi();
    vi.mocked(api.readiness).mockResolvedValueOnce({
      modelInstalled: true,
      workerAvailable: false,
      workerProblem: 'worker-missing',
      experimental: true,
    });
    const updates = vi.fn();
    render(
      <VoicePanel
        api={api}
        onRepairEngine={vi.fn().mockRejectedValue('network')}
        onOpenUpdates={updates}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Repair voice engine' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Updates' }));
    expect(updates).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByLabelText('Khmer text to synthesize')).toBeTruthy();
  });
  it('shows model-missing guidance when VoxPocket is not installed', async () => {
    const api = createApi({
      readiness: vi.fn(async () => ({
        modelInstalled: false,
        workerAvailable: true,
        workerProblem: null,
        experimental: true as const,
      })),
    });

    render(<VoicePanel api={api} />);

    expect(
      await screen.findByText(/Install a voice model \(VoxPocket, VoxCPM2, or Kokoro-82M\)/i),
    ).toBeTruthy();
  });

  it('allows generating English narration with Kokoro-82M even when Khmer models are not installed', async () => {
    const api = createApi({
      readiness: vi.fn(async () => ({
        modelInstalled: false,
        workerAvailable: false,
        workerProblem: 'worker-missing' as const,
        englishInstalled: true,
        englishWorkerAvailable: true,
        experimental: true as const,
      })),
    });

    render(<VoicePanel api={api} />);

    expect(await screen.findByText(/Install VoxPocket to generate/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'English' }));
    expect(screen.getByRole('combobox', { name: 'English voice' }).textContent).toContain('Heart');

    const input = await screen.findByLabelText('English text to synthesize');
    fireEvent.change(input, { target: { value: 'Hello from Kokoro.' } });
    const generateBtn = screen.getByRole('button', {
      name: 'Generate speech',
    }) as HTMLButtonElement;
    expect(generateBtn.disabled).toBe(false);
  });

  it('requires reference authorization before generating and renders WAV preview + Save WAV', async () => {
    const createObjectURL = vi.fn(() => 'blob:kator/take-1');
    const revokeObjectURL = vi.fn();
    // jsdom has no object URLs; give the panel stand-ins and remove them afterwards.
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    onTestFinished(() => {
      delete (URL as { createObjectURL?: unknown }).createObjectURL;
      delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
    });
    const api = createApi();
    const stage = vi.fn().mockResolvedValue(undefined);
    const view = render(<VoicePanel api={api} onStageSpeech={stage} />);

    const textInput = await screen.findByLabelText('Khmer text to synthesize');
    const generateBtn = screen.getByRole('button', { name: 'Generate speech' });

    // Switch to Custom WAV reference to verify manual authorization enforcement
    fireEvent.click(screen.getByRole('combobox', { name: 'Khmer voice' }));
    fireEvent.click(screen.getByRole('option', { name: 'Custom WAV reference…', hidden: true }));

    const refPath = screen.getByLabelText('Reference audio path');
    const refText = screen.getByLabelText('Reference audio transcript');

    fireEvent.change(textInput, { target: { value: 'សួស្តីកម្ពុជា' } });
    fireEvent.input(refPath, { target: { value: 'C:\\voices\\ref.wav' } });
    fireEvent.change(refPath, { target: { value: 'C:\\voices\\ref.wav' } });
    fireEvent.input(refText, { target: { value: 'សួស្តី' } });
    fireEvent.change(refText, { target: { value: 'សួស្តី' } });
    expect((generateBtn as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('checkbox'));
    expect((generateBtn as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(generateBtn);

    await waitFor(() => {
      expect(api.generate).toHaveBeenCalledWith(
        {
          text: 'សួស្តីកម្ពុជា',
          referenceAudioPath: 'C:\\voices\\ref.wav',
          referenceText: 'សួស្តី',
          referenceAuthorized: true,
        },
        expect.objectContaining({ signal: expect.anything() }),
      );
    });

    expect(await screen.findByLabelText('Generated Khmer voice preview')).toBeTruthy();
    // The WAV route needs the bearer token, so the panel downloads it and plays a local copy.
    expect(api.fetchOutput).toHaveBeenCalledWith('tts-0123456789abcdef');
    expect(screen.getByLabelText('Generated Khmer voice preview').getAttribute('src')).toBe(
      'blob:kator/take-1',
    );
    expect(screen.getByRole('link', { name: 'Save WAV' }).getAttribute('href')).toBe(
      'blob:kator/take-1',
    );

    const add = screen.getByRole('button', { name: 'Add at playhead' });
    expect(add.hasAttribute('data-agent-confirm')).toBe(true);
    fireEvent.click(add);
    expect(stage).toHaveBeenCalledWith('tts-0123456789abcdef', 'សួស្តីកម្ពុជា');
    view.unmount();
    // Persisted audio survives tab unmount until replaced or reset
    expect(revokeObjectURL).not.toHaveBeenCalled();
    resetPersistedVoicePanelState();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:kator/take-1');
  });
});

it('shows worker progress and cancels the current speech request', async () => {
  let stopped = false;
  const api = createApi({
    generate: (_input, { signal, onProgress }) =>
      new Promise((_resolve, reject) => {
        onProgress({ stage: 'synthesizing', backend: 'cuda' });
        signal.addEventListener('abort', () => {
          stopped = true;
          reject(signal.reason);
        });
      }),
  });
  render(<VoicePanel api={api} />);
  fireEvent.change(await screen.findByLabelText('Khmer text to synthesize'), {
    target: { value: 'សួស្តី' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Generate speech' }));
  expect(await screen.findByText(/GPU \(CUDA\)/)).toBeTruthy();
  expect(screen.getByRole('progressbar', { name: 'Speech generation' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await screen.findByRole('button', { name: 'Generate speech' });
  expect(stopped).toBe(true);
  expect(api.fetchOutput).not.toHaveBeenCalled();
});

it('shows the local pack in the named Khmer voice selector', async () => {
  const client = new DubbingClient({ baseUrl: '' });
  vi.spyOn(client, 'listVoices').mockResolvedValue({
    presets: [
      {
        ...BUILTIN_KHMER_VOICE_PRESETS[0]!,
        id: 'km-drama-female-lead',
        label: 'Drama Female Lead',
      },
    ],
    userPresets: [],
  });
  render(<VoicePanel api={createApi()} dubbingClient={client} />);
  const selector = await screen.findByRole('combobox', { name: 'Khmer voice' });
  await waitFor(() => expect(selector.textContent).toContain('Drama Female Lead'));
  fireEvent.click(selector);
  expect(screen.getByRole('option', { name: 'Drama Female Lead', hidden: true })).toBeTruthy();
  expect(screen.queryByRole('option', { name: /Warm Narrator/, hidden: true })).toBeNull();
});

it('switches the speech language and comes back to the Khmer voice chosen before', async () => {
  render(<VoicePanel api={createApi()} />);
  const khmer = await screen.findByRole('combobox', { name: 'Khmer voice' });
  fireEvent.click(khmer);
  expect(screen.queryByRole('option', { name: /English/, hidden: true })).toBeNull();
  fireEvent.click(screen.getByRole('option', { name: /Deep Male/, hidden: true }));
  fireEvent.click(screen.getByRole('button', { name: 'English' }));
  expect(screen.getByLabelText('English text to synthesize')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Khmer' }));
  expect(screen.getByRole('combobox', { name: 'Khmer voice' }).textContent).toContain('Deep Male');
});

it('does not ask to install a model that is there when only its engine is missing', async () => {
  const updates = vi.fn();
  const api = createApi({
    readiness: async () => ({
      ...{ modelInstalled: true, workerAvailable: true, workerProblem: null },
      ...{ englishInstalled: true, englishWorkerAvailable: false, experimental: true as const },
    }),
  });
  render(<VoicePanel api={api} onOpenUpdates={updates} />);
  fireEvent.click(await screen.findByRole('button', { name: 'English' }));
  expect(screen.getByText(/voice engine is missing/)).toBeTruthy();
  expect(screen.queryByText(/Install Kokoro/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Open updates' }));
  expect(updates).toHaveBeenCalledOnce();
});

it('selects a voice chosen in Assets once', async () => {
  const taken = vi.fn();
  render(
    <VoicePanel api={createApi()} requestedVoice="km-male-mature" onRequestedVoiceTaken={taken} />,
  );
  const selector = await screen.findByRole('combobox', { name: 'Khmer voice' });
  expect(selector.textContent).toContain('Mature Elder');
  expect(taken).toHaveBeenCalledOnce();
});

it('says when saved voices could not be read, and not when they could', async () => {
  const client = new DubbingClient({ baseUrl: '' });
  const list = vi.spyOn(client, 'listVoices');
  const answer = { presets: [BUILTIN_KHMER_VOICE_PRESETS[0]!], userPresets: [] };
  list.mockResolvedValue({ ...answer, userPresetsUnreadable: true });
  const speak = render(<VoicePanel api={createApi()} dubbingClient={client} />);
  expect(await screen.findByText(VOICES_UNREADABLE)).toBeTruthy();
  speak.unmount();
  list.mockResolvedValue(answer);
  render(<VoicePanel api={createApi()} dubbingClient={client} />);
  await screen.findByRole('combobox', { name: 'Khmer voice' });
  await waitFor(() => expect(screen.queryByText(VOICES_UNREADABLE)).toBeNull());
});

it('asks for the other English voices only when one is chosen, and returns to it', async () => {
  const api = createApi({
    readiness: async () => ({
      ...{ modelInstalled: true, workerAvailable: true, workerProblem: null },
      ...{ englishInstalled: true, englishWorkerAvailable: true, experimental: true as const },
    }),
  });
  const { rerender } = render(<VoicePanel api={api} />);
  fireEvent.click(await screen.findByRole('button', { name: 'English' }));
  expect(screen.queryByText(/Download this voice/)).toBeNull();
  rerender(<VoicePanel api={api} requestedVoice="en-kokoro-emma" />);
  expect(await screen.findByText(/Download this voice/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Khmer' }));
  fireEvent.click(screen.getByRole('button', { name: 'English' }));
  expect(screen.getByRole('combobox', { name: 'English voice' }).textContent).toContain('Emma');
});
