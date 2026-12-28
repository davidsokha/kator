import { KatorRpcError, readServerJson, serverFetch } from '../server-fetch.js';
import type {
  DubbingContext,
  DubbingCue,
  DubbingMode,
  DubbingSession,
  DubbingVoiceAssignment,
  KhmerVoicePreset,
  UserVoicePreset,
} from '@kator/contracts';

/** Dubbing reports failures by code alone, so keep only the code of a transport error. */
function asDubError(error: unknown): never {
  throw error instanceof KatorRpcError ? new Error(error.code) : error;
}
const dubFetch = (url: string, init?: RequestInit) => serverFetch(url, init).catch(asDubError);

export interface DubbingClientConfig {
  readonly baseUrl: string;
  readonly token?: string | undefined;
}

export class DubFailure extends Error {
  constructor(
    code: string,
    readonly session: DubbingSession,
  ) {
    super(code);
  }
}
export const VOICES_UNREADABLE =
  'Some of your saved voices could not be read, so they are not listed. Kator has not deleted them.';

export class DubbingClient {
  readonly #baseUrl: string;
  readonly #token: string | undefined;

  constructor(config: DubbingClientConfig) {
    this.#baseUrl = config.baseUrl.replace(/\/$/, '');
    this.#token = config.token;
  }

  async #fetch<T>(path: string, init?: RequestInit): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(this.#token ? { Authorization: `Bearer ${this.#token}` } : {}),
    };
    const res = await dubFetch(`${this.#baseUrl}${path}`, {
      ...init,
      headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
    });
    const data = (await readServerJson(res, init?.signal).catch(asDubError)) as T & {
      error?: string;
    };
    if (!res.ok) {
      if (
        path.endsWith('/generate') &&
        data.error &&
        data &&
        typeof data === 'object' &&
        'session' in data &&
        data.session
      )
        throw new DubFailure(data.error, data.session as DubbingSession);
      throw new Error(data.error ?? `HTTP_${res.status}`);
    }
    return data;
  }

  async stageSpeech(
    projectId: string,
    baseRevision: string,
    generationId: string,
    atSeconds: number,
    text: string,
  ) {
    return this.#fetch<{ proposalId: string }>(
      '/api/projects/' + encodeURIComponent(projectId) + '/speech/stage',
      { method: 'POST', body: JSON.stringify({ generationId, atSeconds, baseRevision, text }) },
    );
  }

  async listSessions(): Promise<readonly DubbingSession[]> {
    const data = await this.#fetch<{ sessions: DubbingSession[] }>('/api/dubbing/sessions');
    return data.sessions;
  }

  async createSession(input: {
    readonly target?: import('@kator/contracts').DubTarget | undefined;
    readonly resume?: boolean;
    readonly assetId: string;
    readonly mode?: DubbingMode | undefined;
    readonly sourceLanguage?: string | undefined;
    readonly targetLanguage?: string | undefined;
    readonly context?: DubbingContext | undefined;
  }): Promise<DubbingSession> {
    const data = await this.#fetch<{ session: DubbingSession }>('/api/dubbing/sessions', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return data.session;
  }

  async getSession(id: string): Promise<DubbingSession> {
    const { session } = await this.#fetch<{ session: DubbingSession }>(
      `/api/dubbing/sessions/${encodeURIComponent(id)}`,
    );
    return session;
  }

  async generate(
    sessionId: string,
    input: {
      readonly translationProvider?: string;
      readonly translationModel?: string;
      readonly reasoningEffort?: string;
      readonly externalTextConsent: boolean;
      readonly voiceReferences?:
        | Readonly<
            Record<
              string,
              {
                readonly assetId: string;
                readonly referenceText: string;
                readonly authorized: boolean;
              }
            >
          >
        | undefined;
      readonly skipSeparation?: boolean | undefined;
      readonly speechQuality?: import('@kator/contracts').DubQuality;
      readonly regenerateCueId?: string | undefined;
      readonly repairOverflow?: boolean | undefined;
    },
  ): Promise<DubbingSession> {
    const data = await this.#fetch<{ session: DubbingSession }>(
      `/api/dubbing/sessions/${encodeURIComponent(sessionId)}/generate`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
    return data.session;
  }

  async updateCue(
    sessionId: string,
    cueId: string,
    patch: Partial<
      Pick<DubbingCue, 'captionText' | 'spokenText' | 'startMs' | 'endMs' | 'speakerId' | 'locked'>
    >,
  ): Promise<DubbingSession> {
    const data = await this.#fetch<{ session: DubbingSession }>(
      `/api/dubbing/sessions/${encodeURIComponent(sessionId)}/cues/${encodeURIComponent(cueId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    );
    return data.session;
  }

  readonly #voiceListeners = new Set<() => void>();

  /** Calls back after a saved voice is added or deleted, so no open list stays behind. */
  onVoicesChanged(listener: () => void): () => void {
    this.#voiceListeners.add(listener);
    return () => this.#voiceListeners.delete(listener);
  }

  async listVoices(): Promise<{
    readonly presets: readonly KhmerVoicePreset[];
    readonly userPresets: readonly UserVoicePreset[];
    /** Some saved voices could not be read, so `userPresets` is not complete. */
    readonly userPresetsUnreadable?: boolean;
  }> {
    return this.#fetch('/api/dubbing/voices');
  }

  async listVoicePresets(): Promise<readonly KhmerVoicePreset[]> {
    const data = await this.listVoices();
    return data.presets;
  }

  async createUserVoice(input: {
    readonly label: string;
    readonly referenceText: string;
    readonly authorized: boolean;
    readonly audioBase64?: string | undefined;
    readonly assetId?: string | undefined;
    readonly gender?: 'female' | 'male' | 'neutral' | undefined;
    readonly style?: string | undefined;
  }): Promise<UserVoicePreset> {
    const data = await this.#fetch<{ preset: UserVoicePreset }>('/api/dubbing/voices', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    this.#voiceListeners.forEach((listener) => listener());
    return data.preset;
  }

  async deleteUserVoice(voiceId: string): Promise<boolean> {
    const data = await this.#fetch<{ deleted: boolean }>(
      `/api/dubbing/voices/${encodeURIComponent(voiceId)}`,
      { method: 'DELETE' },
    );
    this.#voiceListeners.forEach((listener) => listener());
    return data.deleted;
  }

  getVoiceAudioUrl(voiceId: string): string {
    return `${this.#baseUrl}/api/dubbing/voices/${encodeURIComponent(voiceId)}/audio`;
  }

  /** The recording of a saved, built-in or voice pack voice. */
  async loadVoiceAudio(voiceId: string, signal?: AbortSignal) {
    const response = await dubFetch(this.getVoiceAudioUrl(voiceId), {
      ...(signal ? { signal } : {}),
      headers: this.#token ? { Authorization: 'Bearer ' + this.#token } : {},
    });
    if (!response.ok) throw new Error('DUBBING_AUDIO_NOT_FOUND');
    return response.blob();
  }

  async updateVoice(
    sessionId: string,
    speakerId: string,
    patch: Partial<
      Pick<DubbingVoiceAssignment, 'referenceId' | 'pitchRatio' | 'label' | 'referenceAuthorized'>
    >,
  ): Promise<DubbingSession> {
    const data = await this.#fetch<{ session: DubbingSession }>(
      `/api/dubbing/sessions/${encodeURIComponent(sessionId)}/voices/${encodeURIComponent(speakerId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    );
    return data.session;
  }

  async cancel(sessionId: string): Promise<DubbingSession> {
    const data = await this.#fetch<{ session: DubbingSession }>(
      `/api/dubbing/sessions/${encodeURIComponent(sessionId)}/cancel`,
      { method: 'POST', body: '{}' },
    );
    return data.session;
  }

  async stage(
    sessionId: string,
    baseRevision?: string | undefined,
  ): Promise<{
    readonly session: DubbingSession;
    readonly proposalId: string;
    readonly srtContent: string;
  }> {
    return this.#fetch(`/api/dubbing/sessions/${encodeURIComponent(sessionId)}/stage`, {
      method: 'POST',
      body: JSON.stringify(baseRevision ? { baseRevision } : {}),
    });
  }

  getCueAudioUrl(sessionId: string, cueId: string): string {
    return `${this.#baseUrl}/api/dubbing/sessions/${encodeURIComponent(sessionId)}/audio/cues/${encodeURIComponent(cueId)}`;
  }

  async loadCueAudio(sessionId: string, cueId: string, signal?: AbortSignal) {
    const response = await dubFetch(this.getCueAudioUrl(sessionId, cueId), {
      ...(signal ? { signal } : {}),
      headers: this.#token ? { Authorization: 'Bearer ' + this.#token } : {},
    });
    if (!response.ok) throw new Error('DUBBING_AUDIO_NOT_FOUND');
    return response.blob();
  }

  async loadMix(sessionId: string, signal: AbortSignal) {
    const response = await dubFetch(this.getMixAudioUrl(sessionId), {
      signal,
      headers: this.#token ? { Authorization: 'Bearer ' + this.#token } : {},
    });
    if (!response.ok) throw new Error('DUBBING_AUDIO_NOT_FOUND');
    return response.blob();
  }

  getMixAudioUrl(sessionId: string): string {
    return `${this.#baseUrl}/api/dubbing/sessions/${encodeURIComponent(sessionId)}/audio/mix`;
  }
}
