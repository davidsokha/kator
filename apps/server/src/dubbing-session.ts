import { randomBytes } from 'node:crypto';
import {
  LOCAL_MODEL_INVENTORY,
  type KhmerVoicePreset,
  type DubbingContext,
  type DubbingCue,
  type DubbingMissingModel,
  type DubbingMode,
  type DubbingQualitySummary,
  type DubbingSession,
  type DubbingVoiceAssignment,
} from '@kator/contracts';
import type { LocalModelManager } from './local-models.js';

export const DEFAULT_NARRATION_VOICES: readonly DubbingVoiceAssignment[] = [
  {
    speakerId: 'narrator',
    label: 'Warm Narrator',
    role: 'narrator',
    referenceId: 'km-narrator-warm',
    referenceAuthorized: true,
    pitchRatio: 1.0,
  },
];

export const DEFAULT_DIALOGUE_VOICES: readonly DubbingVoiceAssignment[] = [
  {
    speakerId: 'f',
    label: 'Young Female Lead',
    role: 'female',
    referenceId: 'km-female-young',
    referenceAuthorized: true,
    pitchRatio: 1.05,
  },
  {
    speakerId: 'm',
    label: 'Deep Male',
    role: 'male',
    referenceId: 'km-male-deep',
    referenceAuthorized: true,
    pitchRatio: 0.8,
  },
  {
    speakerId: 'b',
    label: 'Mature Female',
    role: 'other',
    referenceId: 'km-female-mature',
    referenceAuthorized: true,
    pitchRatio: 0.94,
  },
];

export function computeDubbingQualitySummary(
  cues: readonly DubbingCue[],
  hallucinatedSilenceFiltered = 0,
  runawayTtsPrevented = 0,
): DubbingQualitySummary {
  let readyCues = 0;
  let flaggedCues = 0;
  let lockedCues = 0;
  let overlappingCues = 0;
  let clippingCues = 0;

  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i]!;
    if (cue.locked || cue.status === 'locked') lockedCues += 1;
    if (cue.status === 'ready' || cue.status === 'locked') readyCues += 1;
    if (
      cue.status === 'flagged_duration' ||
      cue.status === 'flagged_quality' ||
      cue.status === 'failed'
    ) {
      flaggedCues += 1;
    }
    if (cue.warnings.includes('clipping_detected')) clippingCues += 1;
    const next = cues[i + 1];
    if (next && cue.endMs > next.startMs) overlappingCues += 1;
  }

  return {
    totalCues: cues.length,
    readyCues,
    flaggedCues,
    lockedCues,
    hallucinatedSilenceFiltered,
    runawayTtsPrevented,
    overlappingCues,
    clippingCues,
  };
}

export async function inspectMissingDubbingModels(
  models: LocalModelManager,
  mode: DubbingMode,
): Promise<readonly DubbingMissingModel[]> {
  const listed = await models.list();
  const installedIds = new Set(
    listed.models.filter((m) => m.state === 'installed' && m.owned).map((m) => m.package.id),
  );

  const requiredSpec: Array<{ id: string; required: boolean; reason: string }> = [
    { id: 'htdemucs', required: true, reason: 'Separate dialogue from music and effects' },
    { id: 'whisper-large-v3-turbo', required: true, reason: 'Transcribe source speech accurately' },
    { id: 'pp-ocrv6-small', required: false, reason: 'Read burned-in subtitles and verify names' },
    {
      id: installedIds.has('voxcpm2') ? 'voxcpm2' : 'voxpocket-v6.3',
      required: true,
      reason: 'Generate natural Khmer voice',
    },
  ];
  if (mode === 'dialogue' || mode === 'auto') {
    requiredSpec.push({
      id: 'pyannote-campplus',
      required: false,
      reason: 'Group multi-speaker dialogue by anonymous speaker',
    });
  }

  const missing: DubbingMissingModel[] = [];
  for (const spec of requiredSpec) {
    if (installedIds.has(spec.id as (typeof LOCAL_MODEL_INVENTORY)[number]['id'])) continue;
    const pkg = LOCAL_MODEL_INVENTORY.find((p) => p.id === spec.id);
    if (!pkg) continue;
    missing.push({
      id: pkg.id,
      name: pkg.model,
      totalBytes: pkg.totalBytes,
      required: spec.required,
      reason: spec.reason,
    });
  }
  return missing;
}

export function createDubbingSession(input: {
  readonly presets?: readonly KhmerVoicePreset[];
  readonly assetId: string;
  readonly mode?: DubbingMode | undefined;
  readonly sourceLanguage?: string | undefined;
  readonly targetLanguage?: string | undefined;
  readonly context?: DubbingContext | undefined;
  readonly missingModels?: readonly DubbingMissingModel[] | undefined;
}): DubbingSession {
  const mode = input.mode ?? 'auto';
  const resolvedMode = mode === 'dialogue' ? 'dialogue' : 'narration';
  return {
    sessionId: `dub-${randomBytes(8).toString('hex')}`,
    assetId: input.assetId,
    mode,
    resolvedMode,
    sourceLanguage: input.sourceLanguage ?? 'auto',
    targetLanguage: input.targetLanguage ?? 'km',
    stage: 'idle',
    progress: null,
    separation: null,
    voices: (resolvedMode === 'dialogue' ? DEFAULT_DIALOGUE_VOICES : DEFAULT_NARRATION_VOICES).map(
      (voice) => {
        const id =
          voice.role === 'male'
            ? 'km-drama-young-male'
            : voice.role === 'other'
              ? 'km-drama-mature-lady'
              : 'km-drama-female-lead';
        const preset = input.presets?.find((p) => p.id === id);
        return preset
          ? { ...voice, label: preset.label, referenceId: preset.id, pitchRatio: preset.pitchRatio }
          : voice;
      },
    ),
    cues: [],
    context: input.context ?? {},
    quality: computeDubbingQualitySummary([]),
    missingModels: input.missingModels ?? [],
    stagedProposalId: null,
    errorCode: null,
    updatedAt: new Date().toISOString(),
  };
}

export function updateDubbingCueInSession(
  session: DubbingSession,
  cueId: string,
  patch: Partial<
    Pick<DubbingCue, 'captionText' | 'spokenText' | 'startMs' | 'endMs' | 'speakerId' | 'locked'>
  >,
): DubbingSession {
  const cues = session.cues.map((cue) => {
    if (cue.id !== cueId) return cue;
    const textOrVoiceChanged =
      (patch.spokenText !== undefined && patch.spokenText !== cue.spokenText) ||
      (patch.speakerId !== undefined && patch.speakerId !== cue.speakerId) ||
      (patch.startMs !== undefined && patch.startMs !== cue.startMs) ||
      (patch.endMs !== undefined && patch.endMs !== cue.endMs);

    return {
      ...cue,
      ...patch,
      status: patch.locked ? 'locked' : textOrVoiceChanged ? 'needs_review' : cue.status,
      cacheKey: textOrVoiceChanged ? null : cue.cacheKey,
    };
  });
  return {
    ...session,
    cues,
    quality: computeDubbingQualitySummary(
      cues,
      session.quality.hallucinatedSilenceFiltered,
      session.quality.runawayTtsPrevented,
    ),
    updatedAt: new Date().toISOString(),
  };
}
