/**
 * Representative data for the development-only Local AI editor prototype.
 *
 * Nothing here is read from a real project or sent to a worker. It exists so the interaction
 * design can be reviewed before the native workers are integrated. Paths, sizes, licenses and
 * model names come from the frozen research inventory in docs/research/ai-stack-architecture.md.
 */

export type PrototypeScene = 'media' | 'dialogue' | 'audio' | 'voices' | 'settings';

export const SCENES: readonly {
  readonly id: PrototypeScene;
  readonly number: number;
  readonly label: string;
  readonly shortLabel: string;
}[] = [
  { id: 'media', number: 1, label: 'Media & transcript', shortLabel: 'Media' },
  { id: 'dialogue', number: 2, label: 'Dialogue & characters', shortLabel: 'Dialogue' },
  { id: 'audio', number: 3, label: 'Audio separation', shortLabel: 'Separation' },
  { id: 'voices', number: 4, label: 'Khmer dubbing', shortLabel: 'Dubbing' },
  { id: 'settings', number: 5, label: 'Local AI & tasks', shortLabel: 'Local AI' },
];

export function isPrototypeScene(value: string | null | undefined): value is PrototypeScene {
  return SCENES.some((scene) => scene.id === value);
}

export type GenerationStatus = 'ready' | 'changed' | 'too-long' | 'missing-voice' | 'failed';

export type LineStatus = GenerationStatus | 'needs-review';

export const LINE_STATUS_LABEL: Readonly<Record<LineStatus, string>> = {
  ready: 'Ready',
  changed: 'Changed',
  'too-long': 'Too long',
  'missing-voice': 'Missing voice',
  failed: 'Failed',
  'needs-review': 'Needs review',
};

export interface Character {
  readonly id: string;
  readonly name: string;
  readonly voiceId: string | null;
  readonly reference: {
    readonly name: string;
    readonly seconds: number;
    readonly authorized: boolean;
  } | null;
}

export interface VoiceOption {
  readonly id: string;
  readonly name: string;
  readonly language: string;
  readonly model: string;
}

export const VOICES: readonly VoiceOption[] = [
  { id: 'dara', name: 'Dara', language: 'Khmer', model: 'VoxPocket v6.3' },
  { id: 'vanna', name: 'Vanna', language: 'Khmer', model: 'VoxPocket v6.3' },
  { id: 'sokha', name: 'Sokha', language: 'Khmer', model: 'VoxPocket v6.3' },
];

export const VOICE_OPTIONS = [
  { value: 'none', label: 'Unassigned' },
  ...VOICES.map((voice) => ({ value: voice.id, label: `${voice.name} · ${voice.model}` })),
];

export function findVoice(id: string | null): VoiceOption | null {
  return VOICES.find((voice) => voice.id === id) ?? null;
}

export interface DialogueLine {
  readonly id: string;
  readonly start: number;
  readonly end: number;
  readonly characterId: string | null;
  readonly original: string;
  readonly translated: string;
  /** Audio generation state. Never overwritten by translation review changes. */
  readonly generation: GenerationStatus;
  /** Translation/timing review, tracked independently from audio generation. */
  readonly review: 'current' | 'needs-review';
  /** When non-null, the line has accepted speech audio for a previous text/voice pair. */
  readonly generated: {
    readonly text: string;
    readonly voiceId: string;
  } | null;
}

/** The status shown in the table and filters, combining review and audio state. */
export function displayStatus(line: DialogueLine): LineStatus {
  if (line.translated.trim() === '' || line.review === 'needs-review') return 'needs-review';
  return line.generation;
}

export const INITIAL_CHARACTERS: readonly Character[] = [
  {
    id: 'mei',
    name: 'Mei',
    voiceId: 'dara',
    reference: { name: 'mei_reference.wav', seconds: 4.2, authorized: true },
  },
  { id: 'chen', name: 'Chen', voiceId: 'vanna', reference: null },
  { id: 'speaker-3', name: 'Speaker 3', voiceId: null, reference: null },
];

/**
 * Eight representative lines from a dubbed Chinese drama scene. The statuses deliberately cover
 * each generation state once so the dialogue table can show its full state vocabulary at rest.
 */
export const INITIAL_LINES: readonly DialogueLine[] = [
  {
    id: 'line-1',
    start: 12.4,
    end: 14.2,
    characterId: 'mei',
    original: '你去哪儿？',
    translated: 'អ្នកទៅណា?',
    generation: 'ready',
    review: 'current',
    generated: { text: 'អ្នកទៅណា?', voiceId: 'dara' },
  },
  {
    id: 'line-2',
    start: 15.2,
    end: 17.1,
    characterId: 'chen',
    original: '我不知道。',
    translated: 'ខ្ញុំមិនដឹងទេ។',
    generation: 'changed',
    review: 'current',
    generated: { text: 'ខ្ញុំមិនដឹងទេ។', voiceId: 'dara' },
  },
  {
    id: 'line-3',
    start: 18.6,
    end: 20.3,
    characterId: 'speaker-3',
    original: '等一下！',
    translated: 'ចាំបន្តិច!',
    generation: 'missing-voice',
    review: 'current',
    generated: null,
  },
  {
    id: 'line-4',
    start: 21.0,
    end: 23.4,
    characterId: 'mei',
    original: '别回头。',
    translated: 'កុំបែរក្រោយ។',
    generation: 'ready',
    review: 'current',
    generated: { text: 'កុំបែរក្រោយ។', voiceId: 'dara' },
  },
  {
    id: 'line-5',
    start: 24.0,
    end: 27.2,
    characterId: 'chen',
    original: '他会找到我们的。',
    translated: 'គាត់នឹងរកឃើញយើង។',
    generation: 'too-long',
    review: 'current',
    generated: { text: 'គាត់នឹងរកឃើញយើង។', voiceId: 'vanna' },
  },
  {
    id: 'line-6',
    start: 28.2,
    end: 30.0,
    characterId: 'mei',
    original: '快走！',
    translated: 'ទៅលឿន!',
    generation: 'ready',
    review: 'current',
    generated: { text: 'ទៅលឿន!', voiceId: 'dara' },
  },
  {
    id: 'line-7',
    start: 30.8,
    end: 32.4,
    characterId: 'speaker-3',
    original: '船要开了。',
    translated: 'ទូកនឹងចេញហើយ។',
    generation: 'missing-voice',
    review: 'needs-review',
    generated: null,
  },
  {
    id: 'line-8',
    start: 34.2,
    end: 36.0,
    characterId: 'chen',
    original: '我们走吧。',
    translated: 'តោះទៅ។',
    generation: 'failed',
    review: 'current',
    generated: null,
  },
];

export const TIMELINE_DURATION = 38;

export type DialogueFilter = 'all' | 'untranslated' | 'timing' | 'attention';

export const FILTER_OPTIONS: readonly {
  readonly value: DialogueFilter;
  readonly label: string;
}[] = [
  { value: 'all', label: 'All lines' },
  { value: 'untranslated', label: 'Missing translation' },
  { value: 'timing', label: 'Timing issues' },
  { value: 'attention', label: 'Needs attention' },
];

export function lineHasTimingIssue(line: DialogueLine): boolean {
  const status = displayStatus(line);
  return status === 'too-long' || status === 'needs-review';
}

export function lineNeedsAttention(line: DialogueLine): boolean {
  return displayStatus(line) !== 'ready' || line.translated.trim() === '';
}

/** Apply a completed voice task without overwriting translation review or newer text. */
export function completeVoiceTask(
  lines: readonly DialogueLine[],
  targets: readonly VoiceLineTarget[],
  characters: readonly Character[],
): DialogueLine[] {
  const byLine = new Map(targets.map((target) => [target.lineId, target]));
  return lines.map((line) => {
    const target = byLine.get(line.id);
    if (!target) return line;
    const character = characters.find((item) => item.id === line.characterId);
    if (line.translated !== target.text || character?.voiceId !== target.voiceId) {
      return {
        ...line,
        generation: line.generated ? ('changed' as const) : line.generation,
      };
    }
    return {
      ...line,
      generation: target.status,
      generated: { text: target.text, voiceId: target.voiceId },
    };
  });
}

export function voiceModelGateReason(models: readonly LocalModel[]): string | null {
  const model = models.find((item) => item.id === 'tts-standard');
  if (!model?.installed) {
    return 'Khmer voice generation needs the VoxPocket model. Install it in Settings → Local AI.';
  }
  if (model.acceptance !== 'accepted') {
    return 'Khmer voice generation is disabled until Stage C3 acceptance and distribution rights are cleared. You can still assign voices and review lines.';
  }
  return null;
}

export function referenceGateReason(character: Character): string | null {
  if (character.reference && !character.reference.authorized) {
    return `Authorize the reference audio for ${character.name} before generating speech.`;
  }
  return null;
}

// ---- Local model inventory (research register, not distribution approval) -----------------------

export type ModelState = 'installed' | 'available' | 'experimental' | 'rights-review';
export type ModelAcceptance = 'accepted' | 'pending';

export interface LocalModel {
  readonly id: string;
  readonly capability: string;
  readonly model: string;
  readonly sizeLabel: string;
  readonly license: string;
  readonly licenseNote?: string;
  readonly state: ModelState;
  readonly installed: boolean;
  readonly acceptance: ModelAcceptance;
  readonly installDescription: string;
  readonly stateNote?: string;
}

export const INITIAL_MODELS: readonly LocalModel[] = [
  {
    id: 'ocr',
    capability: 'Subtitle recognition',
    model: 'PP-OCRv6 Small',
    sizeLabel: '29.69 MiB',
    license: 'Apache-2.0',
    state: 'installed',
    installed: true,
    acceptance: 'accepted',
    installDescription: 'read subtitles burned into your video',
  },
  {
    id: 'asr-fast',
    capability: 'Fast transcription',
    model: 'SenseVoiceSmall INT8',
    sizeLabel: '228.45 MiB',
    license: 'FunASR Model License v1.1',
    licenseNote: 'Redistribution review pending',
    state: 'available',
    installed: false,
    acceptance: 'accepted',
    installDescription: 'transcribe speech into an editable draft',
  },
  {
    id: 'asr-accurate',
    capability: 'Accurate transcription',
    model: 'Whisper Large v3 Turbo',
    sizeLabel: '547.45 MiB',
    license: 'MIT',
    state: 'available',
    installed: false,
    acceptance: 'accepted',
    installDescription: 'transcribe speech with higher accuracy',
  },
  {
    id: 'diarization',
    capability: 'Speaker identification',
    model: 'Pyannote 3 + CAM++',
    sizeLabel: '28.44 MiB',
    license: 'MIT + Apache-2.0',
    state: 'installed',
    installed: true,
    acceptance: 'accepted',
    installDescription: 'group dialogue by anonymous speaker',
  },
  {
    id: 'separation',
    capability: 'Dialogue separation',
    model: 'HTDemucs',
    sizeLabel: '319.97 MiB',
    license: 'MIT',
    state: 'installed',
    installed: true,
    acceptance: 'accepted',
    installDescription: 'separate dialogue from music and effects',
  },
  {
    id: 'tts-standard',
    capability: 'Khmer voice',
    model: 'VoxPocket v6.3',
    sizeLabel: '983.66 MiB',
    license: 'Upstream terms · attribution required',
    state: 'experimental',
    installed: true,
    acceptance: 'pending',
    installDescription: 'generate Khmer dialogue speech',
    stateNote: 'Installed from a verified local archive · Stage C3 acceptance pending',
  },
  {
    id: 'tts-advanced',
    capability: 'Advanced Khmer voice',
    model: 'VoxCPM2',
    sizeLabel: '2,515.57 MiB',
    license: 'Upstream terms · distribution rights unresolved',
    state: 'experimental',
    installed: false,
    acceptance: 'pending',
    installDescription: 'generate higher-quality Khmer dialogue speech',
    stateNote: 'Not available yet · quality and performance acceptance pending',
  },
];

export const MODEL_INVENTORY_NOTE =
  'All 7 packages total about 4.544 GiB · 2.087 GiB without VoxCPM2';

export type HardwarePreference = 'auto' | 'cpu' | 'gpu';

export const HARDWARE_OPTIONS: readonly {
  readonly value: HardwarePreference;
  readonly label: string;
  readonly detail: string;
}[] = [
  {
    value: 'auto',
    label: 'Automatic',
    detail: 'Recommended. Kator picks the best available option for each task.',
  },
  {
    value: 'cpu',
    label: 'Prefer CPU',
    detail: 'Slower for heavy models, but uses less graphics memory.',
  },
  {
    value: 'gpu',
    label: 'Prefer GPU',
    detail: 'Uses the graphics card when available; falls back to CPU with a visible notice.',
  },
];

// ---- Background tasks --------------------------------------------------------------------------

export interface VoiceLineTarget {
  readonly lineId: string;
  readonly text: string;
  readonly voiceId: string;
  readonly status: GenerationStatus;
}

export interface PrototypeTask {
  readonly id: string;
  readonly kind: 'ocr' | 'transcribe' | 'separate' | 'voices' | 'install';
  readonly title: string;
  readonly status: 'queued' | 'running';
  /** 0..1, or null while there is no measured progress yet. */
  readonly progress: number | null;
  readonly detail: string;
  readonly modelId?: string;
  readonly lineTargets?: readonly VoiceLineTarget[];
  readonly identifySpeakers?: boolean | undefined;
  readonly speakerAssignments?: Readonly<Record<string, string | null>> | undefined;
  readonly dependsOn?: string;
  readonly error?: string;
}

export interface TimelineClip {
  readonly id: string;
  readonly track: 'V1' | 'S1' | 'A1' | 'A2' | 'A3';
  readonly start: number;
  readonly end: number;
  readonly label: string;
  readonly detail?: string;
  readonly lineId?: string;
}

export function formatSeconds(seconds: number): string {
  const safe = Math.max(0, seconds);
  const minutes = Math.floor(safe / 60);
  const rest = safe - minutes * 60;
  return `${String(minutes).padStart(2, '0')}:${rest.toFixed(2).padStart(5, '0')}`;
}

export function formatShortTime(seconds: number): string {
  const safe = Math.max(0, seconds);
  const minutes = Math.floor(safe / 60);
  const rest = Math.floor(safe - minutes * 60);
  return `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}

export function formatTimecode(seconds: number, fps = 30): string {
  const safe = Math.max(0, seconds);
  const whole = Math.floor(safe);
  const frames = Math.floor((safe - whole) * fps);
  const minutes = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}:${String(frames).padStart(2, '0')}`;
}
