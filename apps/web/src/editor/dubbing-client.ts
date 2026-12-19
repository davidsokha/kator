import type {
  DubbingContext,
  DubbingCue,
  DubbingMode,
  DubbingSession,
  DubbingVoiceAssignment,
  KhmerVoicePreset,
} from '@kator/contracts';

export interface DubbingClientConfig {
  readonly baseUrl: string;
  readonly token?: string | undefined;
}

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
    const res = await fetch(`${this.#baseUrl}${path}`, {
      ...init,
      headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
    });
    const data = (await res.json()) as T & { error?: string };
    if (!res.ok) {
      throw new Error(data.error ?? `HTTP_${res.status}`);
    }
    return data;
  }

  async listSessions(): Promise<readonly DubbingSession[]> {
    const data = await this.#fetch<{ sessions: DubbingSession[] }>('/api/dubbing/sessions');
    return data.sessions;
  }

  async createSession(input: {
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

  async generate(
    sessionId: string,
    input: {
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
      readonly regenerateCueId?: string | undefined;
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

  async listVoicePresets(): Promise<readonly KhmerVoicePreset[]> {
    const data = await this.#fetch<{ presets: KhmerVoicePreset[] }>('/api/dubbing/voices');
    return data.presets;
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

  getMixAudioUrl(sessionId: string): string {
    return `${this.#baseUrl}/api/dubbing/sessions/${encodeURIComponent(sessionId)}/audio/mix`;
  }
}
