/**
 * Sound effects that come with Kator. The files, their makers and licences are listed in
 * apps/server/assets/sound-effects/PROVENANCE.md. A project keeps the ID in its media name, so do
 * not reuse an ID for another sound.
 */
export const SOUND_EFFECT_GROUPS = ['whoosh', 'pop', 'impact', 'riser', 'other'] as const;
export type SoundEffectGroup = (typeof SOUND_EFFECT_GROUPS)[number];

export const SOUND_EFFECTS = [
  { id: 'whoosh', group: 'whoosh', seconds: 0.43 },
  { id: 'whoosh-low', group: 'whoosh', seconds: 0.4 },
  { id: 'whoosh-quick', group: 'whoosh', seconds: 0.28 },
  { id: 'whoosh-long', group: 'whoosh', seconds: 1.5 },
  { id: 'swipe', group: 'whoosh', seconds: 0.84 },
  { id: 'glitch', group: 'whoosh', seconds: 1.8 },
  { id: 'pop', group: 'pop', seconds: 0.2 },
  { id: 'plop', group: 'pop', seconds: 0.24 },
  { id: 'click', group: 'pop', seconds: 0.2 },
  { id: 'tick', group: 'pop', seconds: 0.2 },
  { id: 'impact-soft', group: 'impact', seconds: 0.27 },
  { id: 'impact-drum', group: 'impact', seconds: 0.75 },
  { id: 'impact-cinematic', group: 'impact', seconds: 4.0 },
  { id: 'hit-dramatic', group: 'impact', seconds: 3.98 },
  { id: 'riser-subtle', group: 'riser', seconds: 2.01 },
  { id: 'riser-short', group: 'riser', seconds: 2.46 },
  { id: 'riser-glitch', group: 'riser', seconds: 2.02 },
  { id: 'bell', group: 'other', seconds: 0.69 },
  { id: 'triangle', group: 'other', seconds: 3.54 },
  { id: 'typing', group: 'other', seconds: 3.79 },
] as const satisfies readonly {
  readonly id: string;
  readonly group: SoundEffectGroup;
  readonly seconds: number;
}[];

export type SoundEffectId = (typeof SOUND_EFFECTS)[number]['id'];

export function isSoundEffectId(value: unknown): value is SoundEffectId {
  return SOUND_EFFECTS.some((sound) => sound.id === value);
}
