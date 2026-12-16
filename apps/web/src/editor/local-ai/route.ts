const SCENE_IDS = ['media', 'dialogue', 'audio', 'voices', 'settings'] as const;

export type PrototypeSceneId = (typeof SCENE_IDS)[number];

/** Strictly restricts the ?local-ai=1 design prototype to development mode. */
export function isDevLocalAiPrototypeRequested(search: string, isDev: boolean): boolean {
  if (!isDev) return false;
  return new URLSearchParams(search).get('local-ai') === '1';
}

/** The scene named in ?scene=..., defaulting to the first mockup. */
export function prototypeSceneFromSearch(search: string): PrototypeSceneId {
  const raw = new URLSearchParams(search).get('scene');
  return SCENE_IDS.find((scene) => scene === raw) ?? 'media';
}
