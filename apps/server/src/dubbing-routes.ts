import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import {
  BUILTIN_KHMER_VOICE_PRESETS,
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
} from './user-voices.js';
import { findBuiltinVoicePreset } from './voice-presets.js';
import { detectSilenceIntervals, mixDubbingAudio } from './dubbing-mixdown.js';
import {
  computeDubbingQualitySummary,
  createDubbingSession,
  inspectMissingDubbingModels,
  updateDubbingCueInSession,
} from './dubbing-session.js';
import {
  reconcileAsrAndOcrCues,
  translateDubbingCues,
  type TimedTextCue,
  type TranslationProvider,
} from './dubbing-translation.js';
import {
  formatDubbingSrt,
  resolveDubbingAudioOutputDir,
  synthesizeDubbingBatch,
} from './dubbing-tts.js';
import type { LocalModelManager } from './local-models.js';
import type { LocalTaskSupervisor } from './local-tasks.js';
import { generateKhmerSpeech } from './tts-generation.js';

export interface VoiceReferenceGrant {
  readonly assetId: string;
  readonly referenceText: string;
  readonly authorized: boolean;
}

export interface DubbingRouteDeps {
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
  readonly translationProvider?: TranslationProvider | undefined;
  readonly synthesizeSpeech?:
    | ((input: {
        readonly text: string;
        readonly referenceAudioPath: string;
        readonly referenceText: string;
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

interface SessionRecord {
  session: DubbingSession;
  abortController: AbortController | null;
  dialoguePath: string | null;
  meBedPath: string | null;
  mixAudioPath: string | null;
  cueAudioPaths: Map<string, string>;
}

export class DubbingRouteController {
  readonly #sessions = new Map<string, SessionRecord>();

  getSession(sessionId: string): DubbingSession | null {
    return this.#sessions.get(sessionId)?.session ?? null;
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
      deps.writeJson(res, 200, { presets: BUILTIN_KHMER_VOICE_PRESETS, userPresets });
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

    const userVoiceDeleteMatch = /^\/api\/dubbing\/voices\/(uv-[a-f0-9]{12})$/.exec(url.pathname);
    if (userVoiceDeleteMatch?.[1] && req.method === 'DELETE') {
      const deleted = await deleteUserVoicePreset(deps.stateDir, userVoiceDeleteMatch[1]);
      if (!deleted) {
        deps.writeJson(res, 404, { error: 'USER_VOICE_NOT_FOUND' });
        return true;
      }
      deps.writeJson(res, 200, { deleted: true });
      return true;
    }

    if (url.pathname === '/api/dubbing/sessions' && req.method === 'GET') {
      deps.writeJson(res, 200, { sessions: this.listSessions() });
      return true;
    }

    if (url.pathname === '/api/dubbing/sessions' && req.method === 'POST') {
      const body = (await deps.readJsonBody(req)) as Record<string, unknown>;
      const assetId = typeof body['assetId'] === 'string' ? body['assetId'].trim() : '';
      if (!assetId) {
        deps.writeJson(res, 400, { error: 'DUBBING_ASSET_REQUIRED' });
        return true;
      }
      const mode: DubbingMode =
        body['mode'] === 'narration' || body['mode'] === 'dialogue' ? body['mode'] : 'auto';
      const missingModels = await inspectMissingDubbingModels(deps.models, mode);
      const session = createDubbingSession({
        assetId,
        mode,
        sourceLanguage:
          typeof body['sourceLanguage'] === 'string' ? body['sourceLanguage'] : 'auto',
        targetLanguage: typeof body['targetLanguage'] === 'string' ? body['targetLanguage'] : 'km',
        context:
          body['context'] && typeof body['context'] === 'object'
            ? (body['context'] as DubbingContext)
            : {},
        missingModels,
      });
      this.#sessions.set(session.sessionId, {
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
      const rec = this.#sessions.get(sessionMatch[1]);
      if (!rec) {
        deps.writeJson(res, 404, { error: 'DUBBING_SESSION_NOT_FOUND' });
        return true;
      }
      deps.writeJson(res, 200, { session: rec.session });
      return true;
    }

    const cuePatchMatch =
      /^\/api\/dubbing\/sessions\/([A-Za-z0-9-]{1,80})\/cues\/([A-Za-z0-9-]{1,80})$/.exec(
        url.pathname,
      );
    if (cuePatchMatch?.[1] && cuePatchMatch?.[2] && req.method === 'PATCH') {
      const rec = this.#sessions.get(cuePatchMatch[1]);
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
      rec.session = updateDubbingCueInSession(rec.session, cuePatchMatch[2], body);
      deps.writeJson(res, 200, { session: rec.session });
      return true;
    }

    const voicePatchMatch =
      /^\/api\/dubbing\/sessions\/([A-Za-z0-9-]{1,80})\/voices\/([A-Za-z0-9_-]{1,80})$/.exec(
        url.pathname,
      );
    if (voicePatchMatch?.[1] && voicePatchMatch?.[2] && req.method === 'PATCH') {
      const rec = this.#sessions.get(voicePatchMatch[1]);
      if (!rec) {
        deps.writeJson(res, 404, { error: 'DUBBING_SESSION_NOT_FOUND' });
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
      rec.session = {
        ...rec.session,
        voices,
        cues,
        updatedAt: new Date().toISOString(),
      };
      deps.writeJson(res, 200, { session: rec.session });
      return true;
    }

    const cancelMatch = /^\/api\/dubbing\/sessions\/([A-Za-z0-9-]{1,80})\/cancel$/.exec(
      url.pathname,
    );
    if (cancelMatch?.[1] && req.method === 'POST') {
      const rec = this.#sessions.get(cancelMatch[1]);
      if (!rec) {
        deps.writeJson(res, 404, { error: 'DUBBING_SESSION_NOT_FOUND' });
        return true;
      }
      rec.abortController?.abort();
      rec.abortController = null;
      rec.session = {
        ...rec.session,
        stage: 'cancelled',
        progress: null,
        updatedAt: new Date().toISOString(),
      };
      deps.writeJson(res, 200, { session: rec.session });
      return true;
    }

    const generateMatch = /^\/api\/dubbing\/sessions\/([A-Za-z0-9-]{1,80})\/generate$/.exec(
      url.pathname,
    );
    if (generateMatch?.[1] && req.method === 'POST') {
      const rec = this.#sessions.get(generateMatch[1]);
      if (!rec) {
        deps.writeJson(res, 404, { error: 'DUBBING_SESSION_NOT_FOUND' });
        return true;
      }
      const body = (await deps.readJsonBody(req)) as Record<string, unknown>;
      const externalTextConsent = body['externalTextConsent'] === true;
      let asrCues = Array.isArray(body['asrCues']) ? (body['asrCues'] as TimedTextCue[]) : [];
      let ocrCues = Array.isArray(body['ocrCues']) ? (body['ocrCues'] as TimedTextCue[]) : [];
      const skipSeparation = body['skipSeparation'] === true;
      const asrMode = body['asrMode'] === 'fast' ? 'fast' : 'accurate';
      const regenerateCueId =
        typeof body['regenerateCueId'] === 'string' && body['regenerateCueId'].trim()
          ? body['regenerateCueId'].trim()
          : undefined;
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

      const controller = new AbortController();
      rec.abortController = controller;

      try {
        const assetPath = await deps.resolveAssetPath(rec.session.assetId);
        if (!assetPath) {
          deps.writeJson(res, 404, { error: 'MISSING_ASSET' });
          return true;
        }

        const outDir = resolveDubbingAudioOutputDir(deps.stateDir, rec.session.sessionId);

        // 1. Background separation
        if (!skipSeparation && !rec.meBedPath) {
          rec.session = { ...rec.session, stage: 'separating', progress: 0.1 };
          const sep = await separateBackgroundAudio({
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
        let hallucinatedSilenceFiltered = rec.session.quality.hallucinatedSilenceFiltered;
        const reuseExistingCues = cues.length > 0 && asrCues.length === 0 && ocrCues.length === 0;
        if (reuseExistingCues) {
          if (regenerateCueId) {
            cues = cues.map((c) =>
              c.id === regenerateCueId && !c.locked ? { ...c, cacheKey: null } : c,
            );
          }
        } else {
          rec.session = { ...rec.session, stage: 'extracting_cues', progress: 0.4 };
          const silences = rec.dialoguePath
            ? await detectSilenceIntervals(rec.dialoguePath, { signal: controller.signal })
            : [];
          if (asrCues.length === 0 && deps.acquireAsrCues) {
            asrCues = [...(await deps.acquireAsrCues(rec.session.assetId, asrMode))];
          }
          if (ocrCues.length === 0 && deps.acquireOcrCues) {
            try {
              ocrCues = [...(await deps.acquireOcrCues(rec.session.assetId))];
            } catch {
              // OCR is optional when burned-in captions are absent or model is not installed
              ocrCues = [];
            }
          }
          const reconciled = reconcileAsrAndOcrCues({
            asrCues,
            ocrCues,
            silenceIntervals: silences,
            mode: rec.session.mode,
          });
          cues = reconciled.cues;
          hallucinatedSilenceFiltered = reconciled.hallucinatedSilenceFiltered;
          rec.session = {
            ...rec.session,
            sourceLanguage: reconciled.detectedLanguage,
            resolvedMode: reconciled.resolvedMode,
            cues,
            progress: 0.5,
          };
        }

        // 3. Consent-aware real translation (never silent mock in production)
        if (cues.length > 0 && cues.some((c) => !c.captionText || !c.spokenText)) {
          if (!externalTextConsent) {
            rec.session = {
              ...rec.session,
              stage: 'failed',
              errorCode: 'PROVIDER_CONSENT_REQUIRED',
            };
            deps.writeJson(res, 403, { error: 'PROVIDER_CONSENT_REQUIRED', session: rec.session });
            return true;
          }
          if (!deps.translationProvider) {
            rec.session = { ...rec.session, stage: 'failed', errorCode: 'PROVIDER_UNAVAILABLE' };
            deps.writeJson(res, 503, { error: 'PROVIDER_UNAVAILABLE', session: rec.session });
            return true;
          }
          rec.session = { ...rec.session, stage: 'translating', progress: 0.6 };
          cues = await translateDubbingCues({
            cues,
            sourceLanguage: rec.session.sourceLanguage,
            targetLanguage: rec.session.targetLanguage,
            context: rec.session.context,
            externalTextConsent,
            provider: deps.translationProvider,
            signal: controller.signal,
          });
          rec.session = { ...rec.session, cues, progress: 0.7 };
        }

        // 4. Batch VoxPocket TTS + duration fitting (approved voice reference IDs only)
        if (
          cues.length > 0 &&
          (deps.tasks || deps.synthesizeSpeech) &&
          deps.resolveVoiceReference
        ) {
          rec.session = { ...rec.session, stage: 'synthesizing', progress: 0.75 };
          const batch = await synthesizeDubbingBatch({
            cues,
            voices: rec.session.voices,
            totalDurationMs: rec.session.separation?.durationMs,
            signal: controller.signal,
            synthesizer: async ({ cue, voice }) => {
              const grant = voiceReferences.get(voice.referenceId);
              const resolved = await deps.resolveVoiceReference!(voice.referenceId, grant);
              if (!resolved || !resolved.authorized || !resolved.referenceText.trim()) {
                throw new Error('TTS_REFERENCE_UNAUTHORIZED');
              }
              if (deps.synthesizeSpeech) {
                return deps.synthesizeSpeech({
                  text: cue.spokenText,
                  referenceAudioPath: resolved.audioPath,
                  referenceText: resolved.referenceText.trim(),
                  outputDir: path.join(outDir, 'cues'),
                });
              }
              const { result, filePath } = await generateKhmerSpeech({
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
            },
          });
          cues = batch.cues;
          for (const [id, fp] of batch.generatedPaths.entries()) {
            rec.cueAudioPaths.set(id, fp);
          }

          // 5. FFmpeg mixdown over preserved me_bed.wav
          const readyInputs = cues
            .filter((c) => rec.cueAudioPaths.has(c.id))
            .map((cue) => ({ cue, wavPath: rec.cueAudioPaths.get(cue.id)! }));
          if (readyInputs.length > 0) {
            rec.session = { ...rec.session, stage: 'mixing', progress: 0.9 };
            const totalDurationMs =
              rec.session.separation?.durationMs ?? Math.max(...cues.map((c) => c.endMs)) + 500;
            const mixPath = path.join(outDir, 'dub-mix.wav');
            await mixDubbingAudio({
              cues: readyInputs,
              totalDurationMs,
              outputPath: mixPath,
              meBedPath: rec.meBedPath,
              signal: controller.signal,
            });
            rec.mixAudioPath = mixPath;
          }
        }

        rec.session = {
          ...rec.session,
          cues,
          stage: 'review',
          progress: 1,
          quality: computeDubbingQualitySummary(cues, hallucinatedSilenceFiltered, 0),
          errorCode: null,
          updatedAt: new Date().toISOString(),
        };
        deps.writeJson(res, 200, { session: rec.session });
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'DUBBING_FAILED';
        rec.session = {
          ...rec.session,
          stage: controller.signal.aborted ? 'cancelled' : 'failed',
          errorCode: msg,
          updatedAt: new Date().toISOString(),
        };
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
      const rec = this.#sessions.get(audioMixMatch[1]);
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
      const rec = this.#sessions.get(audioCueMatch[1]);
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
      const rec = this.#sessions.get(stageMatch[1]);
      if (!rec) {
        deps.writeJson(res, 404, { error: 'DUBBING_SESSION_NOT_FOUND' });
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
      const srtContent = formatDubbingSrt(rec.session.cues);
      const staged = await deps.stageProposal({
        session: rec.session,
        mixAudioPath: rec.mixAudioPath,
        srtContent,
        baseRevision,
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
      deps.writeJson(res, 200, { session: rec.session, proposalId: staged.proposalId, srtContent });
      return true;
    }

    deps.writeJson(res, 404, { error: 'NOT_FOUND' });
    return true;
  }
}
