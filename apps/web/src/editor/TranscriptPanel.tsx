import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AsrMode,
  AsrReadiness,
  CueReviewEdit,
  CueReviewStatus,
  LocalTaskStatus,
  LocalTasksResponse,
  OcrReadiness,
  OcrRegion,
  OcrSampleResult,
  SourceTranscript,
  TranscriptReview,
  TranscriptStatus,
} from '@kator/contracts';
import { DEFAULT_OCR_REGION } from '@kator/contracts';
import { effectiveTranscriptCues, rationalTimeToSeconds } from '@kator/core';
import {
  KatorRpcError,
  type SubtitleSource,
  type TranscriptSourceChoice,
  type TranscriptSummary,
} from '../agent-client.js';
import { translate, useI18n, type MessageKey, type SupportedLocale } from '../i18n/index.js';
import { CaptionsIcon, CheckIcon, TrashIcon } from '../ui/icons.js';
import {
  Button,
  EmptyState,
  IconButton,
  InlineError,
  Input,
  Modal,
  Notice,
  Progress,
  Field,
  Segmented,
  Select,
  StatusBadge,
  ToggleButton,
} from '../ui/primitives.js';
import { formatClock } from './clock.js';
import { planAddTranscriptCaptions } from './edit-planning.js';
import type { SubmitEditOptions } from './optimistic-edit.js';
import { FileBrowser, type ListFolder } from './FileBrowser.js';
import { InspectorSection } from './InspectorSection.js';
import type { VoiceGenerationApi } from './VoicePanel.js';
import {
  cueIntersectsPlacements,
  planTranscriptApplication,
  transcriptPlacements,
} from './transcript-plan.js';
import type { PlannedEdit } from './edit-planning.js';
import type { WorkspaceProjectView } from './workspace-store.js';

/** The transcript calls of one open project. */
export interface TranscriptApi {
  readonly listFolder: ListFolder;
  readonly sources: (assetId: string) => Promise<readonly SubtitleSource[]>;
  readonly list: () => Promise<readonly TranscriptSummary[]>;
  readonly get: (
    transcriptId: string,
  ) => Promise<{ readonly transcript: SourceTranscript; readonly status: TranscriptStatus }>;
  readonly acquire: (
    assetId: string,
    source: TranscriptSourceChoice,
  ) => Promise<{ readonly transcript: SourceTranscript; readonly status: TranscriptStatus }>;
  readonly removeTranscript?: (transcriptId: string) => Promise<readonly TranscriptSummary[]>;
  readonly getReview: (
    transcriptId: string,
  ) => Promise<{ readonly review: TranscriptReview; readonly status: TranscriptStatus }>;
  readonly saveReview: (
    transcriptId: string,
    expectedVersion: number,
    edits: readonly CueReviewEdit[],
  ) => Promise<{ readonly review: TranscriptReview }>;
  /** Local OCR model/worker readiness; absent means unknown (offer OCR). */
  readonly ocrReadiness?: (() => Promise<OcrReadiness>) | undefined;
  /** Local ASR model/worker readiness; absent means unknown. */
  readonly asrReadiness?: (() => Promise<AsrReadiness>) | undefined;
  /** Standalone Khmer voice generation API; absent when unavailable. */
  readonly tts?: VoiceGenerationApi | undefined;
  /** Recognizes one frame from the chosen subtitle region; nothing is stored. */
  readonly ocrSample: (
    assetId: string,
    input: { readonly atMs: number; readonly region: OcrRegion; readonly language?: string },
  ) => Promise<OcrSampleResult>;
  /** Live local task status for inline OCR progress, queued/ cancelling states and cancellation. */
  readonly tasks?: (() => Promise<LocalTasksResponse>) | undefined;
  readonly cancelTask?: ((taskId: string) => Promise<LocalTaskStatus>) | undefined;
}

const PAGE = 100;

const ERROR_TEXT_KEYS: Readonly<Record<string, MessageKey>> = {
  ASSET_NOT_FOUND: 'transcript.error.ASSET_NOT_FOUND',
  SUBTITLE_FILE_UNAVAILABLE: 'transcript.error.SUBTITLE_FILE_UNAVAILABLE',
  SUBTITLE_FILE_TOO_LARGE: 'transcript.error.SUBTITLE_FILE_TOO_LARGE',
  SUBTITLE_ENCODING_UNSUPPORTED: 'transcript.error.SUBTITLE_ENCODING_UNSUPPORTED',
  SUBTITLE_FORMAT_UNSUPPORTED: 'transcript.error.SUBTITLE_FORMAT_UNSUPPORTED',
  SUBTITLE_FORMAT_INVALID: 'transcript.error.SUBTITLE_FORMAT_INVALID',
  SUBTITLE_NO_CUES: 'transcript.error.SUBTITLE_NO_CUES',
  SUBTITLE_OFFSET_INVALID: 'transcript.error.SUBTITLE_OFFSET_INVALID',
  SUBTITLE_STREAM_NOT_FOUND: 'transcript.error.SUBTITLE_STREAM_NOT_FOUND',
  SUBTITLE_STREAM_UNSUPPORTED: 'transcript.error.SUBTITLE_STREAM_UNSUPPORTED',
  SUBTITLE_EXTRACTION_FAILED: 'transcript.error.SUBTITLE_EXTRACTION_FAILED',
  SUBTITLE_EXTRACTION_TIMEOUT: 'transcript.error.SUBTITLE_EXTRACTION_TIMEOUT',
  ASR_MODEL_NOT_INSTALLED: 'transcript.error.ASR_MODEL_NOT_INSTALLED',
  ASR_SOURCE_UNSUPPORTED: 'transcript.error.ASR_SOURCE_UNSUPPORTED',
  ASR_WORKER_UNAVAILABLE: 'transcript.error.ASR_WORKER_UNAVAILABLE',
  ASR_QUEUE_FULL: 'transcript.error.ASR_QUEUE_FULL',
  ASR_FAILED: 'transcript.error.ASR_FAILED',
  ASR_TIMEOUT: 'transcript.error.ASR_TIMEOUT',
  ASR_CANCELLED: 'transcript.error.ASR_CANCELLED',
  ASR_INVALID_OUTPUT: 'transcript.error.ASR_INVALID_OUTPUT',
  ASR_OUTPUT_UNRELIABLE: 'transcript.error.ASR_OUTPUT_UNRELIABLE',
  ASR_SOURCE_CHANGED: 'transcript.error.ASR_SOURCE_CHANGED',
  ASR_NO_CUES: 'transcript.error.ASR_NO_CUES',
  ASR_RANGE_INVALID: 'transcript.error.ASR_RANGE_INVALID',
  SERVER_UNREACHABLE: 'error.serverUnreachable',
  OCR_MODEL_NOT_INSTALLED: 'transcript.error.OCR_MODEL_NOT_INSTALLED',
  OCR_SOURCE_UNSUPPORTED: 'transcript.error.OCR_SOURCE_UNSUPPORTED',
  OCR_WORKER_UNAVAILABLE: 'transcript.error.OCR_WORKER_UNAVAILABLE',
  OCR_QUEUE_FULL: 'transcript.error.OCR_QUEUE_FULL',
  OCR_FAILED: 'transcript.error.OCR_FAILED',
  OCR_TIMEOUT: 'transcript.error.OCR_TIMEOUT',
  OCR_CANCELLED: 'transcript.error.OCR_CANCELLED',
  OCR_INVALID_OUTPUT: 'transcript.error.OCR_INVALID_OUTPUT',
  OCR_SOURCE_CHANGED: 'transcript.error.OCR_SOURCE_CHANGED',
  OCR_NO_CUES: 'transcript.error.OCR_NO_CUES',
  OCR_REGION_INVALID: 'transcript.error.OCR_REGION_INVALID',
  OCR_SAMPLE_TIME_INVALID: 'transcript.error.OCR_SAMPLE_TIME_INVALID',
  TRANSCRIPT_STORAGE_UNAVAILABLE: 'transcript.error.TRANSCRIPT_STORAGE_UNAVAILABLE',
  REVIEW_TRANSCRIPT_STALE: 'transcript.error.REVIEW_TRANSCRIPT_STALE',
  REVIEW_VERSION_CONFLICT: 'transcript.error.REVIEW_VERSION_CONFLICT',
  REVIEW_UNSUPPORTED_VERSION: 'transcript.error.REVIEW_UNSUPPORTED_VERSION',
  REVIEW_STORAGE_UNAVAILABLE: 'transcript.error.REVIEW_STORAGE_UNAVAILABLE',
  REVIEW_BASE_MISMATCH: 'transcript.error.REVIEW_BASE_MISMATCH',
  REVIEW_INVALID: 'transcript.error.REVIEW_INVALID',
  REVIEW_TRANSCRIPT_NOT_FOUND: 'transcript.error.REVIEW_TRANSCRIPT_NOT_FOUND',
};

/** Plain-language text for a refused call, never the server's own wording or any path. */
export function describeTranscriptError(error: unknown, locale: SupportedLocale = 'en'): string {
  if (error instanceof KatorRpcError) {
    const key = ERROR_TEXT_KEYS[error.code];
    return key ? translate(locale, key) : translate(locale, 'common.genericError');
  }
  return translate(locale, 'common.genericError');
}

const STATUS_LABEL_KEYS: Readonly<Record<TranscriptStatus, MessageKey | null>> = {
  current: null,
  'asset-changed': 'transcript.status.assetChanged',
  'asset-missing': 'transcript.status.assetMissing',
  'source-file-changed': 'transcript.status.fileChanged',
  'source-file-missing': 'transcript.status.fileMissing',
};

/** The part of a speech task's progress that is transcription; see local-tasks.ts. */
const ASR_WORK_START = 0.35;
const ASR_WORK_END = 0.9;

const speechModels = {
  'krama-km': 'Krama INT8',
  'whisper-large-v3-turbo': 'Whisper Large v3 Turbo Q5_0',
  'cohere-transcribe-2-nano': 'Cohere Transcribe 2 Nano Q8_0',
  'sensevoice-small': 'SenseVoiceSmall INT8',
} as const;

function sourceName(summary: TranscriptSummary, t: ReturnType<typeof useI18n>['t']): string {
  return summary.origin.kind === 'external-file'
    ? summary.origin.sourceName
    : summary.origin.kind === 'embedded'
      ? t('transcript.trackLabel', { index: summary.origin.streamIndex })
      : summary.origin.kind === 'asr'
        ? summary.origin.modelId
          ? `Speech transcription · ${speechModels[summary.origin.modelId]}`
          : 'Speech transcription'
        : t('transcript.source.ocr');
}

function ocrWorkerProblemText(
  problem: OcrReadiness['workerProblem'],
  t: ReturnType<typeof useI18n>['t'],
): string {
  switch (problem) {
    case 'worker-missing':
      return t('transcript.ocr.problem.workerMissing');
    case 'ffmpeg-missing':
    case 'ffprobe-missing':
      return t('transcript.ocr.problem.mediaTools');
    case null:
      return t('transcript.ocr.problem.unavailable');
  }
}

function wholeClock(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  return `${String(Math.floor(total / 60))}:${String(total % 60).padStart(2, '0')}`;
}

/** Maps the preview playhead through the chosen asset's clip to source-relative sample ms. */
export function ocrSampleTimeMs(
  project: WorkspaceProjectView,
  assetId: string,
  previewSeconds: number,
): number {
  const clips = project.clips.filter((item) => item.mediaId === assetId);
  if (clips.length === 0) return 0;
  const active = clips.find((item) => {
    const start = rationalTimeToSeconds(item.startTime);
    const duration = rationalTimeToSeconds(item.durationTime);
    return previewSeconds >= start && previewSeconds < start + duration;
  });
  const clip = active ?? clips[0]!;
  const start = rationalTimeToSeconds(clip.startTime);
  const duration = Math.max(0, rationalTimeToSeconds(clip.durationTime));
  const sourceIn = clip.sourceIn ? rationalTimeToSeconds(clip.sourceIn) : 0;
  const offset = Math.min(Math.max(previewSeconds - start, 0), Math.max(0, duration - 0.001));
  return Math.max(0, Math.round((sourceIn + offset * (clip.speed ?? 1)) * 1000));
}

// ---------------------------------------------------------------------------------------------

function asrWorkerProblemText(problem: AsrReadiness['fast']['workerProblem']): string {
  switch (problem) {
    case 'ffmpeg-missing':
      return 'Needs FFmpeg, which isn’t available on this computer.';
    case 'sherpa-missing':
    case 'crispasr-missing':
      return 'The Fast speech engine is missing. Update or reinstall Kator.';
    case 'whisper-cli-missing':
      return 'The Whisper engine for Accurate transcription is missing.';
    case 'worker-missing':
    case null:
      return 'Speech transcription isn’t available on this computer.';
  }
}

const FAST_ASR_LANGUAGES: readonly { value: string; label: string }[] = [
  { value: 'auto', label: 'Auto-detect' },
  { value: 'en', label: 'English' },
  { value: 'zh', label: 'Chinese' },
  { value: 'ko', label: 'Korean' },
  { value: 'ja', label: 'Japanese' },
  { value: 'vi', label: 'Vietnamese' },
];

const KHMER_ASR_LANGUAGE = { value: 'km', label: 'Khmer' };

const ACCURATE_ASR_LANGUAGES: readonly { value: string; label: string }[] = [
  ...FAST_ASR_LANGUAGES,
  KHMER_ASR_LANGUAGE,
  { value: 'th', label: 'Thai' },
];

/**
 * Languages each speed's model can be told to expect; anything else stays on auto-detect. Khmer is
 * offered for both, because choosing it selects its own model.
 */
function asrLanguageOptions(mode: AsrMode): readonly { value: string; label: string }[] {
  return mode === 'fast' ? [...FAST_ASR_LANGUAGES, KHMER_ASR_LANGUAGE] : ACCURATE_ASR_LANGUAGES;
}

const SPEECH_LANGUAGE_KEY = 'kator.transcribe.language';

/** The language chosen last, kept on this computer so that it is chosen once. */
function readSpeechLanguage(): string {
  try {
    const saved = window.localStorage.getItem(SPEECH_LANGUAGE_KEY);
    return ACCURATE_ASR_LANGUAGES.some((option) => option.value === saved) ? saved! : 'auto';
  } catch {
    return 'auto';
  }
}

function saveSpeechLanguage(language: string): void {
  try {
    window.localStorage.setItem(SPEECH_LANGUAGE_KEY, language);
  } catch {
    // Storage unavailable: the choice lasts until the panel closes.
  }
}

/** How a transcript is captured: from speech, from text on screen, or from a subtitle file. */
type CaptureMethod = 'speech' | 'ocr' | 'file';

function asrModeReady(readiness: AsrReadiness | null, mode: AsrMode): boolean {
  return readiness === null || (readiness[mode].modelInstalled && readiness[mode].workerAvailable);
}

interface EngineActions {
  readonly onRepairWhisper?: (() => Promise<void>) | undefined;
  readonly onOpenModels?: (() => void) | undefined;
  readonly onOpenUpdates?: (() => void) | undefined;
}

function ReadSubtitles({
  onRepairWhisper,
  onOpenModels,
  onOpenUpdates,
  project,
  api,
  disabled,
  assetId,
  modelRevision,
  ocrRegion,
  onOcrRegionChange,
  ocrBoundaryActive = false,
  onOcrBoundaryActiveChange,
  previewSeconds,
  onAssetChange,
  onAcquired,
}: {
  readonly project: WorkspaceProjectView;
  readonly api: TranscriptApi;
  readonly disabled: boolean;
  readonly assetId: string;
  readonly modelRevision: number;
  readonly ocrRegion: OcrRegion;
  readonly onOcrRegionChange: (region: OcrRegion) => void;
  readonly ocrBoundaryActive?: boolean | undefined;
  readonly onOcrBoundaryActiveChange?: ((active: boolean) => void) | undefined;
  readonly previewSeconds: number;
  readonly onAssetChange: (assetId: string) => void;
  readonly onAcquired: (transcriptId: string) => void;
} & EngineActions) {
  const { locale, t } = useI18n();
  const videos = project.media.filter((item) => item.kind !== 'image');
  const [tracks, setTracks] = useState<readonly SubtitleSource[] | null>(null);
  const [track, setTrack] = useState<number | null>(null);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [language, setLanguage] = useState('');
  const [ocrLanguage, setOcrLanguage] = useState('');
  const [shift, setShift] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ocrReadiness, setOcrReadiness] = useState<OcrReadiness | null>(
    api.ocrReadiness ? null : { modelInstalled: true, workerAvailable: true, workerProblem: null },
  );
  const [ocrCheckFailed, setOcrCheckFailed] = useState(false);
  const [asrReadiness, setAsrReadiness] = useState<AsrReadiness | null>(null);
  const [retryCount, retry] = useState(0);
  const [repairing, setRepairing] = useState(false);
  const [repairFailed, setRepairFailed] = useState(false);
  async function repairWhisper() {
    if (!onRepairWhisper || repairing) return;
    setRepairing(true);
    setRepairFailed(false);
    try {
      await onRepairWhisper();
      retry((n) => n + 1);
    } catch {
      setRepairFailed(true);
    } finally {
      setRepairing(false);
    }
  }
  const retryButton = (
    <Button size="sm" disabled={repairing} onClick={() => retry((n) => n + 1)}>
      Retry
    </Button>
  );
  const modelsButton = onOpenModels && (
    <Button size="sm" onClick={onOpenModels}>
      Open Local AI
    </Button>
  );
  const updatesButton = onOpenUpdates && (
    <Button size="sm" onClick={onOpenUpdates}>
      Updates
    </Button>
  );
  const [tracksFailed, setTracksFailed] = useState(false);
  const [asrCheckFailed, setAsrCheckFailed] = useState(false);
  const [chosenAsrMode, setAsrMode] = useState<AsrMode>('fast');
  const [asrLanguage, setAsrLanguage] = useState(readSpeechLanguage);
  const chooseAsrLanguage = (next: string) => {
    setAsrLanguage(next);
    saveSpeechLanguage(next);
  };
  // The fast model does not know Khmer.
  const khmerSpeech = asrLanguage === 'km';
  const asrMode: AsrMode = khmerSpeech ? 'accurate' : chosenAsrMode;
  const kramaReady = khmerSpeech ? asrReadiness?.kramaAvailable : undefined;
  const speechModel =
    speechModels[
      asrMode === 'fast'
        ? 'cohere-transcribe-2-nano'
        : kramaReady !== undefined
          ? 'krama-km'
          : 'whisper-large-v3-turbo'
    ];
  const [captureMethod, setCaptureMethod] = useState<CaptureMethod>(
    api.asrReadiness ? 'speech' : 'ocr',
  );
  const [sampleBusy, setSampleBusy] = useState(false);
  const [sampleResult, setSampleResult] = useState<OcrSampleResult | null>(null);
  const [sampleError, setSampleError] = useState<string | null>(null);
  const [progressUnavailable, setProgressUnavailable] = useState(false);
  const [ocrTask, setOcrTask] = useState<LocalTaskStatus | null>(null);
  const [ocrNowMs, setOcrNowMs] = useState(() => Date.now());
  // When transcription itself began, so its time estimate ignores the quick audio extraction.
  const asrStart = useRef<{ taskId: string; atMs: number; progress: number } | null>(null);
  const [cancellingOcr, setCancellingOcr] = useState(false);
  const request = useRef(0);

  useEffect(() => {
    if ((busy !== 'ocr' && busy !== 'asr' && !sampleBusy) || !api.tasks) {
      setProgressUnavailable(false);
      setOcrTask(null);
      return;
    }
    const targetKind = busy === 'asr' ? 'asr' : 'ocr';
    const listTasks = api.tasks;
    let stopped = false;
    let timer: number | null = null;
    const poll = () => {
      void listTasks()
        .then((response) => {
          if (stopped) return;
          setProgressUnavailable(false);
          const active = response.tasks
            .filter(
              (item) =>
                item.kind === targetKind &&
                item.assetId === assetId &&
                (item.state === 'queued' ||
                  item.state === 'running' ||
                  item.state === 'cancelling'),
            )
            .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
          const task = active[0] ?? null;
          if (
            task?.kind === 'asr' &&
            (task.progress ?? 0) >= ASR_WORK_START &&
            asrStart.current?.taskId !== task.taskId
          ) {
            asrStart.current = {
              taskId: task.taskId,
              atMs: Date.now(),
              progress: task.progress!,
            };
          }
          setOcrTask(task);
          setOcrNowMs(Date.now());
        })
        .catch(() => {
          if (!stopped) {
            setProgressUnavailable(true);
            setOcrTask(null);
          }
        })
        .finally(() => {
          if (!stopped) timer = window.setTimeout(poll, 250);
        });
    };
    poll();
    return () => {
      stopped = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [api, assetId, busy, sampleBusy]);

  async function cancelOcr(): Promise<void> {
    if (!ocrTask || !api.cancelTask || cancellingOcr) return;
    setCancellingOcr(true);
    try {
      const updated = await api.cancelTask(ocrTask.taskId);
      setOcrTask(updated);
    } catch {
      setError(t('transcript.ocr.cancelFailed'));
    } finally {
      setCancellingOcr(false);
    }
  }

  useEffect(() => {
    setSampleResult(null);
    setSampleError(null);
  }, [assetId, ocrRegion.x, ocrRegion.y, ocrRegion.w, ocrRegion.h]);

  useEffect(() => {
    if (!api.ocrReadiness) {
      setOcrReadiness({ modelInstalled: true, workerAvailable: true, workerProblem: null });
      setOcrCheckFailed(false);
      return;
    }
    let cancelled = false;
    setOcrReadiness(null);
    setOcrCheckFailed(false);
    api.ocrReadiness().then(
      (ready) => {
        if (!cancelled) setOcrReadiness(ready);
      },
      () => {
        if (!cancelled) {
          setOcrCheckFailed(true);
          setOcrReadiness(null);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, modelRevision, retryCount]);

  useEffect(() => {
    if (!api.asrReadiness) {
      setAsrReadiness(null);
      setAsrCheckFailed(false);
      return;
    }
    let cancelled = false;
    setAsrCheckFailed(false);
    api.asrReadiness().then(
      (ready) => {
        if (!cancelled) setAsrReadiness(ready);
      },
      () => {
        if (!cancelled) {
          setAsrReadiness(null);
          setAsrCheckFailed(true);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, modelRevision, retryCount]);

  useEffect(() => {
    const mine = ++request.current;
    setTracks(null);
    setTracksFailed(false);
    setTrack(null);
    if (!assetId) return;
    api.sources(assetId).then(
      (list) => {
        if (request.current !== mine) return;
        setTracks(list);
        const usable = list.filter((item) => item.supported);
        setTrack(usable.length === 1 ? usable[0]!.index : null);
      },
      () => {
        if (request.current !== mine) return;
        setTracks([]);
        setTracksFailed(true);
      },
    );
  }, [api, assetId]);

  async function read(source: TranscriptSourceChoice, text: string) {
    setBusy(text);
    setError(null);
    try {
      const out = await api.acquire(assetId, source);
      setPicking(false);
      setPicked([]);
      setLanguage('');
      setShift('');
      onAcquired(out.transcript.transcriptId);
    } catch (err) {
      setError(describeTranscriptError(err, locale));
    } finally {
      setBusy(null);
    }
  }

  async function testSample() {
    if (disabled || sampleBusy || !assetId) return;
    setSampleBusy(true);
    setSampleError(null);
    setSampleResult(null);
    try {
      const language = ocrLanguage.trim();
      const result = await api.ocrSample(assetId, {
        atMs: ocrSampleTimeMs(project, assetId, previewSeconds),
        region: ocrRegion,
        ...(language ? { language } : {}),
      });
      setSampleResult(result);
    } catch (err) {
      setSampleError(describeTranscriptError(err, locale));
    } finally {
      setSampleBusy(false);
    }
  }

  const shiftMs = shift.trim() === '' ? 0 : Number(shift);
  const shiftOk = Number.isInteger(shiftMs);
  const ocrDurationSeconds =
    project.media.find((item) => item.id === assetId)?.durationSeconds ?? null;
  const ocrProgress =
    !sampleBusy && ocrTask?.state === 'running' && ocrTask.progress !== null
      ? Math.max(0, Math.min(1, ocrTask.progress))
      : null;
  const ocrScannedSeconds =
    ocrProgress !== null && ocrDurationSeconds !== null ? ocrProgress * ocrDurationSeconds : null;
  const ocrEtaSeconds = (() => {
    if (ocrProgress === null) return null;
    if (ocrProgress >= 1) return 0;
    if (ocrProgress <= 0.01) return null;
    if (ocrTask?.kind === 'asr') {
      const start = asrStart.current;
      // No estimate until enough speech is transcribed to measure a speed.
      if (start?.taskId !== ocrTask.taskId || ocrProgress - start.progress < 0.08) return null;
      const perShare = (ocrNowMs - start.atMs) / (ocrProgress - start.progress);
      return Math.max(0, Math.round((perShare * (ASR_WORK_END - ocrProgress)) / 1000));
    }
    const startedMs = Date.parse(ocrTask?.startedAt ?? ocrTask?.createdAt ?? '');
    if (!Number.isFinite(startedMs)) return null;
    const elapsedMs = Math.max(0, ocrNowMs - startedMs);
    if (elapsedMs <= 0) return null;
    return Math.max(0, Math.round((elapsedMs * (1 - ocrProgress)) / ocrProgress / 1000));
  })();
  const ocrEtaText =
    ocrEtaSeconds === null
      ? null
      : ocrEtaSeconds <= 0
        ? t('transcript.ocr.almostDone')
        : ocrEtaSeconds < 60
          ? t('transcript.ocr.etaSeconds', { seconds: ocrEtaSeconds })
          : t('transcript.ocr.etaMinutes', {
              minutes: Math.floor(ocrEtaSeconds / 60),
              seconds: ocrEtaSeconds % 60,
            });
  const ocrProgressLabel = sampleBusy
    ? t('transcript.ocr.testingSample')
    : busy === 'asr'
      ? ocrTask?.state === 'queued'
        ? 'Queued for transcription…'
        : ocrTask?.state === 'cancelling'
          ? 'Stopping transcription…'
          : ocrProgress !== null && ocrProgress >= 0.9
            ? 'Saving transcript…'
            : ocrProgress !== null && ocrProgress >= 0.35
              ? 'Transcribing speech…'
              : 'Extracting audio…'
      : ocrTask?.state === 'queued'
        ? t('transcript.ocr.queued')
        : ocrTask?.state === 'cancelling'
          ? t('transcript.ocr.cancelling')
          : ocrScannedSeconds !== null && ocrDurationSeconds !== null
            ? t('transcript.ocr.scanningProgress', {
                done: wholeClock(ocrScannedSeconds),
                total: wholeClock(ocrDurationSeconds),
              })
            : t('transcript.ocr.scanning');
  const ocrProgressHint = sampleBusy
    ? ''
    : ocrTask?.state === 'queued'
      ? t('transcript.ocr.queuedHint')
      : ocrTask?.state === 'cancelling'
        ? t('transcript.ocr.stoppingHint')
        : ocrEtaText !== null
          ? t('transcript.ocr.etaHint', { eta: ocrEtaText })
          : busy === 'asr'
            ? 'Running locally on this computer…'
            : ocrProgress !== null
              ? t('transcript.ocr.estimatingHint')
              : t('transcript.readingOcr');
  return (
    <div className="kator-transcript__group">
      {videos.length === 0 ? (
        <p className="kator-inspector-hint">{t('transcript.importVideoFirst')}</p>
      ) : (
        <>
          <Field label={t('transcript.forThisVideo')}>
            <Select
              ariaLabel={t('transcript.forThisVideo')}
              size="sm"
              className="kator-transcript__select"
              value={assetId}
              disabled={disabled || busy !== null}
              options={videos.map((item) => ({ value: item.id, label: item.name }))}
              onChange={onAssetChange}
            />
          </Field>

          <Segmented<CaptureMethod>
            ariaLabel="Capture method"
            size="md"
            value={captureMethod}
            disabled={disabled || busy !== null}
            options={[
              ...(api.asrReadiness ? [{ value: 'speech' as const, label: 'Speech' }] : []),
              { value: 'ocr' as const, label: 'On-screen' },
              { value: 'file' as const, label: 'File' },
            ]}
            onChange={(next) => {
              setCaptureMethod(next);
              if (next !== 'ocr') onOcrBoundaryActiveChange?.(false);
            }}
          />

          {api.asrReadiness && captureMethod === 'speech' ? (
            <fieldset className="kator-transcript__tracks" disabled={disabled || busy !== null}>
              <div className="kator-field-grid">
                <Field label="Speed">
                  <Select<AsrMode>
                    ariaLabel="Transcription mode"
                    size="sm"
                    className="kator-transcript__select"
                    value={asrMode}
                    disabled={disabled || busy !== null || khmerSpeech}
                    options={[
                      { value: 'fast', label: 'Fast (CPU)' },
                      { value: 'accurate', label: 'Accurate' },
                    ]}
                    onChange={setAsrMode}
                  />
                </Field>
                <Field label="Language">
                  <Select
                    ariaLabel="Speech language"
                    size="sm"
                    className="kator-transcript__select"
                    value={
                      asrLanguageOptions(asrMode).some((o) => o.value === asrLanguage)
                        ? asrLanguage
                        : 'auto'
                    }
                    disabled={disabled || busy !== null}
                    options={asrLanguageOptions(asrMode)}
                    onChange={chooseAsrLanguage}
                  />
                </Field>
              </div>
              {asrReadiness && (
                <div className="kator-inspector-hint" role="status">
                  <strong>{t('transcript.speechModel', { model: speechModel })}</strong>
                  {asrLanguage === 'auto' && <div>{t('transcript.chooseKhmer')}</div>}
                  {khmerSpeech && asrReadiness.kramaAvailable === undefined && (
                    <div>{t('transcript.krama.fallback')}</div>
                  )}
                </div>
              )}
              <Button
                size="sm"
                variant="primary"
                className="kator-full-btn"
                data-agent-confirm="Creates a local draft transcript from this video"
                disabled={
                  disabled ||
                  busy !== null ||
                  !assetId ||
                  asrReadiness === null ||
                  !(kramaReady ?? asrModeReady(asrReadiness, asrMode))
                }
                onClick={() =>
                  void read(
                    {
                      kind: 'asr',
                      mode: asrMode,
                      language:
                        asrLanguage !== 'auto' &&
                        asrLanguageOptions(asrMode).some((o) => o.value === asrLanguage)
                          ? asrLanguage
                          : undefined,
                    },
                    'asr',
                  )
                }
              >
                <CaptionsIcon size={16} />
                Transcribe speech
              </Button>
              {asrCheckFailed ? (
                <p className="kator-inspector-hint" role="status">
                  Could not check speech recognition availability.
                </p>
              ) : asrReadiness === null ? (
                <p className="kator-inspector-hint" role="status">
                  Checking speech recognition availability…
                </p>
              ) : kramaReady !== undefined ? (
                <p className="kator-inspector-hint">
                  {t(kramaReady ? 'transcript.krama.ready' : 'transcript.krama.install')}
                </p>
              ) : !asrReadiness[asrMode].modelInstalled ? (
                <p className="kator-inspector-hint">
                  {t('transcript.installSpeech', { model: speechModel })}
                </p>
              ) : !asrReadiness[asrMode].workerAvailable ? (
                <p className="kator-inspector-hint">
                  {asrWorkerProblemText(asrReadiness[asrMode].workerProblem)}
                </p>
              ) : null}
              {asrCheckFailed
                ? retryButton
                : kramaReady === false
                  ? modelsButton
                  : kramaReady === undefined &&
                    asrReadiness &&
                    (!asrReadiness[asrMode].modelInstalled
                      ? modelsButton
                      : !asrReadiness[asrMode].workerAvailable && (
                          <>
                            {asrReadiness[asrMode].workerProblem === 'whisper-cli-missing' &&
                              (onRepairWhisper ? (
                                <>
                                  <p className="kator-inspector-hint" role="status">
                                    {repairing
                                      ? 'Downloading and verifying Whisper…'
                                      : repairFailed
                                        ? 'Repair failed. Check your connection, update Kator or reinstall it.'
                                        : 'Repair downloads the matching engine from GitHub. Your media stays local.'}
                                  </p>
                                  <Button
                                    size="sm"
                                    variant="primary"
                                    disabled={repairing}
                                    data-agent-confirm="Download and install Whisper from GitHub"
                                    onClick={() => void repairWhisper()}
                                  >
                                    Repair Whisper
                                  </Button>
                                </>
                              ) : (
                                <p className="kator-inspector-hint">
                                  {import.meta.env.DEV
                                    ? 'Check desktop:dev for build progress. Retry when Whisper is ready.'
                                    : 'Update or reinstall Kator on the computer running the server.'}
                                </p>
                              ))}
                            <div className="kator-row">
                              {retryButton}
                              {updatesButton}
                            </div>
                          </>
                        ))}
            </fieldset>
          ) : null}

          {captureMethod === 'ocr' ? (
            <fieldset className="kator-transcript__tracks" disabled={disabled || busy !== null}>
              {ocrCheckFailed
                ? retryButton
                : ocrReadiness &&
                  (!ocrReadiness.modelInstalled
                    ? modelsButton
                    : !ocrReadiness.workerAvailable && (
                        <div className="kator-row">
                          {retryButton}
                          {updatesButton}
                        </div>
                      ))}
              {ocrCheckFailed ? (
                <p className="kator-inspector-hint" role="status">
                  {t('transcript.ocr.checkFailed')}
                </p>
              ) : ocrReadiness === null ? (
                <p className="kator-inspector-hint" role="status">
                  {t('transcript.ocr.checking')}
                </p>
              ) : !ocrReadiness.modelInstalled ? (
                <p className="kator-inspector-hint">{t('transcript.ocr.modelMissing')}</p>
              ) : !ocrReadiness.workerAvailable ? (
                <p className="kator-inspector-hint">
                  {ocrWorkerProblemText(ocrReadiness.workerProblem, t)}
                </p>
              ) : (
                <>
                  <Field label={t('transcript.ocr.languageLabel')}>
                    <Input
                      ariaLabel={t('transcript.ocr.languageAria')}
                      placeholder={t('transcript.ocr.languagePlaceholder')}
                      value={ocrLanguage}
                      onValueChange={setOcrLanguage}
                      disabled={disabled || busy !== null}
                    />
                  </Field>
                  <Field
                    label={t('transcript.ocr.areaLabel')}
                    hint={
                      ocrBoundaryActive
                        ? t('transcript.ocr.hint')
                        : t('transcript.ocr.regionBadge', {
                            w: Math.round(ocrRegion.w),
                            h: Math.round(ocrRegion.h),
                          })
                    }
                  >
                    <div className="kator-field-grid">
                      <Button
                        size="sm"
                        variant={ocrBoundaryActive ? 'primary' : 'secondary'}
                        aria-pressed={ocrBoundaryActive}
                        disabled={disabled || busy !== null || sampleBusy}
                        onClick={() => onOcrBoundaryActiveChange?.(!ocrBoundaryActive)}
                      >
                        {ocrBoundaryActive
                          ? t('transcript.ocr.doneAreaBtn')
                          : t('transcript.ocr.setAreaBtn')}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={disabled || busy !== null || sampleBusy}
                        onClick={() => onOcrRegionChange(DEFAULT_OCR_REGION)}
                      >
                        {t('transcript.ocr.resetAreaBtn')}
                      </Button>
                    </div>
                  </Field>
                  <div className="kator-field-grid">
                    <Button
                      size="sm"
                      disabled={disabled || busy !== null || sampleBusy || !assetId}
                      onClick={() => void testSample()}
                    >
                      {sampleBusy
                        ? t('transcript.ocr.testingSample')
                        : t('transcript.ocr.testSampleBtn')}
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={disabled || busy !== null || sampleBusy || !assetId}
                      onClick={() =>
                        void read(
                          {
                            kind: 'ocr',
                            language: ocrLanguage.trim() || undefined,
                            region: ocrRegion,
                          },
                          'ocr',
                        )
                      }
                    >
                      <CaptionsIcon size={16} />
                      {t('transcript.ocr.readBtn')}
                    </Button>
                  </div>
                  {sampleError ? <InlineError>{sampleError}</InlineError> : null}
                  {sampleResult ? (
                    <div className="kator-transcript__ocr-sample" role="status">
                      <span className="kator-section-label">
                        {t('transcript.ocr.sampleTitle', {
                          time: formatClock(sampleResult.atMs / 1000, 1),
                        })}
                      </span>
                      {sampleResult.text ? (
                        <>
                          <span className="kator-transcript__ocr-sample-text">
                            {sampleResult.text}
                          </span>
                          {sampleResult.confidence !== null ? (
                            <span className="kator-muted">
                              {t('transcript.ocr.sampleConfidence', {
                                percent: Math.round(sampleResult.confidence * 100),
                              })}
                            </span>
                          ) : null}
                        </>
                      ) : (
                        <span className="kator-muted">{t('transcript.ocr.sampleEmpty')}</span>
                      )}
                    </div>
                  ) : null}
                </>
              )}
            </fieldset>
          ) : null}

          {captureMethod === 'file' ? (
            <Field hint={t('transcript.fileHint')}>
              <Button
                size="sm"
                variant="primary"
                className="kator-full-btn"
                disabled={disabled || busy !== null || !assetId}
                onClick={() => {
                  setError(null);
                  setPicking(true);
                }}
              >
                <CaptionsIcon size={16} />
                {t('transcript.subtitleFileBtn')}
              </Button>
            </Field>
          ) : null}

          {captureMethod === 'file' && assetId ? (
            <fieldset className="kator-transcript__tracks" disabled={disabled || busy !== null}>
              <legend className="kator-field__label">{t('transcript.tracksInVideo')}</legend>
              {tracks === null ? (
                <p className="kator-inspector-hint" role="status">
                  {t('transcript.lookingForTracks')}
                </p>
              ) : tracks.length === 0 ? (
                <p className="kator-inspector-hint" role="status">
                  {t(tracksFailed ? 'transcript.tracksFailed' : 'transcript.noSubtitleTracks')}
                </p>
              ) : (
                tracks.map((item) => (
                  <label key={item.index} className="kator-transcript__track">
                    <input
                      type="radio"
                      name="subtitle-track"
                      checked={track === item.index}
                      disabled={!item.supported}
                      onChange={() => setTrack(item.index)}
                    />
                    <span>
                      {t('transcript.trackLabel', { index: item.index })}
                      {item.language ? ` · ${item.language}` : ''}
                      {item.default ? ` · ${t('transcript.trackDefault')}` : ''}
                      {item.forced ? ` · ${t('transcript.trackForced')}` : ''}
                    </span>
                    {!item.supported ? (
                      <span className="kator-muted">
                        {item.class === 'bitmap'
                          ? t('transcript.trackBitmap')
                          : t('transcript.trackUnsupported')}
                      </span>
                    ) : null}
                  </label>
                ))
              )}
              {tracks && tracks.length > 0 ? (
                <Button
                  size="sm"
                  disabled={track === null}
                  onClick={() => void read({ kind: 'embedded', streamIndex: track! }, 'track')}
                >
                  {t('transcript.readThisTrack')}
                </Button>
              ) : null}
            </fieldset>
          ) : null}
        </>
      )}
      {busy === 'ocr' || busy === 'asr' || sampleBusy ? (
        <div className="kator-transcript__ocr-progress" role="status" aria-live="polite">
          <Progress
            ariaLabel={
              busy === 'asr' ? 'Speech transcription progress' : t('transcript.ocr.progressAria')
            }
            label={ocrProgressLabel}
            value={sampleBusy || ocrProgress === null ? null : Math.round(ocrProgress * 100)}
          />
          {!sampleBusy ? (
            <div className="kator-transcript__ocr-progress-footer">
              <span className="kator-inspector-hint">{ocrProgressHint}</span>
              {ocrTask && api.cancelTask ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={ocrTask.state === 'cancelling' || cancellingOcr}
                  onClick={() => void cancelOcr()}
                >
                  {ocrTask.state === 'cancelling' || cancellingOcr
                    ? t('transcript.ocr.stopping')
                    : t('transcript.ocr.cancelBtn')}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : busy ? (
        <p className="kator-inspector-hint" role="status">
          {t('transcript.readingSubtitles')}
        </p>
      ) : null}
      {progressUnavailable && <p role="status">Progress unavailable. Retrying automatically…</p>}
      {error && !picking ? <InlineError>{error}</InlineError> : null}

      <Modal
        open={picking}
        onClose={() => {
          if (busy === null) setPicking(false);
        }}
        title={t('transcript.pickerTitle')}
        description={t('transcript.pickerDesc')}
        size="lg"
        className="kator-browser-dialog kator-import-dialog"
        footer={
          <>
            <span className="kator-modal__spacer" role="status">
              {busy ? t('transcript.readingShort') : ''}
            </span>
            <Button
              variant="primary"
              disabled={busy !== null || picked.length === 0 || !shiftOk}
              onClick={() =>
                void read(
                  {
                    kind: 'external-file',
                    path: picked[0]!,
                    language: language.trim() || undefined,
                    offsetMs: shiftMs || undefined,
                  },
                  'file',
                )
              }
            >
              {t('transcript.readSubtitlesBtn')}
            </Button>
          </>
        }
      >
        <FileBrowser
          listFolder={api.listFolder}
          mode="subtitle"
          selected={picked}
          onSelectedChange={setPicked}
          disabled={busy !== null}
        />
        <div className="kator-transcript__options">
          <label className="kator-transcript__field">
            <span className="kator-section-label">{t('transcript.languageOptional')}</span>
            <Input
              ariaLabel={t('transcript.languageAria')}
              placeholder="zh, en, km…"
              value={language}
              onValueChange={setLanguage}
              disabled={busy !== null}
            />
          </label>
          <label className="kator-transcript__field">
            <span className="kator-section-label">{t('transcript.shiftLabel')}</span>
            <Input
              ariaLabel={t('transcript.shiftAria')}
              placeholder="0"
              value={shift}
              onValueChange={setShift}
              disabled={busy !== null}
            />
          </label>
        </div>
        {!shiftOk ? (
          <InlineError>{t('transcript.error.SUBTITLE_OFFSET_INVALID')}</InlineError>
        ) : null}
        {error ? <InlineError>{error}</InlineError> : null}
      </Modal>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

type Filter = 'all' | 'todo' | 'skipped';

function CueRow({
  cueId,
  start,
  end,
  acquired,
  text,
  status,
  edited,
  tag,
  readOnly,
  onText,
  onStatus,
  onReset,
}: {
  readonly cueId: string;
  readonly start: number;
  readonly end: number;
  readonly acquired: string;
  readonly text: string;
  readonly status: CueReviewStatus;
  readonly edited: boolean;
  readonly tag: string | null;
  readonly readOnly: boolean;
  readonly onText: (cueId: string, text: string) => void;
  readonly onStatus: (cueId: string, status: CueReviewStatus) => void;
  readonly onReset: (cueId: string) => void;
}) {
  const { t } = useI18n();
  const language = tag ?? undefined;
  return (
    <li className="kator-transcript__cue" data-status={status}>
      <div className="kator-transcript__cue-head">
        <span className="kator-num kator-muted">
          {formatClock(start, 2)} – {formatClock(end, 2)}
        </span>
        {status !== 'unreviewed' ? (
          <StatusBadge
            tone={status === 'reviewed' ? 'success' : 'neutral'}
            label={
              status === 'reviewed'
                ? t('transcript.cue.reviewedBadge')
                : t('transcript.cue.skippedBadge')
            }
          />
        ) : null}
      </div>
      {edited ? (
        <p className="kator-transcript__original kator-muted" lang={language}>
          <span className="kator-section-label">{t('transcript.cue.asRead')}</span> {acquired}
        </p>
      ) : null}
      <textarea
        key={`${cueId}:${text}`}
        className="kator-input kator-transcript__text"
        aria-label={t('transcript.cue.textAtAria', { time: formatClock(start, 2) })}
        defaultValue={text}
        rows={Math.min(4, Math.max(1, text.split('\n').length))}
        disabled={readOnly}
        lang={edited ? undefined : language}
        onBlur={(event) => {
          if (event.target.value !== text) onText(cueId, event.target.value);
        }}
      />
      <div className="kator-transcript__cue-actions">
        <ToggleButton
          size="sm"
          variant="ghost"
          pressed={status === 'reviewed'}
          disabled={readOnly}
          onPressedChange={(on) => onStatus(cueId, on ? 'reviewed' : 'unreviewed')}
        >
          {t('transcript.cue.reviewedBadge')}
        </ToggleButton>
        <ToggleButton
          size="sm"
          variant="ghost"
          pressed={status === 'rejected'}
          disabled={readOnly}
          onPressedChange={(on) => onStatus(cueId, on ? 'rejected' : 'unreviewed')}
        >
          {t('transcript.cue.skipBtn')}
        </ToggleButton>
        {edited || status !== 'unreviewed' ? (
          <Button size="sm" variant="ghost" disabled={readOnly} onClick={() => onReset(cueId)}>
            {t('transcript.cue.resetBtn')}
          </Button>
        ) : null}
      </div>
    </li>
  );
}

// ---------------------------------------------------------------------------------------------

export interface TranscriptPanelProps extends EngineActions {
  readonly project: WorkspaceProjectView;
  readonly api: TranscriptApi;
  /** True while the project cannot be edited, for example during an agent run. */
  readonly disabled: boolean;
  readonly onSubmitEdit: (plan: PlannedEdit, options?: SubmitEditOptions) => Promise<unknown>;
  /** Switches the right panel to the normal subtitle editor after adding. */
  readonly preferredAssetId?: string | undefined;
  readonly onDubTranscript?: ((clipId: string, transcriptId: string) => void) | undefined;
  readonly onOpenSubtitles?: (() => void) | undefined;
  /** Undo the accepted subtitle edit after adding. */
  readonly onUndo?: (() => void) | undefined;
  /** Changes after local model install/verify/remove, refreshing OCR readiness. */
  readonly modelRevision?: number | undefined;
  /** Shared normalized subtitle region; when absent the panel keeps its own default. */
  readonly ocrRegion?: OcrRegion | undefined;
  readonly onOcrRegionChange?: ((region: OcrRegion) => void) | undefined;
  readonly ocrBoundaryActive?: boolean | undefined;
  readonly onOcrBoundaryActiveChange?: ((active: boolean) => void) | undefined;
  /** Preview playhead in seconds, used to pick the sample frame. */
  readonly previewSeconds?: number | undefined;
}

/**
 * Read a subtitle file or track into a source transcript, review it, and add chosen lines to the
 * subtitles. Reading and reviewing never change the project; adding is one ordinary subtitle edit.
 */
export function TranscriptPanel({
  project,
  api,
  disabled,
  onSubmitEdit,
  onOpenSubtitles,
  preferredAssetId,
  onDubTranscript,
  onUndo,
  modelRevision = 0,
  onRepairWhisper,
  onOpenModels,
  onOpenUpdates,
  ocrRegion: inputOcrRegion,
  onOcrRegionChange,
  ocrBoundaryActive = false,
  onOcrBoundaryActiveChange,
  previewSeconds = 0,
}: TranscriptPanelProps) {
  const [localOcrRegion, setLocalOcrRegion] = useState<OcrRegion>(DEFAULT_OCR_REGION);
  const ocrRegion = inputOcrRegion ?? localOcrRegion;
  const setOcrRegion = onOcrRegionChange ?? setLocalOcrRegion;
  const { locale, t, tPlural } = useI18n();
  const videoAssets = project.media.filter((item) => item.kind !== 'image');
  const firstVideoId =
    (videoAssets.find((item) => item.kind === 'video') ?? videoAssets[0])?.id ?? '';
  const [assetId, setAssetId] = useState(preferredAssetId ?? firstVideoId);
  useEffect(() => {
    if (preferredAssetId) setAssetId(preferredAssetId);
  }, [preferredAssetId]);
  const selectedAssetId = videoAssets.some((item) => item.id === assetId) ? assetId : firstVideoId;
  useEffect(() => {
    if (selectedAssetId !== assetId) setAssetId(selectedAssetId);
  }, [assetId, selectedAssetId]);
  const [list, setList] = useState<readonly TranscriptSummary[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TranscriptSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<{
    readonly transcript: SourceTranscript;
    readonly status: TranscriptStatus;
    readonly review: TranscriptReview;
  } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [inTimelineOnly, setInTimelineOnly] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const filterGroupRef = useRef<HTMLDivElement>(null);
  // Placements the user opted out of; every place the video plays is included by default.
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const [editingPlaces, setEditingPlaces] = useState(false);
  const [applyNotice, setApplyNotice] = useState<string | null>(null);
  const [showAddedActions, setShowAddedActions] = useState(false);
  const [applying, setApplying] = useState(false);
  const applyTokenRef = useRef<object | null>(null);
  useEffect(
    () => () => {
      applyTokenRef.current = null;
    },
    [],
  );
  const mountedRef = useRef(true);
  const projectEpochRef = useRef(0);
  const activeProjectRef = useRef(project.projectId);
  activeProjectRef.current = project.projectId;
  const activeTranscriptRef = useRef(selectedId);
  activeTranscriptRef.current = selectedId;
  const latestSavedReviewRef = useRef(new Map<string, TranscriptReview>());
  const reviewQueueRef = useRef(
    new Map<
      string,
      {
        projectId: string;
        originEpoch: number;
        api: TranscriptApi;
        transcriptId: string;
        running: boolean;
        version: number;
        pending: Array<{ edits: readonly CueReviewEdit[]; originRequest: number }>;
      }
    >(),
  );
  const loadRequest = useRef(0);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      projectEpochRef.current += 1;
      loadRequest.current += 1;
      for (const state of reviewQueueRef.current.values()) {
        state.pending = [];
      }
      reviewQueueRef.current.clear();
      latestSavedReviewRef.current.clear();
    };
  }, []);
  useEffect(() => {
    applyTokenRef.current = null;
    setApplying(false);
    projectEpochRef.current += 1;
    for (const state of reviewQueueRef.current.values()) {
      state.pending = [];
    }
    reviewQueueRef.current.clear();
    latestSavedReviewRef.current.clear();
  }, [project.projectId]);

  const refreshList = useCallback(async () => {
    try {
      setList(await api.list());
      setListError(null);
    } catch (err) {
      setListError(describeTranscriptError(err, locale));
    }
  }, [api, locale]);
  useEffect(() => {
    void refreshList();
  }, [refreshList]);

  async function confirmDelete(): Promise<void> {
    if (!deleteTarget || !api.removeTranscript || deleting) return;
    const target = deleteTarget;
    setDeleting(true);
    setListError(null);
    try {
      const next = await api.removeTranscript(target.transcriptId);
      setList(next);
      setDeleteTarget(null);
      if (selectedId === target.transcriptId) {
        setSelectedId(null);
        setLoaded(null);
      }
    } catch {
      setDeleteTarget(null);
      setListError(t('transcript.deleteFailed'));
    } finally {
      setDeleting(false);
    }
  }

  const load = useCallback(
    async (transcriptId: string) => {
      const originProjectId = activeProjectRef.current;
      const originEpoch = projectEpochRef.current;
      const mine = ++loadRequest.current;
      setLoadError(null);
      try {
        const [one, reviewed] = await Promise.all([
          api.get(transcriptId),
          api.getReview(transcriptId),
        ]);
        if (
          !mountedRef.current ||
          projectEpochRef.current !== originEpoch ||
          activeProjectRef.current !== originProjectId ||
          loadRequest.current !== mine
        ) {
          return;
        }
        const saved = latestSavedReviewRef.current.get(
          reviewQueueKey(originProjectId, one.transcript.transcriptId),
        );
        const freshest =
          saved &&
          saved.baseContentHash === one.transcript.contentHash &&
          saved.version > reviewed.review.version
            ? saved
            : reviewed.review;
        setLoaded((current) =>
          current &&
          current.transcript.transcriptId === one.transcript.transcriptId &&
          current.transcript.contentHash === one.transcript.contentHash &&
          current.review.version > freshest.version
            ? current
            : { transcript: one.transcript, status: one.status, review: freshest },
        );
      } catch (err) {
        if (
          !mountedRef.current ||
          projectEpochRef.current !== originEpoch ||
          activeProjectRef.current !== originProjectId ||
          loadRequest.current !== mine
        ) {
          return;
        }
        setLoaded(null);
        setLoadError(describeTranscriptError(err, locale));
      }
    },
    [api, locale],
  );
  useEffect(() => {
    applyTokenRef.current = null;
    setApplying(false);
    setShown(PAGE);
    setFilter('all');
    setInTimelineOnly(false);
    setExcluded(new Set());
    setEditingPlaces(false);
    setApplyNotice(null);
    setShowAddedActions(false);
    setNotice(null);
    if (selectedId) void load(selectedId);
    else setLoaded(null);
  }, [selectedId, load]);

  const transcript = loaded?.transcript ?? null;
  const status: TranscriptStatus = loaded?.status ?? 'current';
  const readOnly = disabled || status !== 'current';

  const effective = useMemo(
    () => (transcript ? effectiveTranscriptCues(transcript, loaded?.review ?? null) : []),
    [transcript, loaded?.review],
  );

  function coalesceReviewEdits(edits: readonly CueReviewEdit[]): CueReviewEdit[] {
    const byCue = new Map<string, CueReviewEdit>();
    for (const edit of edits) {
      const prev = byCue.get(edit.cueId);
      byCue.set(edit.cueId, prev ? { ...prev, ...edit } : edit);
    }
    return [...byCue.values()];
  }

  function reviewQueueKey(projectId: string, transcriptId: string): string {
    return `${projectId}\0${transcriptId}`;
  }

  function save(edits: readonly CueReviewEdit[]) {
    if (!transcript || !loaded) return;
    const originProjectId = project.projectId;
    const originEpoch = projectEpochRef.current;
    const targetId = transcript.transcriptId;
    const originRequest = loadRequest.current;
    const key = reviewQueueKey(originProjectId, targetId);
    let state = reviewQueueRef.current.get(key);
    if (!state || state.originEpoch !== originEpoch) {
      state = {
        projectId: originProjectId,
        originEpoch,
        api,
        transcriptId: targetId,
        running: false,
        version: loaded.review.version,
        pending: [],
      };
      reviewQueueRef.current.set(key, state);
    }
    state.pending.push({ edits, originRequest });
    if (state.running) return;
    state.running = true;
    setNotice(null);
    void drainReviewQueue(key, state);
  }

  async function drainReviewQueue(
    key: string,
    state: {
      projectId: string;
      originEpoch: number;
      api: TranscriptApi;
      transcriptId: string;
      running: boolean;
      version: number;
      pending: Array<{ edits: readonly CueReviewEdit[]; originRequest: number }>;
    },
  ) {
    const isCurrentProject = () =>
      mountedRef.current &&
      projectEpochRef.current === state.originEpoch &&
      activeProjectRef.current === state.projectId;
    const isCurrentView = () =>
      isCurrentProject() && activeTranscriptRef.current === state.transcriptId;
    try {
      while (state.pending.length > 0) {
        if (!isCurrentProject()) {
          state.pending = [];
          break;
        }
        const taken = state.pending.splice(0);
        const batch = coalesceReviewEdits(taken.flatMap((item) => item.edits));
        const originMatchesView = () =>
          isCurrentView() && taken.some((item) => item.originRequest === loadRequest.current);
        try {
          const out = await state.api.saveReview(state.transcriptId, state.version, batch);
          state.version = out.review.version;
          if (!isCurrentProject()) break;
          const prevSaved = latestSavedReviewRef.current.get(key);
          if (!prevSaved || out.review.version >= prevSaved.version) {
            latestSavedReviewRef.current.set(key, out.review);
          }
          if (isCurrentView()) {
            setLoaded((current) =>
              current &&
              current.transcript.transcriptId === state.transcriptId &&
              out.review.version >= current.review.version
                ? { ...current, review: out.review }
                : current,
            );
          }
        } catch (err) {
          state.pending = [];
          if (originMatchesView()) {
            setNotice(describeTranscriptError(err, locale));
            // A conflict or a changed source: show what is stored now.
            void load(state.transcriptId);
          }
          break;
        }
      }
    } finally {
      state.running = false;
      if (state.pending.length === 0 && reviewQueueRef.current.get(key) === state) {
        reviewQueueRef.current.delete(key);
      }
    }
  }

  const acquiredText = useMemo(
    () => new Map(transcript?.cues.map((cue) => [cue.cueId, cue.text]) ?? []),
    [transcript],
  );
  const onText = useCallback(
    (cueId: string, text: string) =>
      // Back to exactly what was read is a reset, not an edit.
      void save([{ cueId, text: text === acquiredText.get(cueId) ? null : text }]),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [acquiredText, loaded, transcript],
  );
  const onStatus = useCallback(
    (cueId: string, next: CueReviewStatus) => void save([{ cueId, status: next }]),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [loaded, transcript],
  );
  const onReset = useCallback(
    (cueId: string) =>
      void save([{ cueId, text: null, speaker: null, status: 'unreviewed', note: null }]),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [loaded, transcript],
  );

  const placements = useMemo(
    () => (transcript ? transcriptPlacements(project, transcript.asset.assetId) : []),
    [project, transcript],
  );
  const placedCueIds = useMemo(() => {
    if (placements.length === 0) return new Set<string>();
    return new Set(
      effective
        .filter((item) => cueIntersectsPlacements(item.cue.start, item.cue.end, placements))
        .map((item) => item.cue.cueId),
    );
  }, [effective, placements]);
  const scoped = useMemo(
    () =>
      inTimelineOnly ? effective.filter((item) => placedCueIds.has(item.cue.cueId)) : effective,
    [effective, inTimelineOnly, placedCueIds],
  );
  const reviewCounts = useMemo(() => {
    const total = effective.length;
    const reviewed = effective.filter((item) => item.status === 'reviewed').length;
    const skipped = effective.filter((item) => item.status === 'rejected').length;
    return { total, reviewed, skipped };
  }, [effective]);
  const counts = useMemo(() => {
    const total = scoped.length;
    const reviewed = scoped.filter((item) => item.status === 'reviewed').length;
    const skipped = scoped.filter((item) => item.status === 'rejected').length;
    return { total, reviewed, skipped, todo: total - reviewed - skipped };
  }, [scoped]);
  const rows = useMemo(
    () =>
      scoped.filter((item) =>
        filter === 'all'
          ? true
          : filter === 'todo'
            ? item.status === 'unreviewed'
            : item.status === 'rejected',
      ),
    [scoped, filter],
  );

  // ---- adding to the subtitles ------------------------------------------------------------
  const chosenClips = useMemo(
    () =>
      new Set(
        placements
          .map((placement) => placement.clipId)
          .filter((clipId) => placements.length === 1 || !excluded.has(clipId)),
      ),
    [placements, excluded],
  );
  const application = useMemo(
    () =>
      transcript && placements.length > 0
        ? planTranscriptApplication({
            project,
            transcriptId: transcript.transcriptId,
            assetId: transcript.asset.assetId,
            effective,
            chosenClipIds: chosenClips,
            resolutions: {},
          })
        : null,
    [project, transcript, placements, effective, chosenClips],
  );
  const densityWarning = useMemo(() => {
    if (!transcript || transcript.origin.kind !== 'ocr' || transcript.cues.length === 0)
      return null;
    const first = rationalTimeToSeconds(transcript.cues[0]!.start);
    const last = rationalTimeToSeconds(transcript.cues[transcript.cues.length - 1]!.end);
    const media = project.media.find((item) => item.id === transcript.asset.assetId);
    const seconds = Math.max(1, Math.round(media?.durationSeconds ?? last - first));
    const averageDuration =
      transcript.cues.reduce(
        (sum, cue) =>
          sum + Math.max(0, rationalTimeToSeconds(cue.end) - rationalTimeToSeconds(cue.start)),
        0,
      ) / transcript.cues.length;
    return transcript.cues.length / seconds > 2 ||
      (transcript.cues.length >= 30 && averageDuration < 0.5)
      ? { count: transcript.cues.length, seconds }
      : null;
  }, [project.media, transcript]);
  const track = project.tracks.find((item) => item.kind === 'captions');
  const addCount = application?.result.added.length ?? 0;
  const alreadyCount =
    application?.skipped.filter((item) => item.reason === 'already-applied').length ?? 0;
  const blockedBy = application
    ? application.result.unresolved.length > 0
      ? tPlural('transcript.blocked.overlaps', application.result.unresolved.length)
      : application.result.tooMany
        ? t('transcript.blocked.tooMany')
        : application.result.rejected.length > 0
          ? t('transcript.blocked.rejected')
          : null
    : null;

  async function add() {
    if (!application?.result.cues || applyTokenRef.current !== null) return;
    const plan = planAddTranscriptCaptions(project, application.result.cues, addCount);
    if (!plan.ok) {
      setApplyNotice(plan.reason);
      return;
    }
    const op = {};
    applyTokenRef.current = op;
    setApplying(true);
    setApplyNotice(null);
    setShowAddedActions(false);
    try {
      await onSubmitEdit(plan, { waitForCommit: true });
      if (applyTokenRef.current !== op) return;
      const parts = [tPlural('transcript.addedSummary', addCount)];
      if (application.autoFitted > 0) {
        parts.push(tPlural('transcript.addedFitted', application.autoFitted));
      }
      const skipped = application.autoSkipped + application.rejected + application.leftOut.length;
      if (skipped > 0) parts.push(tPlural('transcript.addedSkipped', skipped));
      setApplyNotice(parts.join(' · '));
      setShowAddedActions(true);
    } catch (err) {
      if (applyTokenRef.current !== op) return;
      setApplyNotice(err instanceof Error ? err.message.replace(/^[A-Z_]+:\s*/, '') : String(err));
    } finally {
      if (applyTokenRef.current === op) {
        applyTokenRef.current = null;
        setApplying(false);
      }
    }
  }

  return (
    <div className="kator-transcript">
      <InspectorSection title={t('transcript.section.readSubtitles')} storageKey="Read subtitles">
        <ReadSubtitles
          project={project}
          api={api}
          disabled={disabled}
          assetId={selectedAssetId}
          modelRevision={modelRevision}
          onRepairWhisper={onRepairWhisper}
          onOpenModels={onOpenModels}
          onOpenUpdates={onOpenUpdates}
          ocrRegion={ocrRegion}
          onOcrRegionChange={setOcrRegion}
          ocrBoundaryActive={ocrBoundaryActive}
          onOcrBoundaryActiveChange={onOcrBoundaryActiveChange}
          previewSeconds={previewSeconds}
          onAssetChange={setAssetId}
          onAcquired={(transcriptId) => {
            void refreshList();
            if (transcriptId === selectedId) void load(transcriptId);
            else setSelectedId(transcriptId);
          }}
        />
      </InspectorSection>

      <InspectorSection title={t('transcript.section.transcripts')} storageKey="Transcripts">
        {listError ? <InlineError>{listError}</InlineError> : null}
        {list && list.length === 0 ? (
          <EmptyState title={t('transcript.emptyTitle')} description={t('transcript.emptyDesc')} />
        ) : null}
        {list && list.length > 0 ? (
          <ul className="kator-transcript__list" aria-label={t('transcript.listAria')}>
            {list.map((item) => {
              const labelKey = STATUS_LABEL_KEYS[item.status];
              const label = labelKey ? t(labelKey) : null;
              const media = project.media.find((entry) => entry.id === item.assetId);
              return (
                <li key={item.transcriptId} className="kator-transcript__item-row">
                  <button
                    type="button"
                    className="kator-transcript__item"
                    aria-pressed={selectedId === item.transcriptId}
                    onClick={() => setSelectedId(item.transcriptId)}
                  >
                    <span className="kator-transcript__item-name">{sourceName(item, t)}</span>
                    <span
                      className="kator-muted kator-transcript__item-meta"
                      title={media?.name ?? t('transcript.removedVideo')}
                    >
                      {tPlural('transcript.linesCount', item.cueCount)}
                      {item.language.tag ? ` · ${item.language.tag}` : ''} ·{' '}
                      {media?.name ?? t('transcript.removedVideo')}
                    </span>
                    {label ? <StatusBadge tone="warning" label={label} /> : null}
                  </button>
                  {api.removeTranscript ? (
                    <IconButton
                      size="sm"
                      variant="ghost"
                      aria-label={t('transcript.deleteAria', { source: sourceName(item, t) })}
                      title={t('transcript.deleteBtn')}
                      disabled={disabled || deleting}
                      onClick={() => setDeleteTarget(item)}
                    >
                      <TrashIcon size={16} />
                    </IconButton>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
      </InspectorSection>

      {loadError ? <InlineError>{loadError}</InlineError> : null}

      {transcript ? (
        <>
          <InspectorSection
            title={t('transcript.section.review')}
            storageKey="Review (optional)"
            defaultOpen={false}
          >
            {status !== 'current' ? (
              <Notice tone="warning">
                {status === 'asset-changed' || status === 'asset-missing'
                  ? t('transcript.staleAssetNotice')
                  : t('transcript.staleFileNotice')}
              </Notice>
            ) : null}
            <p className="kator-inspector-hint" role="status">
              {reviewCounts.skipped
                ? t('transcript.reviewProgressSkipped', {
                    reviewed: reviewCounts.reviewed,
                    total: reviewCounts.total,
                    skipped: reviewCounts.skipped,
                  })
                : t('transcript.reviewProgress', {
                    reviewed: reviewCounts.reviewed,
                    total: reviewCounts.total,
                  })}
            </p>
            <div
              ref={filterGroupRef}
              className="kator-script-bar"
              role="group"
              aria-label={t('captions.showLinesAria')}
            >
              {(
                [
                  ['all', t('transcript.filterAll', { count: counts.total })],
                  ['todo', t('transcript.filterTodo', { count: counts.todo })],
                  ['skipped', t('transcript.filterSkipped', { count: counts.skipped })],
                ] as const
              ).map(([id, label]) => (
                <ToggleButton
                  key={id}
                  variant="ghost"
                  pressed={filter === id}
                  onPressedChange={() => {
                    setFilter(id);
                    setShown(PAGE);
                  }}
                >
                  <span>{label}</span>
                </ToggleButton>
              ))}
              <ToggleButton
                variant="ghost"
                data-filter="in-timeline"
                pressed={inTimelineOnly}
                onPressedChange={(next) => {
                  setInTimelineOnly(next);
                  setShown(PAGE);
                }}
              >
                <span>{t('transcript.filterInTimeline', { count: placedCueIds.size })}</span>
              </ToggleButton>
            </div>
            {notice ? <InlineError>{notice}</InlineError> : null}
            <ul className="kator-transcript__cues" aria-label={t('transcript.linesListAria')}>
              {rows.slice(0, shown).map((item) => (
                <CueRow
                  key={item.cue.cueId}
                  cueId={item.cue.cueId}
                  start={rationalTimeToSeconds(item.cue.start)}
                  end={rationalTimeToSeconds(item.cue.end)}
                  acquired={acquiredText.get(item.cue.cueId) ?? ''}
                  text={item.cue.text}
                  status={item.status}
                  edited={item.edited}
                  tag={transcript.language.tag}
                  readOnly={readOnly}
                  onText={onText}
                  onStatus={onStatus}
                  onReset={onReset}
                />
              ))}
            </ul>
            {rows.length > shown ? (
              <Button size="sm" variant="ghost" onClick={() => setShown(shown + PAGE)}>
                {t('transcript.showMore', {
                  shown: Math.min(PAGE, rows.length - shown),
                  remaining: rows.length - shown,
                })}
              </Button>
            ) : null}
            {rows.length === 0 ? (
              <div className="kator-transcript__row" role="status">
                <p className="kator-inspector-hint">
                  {inTimelineOnly && placements.length === 0
                    ? t('transcript.nothingOnTimeline')
                    : inTimelineOnly && placedCueIds.size === 0
                      ? t('transcript.nothingInPlacedClips')
                      : t('transcript.nothingHere')}
                </p>
                {inTimelineOnly ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setInTimelineOnly(false);
                      setFilter('all');
                      setShown(PAGE);
                      filterGroupRef.current
                        ?.querySelector<HTMLButtonElement>('[data-filter="in-timeline"]')
                        ?.focus();
                    }}
                  >
                    {t('transcript.showAllLines')}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </InspectorSection>

          <InspectorSection
            title={t('transcript.section.addToSubtitles')}
            storageKey="Add to subtitles"
          >
            {status !== 'current' ? (
              <p className="kator-inspector-hint">{t('transcript.readAgainToAdd')}</p>
            ) : placements.length === 0 ? (
              <p className="kator-inspector-hint">{t('transcript.putVideoOnTimeline')}</p>
            ) : (
              <>
                {onDubTranscript && chosenClips.size === 1 && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={disabled || applying}
                    onClick={() => {
                      const id = [...chosenClips][0];
                      const queueState = reviewQueueRef.current.get(
                        reviewQueueKey(project.projectId, transcript.transcriptId),
                      );
                      if (
                        id &&
                        (!queueState ||
                          queueState.originEpoch !== projectEpochRef.current ||
                          !queueState.running)
                      ) {
                        onDubTranscript(id, transcript.transcriptId);
                      }
                    }}
                  >
                    {t('transcript.dub')}
                  </Button>
                )}
                {densityWarning ? (
                  <Notice tone="warning">
                    {t('transcript.ocr.densityWarning', {
                      count: densityWarning.count,
                      seconds: densityWarning.seconds,
                    })}
                  </Notice>
                ) : null}
                {placements.length > 1 && !showAddedActions ? (
                  <div className="kator-transcript__places">
                    <span className="kator-inspector-hint">
                      {chosenClips.size === placements.length
                        ? t('transcript.placesAll', { count: placements.length })
                        : t('transcript.placesSome', {
                            count: chosenClips.size,
                            total: placements.length,
                          })}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-expanded={editingPlaces}
                      onClick={() => setEditingPlaces((open) => !open)}
                    >
                      {editingPlaces ? t('transcript.placesDone') : t('transcript.placesChange')}
                    </Button>
                  </div>
                ) : null}
                {placements.length > 1 && !showAddedActions && editingPlaces ? (
                  <fieldset className="kator-transcript__tracks">
                    <legend className="kator-field__label">{t('transcript.whereItPlays')}</legend>
                    {placements.map((placement) => (
                      <label key={placement.clipId} className="kator-transcript__track">
                        <input
                          type="checkbox"
                          checked={chosenClips.has(placement.clipId)}
                          onChange={(event) => {
                            const next = new Set(excluded);
                            if (event.target.checked) next.delete(placement.clipId);
                            else next.add(placement.clipId);
                            setExcluded(next);
                          }}
                        />
                        <span>
                          {t('transcript.placementFrom', {
                            label: placement.label,
                            time: formatClock(placement.startSeconds, 1),
                          })}
                        </span>
                      </label>
                    ))}
                  </fieldset>
                ) : null}
                {application && !showAddedActions && chosenClips.size === 0 ? (
                  <p className="kator-inspector-hint" role="status">
                    {t('transcript.choosePlacement')}
                  </p>
                ) : null}
                {application &&
                !showAddedActions &&
                !applying &&
                addCount === 0 &&
                alreadyCount > 0 ? (
                  <p className="kator-inspector-hint" role="status">
                    {t('transcript.allAlreadyAdded', { count: alreadyCount })}
                  </p>
                ) : null}
                {application &&
                !showAddedActions &&
                chosenClips.size > 0 &&
                (applying || !(addCount === 0 && alreadyCount > 0)) ? (
                  <>
                    {!applying ? (
                      <p className="kator-inspector-hint" role="status">
                        {tPlural('transcript.summaryAdd', addCount)}
                        {application.skipped.some((item) => item.reason === 'outside-clips')
                          ? ` · ${t('transcript.summaryOutside', {
                              count: application.skipped.filter(
                                (item) => item.reason === 'outside-clips',
                              ).length,
                            })}`
                          : ''}
                        {application.skipped.some((item) => item.reason === 'already-applied')
                          ? ` · ${t('transcript.summaryAlready', {
                              count: application.skipped.filter(
                                (item) => item.reason === 'already-applied',
                              ).length,
                            })}`
                          : ''}
                        {application.autoFitted
                          ? ` · ${tPlural('transcript.summaryFitted', application.autoFitted)}`
                          : ''}
                        {application.autoSkipped
                          ? ` · ${tPlural('transcript.summaryAutoSkipped', application.autoSkipped)}`
                          : ''}
                        {application.rejected
                          ? ` · ${t('transcript.summarySkipped', { count: application.rejected })}`
                          : ''}
                      </p>
                    ) : null}
                    {!applyNotice && application.leftOut.length > 0 ? (
                      <Notice tone="warning">
                        {tPlural('transcript.leftOut', application.leftOut.length)}
                      </Notice>
                    ) : null}
                    {application.result.rejected.length > 0 ? (
                      <InlineError>{t('transcript.rejectedDetail')}</InlineError>
                    ) : null}
                    {application.result.tooMany ? (
                      <InlineError>{t('transcript.tooManyDetail')}</InlineError>
                    ) : null}
                    {track?.locked ? (
                      <p className="kator-inspector-hint">{t('transcript.unlockTrackFirst')}</p>
                    ) : null}
                    <div className="kator-transcript__row">
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={
                          disabled ||
                          applying ||
                          Boolean(track?.locked) ||
                          addCount === 0 ||
                          blockedBy !== null
                        }
                        onClick={() => void add()}
                      >
                        {addCount === 0
                          ? t('transcript.section.addToSubtitles')
                          : tPlural('transcript.addCountBtn', addCount)}
                      </Button>
                      {blockedBy ? <span className="kator-muted">{blockedBy}</span> : null}
                    </div>
                  </>
                ) : null}
              </>
            )}
            {applyNotice && !showAddedActions ? (
              <Notice tone="warning">{applyNotice}</Notice>
            ) : null}
            {applyNotice && showAddedActions ? (
              <div className="kator-transcript__added" role="status">
                <span className="kator-transcript__added-text">
                  <CheckIcon size={16} />
                  {applyNotice}
                </span>
                {onOpenSubtitles || onUndo ? (
                  <div className="kator-transcript__added-actions">
                    {onOpenSubtitles ? (
                      <Button size="sm" variant="secondary" onClick={onOpenSubtitles}>
                        {t('transcript.openSubtitlesBtn')}
                      </Button>
                    ) : null}
                    {onUndo ? (
                      <Button size="sm" variant="ghost" onClick={onUndo}>
                        {t('transcript.undoAddBtn')}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}
          </InspectorSection>
        </>
      ) : null}

      {deleteTarget ? (
        <Modal
          open
          onClose={() => {
            if (!deleting) setDeleteTarget(null);
          }}
          title={t('transcript.deleteTitle')}
          description={t('transcript.deleteDesc')}
          size="sm"
          footer={
            <>
              <Button variant="ghost" disabled={deleting} onClick={() => setDeleteTarget(null)}>
                {t('common.cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={deleting}
                data-agent-confirm="Deletes the saved transcript and its review corrections from this computer"
                onClick={() => void confirmDelete()}
              >
                {deleting ? t('transcript.deleting') : t('transcript.deleteConfirmBtn')}
              </Button>
            </>
          }
        >
          <p className="kator-inspector-hint">{sourceName(deleteTarget, t)}</p>
        </Modal>
      ) : null}
    </div>
  );
}
