/**
 * The English voices of Kokoro-82M: every one its authors publish (hexgrad/Kokoro-82M, Apache-2.0,
 * at f3ff3571791e39611d31c381e3a41a3af07b4987). Within each group the ones they grade best are first.
 *
 * Heart comes with the model. The others are a separate download, so that a model installed
 * before they were offered stays valid.
 */
export interface KokoroVoice {
  readonly id: string;
  /** Its name in the Kokoro release. */
  readonly pack: string;
  readonly name: string;
  readonly gender: 'female' | 'male';
  readonly accent: 'american' | 'british';
}

export const KOKORO_DEFAULT_VOICE_ID = 'en-kokoro-heart';

const voices = (
  gender: KokoroVoice['gender'],
  accent: KokoroVoice['accent'],
  names: string,
): readonly KokoroVoice[] =>
  names.split(' ').map((name) => ({
    id: `en-kokoro-${name.toLowerCase()}`,
    pack: `${accent === 'american' ? 'a' : 'b'}${gender === 'female' ? 'f' : 'm'}_${name.toLowerCase()}`,
    name,
    gender,
    accent,
  }));

export const KOKORO_VOICES: readonly KokoroVoice[] = [
  ...voices(
    'female',
    'american',
    'Heart Bella Nicole Aoede Kore Sarah Alloy Nova Sky Jessica River',
  ),
  ...voices('male', 'american', 'Fenrir Michael Puck Echo Eric Liam Onyx Santa Adam'),
  ...voices('female', 'british', 'Emma Isabella Alice Lily'),
  ...voices('male', 'british', 'Fable George Lewis Daniel'),
];

export const kokoroVoice = (id: string): KokoroVoice | undefined =>
  KOKORO_VOICES.find((voice) => voice.id === id);

export const isKokoroVoiceId = (id: string): boolean => kokoroVoice(id) !== undefined;

/** The file of a voice in its model package. */
export const kokoroVoiceFile = (voice: KokoroVoice): string => `kokoro-voice-${voice.pack}.gguf`;
