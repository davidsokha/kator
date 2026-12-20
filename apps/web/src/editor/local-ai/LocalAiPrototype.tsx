import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioWaveformIcon,
  CaptionsIcon,
  CheckIcon,
  DotsThreeIcon,
  DownloadIcon,
  FileTextIcon,
  FilmIcon,
  FolderOpenIcon,
  GearIcon,
  GitCompareIcon,
  KatorMark,
  LayoutGridIcon,
  ListIcon,
  MicrophoneIcon,
  PanelLeftIcon,
  RedoIcon,
  SlidersIcon,
  UndoIcon,
} from '../../ui/icons.js';
import {
  Button,
  Chip,
  ContextMenuGroup,
  ContextMenuTrigger,
  DropdownMenu,
  EmptyState,
  IconButton,
  Modal,
  Notice,
  Popover,
  Progress,
  SearchField,
  Segmented,
  StatusBadge,
  Tabs,
  type ContextMenuEntry,
  type TabItem,
} from '../../ui/primitives.js';
import { AudioInspector, type SeparationComponent, type SeparationMix } from './AudioInspector.js';
import {
  completeVoiceTask,
  INITIAL_CHARACTERS,
  INITIAL_LINES,
  INITIAL_MODELS,
  referenceGateReason,
  SCENES,
  TIMELINE_DURATION,
  voiceModelGateReason,
  type Character,
  type DialogueLine,
  type GenerationStatus,
  type HardwarePreference,
  type LocalModel,
  type PrototypeScene,
  type PrototypeTask,
  type VoiceLineTarget,
} from './data.js';
import { DialogueView } from './DialogueView.js';
import { useNarrowLayout } from './responsive.js';
import { InstallDialog } from './InstallDialog.js';
import { LocalAiSettings } from './LocalAiSettings.js';
import { PreviewStage, type OcrRegion, type PreviewMode } from './PreviewStage.js';
import {
  TranscriptPanelMock,
  type SampleState,
  type SpeechProfile,
  type TranscriptSource,
} from './TranscriptPanelMock.js';
import {
  TimelinePanelMock,
  type AudioComponentId,
  type AudioMixState,
} from './TimelinePanelMock.js';
import { TranslationModal } from './TranslationModal.js';
import './local-ai.css';

export interface LocalAiPrototypeProps {
  readonly initialScene?: PrototypeScene | undefined;
}

type RightTab = 'inspector' | 'captions' | 'transcript' | 'review';

const RIGHT_TABS: readonly TabItem<RightTab>[] = [
  {
    id: 'inspector',
    label: 'Inspector',
    panelId: 'la-panel-inspector',
    icon: <SlidersIcon size={14} />,
  },
  {
    id: 'captions',
    label: 'Subtitles',
    panelId: 'la-panel-captions',
    icon: <CaptionsIcon size={14} />,
  },
  {
    id: 'transcript',
    label: 'Transcript',
    panelId: 'la-panel-transcript',
    icon: <FileTextIcon size={14} />,
  },
  { id: 'review', label: 'Review', panelId: 'la-panel-review', icon: <GitCompareIcon size={14} /> },
];

const DEFAULT_OCR_REGION: OcrRegion = { x: 29, y: 75, w: 42, h: 19 };

const DEFAULT_MIX: SeparationMix = {
  dialogue: { volume: 1, muted: false, solo: false },
  music: { volume: 1, muted: false, solo: false },
};

const DEFAULT_AUDIO_MIX: AudioMixState = {
  A1: { muted: false, solo: false },
  A2: { muted: false, solo: false },
  A3: { muted: false, solo: false },
};

interface MediaItem {
  readonly id: string;
  readonly name: string;
  readonly kind: 'video' | 'audio';
  readonly meta: string;
  readonly status: string;
  readonly statusTone: 'success' | 'info' | 'neutral';
}

const MEDIA_ITEMS: readonly MediaItem[] = [
  {
    id: 'media-episode',
    name: 'episode-03.mkv',
    kind: 'video',
    meta: '24:18 · 1080p · 30 fps',
    status: 'Ready',
    statusTone: 'success',
  },
  {
    id: 'media-music',
    name: 'harbour_theme.wav',
    kind: 'audio',
    meta: '01:42 · 48 kHz',
    status: 'Ready',
    statusTone: 'success',
  },
  {
    id: 'media-ref',
    name: 'mei_reference.wav',
    kind: 'audio',
    meta: '00:04 · project reference',
    status: 'Authorized',
    statusTone: 'info',
  },
];

interface SceneView {
  readonly rightTab: RightTab;
  readonly previewMode: PreviewMode;
  readonly selectedLineId: string;
  readonly selectedCharacterId: string;
  readonly selectedClipId: string | null;
  readonly playhead: number;
}

function viewDefaultsFor(scene: Exclude<PrototypeScene, 'settings'>): SceneView {
  switch (scene) {
    case 'media':
      return {
        rightTab: 'transcript',
        previewMode: 'original',
        selectedLineId: 'line-1',
        selectedCharacterId: 'mei',
        selectedClipId: null,
        playhead: 12.8,
      };
    case 'dialogue':
      return {
        rightTab: 'captions',
        previewMode: 'dubbed',
        selectedLineId: 'line-1',
        selectedCharacterId: 'mei',
        selectedClipId: null,
        playhead: 12.4,
      };
    case 'audio':
      return {
        rightTab: 'inspector',
        previewMode: 'original',
        selectedLineId: 'line-1',
        selectedCharacterId: 'mei',
        selectedClipId: 'clip-v1',
        playhead: 12.8,
      };
    case 'voices':
      return {
        rightTab: 'captions',
        previewMode: 'dubbed',
        selectedLineId: 'line-2',
        selectedCharacterId: 'chen',
        selectedClipId: null,
        playhead: 15.2,
      };
  }
}

function taskDetailFor(task: PrototypeTask, progress: number): string {
  switch (task.kind) {
    case 'ocr':
      if (task.title === 'Reading subtitle file') {
        return progress < 0.6 ? 'Matching timecodes' : 'Preparing lines for review';
      }
      return progress < 0.35
        ? 'Scanning frames for subtitle text'
        : progress < 0.8
          ? `Reading frame ${String(Math.round(progress * 640))} of 640`
          : 'Cleaning up subtitle lines';
    case 'transcribe':
      return progress < 0.55 ? 'Listening to speech' : 'Grouping lines and speakers';
    case 'separate':
      return progress < 0.7
        ? 'Separating speech from music and effects'
        : 'Rendering separated audio';
    case 'voices': {
      const total = task.lineTargets?.length ?? 1;
      return `${String(Math.min(total, Math.max(1, Math.ceil(progress * total))))} of ${String(total)} lines`;
    }
    case 'install':
      return progress < 0.7
        ? `Downloading · ${String(Math.round(progress * 100))}%`
        : 'Verifying SHA-256';
  }
}

function defaultForScene(scene: PrototypeScene): Exclude<PrototypeScene, 'settings'> {
  return scene === 'settings' ? 'media' : scene;
}

/**
 * Development-only interactive prototype for the Local AI UX plan.
 *
 * It renders the editor's real tokens and shared primitives over representative, synthetic data.
 * No provider, worker, model or file is touched: tasks progress on a local timer so the
 * interaction states can be reviewed before the native workers are connected.
 */
export function LocalAiPrototype({ initialScene = 'media' }: LocalAiPrototypeProps) {
  const startScene = defaultForScene(initialScene);
  const startView = viewDefaultsFor(startScene);
  const narrowLayout = useNarrowLayout();

  const [scene, setScene] = useState<PrototypeScene>(initialScene);
  const [settingsOpen, setSettingsOpen] = useState(initialScene === 'settings');
  const editorSceneRef = useRef<Exclude<PrototypeScene, 'settings'>>(startScene);
  const [rightTab, setRightTab] = useState<RightTab>(startView.rightTab);
  const [leftOpen, setLeftOpen] = useState(!narrowLayout);

  useEffect(() => {
    setLeftOpen(!narrowLayout);
  }, [narrowLayout]);

  const [characters, setCharacters] = useState<Character[]>(() => [...INITIAL_CHARACTERS]);
  const [lines, setLines] = useState<DialogueLine[]>(() => [...INITIAL_LINES]);
  const [selectedLineId, setSelectedLineId] = useState<string | null>(startView.selectedLineId);
  const [selectedCharacterId, setSelectedCharacterId] = useState<string | null>(
    startView.selectedCharacterId,
  );
  const [selectedClipId, setSelectedClipId] = useState<string | null>(startView.selectedClipId);
  const [playhead, setPlayhead] = useState(startView.playhead);
  const [isPlaying, setIsPlaying] = useState(false);
  const [previewingLineId, setPreviewingLineId] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState<PreviewMode>(startView.previewMode);

  const [playingVoiceId, setPlayingVoiceId] = useState<string | null>(null);

  const [models, setModels] = useState<LocalModel[]>(() => [...INITIAL_MODELS]);
  const [hardware, setHardware] = useState<HardwarePreference>('auto');
  const [threadLimit, setThreadLimit] = useState(4);

  const [selectedMediaId, setSelectedMediaId] = useState('media-episode');
  const [mediaSearch, setMediaSearch] = useState('');
  const [mediaView, setMediaView] = useState<'grid' | 'list'>('grid');
  const [mediaNotice, setMediaNotice] = useState<string | null>(null);

  const [ocrSource, setOcrSource] = useState<TranscriptSource>('burned');
  const [speechProfile, setSpeechProfile] = useState<SpeechProfile>('fast');
  const [identifySpeakers, setIdentifySpeakers] = useState(true);
  const [language, setLanguage] = useState('auto');
  const [ocrRegion, setOcrRegion] = useState<OcrRegion>(DEFAULT_OCR_REGION);
  const [sampleState, setSampleState] = useState<SampleState>('idle');
  const [transcriptNotice, setTranscriptNotice] = useState<string | null>(null);
  const [transcriptError, setTranscriptError] = useState<string | null>(null);
  const [transcriptHasDraft, setTranscriptHasDraft] = useState(true);

  const [separationDone, setSeparationDone] = useState(true);
  const [separationApplied, setSeparationApplied] = useState(false);
  const [mix, setMix] = useState<SeparationMix>(DEFAULT_MIX);
  const [previewComponent, setPreviewComponent] = useState<SeparationComponent | null>(null);
  const [audioMix, setAudioMix] = useState<AudioMixState>(DEFAULT_AUDIO_MIX);

  const [tasks, setTasks] = useState<PrototypeTask[]>([]);
  const tasksRef = useRef<PrototypeTask[]>([]);
  const taskSeqRef = useRef(0);
  const [tasksOpen, setTasksOpen] = useState(false);

  const [contextInstallTargetId, setContextInstallTargetId] = useState<string | null>(null);
  const pendingContinueRef = useRef<{
    readonly kind: 'transcribe' | 'ocr';
    readonly title: string;
    readonly identifySpeakers?: boolean;
    readonly speakerAssignments?: Readonly<Record<string, string | null>>;
  } | null>(null);
  const [translationOpen, setTranslationOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exported, setExported] = useState(false);

  const charactersRef = useRef(characters);
  charactersRef.current = characters;
  const linesRef = useRef(lines);
  linesRef.current = lines;
  const modelsRef = useRef(models);
  modelsRef.current = models;

  const sampleTimerRef = useRef<number | null>(null);

  useEffect(() => {
    document.title = 'Local AI prototype — Kator';
    return () => {
      document.title = 'Kator — Phase 0 Workspace';
    };
  }, []);

  const activeLine = useMemo(
    () => lines.find((line) => playhead >= line.start && playhead <= line.end) ?? null,
    [lines, playhead],
  );

  const activeTasks = tasks;
  const generatingLineIds = useMemo(() => {
    const next = new Set<string>();
    for (const task of tasks) {
      if (task.status === 'running' && task.kind === 'voices' && task.lineTargets) {
        for (const target of task.lineTargets) next.add(target.lineId);
      }
    }
    return next;
  }, [tasks]);
  const transcriptTask =
    tasks.find(
      (task) =>
        (task.kind === 'ocr' || task.kind === 'transcribe') &&
        (task.status === 'running' || task.status === 'queued'),
    ) ?? null;
  const transcriptBusy = transcriptTask !== null;
  const transcriptProgress = transcriptTask?.status === 'running' ? transcriptTask.progress : null;
  const separationTask = tasks.find((task) => task.kind === 'separate') ?? null;
  const separationBusy = separationTask !== null;
  const separationProgress = separationTask?.status === 'running' ? separationTask.progress : null;
  const activeModelIds = useMemo(
    () =>
      new Set(
        tasks
          .filter((task) => task.kind === 'install' && task.modelId)
          .map((task) => task.modelId!),
      ),
    [tasks],
  );
  const contextualInstallModel = contextInstallTargetId
    ? (models.find((model) => model.id === contextInstallTargetId) ?? null)
    : null;

  const fastInstalled = models.find((model) => model.id === 'asr-fast')?.installed ?? false;
  const accurateInstalled = models.find((model) => model.id === 'asr-accurate')?.installed ?? false;
  const voiceModelGate = useMemo(() => voiceModelGateReason(models), [models]);

  const showOcrRegion =
    scene === 'media' && rightTab === 'transcript' && ocrSource === 'burned' && !settingsOpen;

  // ---- Playback -------------------------------------------------------------------------------

  useEffect(() => {
    if (!isPlaying) return undefined;
    const timer = window.setInterval(() => {
      setPlayhead((previous) => Math.min(TIMELINE_DURATION, previous + 0.1));
    }, 100);
    return () => window.clearInterval(timer);
  }, [isPlaying]);

  useEffect(() => {
    if (!isPlaying) return;
    if (previewingLineId) {
      const line = lines.find((item) => item.id === previewingLineId);
      if (!line) {
        setPreviewingLineId(null);
        return;
      }
      if (playhead >= line.end - 0.001) {
        setIsPlaying(false);
        setPreviewingLineId(null);
        setPlayhead(line.start);
      }
    } else if (playhead >= TIMELINE_DURATION) {
      setIsPlaying(false);
      setPlayhead(TIMELINE_DURATION);
    }
  }, [playhead, isPlaying, previewingLineId, lines]);

  useEffect(() => {
    if (!playingVoiceId) return undefined;
    const timer = window.setTimeout(() => setPlayingVoiceId(null), 1800);
    return () => window.clearTimeout(timer);
  }, [playingVoiceId]);

  useEffect(
    () => () => {
      if (sampleTimerRef.current !== null) window.clearTimeout(sampleTimerRef.current);
    },
    [],
  );

  // ---- Background tasks -----------------------------------------------------------------------

  function updateTasks(next: PrototypeTask[]) {
    tasksRef.current = next;
    setTasks(next);
  }

  function addTask(
    input: Omit<PrototypeTask, 'id' | 'status' | 'progress' | 'detail'> & {
      readonly progress?: number | null;
      readonly detail?: string;
    },
  ): string {
    const id = `task-${String(++taskSeqRef.current)}`;
    const active = tasksRef.current.some(
      (task) => task.status === 'running' || task.status === 'queued',
    );
    const task: PrototypeTask = {
      ...input,
      id,
      status: active ? 'queued' : 'running',
      progress: input.progress ?? 0,
      detail: input.detail ?? 'Starting…',
    };
    updateTasks([...tasksRef.current, task]);
    return id;
  }

  function cancelTask(id: string) {
    const task = tasksRef.current.find((item) => item.id === id);
    if (!task) return;
    let next = tasksRef.current.filter((item) => item.id !== id && item.dependsOn !== id);
    if (!next.some((item) => item.status === 'running')) {
      const queuedIndex = next.findIndex((item) => item.status === 'queued');
      if (queuedIndex >= 0) {
        next = next.map((item, index) =>
          index === queuedIndex ? { ...item, status: 'running' as const } : item,
        );
      }
    }
    updateTasks(next);
  }

  function applyCompletedTask(task: PrototypeTask) {
    switch (task.kind) {
      case 'install': {
        if (task.modelId) {
          setModels((previous) =>
            previous.map((model) =>
              model.id === task.modelId
                ? { ...model, installed: true, state: 'installed' as const }
                : model,
            ),
          );
        }
        break;
      }
      case 'ocr': {
        setTranscriptHasDraft(true);
        setTranscriptNotice(
          task.title === 'Reading subtitle file'
            ? '8 lines read from episode-03.zh.srt. Review them in Dialogue.'
            : '8 lines added from burned-in subtitles. Review them in Dialogue.',
        );
        break;
      }
      case 'transcribe': {
        setTranscriptHasDraft(true);
        if (task.identifySpeakers === false) {
          setLines((previous) =>
            previous.map((line) => ({
              ...line,
              characterId: null,
              generation: 'missing-voice' as const,
            })),
          );
          setSelectedCharacterId(null);
          setTranscriptNotice(
            'Draft transcript ready · 8 lines · speakers not identified. Assign characters before generating voices.',
          );
        } else {
          if (task.speakerAssignments) {
            const assignments = task.speakerAssignments;
            setLines((previous) =>
              previous.map((line) => {
                if (!(line.id in assignments)) return line;
                const characterId = assignments[line.id] ?? null;
                const character = charactersRef.current.find((item) => item.id === characterId);
                const voiceId = character?.voiceId ?? null;
                let generation: GenerationStatus;
                if (!voiceId) {
                  generation = 'missing-voice';
                } else if (
                  line.generated &&
                  line.generated.voiceId === voiceId &&
                  line.generated.text === line.translated
                ) {
                  generation = line.id === 'line-5' ? 'too-long' : 'ready';
                } else {
                  generation = 'changed';
                }
                return { ...line, characterId, generation };
              }),
            );
          }
          setTranscriptNotice(
            'Draft transcript ready · 8 lines · 3 speakers grouped. Review labels and timing before dubbing.',
          );
        }
        break;
      }
      case 'separate': {
        setSeparationDone(true);
        break;
      }
      case 'voices': {
        if (!task.lineTargets) break;
        setLines((previous) =>
          completeVoiceTask(previous, task.lineTargets ?? [], charactersRef.current),
        );
        break;
      }
    }
  }

  const applyCompletedTaskRef = useRef(applyCompletedTask);
  applyCompletedTaskRef.current = applyCompletedTask;

  useEffect(() => {
    const timer = window.setInterval(() => {
      let list = [...tasksRef.current];
      if (list.length === 0) return;
      let runningIndex = list.findIndex((task) => task.status === 'running');
      if (runningIndex === -1) {
        const queuedIndex = list.findIndex((task) => task.status === 'queued');
        if (queuedIndex === -1) return;
        const queued = list[queuedIndex]!;
        list[queuedIndex] = { ...queued, status: 'running', progress: queued.progress ?? 0 };
        runningIndex = queuedIndex;
      }
      const running = list[runningIndex]!;
      const step =
        running.kind === 'voices'
          ? 0.12
          : running.kind === 'install'
            ? 0.07
            : running.kind === 'separate'
              ? 0.05
              : running.kind === 'transcribe'
                ? 0.05
                : 0.055;
      const nextProgress = Math.min(1, (running.progress ?? 0) + step);
      if (nextProgress >= 1) {
        list = list.filter((task) => task.id !== running.id);
        updateTasks(list);
        applyCompletedTaskRef.current(running);
      } else {
        list[runningIndex] = {
          ...running,
          progress: nextProgress,
          detail: taskDetailFor(running, nextProgress),
        };
        updateTasks(list);
      }
    }, 220);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (tasks.length === 0 && tasksOpen) setTasksOpen(false);
  }, [tasks.length, tasksOpen]);

  // Rows say "Generating…" while a generation task is running through the derived set above;
  // no line is published until the whole task completes, so cancelling leaves earlier audio intact.

  // ---- Navigation -----------------------------------------------------------------------------

  function stopPlayback() {
    setIsPlaying(false);
    setPreviewingLineId(null);
  }

  function goToScene(next: PrototypeScene) {
    stopPlayback();
    setTasksOpen(false);
    setExportOpen(false);
    setTranslationOpen(false);
    if (next === 'settings') {
      if (scene !== 'settings') editorSceneRef.current = scene;
      setScene('settings');
      setSettingsOpen(true);
      return;
    }
    editorSceneRef.current = next;
    setScene(next);
    setSettingsOpen(false);
    const view = viewDefaultsFor(next);
    setRightTab(view.rightTab);
    setPreviewMode(view.previewMode);
    setSelectedLineId(view.selectedLineId);
    setSelectedCharacterId(view.selectedCharacterId);
    setSelectedClipId(view.selectedClipId);
    setPlayhead(view.playhead);
    if (next === 'media') {
      setOcrSource('burned');
      setSampleState('idle');
      setTranscriptError(null);
      setTranscriptNotice(null);
    }
  }

  function openSettings() {
    if (scene !== 'settings') editorSceneRef.current = scene;
    setScene('settings');
    setSettingsOpen(true);
  }

  function closeSettings() {
    setSettingsOpen(false);
    setScene(editorSceneRef.current);
  }

  function handleRightTab(tab: RightTab) {
    if (tab === 'review') {
      setRightTab('review');
      return;
    }
    if (tab === 'transcript') {
      if (scene === 'media') setRightTab('transcript');
      else goToScene('media');
      return;
    }
    if (tab === 'captions') {
      if (scene === 'dialogue' || scene === 'voices') {
        setRightTab('captions');
      } else {
        goToScene('dialogue');
      }
      return;
    }
    if (scene === 'audio') setRightTab('inspector');
    else goToScene('audio');
  }

  function resetPrototype() {
    if (sampleTimerRef.current !== null) window.clearTimeout(sampleTimerRef.current);
    stopPlayback();
    setCharacters([...INITIAL_CHARACTERS]);
    setLines([...INITIAL_LINES]);
    setModels([...INITIAL_MODELS]);
    setHardware('auto');
    setThreadLimit(4);
    setSelectedLineId('line-1');
    setSelectedCharacterId('mei');
    setSelectedClipId(null);
    setPlayhead(12.8);
    setPreviewMode('original');
    setPlayingVoiceId(null);
    setScene('media');
    editorSceneRef.current = 'media';
    setSettingsOpen(false);
    setContextInstallTargetId(null);
    pendingContinueRef.current = null;
    setRightTab('transcript');
    setLeftOpen(!narrowLayout);
    setSelectedMediaId('media-episode');
    setMediaSearch('');
    setMediaView('grid');
    setMediaNotice(null);
    setOcrSource('burned');
    setSpeechProfile('fast');
    setIdentifySpeakers(true);
    setLanguage('auto');
    setOcrRegion(DEFAULT_OCR_REGION);
    setSampleState('idle');
    setTranscriptNotice(null);
    setTranscriptError(null);
    setTranscriptHasDraft(true);
    setSeparationDone(true);
    setSeparationApplied(false);
    setMix(DEFAULT_MIX);
    setPreviewComponent(null);
    setAudioMix(DEFAULT_AUDIO_MIX);
    taskSeqRef.current = 0;
    updateTasks([]);
    setTasksOpen(false);
    setTranslationOpen(false);
    setExportOpen(false);
    setExported(false);
  }

  // ---- Selection and playback controls --------------------------------------------------------

  function handleSeek(seconds: number) {
    setPlayhead(Math.min(TIMELINE_DURATION, Math.max(0, seconds)));
    setPreviewingLineId(null);
  }

  function handleSelectLine(lineId: string) {
    const line = linesRef.current.find((item) => item.id === lineId);
    if (!line) return;
    stopPlayback();
    setSelectedLineId(lineId);
    if (line.characterId) setSelectedCharacterId(line.characterId);
    setSelectedClipId(null);
    setPlayhead(line.start);
    if (rightTab === 'captions') setPreviewMode('dubbed');
  }

  function handlePreviewLine(lineId: string) {
    const line = linesRef.current.find((item) => item.id === lineId);
    if (!line) return;
    if (previewingLineId === lineId && isPlaying) {
      setIsPlaying(false);
      setPreviewingLineId(null);
      return;
    }
    setSelectedLineId(lineId);
    if (line.characterId) setSelectedCharacterId(line.characterId);
    setSelectedClipId(null);
    setPlayhead(line.start);
    setPreviewingLineId(lineId);
    setPreviewMode('dubbed');
    setIsPlaying(true);
  }

  function handleTogglePlay() {
    if (isPlaying) {
      setIsPlaying(false);
      setPreviewingLineId(null);
      return;
    }
    setPreviewingLineId(null);
    if (playhead >= TIMELINE_DURATION - 0.001) setPlayhead(0);
    setIsPlaying(true);
  }

  function handleStepFrame() {
    stopPlayback();
    setPlayhead((previous) => Math.min(TIMELINE_DURATION, previous + 1 / 30));
  }

  // ---- Transcript actions ---------------------------------------------------------------------

  function downloadModel(
    modelId: string,
    continueWith?: {
      readonly kind: 'transcribe' | 'ocr';
      readonly title: string;
      readonly identifySpeakers?: boolean;
      readonly speakerAssignments?: Readonly<Record<string, string | null>>;
    },
  ) {
    const model = modelsRef.current.find((item) => item.id === modelId);
    if (!model || model.installed) return;
    const installTaskId = addTask({
      kind: 'install',
      title: `Installing ${model.model}`,
      detail: 'Downloading and verifying…',
      progress: 0,
      modelId,
    });
    if (continueWith) {
      addTask({
        kind: continueWith.kind,
        title: continueWith.title,
        detail: 'Waiting for model…',
        progress: 0,
        dependsOn: installTaskId,
        identifySpeakers: continueWith.identifySpeakers,
        speakerAssignments: continueWith.speakerAssignments,
      });
    }
  }

  function handleTestSample() {
    if (sampleTimerRef.current !== null) window.clearTimeout(sampleTimerRef.current);
    setSampleState('running');
    sampleTimerRef.current = window.setTimeout(() => {
      setSampleState('done');
      sampleTimerRef.current = null;
    }, 900);
  }

  function handleExtract() {
    if (transcriptBusy) return;
    setTranscriptError(null);
    setTranscriptNotice(null);
    if (ocrSource === 'burned') {
      const ocrModel = modelsRef.current.find((model) => model.id === 'ocr');
      if (!ocrModel?.installed) {
        pendingContinueRef.current = { kind: 'ocr', title: 'Reading subtitles' };
        setContextInstallTargetId('ocr');
        return;
      }
      addTask({
        kind: 'ocr',
        title: 'Reading subtitles',
        detail: 'Scanning frames for subtitle text',
        progress: 0,
      });
      return;
    }
    if (ocrSource === 'speech') {
      const modelId = speechProfile === 'fast' ? 'asr-fast' : 'asr-accurate';
      const model = modelsRef.current.find((item) => item.id === modelId);
      if (!model) return;
      const title =
        speechProfile === 'fast'
          ? 'Creating fast draft transcript'
          : 'Creating accurate draft transcript';
      const speakerAssignments = Object.fromEntries(
        linesRef.current.map((line) => [line.id, line.characterId]),
      );
      if (!model.installed) {
        pendingContinueRef.current = {
          kind: 'transcribe',
          title,
          identifySpeakers,
          speakerAssignments,
        };
        setContextInstallTargetId(modelId);
        return;
      }
      addTask({
        kind: 'transcribe',
        title,
        detail: 'Listening to speech',
        progress: 0,
        identifySpeakers,
        speakerAssignments,
      });
    }
  }

  function handleReadSubtitleFile() {
    if (transcriptBusy) return;
    setTranscriptError(null);
    setTranscriptNotice(null);
    addTask({
      kind: 'ocr',
      title: 'Reading subtitle file',
      detail: 'Matching timecodes',
      progress: 0,
    });
  }

  function handleSourceChange(next: TranscriptSource) {
    setOcrSource(next);
    setSampleState('idle');
    setTranscriptError(null);
  }

  // ---- Dialogue editing -----------------------------------------------------------------------

  function voiceOfCharacter(characterId: string | null): string | null {
    if (!characterId) return null;
    return charactersRef.current.find((item) => item.id === characterId)?.voiceId ?? null;
  }

  function handleChangeLine(
    lineId: string,
    patch: { readonly original?: string; readonly translated?: string },
  ) {
    setLines((previous) =>
      previous.map((line) => {
        if (line.id !== lineId) return line;
        const next = { ...line, ...patch };
        const voiceId = voiceOfCharacter(next.characterId);
        let generation: GenerationStatus = line.generation;
        let review = line.review;
        if (
          patch.original !== undefined &&
          patch.original !== line.original &&
          patch.translated === undefined
        ) {
          // The translation may no longer match the new original line. Keep the accepted audio
          // and generation state; only translation review is flagged.
          review = 'needs-review';
        }
        if (patch.translated !== undefined && patch.translated !== line.translated) {
          if (patch.translated.trim() === '') {
            generation = line.generated ? 'changed' : line.generation;
          } else if (!voiceId) {
            generation = 'missing-voice';
          } else {
            generation = 'changed';
          }
        }
        return { ...next, generation, review };
      }),
    );
  }

  function handleChangeReferenceAuthorized(characterId: string, authorized: boolean) {
    setCharacters((previous) =>
      previous.map((character) =>
        character.id === characterId && character.reference
          ? { ...character, reference: { ...character.reference, authorized } }
          : character,
      ),
    );
  }

  function handleMarkReviewed(lineId: string) {
    setLines((previous) =>
      previous.map((line) =>
        line.id === lineId && line.translated.trim() !== ''
          ? { ...line, review: 'current' as const }
          : line,
      ),
    );
  }

  function handleChangeCharacterName(characterId: string, name: string) {
    setCharacters((previous) =>
      previous.map((character) =>
        character.id === characterId ? { ...character, name } : character,
      ),
    );
  }

  function handleChangeCharacterVoice(characterId: string, voiceId: string | null) {
    const previousCharacter = charactersRef.current.find(
      (character) => character.id === characterId,
    );
    if (!previousCharacter || previousCharacter.voiceId === voiceId) return;
    setCharacters((previous) =>
      previous.map((character) =>
        character.id === characterId ? { ...character, voiceId } : character,
      ),
    );
    setLines((previous) =>
      previous.map((line) => {
        if (line.characterId !== characterId) return line;
        if (!voiceId) return { ...line, generation: 'missing-voice' as const };
        if (line.generated) {
          const matches =
            line.generated.voiceId === voiceId && line.generated.text === line.translated;
          return {
            ...line,
            generation: matches
              ? line.generation === 'too-long'
                ? ('too-long' as const)
                : ('ready' as const)
              : ('changed' as const),
          };
        }
        return { ...line, generation: 'changed' as const };
      }),
    );
  }

  function handleMergeCharacter(sourceId: string, targetId: string) {
    const target = charactersRef.current.find((character) => character.id === targetId);
    if (!target) return;
    setCharacters((previous) => previous.filter((character) => character.id !== sourceId));
    setSelectedCharacterId(targetId);
    setLines((previous) =>
      previous.map((line) => {
        if (line.characterId !== sourceId) return line;
        const next = { ...line, characterId: targetId };
        if (!target.voiceId) {
          return { ...next, generation: 'missing-voice' as const };
        }
        if (
          line.generated &&
          line.generated.voiceId === target.voiceId &&
          line.generated.text === line.translated
        ) {
          return next;
        }
        return { ...next, generation: 'changed' as const };
      }),
    );
  }

  function handlePreviewVoice(characterId: string) {
    const character = charactersRef.current.find((item) => item.id === characterId);
    if (!character?.voiceId) return;
    setPlayingVoiceId((previous) => (previous === characterId ? null : characterId));
  }

  function startVoiceTask(candidateLines: readonly DialogueLine[]) {
    if (tasksRef.current.some((task) => task.kind === 'voices')) return;
    if (voiceModelGateReason(modelsRef.current)) return;
    const targets: VoiceLineTarget[] = [];
    for (const line of candidateLines) {
      if (line.translated.trim() === '') continue;
      const character = charactersRef.current.find((item) => item.id === line.characterId);
      const voiceId = character?.voiceId;
      if (!character || !voiceId) continue;
      if (referenceGateReason(character)) return;
      targets.push({
        lineId: line.id,
        text: line.translated,
        voiceId,
        status: line.id === 'line-5' ? 'too-long' : 'ready',
      });
    }
    if (targets.length === 0) return;
    addTask({
      kind: 'voices',
      title: 'Generating Khmer voices',
      detail: `0 of ${String(targets.length)} lines`,
      progress: 0,
      lineTargets: targets,
    });
  }

  function handleGenerateSelected() {
    if (!selectedLineId) return;
    const line = linesRef.current.find((item) => item.id === selectedLineId);
    if (line) startVoiceTask([line]);
  }

  function handleGenerateMissing() {
    const candidates = linesRef.current.filter(
      (line) =>
        line.generated === null &&
        line.generation !== 'missing-voice' &&
        line.translated.trim() !== '' &&
        voiceOfCharacter(line.characterId),
    );
    startVoiceTask(candidates);
  }

  function handleRegenerateChanged() {
    const candidates = linesRef.current.filter(
      (line) =>
        line.generated !== null &&
        line.generation === 'changed' &&
        voiceOfCharacter(line.characterId),
    );
    startVoiceTask(candidates);
  }

  function handleGenerateCharacter(characterId: string) {
    const character = charactersRef.current.find((item) => item.id === characterId);
    if (!character?.voiceId) return;
    const candidates = linesRef.current.filter(
      (line) =>
        line.characterId === characterId &&
        line.generation !== 'ready' &&
        line.translated.trim() !== '',
    );
    startVoiceTask(candidates);
  }

  // ---- Separation controls --------------------------------------------------------------------

  function handleSeparate() {
    if (tasksRef.current.some((task) => task.kind === 'separate')) return;
    setSeparationDone(false);
    addTask({
      kind: 'separate',
      title: 'Separating dialogue',
      detail: 'Separating speech from music and effects',
      progress: 0,
    });
  }

  function handleMixChange(
    component: SeparationComponent,
    patch: Partial<SeparationMix[SeparationComponent]>,
  ) {
    setMix((previous) => ({
      ...previous,
      [component]: { ...previous[component], ...patch },
    }));
  }

  function handleAddSeparation() {
    setSeparationApplied(true);
    setAudioMix((previous) => ({
      ...previous,
      A1: { muted: true, solo: false },
    }));
    setMix((previous) => ({
      ...previous,
      dialogue: { ...previous.dialogue, muted: true, solo: false },
      music: { ...previous.music, solo: false },
    }));
    setPreviewComponent(null);
  }

  function handleRestoreOriginal() {
    setSeparationApplied(false);
    setAudioMix((previous) => ({
      ...previous,
      A1: { muted: false, solo: false },
    }));
    setMix((previous) => ({
      ...previous,
      dialogue: { ...previous.dialogue, muted: false, solo: false },
      music: { ...previous.music, solo: false },
    }));
    setPreviewComponent(null);
  }

  function handleToggleMute(track: AudioComponentId) {
    if (track === 'A1' && separationApplied) return;
    setAudioMix((previous) => ({
      ...previous,
      [track]: { ...previous[track], muted: !previous[track].muted, solo: false },
    }));
  }

  function handleToggleSolo(track: AudioComponentId) {
    if (track === 'A1' && separationApplied) return;
    setAudioMix((previous) => ({
      ...previous,
      [track]: { ...previous[track], solo: !previous[track].solo },
    }));
  }

  // ---- Media menu -----------------------------------------------------------------------------

  function mediaActions(mediaId: string): readonly ContextMenuEntry[] {
    const item = MEDIA_ITEMS.find((media) => media.id === mediaId);
    if (!item) return [];
    if (item.kind === 'video') {
      return [
        {
          id: 'extract',
          label: 'Extract subtitles',
          icon: <CaptionsIcon size={14} />,
          onSelect: () => {
            setSelectedMediaId(mediaId);
            goToScene('media');
            setOcrSource('burned');
          },
        },
        {
          id: 'transcribe',
          label: 'Transcribe speech',
          icon: <MicrophoneIcon size={14} />,
          onSelect: () => {
            setSelectedMediaId(mediaId);
            goToScene('media');
            setOcrSource('speech');
          },
        },
        {
          id: 'speakers',
          label: 'Identify speakers · already grouped',
          disabled: true,
          onSelect: () => {},
        },
        {
          id: 'separate',
          label: 'Separate dialogue',
          icon: <AudioWaveformIcon size={14} />,
          onSelect: () => {
            setSelectedMediaId(mediaId);
            goToScene('audio');
          },
        },
      ];
    }
    if (mediaId === 'media-music') {
      return [
        {
          id: 'transcribe',
          label: 'Transcribe speech',
          icon: <MicrophoneIcon size={14} />,
          onSelect: () => {
            setSelectedMediaId(mediaId);
            goToScene('media');
            setOcrSource('speech');
          },
        },
      ];
    }
    return [];
  }

  const filteredMedia = MEDIA_ITEMS.filter((item) =>
    item.name.toLowerCase().includes(mediaSearch.trim().toLowerCase()),
  );
  const generatedTakes = lines.filter((line) => line.generated !== null).length;
  const rightMode =
    rightTab === 'captions' ? 'wide' : rightTab === 'transcript' ? 'transcript' : 'standard';

  return (
    <div className="kator-la-prototype" data-scene={scene} data-right-mode={rightMode}>
      <div className="kator-la-protostrip" aria-label="Prototype scenes">
        <div className="kator-la-protostrip__brand">
          <Chip variant="caption" tone="gray">
            Design prototype
          </Chip>
          <span className="kator-la-protostrip__note">Local AI · illustrative data</span>
        </div>
        <nav className="kator-la-protostrip__scenes" aria-label="Mockup scenes">
          {SCENES.map((item) => (
            <button
              key={item.id}
              type="button"
              className="kator-la-scene-tab"
              aria-current={scene === item.id ? 'page' : undefined}
              onClick={() => goToScene(item.id)}
            >
              <span className="kator-la-scene-tab__number kator-num">{item.number}</span>
              <span>{item.shortLabel}</span>
            </button>
          ))}
        </nav>
        <Button size="sm" variant="ghost" onClick={resetPrototype}>
          Reset
        </Button>
      </div>

      <div className="kator-la-app">
        <header className="kator-la-header">
          <div className="kator-la-header__left">
            <IconButton
              variant="ghost"
              size="sm"
              aria-label={leftOpen ? 'Hide sidebar' : 'Show sidebar'}
              title={leftOpen ? 'Hide sidebar' : 'Show sidebar'}
              onClick={() => setLeftOpen((open) => !open)}
            >
              <PanelLeftIcon size={18} />
            </IconButton>
            <IconButton variant="ghost" size="sm" disabled aria-label="Undo" title="Undo (Ctrl+Z)">
              <UndoIcon size={18} />
            </IconButton>
            <IconButton
              variant="ghost"
              size="sm"
              disabled
              aria-label="Redo"
              title="Redo (Ctrl+Shift+Z)"
            >
              <RedoIcon size={18} />
            </IconButton>
            <div className="kator-la-header__brand">
              <KatorMark size={20} />
              <span>Kator</span>
            </div>
          </div>
          <div className="kator-la-header__center">
            <div className="kator-la-project" title="Project details in the prototype">
              <span className="kator-la-project__name">The Quiet Harbour · Ep. 03</span>
              <span className="kator-la-project__rev kator-num">24</span>
            </div>
            <span className="kator-la-save" role="status">
              <CheckIcon size={14} />
              Saved
            </span>
          </div>
          <div className="kator-la-header__right">
            {activeTasks.length > 0 ? (
              <Popover
                id="kator-la-tasks-popover"
                open={tasksOpen}
                onOpenChange={setTasksOpen}
                triggerLabel={
                  <>
                    <AudioWaveformIcon size={14} />
                    <span>
                      Processing · {activeTasks.length}{' '}
                      {activeTasks.length === 1 ? 'task' : 'tasks'}
                    </span>
                  </>
                }
                triggerAriaLabel={`Background tasks, ${String(activeTasks.length)} active`}
                triggerTitle="Show background tasks"
                triggerClassName="kator-la-task-trigger"
                ariaLabel="Background tasks"
                width={340}
                side="bottom"
                align="center"
              >
                <div className="kator-la-tasks">
                  <div className="kator-la-tasks__head">
                    <strong>Background tasks</strong>
                    <span className="kator-muted">Editing stays available</span>
                  </div>
                  <ul className="kator-la-tasks__list">
                    {activeTasks.map((task) => (
                      <li key={task.id} className="kator-la-task">
                        {task.status === 'running' ? (
                          <>
                            <Progress
                              ariaLabel={task.title}
                              label={task.title}
                              value={
                                task.progress === null ? null : Math.round(task.progress * 100)
                              }
                            />
                            <div className="kator-la-task__foot">
                              <span className="kator-muted">{task.detail}</span>
                              <Button
                                size="sm"
                                variant="ghost"
                                aria-label={`Cancel ${task.title}`}
                                onClick={() => cancelTask(task.id)}
                              >
                                Cancel
                              </Button>
                            </div>
                          </>
                        ) : (
                          <div className="kator-la-task__foot">
                            <span>
                              <strong>{task.title}</strong>{' '}
                              <span className="kator-muted">
                                · Queued
                                {task.dependsOn ? ' · waiting for model download' : ''}
                              </span>
                            </span>
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`Cancel ${task.title}`}
                              onClick={() => cancelTask(task.id)}
                            >
                              Cancel
                            </Button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              </Popover>
            ) : null}
            <IconButton
              variant="ghost"
              size="sm"
              aria-label="Settings"
              title="Settings (Ctrl+,)"
              onClick={openSettings}
            >
              <GearIcon size={18} />
            </IconButton>
            {exported ? <StatusBadge tone="success" label="Exported" /> : null}
            <Button variant="export" size="sm" onClick={() => setExportOpen(true)}>
              <DownloadIcon size={18} />
              Export
            </Button>
          </div>
        </header>

        <div className="kator-la-main" data-left-open={leftOpen ? 'true' : 'false'}>
          {leftOpen ? (
            <aside className="kator-la-left" aria-label="Media panel">
              <div className="kator-la-left__head">
                <div className="kator-la-left__title">
                  <h2>Media</h2>
                  <span className="kator-muted">{MEDIA_ITEMS.length}</span>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label="Import media"
                  title="Import media"
                  onClick={() =>
                    setMediaNotice(
                      'Import is unchanged in Kator; this prototype keeps three sample items loaded.',
                    )
                  }
                >
                  <FolderOpenIcon size={16} />
                  Import
                </Button>
              </div>
              <div className="kator-la-left__tools">
                <SearchField
                  size="sm"
                  ariaLabel="Search media"
                  placeholder="Search media…"
                  value={mediaSearch}
                  onValueChange={setMediaSearch}
                />
                <Segmented
                  ariaLabel="Media view"
                  size="md"
                  fit="content"
                  value={mediaView}
                  options={[
                    {
                      value: 'grid',
                      label: '',
                      ariaLabel: 'Grid view',
                      title: 'Display media items as grid',
                      icon: <LayoutGridIcon size={16} />,
                    },
                    {
                      value: 'list',
                      label: '',
                      ariaLabel: 'List view',
                      title: 'Display media items as list',
                      icon: <ListIcon size={16} />,
                    },
                  ]}
                  onChange={setMediaView}
                />
              </div>
              {mediaNotice ? <Notice tone="info">{mediaNotice}</Notice> : null}
              <ContextMenuGroup<string> items={(payload) => (payload ? mediaActions(payload) : [])}>
                <ul className="kator-la-media-list" data-view={mediaView} aria-label="Media items">
                  {filteredMedia.map((item) => {
                    const actions = mediaActions(item.id);
                    const selected = selectedMediaId === item.id;
                    const KindIcon =
                      item.kind === 'video'
                        ? FilmIcon
                        : item.id === 'media-ref'
                          ? MicrophoneIcon
                          : AudioWaveformIcon;
                    return (
                      <li key={item.id}>
                        <ContextMenuTrigger payload={item.id} className="kator-la-media__trigger">
                          <div
                            className="kator-la-media"
                            data-selected={selected ? 'true' : undefined}
                            data-kind={item.kind}
                          >
                            <button
                              type="button"
                              className="kator-la-media__select"
                              aria-pressed={selected}
                              onClick={() => setSelectedMediaId(item.id)}
                            >
                              <span className="kator-la-media__thumb">
                                <KindIcon size={22} />
                              </span>
                              <span className="kator-la-media__copy">
                                <span className="kator-la-media__name">{item.name}</span>
                                <span className="kator-la-media__meta">{item.meta}</span>
                                <StatusBadge tone={item.statusTone} label={item.status} />
                              </span>
                            </button>
                            {actions.length > 0 ? (
                              <DropdownMenu
                                triggerLabel={<DotsThreeIcon size={16} />}
                                ariaLabel={`Actions for ${item.name}`}
                                title="Processing actions"
                                size="sm"
                                variant="ghost"
                                align="end"
                                items={actions}
                                triggerClassName="kator-la-media__menu"
                              />
                            ) : null}
                          </div>
                        </ContextMenuTrigger>
                      </li>
                    );
                  })}
                </ul>
              </ContextMenuGroup>
              {filteredMedia.length === 0 ? (
                <p className="kator-la-hint">No media matches this search.</p>
              ) : null}

              {separationDone || generatedTakes > 0 ? (
                <div className="kator-la-media__generated">
                  <span className="kator-section-label">Generated</span>
                  <ul>
                    {separationDone ? (
                      <li>
                        <button type="button" onClick={() => goToScene('audio')}>
                          <AudioWaveformIcon size={14} />
                          <span className="kator-la-media__generated-name">Separated stems</span>
                          <StatusBadge
                            tone={separationApplied ? 'success' : 'info'}
                            label={separationApplied ? 'On timeline' : 'Preview'}
                          />
                        </button>
                      </li>
                    ) : null}
                    {generatedTakes > 0 ? (
                      <li>
                        <button type="button" onClick={() => goToScene('voices')}>
                          <MicrophoneIcon size={14} />
                          <span className="kator-la-media__generated-name">
                            Khmer dialogue takes
                          </span>
                          <span className="kator-num kator-muted">{generatedTakes}</span>
                        </button>
                      </li>
                    ) : null}
                  </ul>
                </div>
              ) : null}
            </aside>
          ) : null}

          <main className="kator-la-center" aria-label="Editor workspace">
            <PreviewStage
              playhead={playhead}
              duration={TIMELINE_DURATION}
              isPlaying={isPlaying}
              previewMode={previewMode}
              activeLine={activeLine}
              selectedLineId={selectedLineId}
              showOcrRegion={showOcrRegion}
              ocrRegion={ocrRegion}
              sceneLabel={scene}
              onTogglePlay={handleTogglePlay}
              onSeek={handleSeek}
              onStepFrame={handleStepFrame}
              onModeChange={setPreviewMode}
              onOcrRegionChange={setOcrRegion}
            />
            <TimelinePanelMock
              lines={lines}
              characters={characters}
              playhead={playhead}
              selectedLineId={selectedLineId}
              selectedClipId={selectedClipId}
              separationApplied={separationApplied}
              audioMix={audioMix}
              onSeek={handleSeek}
              onSelectLine={handleSelectLine}
              onSelectClip={(clipId) => {
                setSelectedClipId(clipId);
                stopPlayback();
              }}
              onToggleMute={handleToggleMute}
              onToggleSolo={handleToggleSolo}
            />
          </main>

          <aside className="kator-la-right" aria-label="Contextual panel">
            <div className="kator-la-right__bar">
              <Tabs
                items={RIGHT_TABS}
                activeId={rightTab}
                onSelect={handleRightTab}
                ariaLabel="Inspector, subtitles, transcript and review tabs"
              />
            </div>
            <div className="kator-la-right__body">
              {rightTab === 'transcript' ? (
                <TranscriptPanelMock
                  source={ocrSource}
                  onSourceChange={handleSourceChange}
                  speechProfile={speechProfile}
                  onSpeechProfileChange={setSpeechProfile}
                  identifySpeakers={identifySpeakers}
                  onIdentifySpeakersChange={setIdentifySpeakers}
                  language={language}
                  onLanguageChange={setLanguage}
                  sampleState={sampleState}
                  onTestSample={handleTestSample}
                  ocrRegion={ocrRegion}
                  onResetOcrRegion={() => setOcrRegion(DEFAULT_OCR_REGION)}
                  busy={transcriptBusy}
                  busyLabel={
                    transcriptTask
                      ? transcriptTask.status === 'queued'
                        ? 'Waiting for model download'
                        : transcriptTask.title
                      : 'Reading subtitles'
                  }
                  progress={transcriptProgress}
                  notice={transcriptNotice}
                  error={transcriptError}
                  fastInstalled={fastInstalled}
                  accurateInstalled={accurateInstalled}
                  onExtract={handleExtract}
                  onReadSubtitleFile={handleReadSubtitleFile}
                  onOpenDialogue={() => goToScene('dialogue')}
                  onOpenLocalAiSettings={openSettings}
                  hasDraft={transcriptHasDraft}
                />
              ) : null}

              {rightTab === 'captions' ? (
                <DialogueView
                  key={scene}
                  lines={lines}
                  characters={characters}
                  selectedLineId={selectedLineId}
                  selectedCharacterId={selectedCharacterId}
                  previewingLineId={isPlaying ? previewingLineId : null}
                  playingVoiceId={playingVoiceId}
                  generatingLineIds={generatingLineIds}
                  voiceModelGate={voiceModelGate}
                  onSelectLine={handleSelectLine}
                  onPreviewLine={handlePreviewLine}
                  onChangeLine={handleChangeLine}
                  onChangeCharacterName={handleChangeCharacterName}
                  onChangeCharacterVoice={handleChangeCharacterVoice}
                  onMergeCharacter={handleMergeCharacter}
                  onSelectCharacter={(characterId) => setSelectedCharacterId(characterId)}
                  onPreviewVoice={handlePreviewVoice}
                  onGenerateSelected={handleGenerateSelected}
                  onGenerateMissing={handleGenerateMissing}
                  onRegenerateChanged={handleRegenerateChanged}
                  onGenerateCharacter={handleGenerateCharacter}
                  onOpenTranslation={() => setTranslationOpen(true)}
                  onMarkReviewed={handleMarkReviewed}
                  onChangeReferenceAuthorized={handleChangeReferenceAuthorized}
                />
              ) : null}

              {rightTab === 'inspector' ? (
                <AudioInspector
                  separationDone={separationDone}
                  separationApplied={separationApplied}
                  separationBusy={separationBusy}
                  separationProgress={separationProgress}
                  mix={mix}
                  previewComponent={previewComponent}
                  onSeparate={handleSeparate}
                  onMixChange={handleMixChange}
                  onPreviewComponent={(component) =>
                    setPreviewComponent((previous) => (previous === component ? null : component))
                  }
                  onAddToTimeline={handleAddSeparation}
                  onRestoreOriginal={handleRestoreOriginal}
                  clipId="clip-episode-03"
                />
              ) : null}

              {rightTab === 'review' ? (
                <div className="kator-la-review-empty">
                  <EmptyState
                    title="No pending proposals"
                    description="Staged agent proposals appear here with revision, clip diffs and lock conflicts before apply."
                  />
                </div>
              ) : null}
            </div>
          </aside>
        </div>
      </div>

      <LocalAiSettings
        open={settingsOpen}
        onClose={closeSettings}
        models={models}
        hardware={hardware}
        onHardwareChange={setHardware}
        threadLimit={threadLimit}
        onThreadLimitChange={setThreadLimit}
        activeModelIds={activeModelIds}
        onDownloadModel={(modelId) => downloadModel(modelId)}
        onImportModel={(modelId) => downloadModel(modelId)}
        onRemoveModel={(modelId) =>
          setModels((previous) =>
            previous.map((model) =>
              model.id === modelId
                ? model.id === 'tts-standard'
                  ? { ...model, installed: false }
                  : { ...model, installed: false, state: 'available' as const }
                : model,
            ),
          )
        }
      />

      <InstallDialog
        model={contextualInstallModel}
        onClose={() => {
          setContextInstallTargetId(null);
          pendingContinueRef.current = null;
        }}
        onDownload={(modelId) => {
          const continuation = pendingContinueRef.current;
          pendingContinueRef.current = null;
          setContextInstallTargetId(null);
          downloadModel(modelId, continuation ?? undefined);
        }}
      />

      <TranslationModal
        open={translationOpen}
        lineCount={lines.length}
        onClose={() => setTranslationOpen(false)}
      />

      <Modal
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        title="Export reel"
        description="One MP4 made from the original files. Subtitle and audio settings follow the current timeline."
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={() => setExportOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setExportOpen(false);
                setExported(true);
              }}
            >
              <DownloadIcon size={16} />
              Export MP4
            </Button>
          </>
        }
      >
        <dl className="kator-kv-list kator-la-export-summary">
          <dt>Range</dt>
          <dd>Whole timeline · 00:38.00</dd>
          <dt>Subtitles</dt>
          <dd>Khmer · burned in</dd>
          <dt>Audio</dt>
          <dd>
            {separationApplied
              ? 'Music & effects + Khmer dialogue · original soundtrack muted'
              : 'Original soundtrack + Khmer dialogue lines that are ready'}
          </dd>
          <dt>Output</dt>
          <dd>Subtitled reel · MP4</dd>
        </dl>
        <p className="kator-la-hint">
          This prototype records the finished state only; the real export writes a file and keeps
          progress in the header.
        </p>
      </Modal>
    </div>
  );
}
