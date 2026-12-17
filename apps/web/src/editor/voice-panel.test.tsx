// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VoicePanel, type VoiceGenerationApi } from './VoicePanel.js';

afterEach(() => {
  cleanup();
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
    outputUrl: (id) => `http://127.0.0.1:4173/api/local-ai/tts/output/${id}`,
    ...overrides,
  };
}

describe('VoicePanel', () => {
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
      await screen.findByText(/Install the Khmer voice model in Settings → Local AI/i),
    ).toBeTruthy();
  });

  it('requires reference authorization before generating and renders WAV preview + Save WAV', async () => {
    const api = createApi();
    render(<VoicePanel api={api} />);

    const textInput = await screen.findByLabelText('Khmer text to synthesize');
    const refPath = screen.getByLabelText('Reference audio path');
    const refText = screen.getByLabelText('Reference audio transcript');
    const generateBtn = screen.getByRole('button', { name: 'Generate speech' });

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
      expect(api.generate).toHaveBeenCalledWith({
        text: 'សួស្តីកម្ពុជា',
        referenceAudioPath: 'C:\\voices\\ref.wav',
        referenceText: 'សួស្តី',
        referenceAuthorized: true,
      });
    });

    expect(await screen.findByLabelText('Generated Khmer voice preview')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Save WAV' }).getAttribute('href')).toBe(
      'http://127.0.0.1:4173/api/local-ai/tts/output/tts-0123456789abcdef',
    );
  });
});
