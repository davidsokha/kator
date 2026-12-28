import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DUBBING_STAGES, type DubbingSession, type DubbingStage } from '@kator/contracts';
import type { TimedTextCue } from './dubbing-translation.js';
import { resolveDubbingAudioOutputDir } from './dubbing-tts.js';
import { computeDubbingQualitySummary } from './dubbing-session.js';

export interface DubbingRecord {
  session: DubbingSession;
  scope: string | null;
  abortController: AbortController | null;
  dialoguePath: string | null;
  meBedPath: string | null;
  mixAudioPath: string | null;
  cueAudioPaths: Map<string, string>;
  asr?: { mode: 'fast' | 'accurate'; cues: TimedTextCue[] };
}

export function dubbingScope(projectId: string, assetId: string, fingerprint: string): string {
  return createHash('sha256')
    .update(JSON.stringify([projectId, assetId, fingerprint]))
    .digest('hex');
}

function checkpointPath(root: string, scope: string) {
  if (!/^[a-f0-9]{64}$/.test(scope)) throw new Error('DUBBING_INVALID_SCOPE');
  return path.join(root, 'dubbing', 'checkpoints', scope + '.json');
}

/** Whether a dub was saved for a scope. */
export function dubSaved(root: string, scope: string): boolean {
  return fs.existsSync(checkpointPath(root, scope));
}

// Only persist relative artifact names, never provider credentials, requests or error text.
export function saveDub(root: string, rec: DubbingRecord) {
  if (!rec.scope) return;
  const target = checkpointPath(root, rec.scope);
  const temp = target + '.' + randomUUID() + '.tmp';
  const { session } = rec;
  const errorCode =
    session.errorCode && /^[A-Z_]{1,80}$/.test(session.errorCode) ? session.errorCode : null;
  const audio = Array.from(rec.cueAudioPaths, ([id, file]) => [id, path.basename(file)]);
  const data = JSON.stringify({
    version: 1,
    scope: rec.scope,
    session: { ...session, errorCode },
    audio,
    asr: rec.asr,
  });
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.writeFileSync(temp, data, { flag: 'wx', mode: 0o600, flush: true });
    fs.renameSync(temp, target);
  } catch {
    fs.rmSync(temp, { force: true });
    throw new Error('DUBBING_CHECKPOINT_FAILED');
  }
}

function wav(root: string, ...parts: string[]): string | null {
  const file = path.join(root, ...parts);
  try {
    const stat = fs.lstatSync(file);
    return stat.isFile() && stat.size > 44 && path.relative(file, fs.realpathSync(file)) === ''
      ? file
      : null;
  } catch {
    return null;
  }
}

export function restoreDub(root: string, scope: string, assetId: string): DubbingRecord | null {
  const file = checkpointPath(root, scope);
  if (!fs.existsSync(file)) return null;
  try {
    if (!fs.lstatSync(file).isFile() || path.relative(file, fs.realpathSync(file)) !== '')
      throw new Error();
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const session: DubbingSession = saved.session;
    if (
      saved.version !== 1 ||
      saved.scope !== scope ||
      session.assetId !== assetId ||
      !/^dub-[a-f0-9]{16}$/.test(session.sessionId) ||
      !DUBBING_STAGES.includes(session.stage) ||
      !Array.isArray(session.cues) ||
      !Array.isArray(session.voices) ||
      !Array.isArray(saved.audio)
    )
      throw new Error();
    const dir = resolveDubbingAudioOutputDir(root, session.sessionId);
    const sep = session.separation?.separationId;
    if (sep && !/^sep-[a-f0-9]{16}$/.test(sep)) throw new Error();
    const dialoguePath = sep ? wav(dir, 'separation', sep, 'dialogue.wav') : null;
    const meBedPath = sep ? wav(dir, 'separation', sep, 'me_bed.wav') : null;
    const missingBed = Boolean(sep && (!dialoguePath || !meBedPath));
    const audio = new Map<string, string>(saved.audio);
    const cueAudioPaths = new Map<string, string>();
    let missingVoice = false;
    const cues = session.cues.map((c) => {
      if (!c.generationId) return c;
      const name = audio.get(c.id);
      const source =
        name && /^[a-zA-Z0-9_-]+\.wav$/.test(name) && name === c.generationId + '.wav'
          ? wav(dir, 'cues', name)
          : null;
      if (source) {
        cueAudioPaths.set(c.id, source);
        return c;
      }
      missingVoice = true;
      return { ...c, generationId: null, cacheKey: null, status: 'failed' as const };
    });
    const mixAudioPath = session.mixAvailable ? wav(dir, 'dub-mix.wav') : null;
    const interrupted = [
      'separating',
      'extracting_cues',
      'translating',
      'synthesizing',
      'mixing',
    ].includes(session.stage);
    const retry: DubbingStage | null = missingBed
      ? 'separating'
      : missingVoice
        ? 'synthesizing'
        : session.mixAvailable && !mixAudioPath
          ? 'mixing'
          : interrupted
            ? session.stage
            : null;
    return {
      scope,
      abortController: null,
      dialoguePath: missingBed ? null : dialoguePath,
      meBedPath: missingBed ? null : meBedPath,
      cueAudioPaths,
      mixAudioPath: retry ? null : mixAudioPath,
      asr: saved.asr,
      session: {
        ...session,
        cues,
        separation: missingBed ? null : session.separation,
        quality: computeDubbingQualitySummary(
          cues,
          session.quality.hallucinatedSilenceFiltered,
          session.quality.runawayTtsPrevented,
        ),
        ...(retry
          ? {
              stage: 'failed',
              failedStep: retry,
              progress: null,
              mixAvailable: false,
              errorCode: interrupted ? 'DUBBING_INTERRUPTED' : 'DUBBING_MISSING_AUDIO',
            }
          : {}),
      },
    };
  } catch {
    throw new Error('DUBBING_CHECKPOINT_INVALID');
  }
}
