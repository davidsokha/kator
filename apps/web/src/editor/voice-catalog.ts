import { useEffect, useState } from 'react';
import {
  BUILTIN_KHMER_VOICE_PRESETS,
  KOKORO_DEFAULT_VOICE_ID,
  KOKORO_VOICES,
  isKokoroVoiceId,
  type KhmerVoicePreset,
  type LocalModelId,
  type TtsReadiness,
  type UserVoicePreset,
} from '@kator/contracts';
import type { DubbingClient } from './dubbing-client.js';

/** Why an English voice cannot be heard: it is not on this computer. */
export const ENGLISH_VOICE_MISSING = 'ENGLISH_VOICE_MISSING';
/** The model is here, but the program that runs it is not. */
export const VOICE_ENGINE_MISSING = 'VOICE_ENGINE_MISSING';
export const ENGLISH_SAMPLE_TEXT = 'Hello. This is how your story will sound with my voice.';

export type SpeechLanguage = 'km' | 'en';

/** One voice the user can speak with, as Assets, Speak and Dub all show it. */
export interface VoiceChoice {
  readonly id: string;
  readonly label: string;
  /** The label without "My Voice:" and the details in brackets, for narrow places. */
  readonly name: string;
  readonly language: SpeechLanguage;
  /** The user saved this voice. */
  readonly own: boolean;
  readonly gender: 'female' | 'male' | 'neutral';
  readonly ageGroup?: KhmerVoicePreset['ageGroup'];
  readonly role?: KhmerVoicePreset['role'];
  readonly style: string;
  readonly pitchRatio?: number;
  readonly referenceText?: string;
  /** Of a saved recording. */
  readonly durationSeconds?: number;
  /** What the check of a saved recording found. */
  readonly assessment?: string;
}

export interface VoiceList {
  readonly presets: readonly KhmerVoicePreset[];
  readonly userPresets: readonly UserVoicePreset[];
}

export const BUILTIN_VOICE_LIST: VoiceList = {
  presets: BUILTIN_KHMER_VOICE_PRESETS,
  userPresets: [],
};

const ENGLISH_VOICES: readonly VoiceChoice[] = KOKORO_VOICES.map(({ id, name, gender, accent }) => {
  const style = accent === 'british' ? 'British' : 'American';
  return {
    ...{ id, name, gender, style, referenceText: ENGLISH_SAMPLE_TEXT },
    label: `${name} (${style} ${gender === 'female' ? 'woman' : 'man'})`,
    language: 'en',
    own: false,
  };
});

export const isEnglishVoiceId = isKokoroVoiceId;

/** The downloads an English voice needs. Only Heart comes with the model itself. */
export function englishVoiceModels(voiceId: string): readonly LocalModelId[] {
  return voiceId === KOKORO_DEFAULT_VOICE_ID ? ['kokoro-82m'] : ['kokoro-82m', 'kokoro-voices-en'];
}

export function englishVoiceInstalled(
  readiness: TtsReadiness | null | undefined,
  voiceId: string,
): boolean {
  return (
    readiness?.englishInstalled === true &&
    (voiceId === KOKORO_DEFAULT_VOICE_ID || readiness.englishVoicesInstalled === true)
  );
}

function builtinChoice(preset: KhmerVoicePreset): VoiceChoice {
  const { id, label, gender, ageGroup, role, style, pitchRatio, referenceText } = preset;
  const name = label.replace(/\s*\([^)]*\)\s*$/, '').trim() || label;
  return {
    ...{ id, label, name, gender, ageGroup, role, style, pitchRatio, referenceText },
    language: 'km',
    own: false,
  };
}

function ownChoice(preset: UserVoicePreset): VoiceChoice {
  const { id, label, gender, style, pitchRatio, referenceText } = preset;
  return {
    ...{ id, gender, style, pitchRatio, referenceText },
    label: `My Voice: ${label}`,
    name: label,
    durationSeconds: preset.durationMs / 1000,
    ...(preset.assessment ? { assessment: preset.assessment } : {}),
    language: 'km',
    own: true,
  };
}

/** The Khmer voices in the order every list shows them: the user's own first. */
export function khmerVoiceChoices({ presets, userPresets }: VoiceList): readonly VoiceChoice[] {
  return [...userPresets.map(ownChoice), ...presets.map(builtinChoice)];
}

export function voiceChoices(list: VoiceList): readonly VoiceChoice[] {
  return [...khmerVoiceChoices(list), ...ENGLISH_VOICES];
}

/** Names a voice that is not offered any more, such as one an older dub was made with. */
export function voiceLabel(voiceId: string): string {
  return BUILTIN_KHMER_VOICE_PRESETS.find(({ id }) => id === voiceId)?.label ?? voiceId;
}

export interface VoiceListState extends VoiceList {
  /** `loading` until this computer has said which voices it has. */
  readonly status: 'loading' | 'ready' | 'failed';
  readonly unreadable: boolean;
}

const BUILTIN_STATE: VoiceListState = {
  ...BUILTIN_VOICE_LIST,
  status: 'ready',
  unreadable: false,
};
const LOADING_STATE: VoiceListState = { ...BUILTIN_STATE, status: 'loading' };

/** The last answer of each client, so a list that opens again does not start empty. */
const lastLists = new WeakMap<DubbingClient, VoiceListState>();

/**
 * The voices on this computer. What is installed decides, not what Kator was built with: a local
 * voice pack replaces the built-in voices. Reads again when a voice is added or deleted, and when
 * `refresh` changes. Without a client there are only the built-in voices.
 */
export function useVoiceList(client: DubbingClient | undefined, refresh?: unknown): VoiceListState {
  const [answer, setAnswer] = useState<{ client: DubbingClient; list: VoiceListState }>();
  useEffect(() => {
    if (!client) return undefined;
    let turn = 0;
    const load = () => {
      const mine = ++turn;
      const show = (list: VoiceListState) => {
        if (mine !== turn) return;
        lastLists.set(client, list);
        setAnswer({ client, list });
      };
      client.listVoices().then(
        (res) =>
          show({
            presets: res.presets?.length ? res.presets : BUILTIN_KHMER_VOICE_PRESETS,
            userPresets: res.userPresets,
            status: 'ready',
            unreadable: res.userPresetsUnreadable === true,
          }),
        () => show({ ...(lastLists.get(client) ?? BUILTIN_STATE), status: 'failed' }),
      );
    };
    load();
    const stop = client.onVoicesChanged(load);
    return () => {
      turn = -1;
      stop();
    };
  }, [client, refresh]);
  if (!client) return BUILTIN_STATE;
  return answer?.client === client ? answer.list : (lastLists.get(client) ?? LOADING_STATE);
}
