import {
  dubbingScope,
  restoreDub,
  saveDub,
  type DubbingRecord as SessionRecord,
} from './dubbing-checkpoint.js';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import {
  type DubbingContext,
  type DubbingCue,
  type DubbingMode,
  type DubbingSession,
  type DubbingVoiceAssignment,
} from '@kator/contracts';
import { separateBackgroundAudio } from './audio-separation.js';
import {
  MAX_USER_VOICE_BYTES,
  UserVoiceError,
  createUserVoicePreset,
  deleteUserVoicePreset,
  listUserVoicePresets,
  resolveUserVoicePreset,
  userVoicesUnreadable,
} from './user-voices.js';
import {
  findBuiltinVoicePreset,
  listBuiltinVoicePresets,
  resolveBuiltinVoicePreset,
} from './voice-presets.js';
import { detectSilenceIntervals, mixDubbingAudio } from './dubbing-mixdown.js';
import {
  computeDubbingQualitySummary,
  createDubbingSession,
  inspectMissingDubbingModels,
  updateDubbingCueInSession,
} from './dubbing-session.js';
import {
  reconcileAsrAndOcrCues,
  rephraseOverflowingCues,
  translateDubbingCues,
  type TimedTextCue,
  type TranslationProvider,
} from './dubbing-translation.js';
import {
  formatDubbingSrt,
  resolveDubbingAudioOutputDir,
  synthesizeDubbingBatch,
  takeForAttempt,
  type CueSynthesizer,
} from './dubbing-tts.js';
import type { LocalModelManager } from './local-models.js';
import type { LocalTaskSupervisor } from './local-tasks.js';
import { generateKhmerSpeech, speechInventory } from './tts-generation.js';

export interface VoiceReferenceGrant {
  readonly assetId: string;
  readonly referenceText: string;
  readonly authorized: boolean;
}

import { seedDub, type DubLine } from './dub-placement.js';
import type { DubTarget } from '@kator/contracts';
export interface DubbingRouteDeps {
  readonly placement?: (
    assetId: string,
    target: DubTarget,
  ) => {
    placement: NonNullable<DubbingSession['placement']>;
    lines: readonly DubLine[];
    target: DubTarget;
  } | null;
  readonly checkpointIdentity?: (
    assetId: string,
  ) => { projectId: string; fingerprint: string } | null;
  readonly models: LocalModelManager;
  readonly tasks: LocalTaskSupervisor | undefined;
  readonly stateDir: string;
  readonly resolveAssetPath: (assetId: string) => Promise<string | null>;
  readonly acquireAsrCues?:
    ((assetId: string, mode: 'fast' | 'accurate') => Promise<readonly TimedTextCue[]>) | undefined;
  readonly acquireOcrCues?: ((assetId: string) => Promise<readonly TimedTextCue[]>) | undefined;
  readonly resolveVoiceReference?:
    | ((
        referenceId: string,
        grant?: VoiceReferenceGrant | undefined,
      ) => Promise<{
        readonly audioPath: string;
        readonly referenceText: string;
        readonly authorized: boolean;
      } | null>)
    | undefined;
  readonly stageProposal?:
    | ((input: {
        readonly session: DubbingSession;
        readonly mixAudioPath: string | null;
        readonly srtContent: string;
        readonly baseRevision?: string | undefined;
      }) => Promise<{ readonly proposalId: string; readonly status: string }>)
    | undefined;
  readonly resolveTranslationProvider?: (
    provider: string,
    model: string,
    reasoningEffort?: string,
  ) => TranslationProvider | undefined;
  readonly translationProvider?: TranslationProvider | undefined;
  readonly synthesizeSpeech?:
    | ((input: {
        readonly text: string;
        readonly referenceAudioPath: string;
        readonly referenceText: string;
        readonly speechQuality: import('@kator/contracts').DubQuality;
        readonly outputDir: string;
      }) => Promise<{
        readonly generationId: string;
        readonly filePath: string;
        readonly durationMs: number;
      }>)
    | undefined;
  readonly readJsonBody: (req: IncomingMessage) => Promise<unknown>;
  readonly writeJson: (res: ServerResponse, status: number, payload: unknown) => void;
}

function normalizeDubbingErrorCode(raw: string): string {
  if (/^[A-Z0-9_]{1,80}$/.test(raw)) return raw;
  if (/usage.?limit|rate.?limit|quota|too.?many.?requests|429/i.test(raw)) {
    return 'PROVIDER_USAGE_LIMIT';
  }
  if (/not signed in|codex login|claude.*login|unauthoriz|invalid.?api.?key|401/i.test(raw)) {
    return 'PROVIDER_AUTH_REQUIRED';
  }
  if (/context.?window|context.?length|max.?tokens/i.test(raw)) {
    return 'PROVIDER_CONTEXT_LIMIT';
  }
  if (/timeout|timed out|overloaded|econn|enotfound|network|502|503/i.test(raw)) {
    return 'PROVIDER_CONNECTION_FAILED';
  }
  return raw;
}

export class DubbingRouteController {
  readonly #sessions = new Map<string, SessionRecord>();

  getSession(sessionId: string): DubbingSession | null {
    return this.#sessions.get(sessionId)?.session ?? null;
  }

  isRunning(): boolean {
    return Array.from(this.#sessions.values()).some((record) => record.abortController !== null);
  }

  /** The dub kept for a scope, open now or saved earlier. */
  findDub(stateDir: string, scope: string, assetId: string): SessionRecord | null {
    return (
      Array.from(this.#sessions.values())
        .reverse()
        .find((record) => record.scope === scope) ?? restoreDub(stateDir, scope, assetId)
    );
  }

  /** Makes a dub from elsewhere one of the open ones, so that the panel shows and continues it. */
  openDub(record: SessionRecord): void {
    this.#sessions.set(record.session.sessionId, record);
  }

  listSessions(): readonly DubbingSession[] {
    return Array.from(this.#sessions.values()).map((r) => r.session);
  }

  async handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    deps: DubbingRouteDeps,
  ): Promise<boolean> {
    if (!url.pathname.startsWith('/api/dubbing')) return false;

    if (url.pathname === '/api/dubbing/voices' && req.method === 'GET') {
      const userPresets = await listUserVoicePresets(deps.stateDir);
      deps.writeJson(res, 200, {
        presets: await listBuiltinVoicePresets(deps.stateDir),
        userPresets,
        ...((await userVoicesUnreadable(deps.stateDir)) ? { userPresetsUnreadable: true } : {}),
      });
      return true;
    }

    if (url.pathname === '/api/dubbing/voices' && req.method === 'POST') {
      const body = (await deps.readJsonBody(req)) as Record<string, unknown>;
      if (body['authorized'] !== true) {
        deps.writeJson(res, 403, { error: 'TTS_REFERENCE_UNAUTHORIZED' });
        return true;
      }
      let sourceAudioPath: string | undefined;
      let audioBuffer: Buffer | undefined;
      if (typeof body['assetId'] === 'string' && body['assetId'].trim()) {
        const resolved = await deps.resolveAssetPath(body['assetId'].trim());
        if (!resolved) {
          deps.writeJson(res, 404, { error: 'MISSING_ASSET' });
          return true;
        }
        sourceAudioPath = resolved;
      } else if (typeof body['audioBase64'] === 'string' && body['audioBase64'].trim()) {
        const b64 = body['audioBase64'].trim().replace(/^data:[^;]+;base64,/, '');
        if (b64.length > Math.ceil((MAX_USER_VOICE_BYTES * 4) / 3) + 16) {
          deps.writeJson(res, 413, { error: 'USER_VOICE_TOO_LARGE' });
          return true;
        }
        audioBuffer = Buffer.from(b64, 'base64');
      }
      try {
        const preset = await createUserVoicePreset(deps.stateDir, {
          label: body['label'],
          referenceText: body['referenceText'],
          authorized: body['authorized'],
          gender: body['gender'],
          style: body['style'],
          pitchRatio: body['pitchRatio'],
          sourceAudioPath,
          audioBuffer,
        });
        deps.writeJson(res, 201, { preset });
      } catch (err) {
        if (err instanceof UserVoiceError) {
          deps.writeJson(res, err.statusCode, { error: err.code });
        } else {
          deps.writeJson(res, 422, { error: 'USER_VOICE_TRANSCODE_FAILED' });
        }
      }
      return true;
    }

    const userVoiceAudioMatch = /^\/api\/dubbing\/voices\/(uv-[a-f0-9]{12})\/audio$/.exec(
      url.pathname,
    );
    if (userVoiceAudioMatch?.[1] && req.method === 'GET') {
      const resolved = await resolveUserVoicePreset(userVoiceAudioMatch[1], deps.stateDir);
      if (!resolved || !fs.existsSync(resolved.audioPath)) {
        deps.writeJson(res, 404, { error: 'USER_VOICE_NOT_FOUND' });
        return true;
      }
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' });
      fs.createReadStream(resolved.audioPath).pipe(res);
      return true;
    }

    const builtinVoiceAudioMatch = /^\/api\/dubbing\/voices\/(km-[a-z-]{1,40})\/audio$/.exec(
      url.pathname,
    );
    if (builtinVoiceAudioMatch?.[1] && req.method === 'GET') {
      // Only a recording that is already here: listening never starts a speech model.
      const resolved = await resolveBuiltinVoicePreset(builtinVoiceAudioMatch[1], deps.stateDir);
      if (!resolved) {
        deps.writeJson(res, 404, { error: 'VOICE_RECORDING_NOT_FOUND' });
        return true;
      }
      const audio = await fs.promises.readFile(resolved.audioPath);
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' });
      res.end(audio);
      return true;
    }

    const userVoiceDeleteMatch = /^\/api\/dubbing\/voices\/(uv-[a-f0-9]{12})$/.exec(url.pathname);
    if (userVoiceDeleteMatch?.[1] && req.method === 'DELETE') {
      let deleted: boolean;
      try {
        deleted = await deleteUserVoicePreset(deps.stateDir, userVoiceDeleteMatch[1]);
      } catch (err) {
        if (!(err instanceof UserVoiceError)) throw err;
        deps.writeJson(res, err.statusCode, { error: err.code });
        return true;
      }
      if (!deleted) {
        deps.writeJson(res, 404, { error: 'USER_VOICE_NOT_FOUND' });
        return true;
      }
      deps.writeJson(res, 200, { deleted: true });
      return true;
    }

    const scopeFor = (assetId: string, signature?: string) => {
      const identity = deps.checkpointIdentity?.(assetId);
      return identity
        ? dubbingScope(
            identity.projectId,
            assetId,
            signature ? identity.fingerprint + ':' + signature : identity.fingerprint,
          )
        : null;
    };
    const owns = (record: SessionRecord) =>
      !deps.checkpointIdentity ||
      (record.scope !== null &&
        scopeFor(record.session.assetId, record.session.placement?.signature) === record.scope);
    const lookup = (id: string) => {
      const record = this.#sessions.get(id);
      return record && owns(record) ? record : undefined;
    };
    const checkpoint = (record: SessionRecord) => saveDub(deps.stateDir, record);
    if (url.pathname === '/api/dubbing/sessions' && req.method === 'GET') {
      deps.writeJson(res, 200, {
        sessions: Array.from(this.#sessions.values())
          .filter(owns)
          .map((rec) => rec.session),
      });
      return true;
    }

    if (url.pathname === '/api/dubbing/sessions' && req.method === 'POST') {
      const body = (await deps.readJsonBody(req)) as Record<string, unknown>;
      const assetId = typeof body['assetId'] === 'string' ? body['assetId'].trim() : '';
      if (!assetId) {
        deps.writeJson(res, 400, { error: 'DUBBING_ASSET_REQUIRED' });
        return true;
      }
      const requested = body['target'] as DubTarget | undefined;
      const source =
        requested &&
        typeof requested.clipId === 'string' &&
        typeof requested.source === 'string' &&
        typeof requested.revision === 'string'
          ? deps.placement?.(assetId, requested)
          : null;
      if (requested !== undefined && !source) {
        deps.writeJson(res, 409, { error: 'DUBBING_SOURCE_CHANGED' });
        return true;
      }
      const scope = scopeFor(assetId, source?.placement.signature);
      if (deps.checkpointIdentity && !scope) {
        deps.writeJson(res, 404, { error: 'MISSING_ASSET' });
        return true;
      }
      if (scope && body['resume'] === true) {
        const live = Array.from(this.#sessions.values())
          .reverse()
          .find(
            (r) => r.scope === scope && (source || r.abortController || r.session.stage !== 'idle'),
          );
        let restored;
        try {
          restored = live ?? restoreDub(deps.stateDir, scope, assetId);
        } catch {
          deps.writeJson(res, 409, { error: 'DUBBING_CHECKPOINT_INVALID' });
          return true;
        }
        if (restored) {
          restored.session = {
            ...restored.session,
            speechInventory: await speechInventory(deps.models),
            missingModels: (
              await inspectMissingDubbingModels(deps.models, restored.session.mode)
            ).filter((m) => !source?.lines.length || m.id.startsWith('vox')),
            ...(source ? { target: source.target, placement: source.placement } : {}),
          };
          this.#sessions.set(restored.session.sessionId, restored);
          deps.writeJson(res, 200, { session: restored.session });
          return true;
        }
      }
      const mode: DubbingMode =
        body['mode'] === 'narration' || body['mode'] === 'dialogue' ? body['mode'] : 'auto';
      const missingModels = (await inspectMissingDubbingModels(deps.models, mode)).filter(
        (m) => !source?.lines.length || m.id.startsWith('vox'),
      );
      const presets = await listBuiltinVoicePresets(deps.stateDir);
      let session: DubbingSession = {
        ...(source ? { target: source.target, placement: source.placement } : {}),
        speechInventory: await speechInventory(deps.models),
        ...createDubbingSession({
          presets,
          assetId,
          mode,
          sourceLanguage:
            typeof body['sourceLanguage'] === 'string' ? body['sourceLanguage'] : 'auto',
          targetLanguage:
            typeof body['targetLanguage'] === 'string' ? body['targetLanguage'] : 'km',
          context:
            body['context'] && typeof body['context'] === 'object'
              ? (body['context'] as DubbingContext)
              : {},
          missingModels,
        }),
      };
      if (source?.lines.length) session = seedDub(session, source.lines, mode);
      this.#sessions.set(session.sessionId, {
        scope,
        session,
        abortController: null,
        dialoguePath: null,
        meBedPath: null,
        mixAudioPath: null,
        cueAudioPaths: new Map(),
      });
      deps.writeJson(res, 201, { session });
      return true;
    }

    const sessionMatch = /^\/api\/dubbing\/sessions\/([A-Za-z0-9-]{1,80})$/.exec(url.pathname);
    if (sessionMatch?.[1] && req.method === 'GET') {
      const rec = lookup(sessionMatch[1]);
      if (!rec) {
        deps.writeJson(res, 404, { error: 'DUBBING_SESSION_NOT_FOUND' });
        return true;
      }
      const { activity, assetId, stage } = rec.session;
      const task =
        stage === 'extracting_cues' && (activity === 'asr' || activity === 'ocr')
          ? deps.tasks
              ?.list()
              .tasks.find(
                (t) => t.assetId === assetId && t.kind === activity && t.state === 'running',
              )
          : undefined;
      deps.writeJson(res, 200, {
        session: {
          ...rec.session,
          workFraction:
            stage === 'separating' ? (rec.session.workFraction ?? null) : (task?.progress ?? null),
        },
      });
      return true;
    }

    const cuePatchMatch =
      /^\/api\/dubbing\/sessions\/([A-Za-z0-9-]{1,80})\/cues\/([A-Za-z0-9-]{1,80})$/.exec(
        url.pathname,
      );
    if (cuePatchMatch?.[1] && cuePatchMatch?.[2] && req.method === 'PATCH') {
      const rec = lookup(cuePatchMatch[1]);
      if (!rec) {
        deps.writeJson(res, 404, { error: 'DUBBING_SESSION_NOT_FOUND' });
        return true;
      }
      const body = (await deps.readJsonBody(req)) as Partial<
        Pick<
          DubbingCue,
          'captionText' | 'spokenText' | 'startMs' | 'endMs' | 'speakerId' | 'locked'
        >
      >;
      if (rec.abortController) {
        deps.writeJson(res, 409, { error: 'DUBBING_BUSY' });
        return true;
      }
      const previous = rec.session.cues.find((c) => c.id === cuePatchMatch[2]);
      if (
        !previous ||
        (previous.locked && (body.locked !== false || Object.keys(body).length !== 1)) ||
        Object.keys(body).some(
          (k) =>
            !['captionText', 'spokenText', 'locked', 'startMs', 'endMs', 'speakerId'].includes(k),
        ) ||
        (body.captionText !== undefined && typeof body.captionText !== 'string') ||
        (body.spokenText !== undefined && typeof body.spokenText !== 'string') ||
        (body.locked !== undefined && typeof body.locked !== 'boolean') ||
        (rec.session.target && (body.startMs !== undefined || body.endMs !== undefined))
      ) {
        deps.writeJson(res, 409, { error: 'DUBBING_CUE_INVALID' });
        return true;
      }
      rec.session = updateDubbingCueInSession(rec.session, cuePatchMatch[2], body);
      if (previous?.cacheKey && !rec.session.cues.find((c) => c.id === previous.id)?.cacheKey) {
        rec.mixAudioPath = null;
        rec.session = { ...rec.session, mixAvailable: false };
      }
      checkpoint(rec);
      deps.writeJson(res, 200, { session: rec.session });
      return true;
    }

    const voicePatchMatch =
      /^\/api\/dubbing\/sessions\/([A-Za-z0-9-]{1,80})\/voices\/([A-Za-z0-9_-]{1,80})$/.exec(
        url.pathname,
      );
    if (voicePatchMatch?.[1] && voicePatchMatch?.[2] && req.method === 'PATCH') {
      const rec = lookup(voicePatchMatch[1]);
      if (!rec) {
        deps.writeJson(res, 404, { error: 'DUBBING_SESSION_NOT_FOUND' });
        return true;
      }
      if (rec.abortController) {
        deps.writeJson(res, 409, { error: 'DUBBING_BUSY' });
        return true;
      }
      const speakerId = voicePatchMatch[2];
      const body = (await deps.readJsonBody(req)) as Partial<
        Pick<DubbingVoiceAssignment, 'referenceId' | 'pitchRatio' | 'label' | 'referenceAuthorized'>
      >;
      const preset =
        typeof body.referenceId === 'string' ? findBuiltinVoicePreset(body.referenceId) : null;
      const voices = rec.session.voices.map((v) => {
        if (v.speakerId !== speakerId) return v;
        return {
          ...v,
          ...(typeof body.referenceId === 'string' ? { referenceId: body.referenceId } : {}),
          ...(typeof body.pitchRatio === 'number' && Number.isFinite(body.pitchRatio)
            ? { pitchRatio: body.pitchRatio }
            : preset
              ? { pitchRatio: preset.pitchRatio }
              : {}),
          ...(typeof body.label === 'string' && body.label.trim()
            ? { label: body.label.trim() }
            : {}),
          referenceAuthorized: preset
            ? true
            : typeof body.referenceAuthorized === 'boolean'
              ? body.referenceAuthorized
              : v.referenceAuthorized,
        };
      });
      // Invalidate cache only on unlocked cues for this speaker; preserve locked & other speakers' cues
      const cues = rec.session.cues.map((cue) =>
        cue.speakerId === speakerId && !cue.locked
          ? { ...cue, cacheKey: null, status: 'needs_review' as const }
          : cue,
      );
      rec.mixAudioPath = null;
      rec.session = {
        ...rec.session,
        mixAvailable: false,
        voices,
        cues,
        quality: computeDubbingQualitySummary(
          cues,
          rec.session.quality.hallucinatedSilenceFiltered,
          rec.session.quality.runawayTtsPrevented,
        ),
        errorCode: null,
        updatedAt: new Date().toISOString(),
      };
      checkpoint(rec);
      deps.writeJson(res, 200, { session: rec.session });
      return true;
    }

    const cancelMatch = /^\/api\/dubbing\/sessions\/([A-Za-z0-9-]{1,80})\/cancel$/.exec(
      url.pathname,
    );
    if (cancelMatch?.[1] && req.method === 'POST') {
      const rec = lookup(cancelMatch[1]);
      if (!rec) {
        deps.writeJson(res, 404, { error: 'DUBBING_SESSION_NOT_FOUND' });
        return true;
      }
      rec.abortController?.abort();
      rec.session = {
        ...rec.session,
        stage: 'cancelled',
        progress: null,
        updatedAt: new Date().toISOString(),
      };
      checkpoint(rec);
      deps.writeJson(res, 200, { session: rec.session });
      return true;
    }

    const generateMatch = /^\/api\/dubbing\/sessions\/([A-Za-z0-9-]{1,80})\/generate$/.exec(
      url.pathname,
    );
    if (generateMatch?.[1] && req.method === 'POST') {
      const rec = lookup(generateMatch[1]);
      if (!rec) {
        deps.writeJson(res, 404, { error: 'DUBBING_SESSION_NOT_FOUND' });
        return true;
      }
      const body = (await deps.readJsonBody(req)) as Record<string, unknown>;
      const speechQuality =
        body['speechQuality'] === undefined ? 'standard' : body['speechQuality'];
      if (
        speechQuality !== 'fast' &&
        speechQuality !== 'balanced' &&
        speechQuality !== 'standard' &&
        speechQuality !== 'studio'
      ) {
        deps.writeJson(res, 400, { error: 'INVALID_SPEECH_QUALITY' });
        return true;
      }
      const externalTextConsent = body['externalTextConsent'] === true;
      let asrCues = Array.isArray(body['asrCues']) ? (body['asrCues'] as TimedTextCue[]) : [];
      let ocrCues = Array.isArray(body['ocrCues']) ? (body['ocrCues'] as TimedTextCue[]) : [];
      const target = rec.session.target;
      const placement = rec.session.placement;
      if (
        target &&
        (deps.placement?.(rec.session.assetId, target)?.placement.signature !==
          placement?.signature ||
          asrCues.length ||
          ocrCues.length)
      ) {
        deps.writeJson(res, 409, { error: 'DUBBING_SOURCE_CHANGED' });
        return true;
      }
      const skipSeparation = target ? target.source !== 'speech' : body['skipSeparation'] === true;
      const asrMode = body['asrMode'] === 'fast' ? 'fast' : 'accurate';
      const regenerateCueId =
        typeof body['regenerateCueId'] === 'string' && body['regenerateCueId'].trim()
          ? body['regenerateCueId'].trim()
          : undefined;
      if (
        regenerateCueId &&
        !rec.session.cues.some((c) => c.id === regenerateCueId && !c.locked && c.spokenText.trim())
      ) {
        deps.writeJson(res, 409, { error: 'DUBBING_CUE_INVALID' });
        return true;
      }
      const repairOverflow = body['repairOverflow'] === true;
      const rawVoiceRefs =
        body['voiceReferences'] && typeof body['voiceReferences'] === 'object'
          ? (body['voiceReferences'] as Record<string, unknown>)
          : undefined;
      const voiceReferences = new Map<string, VoiceReferenceGrant>();
      if (rawVoiceRefs) {
        for (const [key, val] of Object.entries(rawVoiceRefs)) {
          if (val && typeof val === 'object') {
            const recVal = val as Record<string, unknown>;
            const refAssetId =
              typeof recVal['assetId'] === 'string' ? recVal['assetId'].trim() : '';
            const refText =
              typeof recVal['referenceText'] === 'string' ? recVal['referenceText'].trim() : '';
            const refAuthorized = recVal['authorized'] === true;
            if (refAssetId) {
              voiceReferences.set(key, {
                assetId: refAssetId,
                referenceText: refText,
                authorized: refAuthorized,
              });
            }
          }
        }
      }

      if (
        rec.abortController ||
        (rec.scope &&
          Array.from(this.#sessions.values()).some(
            (other) => other.scope === rec.scope && other.abortController,
          ))
      ) {
        deps.writeJson(res, 409, { error: 'DUBBING_BUSY' });
        return true;
      }
      const provider = body['translationProvider'];
      const model = body['translationModel'];
      const translator =
        provider === undefined && model === undefined
          ? deps.translationProvider
          : typeof provider === 'string' && typeof model === 'string'
            ? deps.resolveTranslationProvider?.(
                provider,
                model,
                typeof body['reasoningEffort'] === 'string' ? body['reasoningEffort'] : undefined,
              )
            : undefined;
      const hasOverflowingCues = rec.session.cues.some(
        (c) => !c.locked && c.status === 'flagged_duration',
      );
      const needsTranslation =
        asrCues.length > 0 ||
        ocrCues.length > 0 ||
        rec.session.cues.length === 0 ||
        (!regenerateCueId && rec.session.cues.some((c) => !c.captionText || !c.spokenText)) ||
        (repairOverflow && hasOverflowingCues);
      if (needsTranslation && (!externalTextConsent || !translator)) {
        deps.writeJson(res, externalTextConsent ? 503 : 403, {
          error: externalTextConsent ? 'PROVIDER_UNAVAILABLE' : 'PROVIDER_CONSENT_REQUIRED',
          session: rec.session,
        });
        return true;
      }
      const controller = new AbortController();
      rec.abortController = controller;

      try {
        rec.session = { ...rec.session, errorCode: null, failedStep: null, mixAvailable: false };
        const assetPath = await deps.resolveAssetPath(rec.session.assetId);
        if (!assetPath) {
          deps.writeJson(res, 404, { error: 'MISSING_ASSET' });
          return true;
        }

        const outDir = resolveDubbingAudioOutputDir(deps.stateDir, rec.session.sessionId);

        // 1. Background separation
        if (!skipSeparation && !rec.meBedPath) {
          rec.session = { ...rec.session, stage: 'separating', workFraction: null, progress: 0.1 };
          checkpoint(rec);
          const sep = await separateBackgroundAudio({
            onProgress: (workFraction) => {
              rec.session = { ...rec.session, workFraction };
            },
            onActivity: (activity) => {
              rec.session = { ...rec.session, activity };
            },
            assetId: rec.session.assetId,
            sourceMediaPath: assetPath,
            models: deps.models,
            outputRootDir: path.join(outDir, 'separation'),
            signal: controller.signal,
          });
          rec.dialoguePath = sep.dialoguePath;
          rec.meBedPath = sep.meBedPath;
          rec.session = { ...rec.session, separation: sep.result, progress: 0.3 };
        }

        // 2. Silence detection + real ASR/OCR acquisition + reconciliation
        // Preserve existing cues, edits, locks, and accepted audio when regenerating cues
        let cues = rec.session.cues;
        const sourceNotices: NonNullable<DubbingSession['sourceNotices']>[number][] = [];
        let hallucinatedSilenceFiltered = rec.session.quality.hallucinatedSilenceFiltered;
        const reuseExistingCues = cues.length > 0 && asrCues.length === 0 && ocrCues.length === 0;
        if (reuseExistingCues) {
          if (regenerateCueId) {
            cues = cues.map((c) =>
              c.id === regenerateCueId && !c.locked
                ? { ...c, cacheKey: null, take: takeForAttempt(c, 2) }
                : c,
            );
          }
        } else {
          rec.session = {
            ...rec.session,
            stage: 'extracting_cues',
            activity: 'silence',
            progress: 0.4,
          };
          checkpoint(rec);
          const silences = rec.dialoguePath
            ? await detectSilenceIntervals(rec.dialoguePath, { signal: controller.signal })
            : [];
          if (asrCues.length === 0 && deps.acquireAsrCues) {
            rec.session = { ...rec.session, activity: 'asr' };
            asrCues =
              rec.asr?.mode === asrMode
                ? rec.asr.cues
                : [...(await deps.acquireAsrCues(rec.session.assetId, asrMode))];
            if (asrCues.length) {
              rec.asr = { mode: asrMode, cues: asrCues };
              checkpoint(rec);
            }
          }
          controller.signal.throwIfAborted();
          if (ocrCues.length === 0 && deps.acquireOcrCues) {
            try {
              rec.session = { ...rec.session, activity: 'ocr' };
              ocrCues = [...(await deps.acquireOcrCues(rec.session.assetId))];
            } catch (err) {
              // OCR is optional, so only an installed reader that failed is worth reporting.
              ocrCues = [];
              const code = err instanceof Error ? err.message : '';
              if (!code.includes('OCR_MODEL_NOT_INSTALLED')) sourceNotices.push('ocr_failed');
            }
          }
          const reconciled = reconcileAsrAndOcrCues({
            asrCues,
            ocrCues,
            silenceIntervals: silences,
            mode: rec.session.mode,
          });
          delete rec.asr;
          cues = placement
            ? reconciled.cues.filter(
                (c) =>
                  c.startMs >= placement.inMs && c.endMs <= placement.inMs + placement.durationMs,
              )
            : reconciled.cues;
          if (
            placement &&
            reconciled.cues.some(
              (c) =>
                !cues.includes(c) &&
                c.endMs > placement.inMs &&
                c.startMs < placement.inMs + placement.durationMs,
            )
          )
            sourceNotices.push('edge_lines_skipped');
          hallucinatedSilenceFiltered = reconciled.hallucinatedSilenceFiltered;
          rec.session = {
            ...rec.session,
            sourceLanguage: reconciled.detectedLanguage,
            resolvedMode: reconciled.resolvedMode,
            sourceNotices,
            cues,
            progress: 0.5,
          };
        }

        controller.signal.throwIfAborted();
        if (!cues.length) throw new Error('DUBBING_NO_CUES');
        // 3. Consent-aware real translation (never silent mock in production)
        if (
          !regenerateCueId &&
          cues.length > 0 &&
          cues.some((c) => !c.captionText || !c.spokenText)
        ) {
          if (!externalTextConsent) {
            rec.session = {
              ...rec.session,
              stage: 'failed',
              errorCode: 'PROVIDER_CONSENT_REQUIRED',
            };
            deps.writeJson(res, 403, { error: 'PROVIDER_CONSENT_REQUIRED', session: rec.session });
            return true;
          }
          if (!translator) {
            rec.session = { ...rec.session, stage: 'failed', errorCode: 'PROVIDER_UNAVAILABLE' };
            deps.writeJson(res, 503, { error: 'PROVIDER_UNAVAILABLE', session: rec.session });
            return true;
          }
          rec.session = {
            ...rec.session,
            stage: 'translating',
            activity: undefined,
            translatedCharacters: 0,
            progress: 0.6,
          };
          checkpoint(rec);
          cues = await translateDubbingCues({
            cues,
            sourceLanguage: rec.session.sourceLanguage,
            targetLanguage: rec.session.targetLanguage,
            context: rec.session.context,
            externalTextConsent,
            provider: translator,
            totalDurationMs: rec.session.separation?.durationMs ?? placement?.durationMs,
            onTextDelta: (length) => {
              rec.session = {
                ...rec.session,
                translatedCharacters: (rec.session.translatedCharacters ?? 0) + length,
              };
            },
            signal: controller.signal,
          });
          rec.session = { ...rec.session, cues, progress: 0.7 };
        }

        // 4. Batch VoxPocket TTS + duration fitting (approved voice reference IDs only)
        let totalRunawayPrevented = rec.session.quality.runawayTtsPrevented;
        if (
          cues.length > 0 &&
          (deps.tasks || deps.synthesizeSpeech) &&
          deps.resolveVoiceReference
        ) {
          const inventory = await speechInventory(deps.models);
          const premium =
            inventory.premiumInstalled &&
            (!inventory.pocketInstalled ||
              (speechQuality !== 'fast' && speechQuality !== 'balanced'));
          rec.session = { ...rec.session, speechQuality, speechInventory: inventory };
          const runSynthesizer: CueSynthesizer = async ({ cue, voice, attempt }) => {
            const grant = voiceReferences.get(voice.referenceId);
            const resolved = await deps.resolveVoiceReference!(voice.referenceId, grant);
            if (!resolved || !resolved.authorized || !resolved.referenceText.trim()) {
              throw new Error('TTS_REFERENCE_UNAUTHORIZED');
            }
            if (deps.synthesizeSpeech) {
              return deps.synthesizeSpeech({
                speechQuality,
                text: cue.spokenText,
                referenceAudioPath: resolved.audioPath,
                referenceText: resolved.referenceText.trim(),
                outputDir: path.join(outDir, 'cues'),
              });
            }
            const { result, filePath } = await generateKhmerSpeech({
              ...(speechQuality === 'standard' ? {} : { quality: speechQuality }),
              premium,
              take: takeForAttempt(cue, attempt),
              signal: controller.signal,
              onBackend: (voiceBackend) => {
                rec.session = { ...rec.session, voiceBackend };
              },
              text: cue.spokenText,
              referenceAudioPath: resolved.audioPath,
              referenceText: resolved.referenceText.trim(),
              referenceAuthorized: true,
              models: deps.models,
              tasks: deps.tasks!,
              outputDir: path.join(outDir, 'cues'),
            });
            return {
              generationId: result.generationId,
              filePath,
              durationMs: result.durationMs,
            };
          };

          const runSynthesisPass = async (currentCues: readonly DubbingCue[]) => {
            const concurrency =
              typeof deps.tasks?.recommendedTtsBatchConcurrency === 'function'
                ? await deps.tasks.recommendedTtsBatchConcurrency()
                : 1;
            const execute = () =>
              synthesizeDubbingBatch({
                speechQuality,
                regenerateCueId,
                premium,
                concurrency,
                existingPaths: rec.cueAudioPaths,
                onCueReady: (cue, file) => {
                  rec.cueAudioPaths.set(cue.id, file);
                  rec.session = {
                    ...rec.session,
                    cues: rec.session.cues.map((old) => (old.id === cue.id ? cue : old)),
                  };
                  checkpoint(rec);
                },
                cues: currentCues,
                voices: rec.session.voices,
                totalDurationMs: rec.session.separation?.durationMs ?? placement?.durationMs,
                signal: controller.signal,
                synthesizer: runSynthesizer,
              });
            return typeof deps.tasks?.runTtsBatch === 'function'
              ? deps.tasks.runTtsBatch(execute, controller.signal)
              : execute();
          };

          rec.session = {
            ...rec.session,
            stage: 'synthesizing',
            activity: undefined,
            speechModel: premium ? 'VoxCPM2' : 'VoxPocket',
            voiceBackend: null,
            progress: 0.75,
          };
          checkpoint(rec);
          const batch = await runSynthesisPass(cues);
          cues = batch.cues;
          totalRunawayPrevented += batch.runawayPrevented;
          rec.session = { ...rec.session, cues };
          if (cues.some((c) => c.status === 'failed')) throw new Error('DUBBING_SPEECH_FAILED');

          // 4b. Automatic duration-overflow repair: rephrase and regenerate ONLY overflowing
          // unlocked cues (preserving all ready/locked cues and their cached audio).
          if (
            !regenerateCueId &&
            externalTextConsent &&
            translator &&
            (!target || repairOverflow)
          ) {
            const MAX_DURATION_REPAIR_ROUNDS = 2;
            for (let round = 1; round <= MAX_DURATION_REPAIR_ROUNDS; round++) {
              const hasOverflow = cues.some(
                (c) =>
                  !c.locked && c.status === 'flagged_duration' && c.generatedDurationMs !== null,
              );
              if (!hasOverflow) break;
              controller.signal.throwIfAborted();
              rec.session = {
                ...rec.session,
                stage: 'translating',
                activity: 'tightening',
                translatedCharacters: 0,
                progress: 0.8 + round * 0.03,
              };
              checkpoint(rec);
              let rephrased: Awaited<ReturnType<typeof rephraseOverflowingCues>>;
              try {
                rephrased = await rephraseOverflowingCues({
                  cues,
                  sourceLanguage: rec.session.sourceLanguage,
                  targetLanguage: rec.session.targetLanguage,
                  context: rec.session.context,
                  externalTextConsent,
                  provider: translator,
                  totalDurationMs: rec.session.separation?.durationMs ?? placement?.durationMs,
                  onTextDelta: (length) => {
                    rec.session = {
                      ...rec.session,
                      translatedCharacters: (rec.session.translatedCharacters ?? 0) + length,
                    };
                  },
                  signal: controller.signal,
                });
              } catch (repairErr) {
                if (controller.signal.aborted) throw repairErr;
                // Preserve already-generated clips if optional auto-rephrase fails
                if (repairOverflow) throw repairErr;
                break;
              }
              if (rephrased.rephrasedIds.length === 0) break;
              cues = rephrased.cues;
              rec.session = {
                ...rec.session,
                cues,
                stage: 'synthesizing',
                activity: undefined,
                progress: 0.82 + round * 0.03,
              };
              checkpoint(rec);
              const repairBatch = await runSynthesisPass(cues);
              cues = repairBatch.cues;
              totalRunawayPrevented += repairBatch.runawayPrevented;
              rec.session = { ...rec.session, cues };
              if (cues.some((c) => c.status === 'failed')) throw new Error('DUBBING_SPEECH_FAILED');
            }
          }

          // 5. FFmpeg mixdown over preserved me_bed.wav
          const readyInputs = cues
            .filter((c) => rec.cueAudioPaths.has(c.id))
            .map((cue) => ({ cue, wavPath: rec.cueAudioPaths.get(cue.id)! }));
          if (
            readyInputs.length > 0 &&
            readyInputs.length === cues.length &&
            cues.every((c) => c.cacheKey && c.generationId)
          ) {
            rec.session = { ...rec.session, stage: 'mixing', activity: 'rendering', progress: 0.9 };
            checkpoint(rec);
            const totalDurationMs =
              rec.session.separation?.durationMs ??
              placement?.durationMs ??
              Math.max(...cues.map((c) => c.endMs)) + 500;
            const mixPath = path.join(outDir, 'dub-mix.wav');
            await mixDubbingAudio({
              onVerifying: () => {
                rec.session = { ...rec.session, activity: 'verifying' };
              },
              cues: readyInputs,
              totalDurationMs,
              outputPath: mixPath,
              meBedPath: rec.meBedPath,
              signal: controller.signal,
            });
            rec.mixAudioPath = mixPath;
            rec.session = { ...rec.session, mixAvailable: true };
          }
        }

        rec.session = {
          ...rec.session,
          cues,
          stage: 'review',
          activity: undefined,
          progress: 1,
          quality: computeDubbingQualitySummary(
            cues,
            hallucinatedSilenceFiltered,
            totalRunawayPrevented,
          ),
          errorCode: null,
          updatedAt: new Date().toISOString(),
        };
        checkpoint(rec);
        deps.writeJson(res, 200, { session: rec.session });
        return true;
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : 'DUBBING_FAILED';
        const msg = normalizeDubbingErrorCode(rawMsg);
        rec.session = {
          ...rec.session,
          failedStep: rec.session.stage,
          stage: controller.signal.aborted ? 'cancelled' : 'failed',
          errorCode: msg,
          updatedAt: new Date().toISOString(),
        };
        if (msg !== 'DUBBING_CHECKPOINT_FAILED') checkpoint(rec);
        deps.writeJson(res, controller.signal.aborted ? 499 : 422, {
          error: msg,
          session: rec.session,
        });
        return true;
      } finally {
        rec.abortController = null;
      }
    }

    const audioMixMatch = /^\/api\/dubbing\/sessions\/([A-Za-z0-9-]{1,80})\/audio\/mix$/.exec(
      url.pathname,
    );
    if (audioMixMatch?.[1] && req.method === 'GET') {
      const rec = lookup(audioMixMatch[1]);
      if (!rec?.mixAudioPath || !fs.existsSync(rec.mixAudioPath)) {
        deps.writeJson(res, 404, { error: 'DUBBING_AUDIO_NOT_FOUND' });
        return true;
      }
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' });
      fs.createReadStream(rec.mixAudioPath).pipe(res);
      return true;
    }

    const audioCueMatch =
      /^\/api\/dubbing\/sessions\/([A-Za-z0-9-]{1,80})\/audio\/cues\/([A-Za-z0-9-]{1,80})$/.exec(
        url.pathname,
      );
    if (audioCueMatch?.[1] && audioCueMatch?.[2] && req.method === 'GET') {
      const rec = lookup(audioCueMatch[1]);
      const cuePath = rec?.cueAudioPaths.get(audioCueMatch[2]);
      if (!cuePath || !fs.existsSync(cuePath)) {
        deps.writeJson(res, 404, { error: 'DUBBING_AUDIO_NOT_FOUND' });
        return true;
      }
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' });
      fs.createReadStream(cuePath).pipe(res);
      return true;
    }

    const stageMatch = /^\/api\/dubbing\/sessions\/([A-Za-z0-9-]{1,80})\/stage$/.exec(url.pathname);
    if (stageMatch?.[1] && req.method === 'POST') {
      const rec = lookup(stageMatch[1]);
      if (!rec) {
        deps.writeJson(res, 404, { error: 'DUBBING_SESSION_NOT_FOUND' });
        return true;
      }
      if (rec.session.stage === 'failed' || rec.abortController) {
        deps.writeJson(res, 409, { error: 'DUBBING_NOT_READY' });
        return true;
      }
      if (!deps.stageProposal) {
        deps.writeJson(res, 503, { error: 'STAGING_UNAVAILABLE' });
        return true;
      }
      const body = (await deps.readJsonBody(req)) as Record<string, unknown>;
      const baseRevision =
        typeof body['baseRevision'] === 'string' && body['baseRevision'].trim()
          ? body['baseRevision'].trim()
          : undefined;
      const { target, placement } = rec.session;
      if (
        target &&
        (!rec.mixAudioPath ||
          !rec.session.mixAvailable ||
          deps.placement?.(rec.session.assetId, target)?.placement.signature !==
            placement?.signature)
      ) {
        deps.writeJson(res, 409, { error: 'DUBBING_SOURCE_CHANGED' });
        return true;
      }
      const offset = placement
        ? placement.atMs - (target?.source === 'speech' ? placement.inMs : 0)
        : 0;
      const srtContent = formatDubbingSrt(
        rec.session.cues.map((c) => ({
          ...c,
          startMs: c.startMs + offset,
          endMs: c.endMs + offset,
        })),
      );
      const staged = await deps.stageProposal({
        session: rec.session,
        mixAudioPath: rec.mixAudioPath,
        srtContent,
        baseRevision: target?.revision ?? baseRevision,
      });
      if (staged.status !== 'reviewable' && staged.status !== 'pending_review') {
        deps.writeJson(res, 409, {
          error: 'STAGING_REJECTED',
          proposalId: staged.proposalId,
          status: staged.status,
        });
        return true;
      }
      rec.session = {
        ...rec.session,
        stage: 'staged',
        stagedProposalId: staged.proposalId,
        updatedAt: new Date().toISOString(),
      };
      checkpoint(rec);
      deps.writeJson(res, 200, { session: rec.session, proposalId: staged.proposalId, srtContent });
      return true;
    }

    deps.writeJson(res, 404, { error: 'NOT_FOUND' });
    return true;
  }
}
