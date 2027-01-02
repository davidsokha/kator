import type { KatorErrorCode, PHASE_0_PROJECT_SCHEMA_VERSION, RationalTime } from './index.js';

export const PROVIDER_KINDS = ['mock', 'codex', 'claude', 'opencode', 'antigravity'] as const;

export type ProviderKind = (typeof PROVIDER_KINDS)[number];

/** One reasoning level a provider model accepts, as reported by the provider or its catalog. */
export interface ProviderReasoningOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
}

/** One model a provider can run, with the reasoning levels it actually supports. */
export interface ProviderModelOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly isDefault?: boolean;
  /** Set when the model can hear, and Kator can send it sound. */
  readonly hearsAudio?: boolean;
  readonly defaultReasoningEffort?: string;
  readonly reasoningEfforts: readonly ProviderReasoningOption[];
}

/** Reported model choices for one available provider; never a guessed or fabricated list. */
export interface ProviderCatalogEntry {
  readonly provider: ProviderKind;
  readonly models: readonly ProviderModelOption[];
}

export type EditActor = 'human' | 'agent';

/** `superseded`: the agent replaced it with a later proposal before the user decided. */
export type ProposalStatus =
  'draft' | 'invalid' | 'reviewable' | 'applied' | 'rejected' | 'stale' | 'superseded';

export type AgentSessionStatus =
  'idle' | 'running' | 'awaiting_permission' | 'completed' | 'failed' | 'cancelled' | 'interrupted';

export type SessionContinuityMode = 'event_replay' | 'provider_resumed';

/**
 * `free_text` is any words placed and styled freely, and `shape` a drawn box, circle, line or
 * arrow; the others are fixed designs.
 */
export type TemplateId = 'editorial_title' | 'lower_third' | 'callout' | 'free_text' | 'shape';

/** One step of a declarative mannequin motion sequence. */
export interface MotionSequenceMoveSpec {
  readonly moveId: string;
  readonly speed?: number | undefined;
  readonly pauseAfterMs?: number | undefined;
}

/** A declarative motion sequence before Core validates and normalizes it. */
export interface MotionSequenceSpec {
  readonly packId: string;
  readonly background?: string | undefined;
  readonly moves: readonly MotionSequenceMoveSpec[];
}

/** The sequence data stored on its baked picture clip in `film.html`. */
export interface ClipMotionSequence {
  readonly sequenceId: string;
  readonly sequence: MotionSequenceSpec;
}

export type SafeScalar = string | number | boolean;

/** Tracks a person or agent can add. `captions` holds timed caption cues and nothing else. */
export type AddableTrackKind = 'video' | 'audio' | 'overlay' | 'captions';

/**
 * How a visual clip sits in the stage. `fit` shows the whole picture, `fill` covers the stage and
 * crops what falls outside. `zoom` multiplies that size; `x`/`y` move the picture's centre, as a
 * fraction of the stage's width and height. `crop` hides edges and leaves the rest where it is.
 * `angle` turns the picture clockwise around the centre it has without the crop, in degrees. A title
 * takes all but `crop`, which it does around its own middle, and ignores `mode`.
 */
export interface ClipFraming {
  readonly mode: 'fit' | 'fill';
  readonly zoom: number;
  readonly x: number;
  readonly y: number;
  /** Absent when the picture is upright. */
  readonly angle?: number | undefined;
  /** Absent when nothing is cropped. */
  readonly crop?: ClipCrop | undefined;
}

/**
 * Framing as an edit sends it. The editor always sends all of it. When an agent leaves out the crop
 * or the angle, the clip keeps the one it has; `crop: null` and `angle: 0` remove them.
 */
export interface ClipFramingEdit extends Omit<ClipFraming, 'crop'> {
  readonly crop?: ClipCrop | null | undefined;
}

/** Parts hidden at each edge, as fractions of the picture as it is shown before `angle`. */
export interface ClipCrop {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

/**
 * A rectangle that covers part of the source picture, such as burned-in subtitles. Coordinates
 * are fractions of the displayed (orientation-corrected) source, so a mask stays on the same
 * part of the footage however the clip is reframed.
 */
export interface ClipMask {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly mode: 'blur' | 'solid';
}

/**
 * The one shape a clip's picture is seen through: its mask. Places and sizes are fractions of the
 * picture as it is shown (turned and flipped, before its crop), so the shape moves with it. A title
 * counts as a picture as large as the stage.
 */
export interface ClipShape {
  readonly kind: 'rectangle' | 'ellipse' | 'text';
  /** The shape's middle: 0.5, 0.5 is the middle of the picture. */
  readonly x: number;
  readonly y: number;
  /** Fraction of the picture's width. For a text, the width of its longest line. */
  readonly width: number;
  /** Fraction of the picture's height. Absent makes a square or a circle. Not for a text. */
  readonly height?: number | undefined;
  /** Degrees clockwise. */
  readonly angle?: number | undefined;
  /** How round a rectangle's corners are, 0-100. */
  readonly round?: number | undefined;
  /** How soft the edge is, 0-100. */
  readonly feather?: number | undefined;
  /** Hides what is inside the shape instead of what is outside it. */
  readonly invert?: boolean | undefined;
  /** How much of what the shape hides shows after all, 0-100. At 100 the whole picture is seen. */
  readonly open?: number | undefined;
  readonly text?: string | undefined;
  readonly font?: 'sans' | 'serif' | 'display' | 'editorial' | undefined;
  readonly weight?: 'regular' | 'bold' | 'heavy' | undefined;
}

export type CaptionPreset =
  | 'outline'
  | 'box'
  | 'cinema'
  | 'cream_pill'
  | 'amber_pill'
  | 'glow_hook'
  | 'noir_strip'
  | 'cobalt_pill';

/** One style for a whole caption track. Sizes and positions are percentages of the stage. */
export interface CaptionStyle {
  readonly preset: CaptionPreset;
  /** Text size as a percentage of the stage's short side. */
  readonly size: number;
  /** Distance from the stage's bottom edge to the bottom of the caption, as % of its height. */
  readonly bottom: number;
  /** Text colour, RRGGBB. */
  readonly color: string;
}

/** A caption's text and its half-open [startMs, endMs) time on the timeline. */
export interface CaptionCue {
  readonly clipId: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
  /** Only the inactive subtitle version is stored alongside the displayed text. */
  readonly originalText?: string | undefined;
  readonly translatedText?: string | undefined;
  /** Who says the line. A working note for the script; it is never drawn on the picture. */
  readonly speaker?: string | undefined;
}

/**
 * How a picture is turned and coloured. The source is rotated clockwise, then flipped. `opacity` is
 * 0-100 %; brightness, contrast and saturation run from -100 to 100, where 0 changes nothing.
 */
export interface ClipLook {
  readonly rotate: 0 | 90 | 180 | 270;
  readonly flipX: boolean;
  readonly flipY: boolean;
  readonly opacity: number;
  readonly brightness: number;
  readonly contrast: number;
  readonly saturation: number;
}

/** How a picture mixes with what lies below it, by the formulas of the W3C compositing standard. */
export type ClipBlend = 'screen' | 'multiply' | 'overlay' | 'lighten' | 'darken';

/** Fades at the ends of a clip, in timeline milliseconds. */
export interface ClipFades {
  readonly inMs: number;
  readonly outMs: number;
}

export type TransitionType =
  'dissolve' | 'fade_black' | 'slide' | 'push' | 'wipe' | 'circle' | 'zoom';
/** The side the second picture comes from. */
export type TransitionSide = 'right' | 'left' | 'bottom' | 'top';

/** How one picture changes into the next. */
export interface ClipTransition {
  readonly type: TransitionType;
  readonly durationMs: number;
  /** For a slide, a push and a wipe; `right` when left out. */
  readonly from?: TransitionSide | undefined;
}

/** Settings a keyframe can give, each meaning what it does on the whole clip. */
export interface KeyframeValues {
  readonly zoom?: number | undefined;
  readonly x?: number | undefined;
  readonly y?: number | undefined;
  /** Degrees clockwise. More than one turn is allowed, for a picture that spins. */
  readonly angle?: number | undefined;
  readonly opacity?: number | undefined;
  readonly volume?: number | undefined;
  /** The clip's shape: place, size, angle and how far it is open, as in `ClipShape`. */
  readonly shapeX?: number | undefined;
  readonly shapeY?: number | undefined;
  readonly shapeWidth?: number | undefined;
  readonly shapeHeight?: number | undefined;
  readonly shapeAngle?: number | undefined;
  readonly shapeOpen?: number | undefined;
}

/** How a change runs from one keyframe to the next: `hold` jumps at the end of it. */
export type KeyframeEase = 'linear' | 'smooth' | 'in' | 'out' | 'hold';

/**
 * What some settings are at one moment. `atMs` counts in the clip's source, like `sourceIn`, so the
 * movement stays on the footage when the clip is cut or moved. `ease` says how the settings named
 * here go to their next keyframe; absent is `smooth`.
 */
export interface ClipKeyframe extends KeyframeValues {
  readonly atMs: number;
  readonly ease?: KeyframeEase | undefined;
}

/** Beats of an asset's own sound, in seconds of the source. */
export interface MediaBeats {
  readonly beats: readonly number[];
  readonly bpm: number | null;
  /** `none`: no steady beat, as in speech; `unsure`: worth checking before use. */
  readonly certainty: 'clear' | 'unsure' | 'none';
}

/** A named point on the timeline. It is a working note: never drawn or exported. */
export interface TimelineMarker {
  readonly markerId: string;
  readonly at: RationalTime;
  /** One line of text; may be empty. */
  readonly name: string;
}

export type EditCommand =
  | {
      readonly kind: 'insertClip';
      readonly clipId: string;
      readonly mediaId: string;
      readonly trackId: string;
      readonly at: RationalTime;
      readonly sourceIn: RationalTime;
      readonly sourceOut: RationalTime;
      /** Joins the new clip to every clip that carries the same link. See `setLink`. */
      readonly linkId?: string;
      /** `false` inserts a video without its own sound, which a linked audio clip plays. */
      readonly embeddedAudio?: false;
      /** Declarative motion sequence that this baked picture clip represents. */
      readonly motion?: ClipMotionSequence | undefined;
    }
  | { readonly kind: 'removeClip'; readonly clipId: string }
  | {
      readonly kind: 'trim';
      readonly clipId: string;
      readonly sourceIn: RationalTime;
      readonly sourceOut: RationalTime;
    }
  | {
      readonly kind: 'split';
      readonly clipId: string;
      readonly at: RationalTime;
      readonly newClipId: string;
    }
  | {
      /**
       * Rejoins two continuous pieces of one clip (the exact reverse of `split`). The second clip
       * must directly follow the first on the same track, in time and in source, with identical
       * attributes; it is removed and the first clip takes over its source range.
       */
      readonly kind: 'join';
      readonly clipId: string;
      readonly nextClipId: string;
    }
  | {
      readonly kind: 'move';
      readonly clipId: string;
      readonly trackId: string;
      readonly at: RationalTime;
    }
  | {
      readonly kind: 'applyTemplate';
      readonly clipId: string;
      readonly trackId: string;
      readonly at: RationalTime;
      readonly duration: RationalTime;
      readonly templateId: TemplateId;
      readonly version: number;
      readonly props: Readonly<Record<string, SafeScalar>>;
    }
  | {
      /**
       * Sets the composition's stage (output frame) size in pixels. Footage is not reframed:
       * clips keep their own size and are fitted inside the new frame.
       */
      readonly kind: 'setStage';
      readonly width: number;
      readonly height: number;
    }
  | {
      /**
       * Changes a track's state. `locked` blocks clip edits on the track (people only; an agent
       * can never change a lock). `muted` silences the track and `hidden` removes its picture.
       * Omitted flags keep their current value.
       */
      readonly kind: 'setTrack';
      readonly trackId: string;
      readonly locked?: boolean;
      readonly muted?: boolean;
      readonly hidden?: boolean;
    }
  | {
      readonly kind: 'addTrack';
      readonly trackId: string;
      readonly trackKind: AddableTrackKind;
      /** Adds the track inside this group. */
      readonly groupId?: string;
      /** Puts it right above this track of its kind, instead of above all of them. */
      readonly above?: string;
    }
  | {
      /**
       * Makes one clip of several. It takes the place of its topmost piece, and it moves, grows,
       * turns, fades and is masked as one picture. Linked clips come along. Every other command
       * still reaches the pieces by their own IDs, with times on the film's timeline.
       */
      readonly kind: 'makeGroup';
      /** The ID the new clip gets. */
      readonly groupId: string;
      readonly clipIds: readonly string[];
      readonly name?: string;
      /** What it grows and turns around, as fractions of the stage; the middle of its pieces if absent. */
      readonly middle?: { readonly x: number; readonly y: number };
      /** A free title track for the new clip, in place of the topmost piece's. */
      readonly trackId?: string;
    }
  | {
      /** Puts a group's pieces back on the timeline. The group's own settings are lost. */
      readonly kind: 'ungroup';
      readonly groupId: string;
    }
  | { readonly kind: 'nameGroup'; readonly groupId: string; readonly name: string }
  | {
      /** Removes a track. Only an empty track, or a caption track with its cues, can be removed. */
      readonly kind: 'removeTrack';
      readonly trackId: string;
    }
  | {
      /** Null returns the clip to the default: whole picture, centred. */
      readonly kind: 'setFraming';
      readonly clipId: string;
      readonly framing: ClipFramingEdit | null;
    }
  | {
      /** Null returns the picture to how it was recorded. */
      readonly kind: 'setClipLook';
      readonly clipId: string;
      readonly look: ClipLook | null;
    }
  | {
      /** Null draws the picture over what is below it, as usual. */
      readonly kind: 'setClipBlend';
      readonly clipId: string;
      readonly blend: ClipBlend | null;
    }
  | {
      /**
       * Fades what the clip plays: a picture from and to transparent, and sound from and to
       * silence. A video that plays its own sound fades both. Zero or null removes a fade.
       */
      readonly kind: 'setClipFades';
      readonly clipId: string;
      readonly fades: ClipFades | null;
    }
  | {
      readonly kind: 'setKeyframes';
      readonly clipId: string;
      /** Replaces every keyframe of the clip; an empty list removes them. */
      readonly keyframes: readonly ClipKeyframe[];
      /** `atMs` counts from the clip's start on the timeline. The source time is saved. */
      readonly fromClipStart?: true | undefined;
    }
  | {
      /** Replaces the clip's masks; an empty list removes them. */
      readonly kind: 'setMasks';
      readonly clipId: string;
      readonly masks: readonly ClipMask[];
    }
  | {
      /** Shows the clip only inside a shape or text; null shows all of it. */
      readonly kind: 'setShape';
      readonly clipId: string;
      readonly shape: ClipShape | null;
    }
  | {
      /**
       * `volume` is 0-100 % of the recorded level. `duckOthers` lowers every other track to that
       * percentage while this clip plays (null leaves them alone).
       */
      readonly kind: 'setClipAudio';
      readonly clipId: string;
      readonly volume: number;
      readonly duckOthers: number | null;
    }
  | {
      /**
       * Plays a video or audio clip faster or slower without changing which part of the source it
       * uses. The clip's length on the timeline becomes source length / speed in whole project
       * frames. `duration` names that length exactly and must be within one frame of it.
       */
      readonly kind: 'setSpeed';
      readonly clipId: string;
      readonly speed: number;
      readonly duration?: RationalTime;
    }
  | {
      /**
       * Links clips so the editor moves, trims, splits and removes them together; null unlinks
       * them. Only video, image and audio clips can be linked.
       */
      readonly kind: 'setLink';
      readonly clipIds: readonly string[];
      readonly linkId: string | null;
    }
  | {
      /** Turns a video clip's own sound off (an audio clip plays it) or on again. */
      readonly kind: 'setEmbeddedAudio';
      readonly clipId: string;
      readonly enabled: boolean;
    }
  | {
      /** Moves clips on their own tracks by one amount, earlier when `delta` is negative. */
      readonly kind: 'shiftClips';
      readonly clipIds: readonly string[];
      readonly delta: RationalTime;
    }
  | {
      /**
       * Puts a transition between a picture and the one that ends where it begins, changes the one
       * that is there, or with null takes it away. Core turns it into fades, trims and moves of
       * ordinary clips; the film holds nothing else of it.
       */
      readonly kind: 'setTransition';
      /** The second of the two clips. */
      readonly clipId: string;
      readonly transition: ClipTransition | null;
    }
  | {
      /** Replaces every cue on a caption track in one edit, creating the track when missing. */
      readonly kind: 'setCaptions';
      readonly trackId: string;
      readonly cues: readonly CaptionCue[];
      readonly style: CaptionStyle;
    }
  | {
      /** Adds one cue to a caption track, or replaces the cue with that clip ID. */
      readonly kind: 'setCaption';
      readonly trackId: string;
      readonly cue: CaptionCue;
    }
  | {
      readonly kind: 'setCaptionStyle';
      readonly trackId: string;
      readonly style: CaptionStyle;
    }
  | {
      /** Adds timeline markers, or replaces the ones with those IDs. Others stay. */
      readonly kind: 'setMarkers';
      readonly markers: readonly TimelineMarker[];
    }
  | { readonly kind: 'removeMarker'; readonly markerId: string }
  /** Removes several at once, so undoing many added markers is still one small edit. */
  | { readonly kind: 'removeMarkers'; readonly markerIds: readonly string[] }
  | {
      readonly kind: 'setOverride';
      readonly clipId: string;
      readonly elementId: string;
      readonly property: string;
      readonly value: SafeScalar;
    };

export interface EditRequest {
  readonly projectId: string;
  readonly baseRevision: string;
  readonly requestId: string;
  readonly actor: EditActor;
  readonly commands: readonly EditCommand[];
}

export interface PropertyLock {
  readonly clipId: string;
  readonly elementId?: string;
  readonly property: string;
}

/**
 * The audio stream a video asset plays, is exported with and shows a waveform for (ADR-M1-02).
 * It names a stream of the original by ffprobe's absolute index and records the codec it had, so a
 * replaced file whose stream order changed is refused rather than silently pointed at another
 * track. It is valid only for the asset's own `sha256`. Choosing a stream for transcription does
 * not change it.
 */
export interface SelectedAudioStream {
  readonly streamIndex: number;
  readonly codecName: string;
}

export interface MediaAssetRecord {
  readonly assetId: string;
  readonly aliasPath: string;
  readonly locator: string;
  readonly sha256: string;
  readonly duration: RationalTime;
  readonly codec: string;
  readonly width: number;
  readonly height: number;
  readonly readOnly: true;
  /** Whether probing found sound in a video. Absent when unknown (assets registered earlier). */
  readonly hasAudio?: boolean;
  /**
   * Set for a VP8 or VP9 video with see-through parts. What is below it shows through, so it is
   * previewed from the original: the H.264 proxy has no transparency.
   */
  readonly transparent?: true;
  /** What to call a recording Kator made, whose file name is only a hash. Absent otherwise. */
  readonly displayName?: string;
  /**
   * `matroska` for a `.mkv` original that probing confirmed. Absent for every other asset, which
   * keeps its earlier behavior. A Matroska original is never served to a media element; it is
   * previewed through the proxy.
   */
  readonly container?: 'matroska';
  /**
   * Absent on assets registered before ADR-M1-02, on assets without audio and on a multi-audio
   * Matroska file whose audio the person has not chosen yet. See {@link SelectedAudioStream}.
   */
  readonly selectedAudioStream?: SelectedAudioStream;
}

export interface ProjectMetadata {
  readonly schemaVersion: typeof PHASE_0_PROJECT_SCHEMA_VERSION;
  readonly projectId: string;
  readonly name: string;
  readonly defaultTimebase: {
    readonly rateNumerator: number;
    readonly rateDenominator: number;
  };
  readonly activeRevision: string;
  readonly locks: readonly PropertyLock[];
  readonly assets: readonly MediaAssetRecord[];
}

export type DiagnosticSeverity = 'error' | 'warning' | 'info';

export interface DiagnosticEntry {
  readonly code: KatorErrorCode;
  readonly message: string;
  readonly clipId?: string;
  readonly severity?: DiagnosticSeverity;
}

export interface ProposalDiffSummary {
  readonly baseRevision: string;
  readonly affectedClipIds: readonly string[];
  readonly beforeDuration: RationalTime;
  readonly afterDuration: RationalTime;
  readonly deltaSeconds: number;
  readonly diagnostics: readonly DiagnosticEntry[];
}

export interface ProposalRecord {
  readonly proposalId: string;
  readonly sessionId: string | null;
  readonly projectId: string;
  readonly requestId: string;
  readonly baseRevision: string;
  readonly proposalHash: string;
  readonly status: ProposalStatus;
  readonly summary: string;
  readonly commands: readonly EditCommand[];
  readonly diff: ProposalDiffSummary;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly rejectionReason?: string;
  /** The outside agent that proposed this through `kator mcp`; absent for Kator's own agent. */
  readonly agentName?: string;
}

/** An agent connected through `kator mcp` (ADR-P1-MCP). */
export interface OutsideAgent {
  readonly agentId: string;
  readonly name: string;
  readonly connectedAt: string;
}

export interface OutsideAgentsResponse {
  /** What to add to an agent's MCP settings on this computer. */
  readonly command: string;
  readonly agents: readonly OutsideAgent[];
  /** Goes up when an outside agent changed the project or staged an edit. */
  readonly changes: number;
}

export interface AgentUsageMetrics {
  readonly available: boolean;
  /** All prompt tokens of the turn, cached ones included. */
  readonly inputTokens: number | null;
  /**
   * The part of `inputTokens` served from the provider's prompt cache (billed at a fraction of
   * new input). Absent on records written before it was reported; null when not reported.
   */
  readonly cachedInputTokens?: number | null;
  readonly outputTokens: number | null;
  readonly estimatedCostUsd: number | null;
  readonly latencyMs: number | null;
}

export interface AgentSceneStill {
  readonly name: string;
  readonly pngBase64: string;
}

export interface AgentRenderedClip {
  readonly mediaId: string;
  readonly name: string;
  readonly seconds: number;
}

export interface AgentSceneProgress {
  readonly name: string;
  readonly fraction: number;
}

export interface AgentSessionRecord {
  readonly sessionId: string;
  readonly projectId: string;
  readonly provider: ProviderKind;
  readonly model: string;
  /** Explicit provider reasoning level for this session; absent means the provider default. */
  readonly reasoningEffort?: string;
  readonly threadId: string;
  readonly baseRevision: string;
  readonly status: AgentSessionStatus;
  readonly consentGranted: boolean;
  readonly providerResumable: boolean;
  readonly providerSessionRef: string | null;
  readonly lastSeq: number;
  readonly errorCode?: KatorErrorCode;
  readonly errorMessage?: string;
  readonly usage: AgentUsageMetrics;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type AgentEventType =
  | 'session.started'
  | 'assistant.delta'
  | 'tool.called'
  | 'tool.finished'
  | 'permission.requested'
  | 'permission.resolved'
  | 'proposal.staged'
  | 'session.completed'
  | 'session.failed'
  | 'session.cancelled'
  | 'session.interrupted'
  | 'session.resumed'
  | 'usage.recorded';

export interface AgentEventRecord {
  readonly seq: number;
  readonly sessionId: string;
  readonly type: AgentEventType;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly timestamp: string;
}

export type PermissionStatus = 'pending' | 'approved' | 'denied';

export interface PermissionRequestRecord {
  readonly permissionId: string;
  readonly sessionId: string;
  readonly projectId: string;
  readonly toolName: string;
  readonly summary: string;
  readonly scope: 'read' | 'propose' | 'write_blocked';
  readonly status: PermissionStatus;
  readonly resolvedBy?: string;
  readonly createdAt: string;
  readonly resolvedAt?: string;
}

export interface CheckpointRecord {
  readonly checkpointId: string;
  readonly revisionId: string;
  readonly parentRevisionId: string | null;
  readonly gitCommitSha: string;
  readonly authorKind: EditActor | 'restore';
  readonly sourceId: string;
  readonly summary: string;
  readonly createdAt: string;
}

export type RecoveryJournalState =
  'pending_staging' | 'pending_git' | 'committed' | 'rolled_back' | 'unreconciled';

export interface RecoveryJournalRecord {
  readonly journalId: string;
  readonly projectId: string;
  readonly operationType:
    | 'command'
    | 'proposal_apply'
    | 'checkpoint_restore'
    | 'media_import'
    | 'media_audio_stream'
    | 'project_rename';
  readonly requestId: string;
  readonly fromRevision: string;
  readonly targetRevision: string;
  readonly state: RecoveryJournalState;
  readonly errorMessage?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Available providers and model catalog for the Home screen (works with no project open). */
export interface LibraryProviders {
  readonly availableProviders: readonly ProviderKind[];
  readonly providerCatalog: readonly ProviderCatalogEntry[];
}

/** A project that is not shown in the editor, while its agent finishes a turn. */
export interface BackgroundAgent {
  readonly path: string;
  readonly projectId: string;
  /** `waiting`: the agent asked for permission. */
  readonly state: 'working' | 'waiting';
}
