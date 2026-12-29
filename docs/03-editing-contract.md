# 03 — Editing and data contracts

## Canonical project

`film.html` is the initial canonical composition, interpreted by Kator Core using the evaluated OpenFilm-compatible format; OpenFilm is not a runtime dependency (ADR-G6-01). A typed in-memory representation and serialized editing plans are derived views/instructions, not a parallel `timeline.json`. If the upstream format cannot meet timing or round-trip requirements, stop and record an explicit migration decision; do not introduce two writable timelines.

```text
Example.kator/
  film.html              # authoritative composition
  project.json           # metadata and project identity
  AGENTS.md              # project-specific creative guidance
  assets/manifest.json   # stable logical asset references
  shots/*.html           # procedural compositions and templates
  .git/                  # lightweight creative history
External workspace/
  originals/             # imported/referenced media
  proxies/               # derived media
  analysis/              # fingerprints, transcripts, scenes, contact sheets
  cache/                 # thumbnails, waveforms, temporary render files
  runtime.sqlite         # sessions, jobs, proposals and indexes
```

The layout above is illustrative. Current project creation links originals in place with content hashes, uses machine-local runtime/recovery state outside the project folder, and (since ADR-P1-01) can register more media into an existing project from the editor through the revision-checked import route. An SVG is the exception to linking: it is drawn into a PNG in the project's `media/kator/svg-pictures`, and that picture is registered ([SVG logos](08-roadmap-decisions.md#svg-logos-2026-12-27)). See [project launch behavior](../README.md#run-from-source) and [Gate 2 evidence](gate-2-evidence.md). Original media can be referenced in place or copied once by explicit import policy. A stable asset ID resolves through the registry to an approved file; persist relative/logical references where possible. Relinking requires fingerprint/metadata checks and an explicit decision for mismatched content. Never silently overwrite source files. Worktrees, when later enabled, reference the shared read-only asset pool rather than copying large files. Hard links alone do not enforce read-only behavior; enforce access permissions and use brokered reads or immutable copies where needed.

Asset records should carry stable ID, locator, fingerprint, media kind, stream metadata, source duration/time base, rotation, and derived-cache references. Hashing strategy is proposed: strong content fingerprint for verified identity; size/mtime may be a quick invalidation hint, not proof. Cache keys include asset fingerprint, algorithm/configuration and version. Analysis and proxy generation never change original media.

Source transcripts, subtitle-derived text and extracted audio are derived analysis, not part of the canonical composition; see [media preparation](media-preparation.md) (ADR-M1-01). Their human review overlay is user work, not disposable cache.

See [project lifecycle](11-project-lifecycle.md) for schema-version refusal, portability, relink, backups and resource ownership requirements.

The [flagship workflows](flagship-workflows.md) propose a later versioned P1 overlay vocabulary and named export ranges. Illustrative custom tags are not accepted by the current parser; any implementation requires typed contract evolution, round-trip tests and a single canonical composition.

## Timing and editing invariants

- Use integer frame positions for constant-rate output and rational time bases (e.g. 30000/1001 fps). Keep source PTS/time bases for variable-frame-rate assets; do not repeatedly round floating-point milliseconds.
- Specify interval semantics internally as half-open `[start,end)`. Quantize only at well-defined boundaries; preserve precision through serialization. Verify representation compatibility in Gate 2.
- Video trims must stay within source bounds. Audio calculations use sample positions or rational time; ensure offsets, resampling and export mapping preserve synchronization.
- Track stacking, intended overlaps, transitions, gaps, mute/solo and speed changes must have explicit semantics before supporting them. Do not infer unsupported effects.
- Stable track, clip and element IDs survive reorder/trim; splitting creates a new ID for the new segment. Unknown upstream attributes must survive a round trip or be rejected explicitly.
- Missing media, invalid references, invalid durations, unsupported mutations and stale revisions fail clearly, not through silent fallback.

## Command API

The authoritative Kator DTOs are in [packages/contracts/src/gate3.ts](../packages/contracts/src/gate3.ts), with validation and compilation in [packages/kator-core/src/commands.ts](../packages/kator-core/src/commands.ts). The following summary mirrors the current command shapes; it is not an upstream API or a second schema:

```ts
type EditRequest = {
  projectId: string;
  baseRevision: string;
  requestId: string;
  actor: 'human' | 'agent';
  commands: readonly EditCommand[];
};
type EditCommand =
  | { kind: 'insertClip'; clipId: string; mediaId: string; trackId: string; at: Time; sourceIn: Time; sourceOut: Time; linkId?: string; embeddedAudio?: false }
  | { kind: 'removeClip'; clipId: string }
  | { kind: 'setLink'; clipIds: readonly string[]; linkId: string | null }
  | { kind: 'setEmbeddedAudio'; clipId: string; enabled: boolean }
  | { kind: 'setSpeed'; clipId: string; speed: number; duration?: Time }
  | { kind: 'shiftClips'; clipIds: readonly string[]; delta: Time }
  | { kind: 'trim'; clipId: string; sourceIn: Time; sourceOut: Time }
  | { kind: 'split'; clipId: string; at: Time; newClipId: string }
  | { kind: 'join'; clipId: string; nextClipId: string }
  | { kind: 'move'; clipId: string; trackId: string; at: Time }
  | {
      kind: 'applyTemplate';
      clipId: string;
      trackId: string;
      at: Time;
      duration: Time;
      templateId: 'editorial_title' | 'lower_third' | 'callout' | 'free_text' | 'shape';
      version: number;
      props: Readonly<Record<string, SafeScalar>>;
    }
  | { kind: 'setStage'; width: number; height: number }
  | { kind: 'setTrack'; trackId: string; locked?: boolean; muted?: boolean; hidden?: boolean }
  | { kind: 'addTrack'; trackId: string; trackKind: 'video' | 'audio' | 'overlay'; groupId?: string; above?: string }
  | { kind: 'makeGroup'; groupId: string; clipIds: readonly string[]; name?: string; middle?: { x: number; y: number }; trackId?: string }
  | { kind: 'ungroup'; groupId: string }
  | { kind: 'nameGroup'; groupId: string; name: string }
  | { kind: 'removeTrack'; trackId: string }
  | { kind: 'setFraming'; clipId: string; framing: ClipFramingEdit | null }
  | { kind: 'setMasks'; clipId: string; masks: readonly ClipMask[] }
  | { kind: 'setShape'; clipId: string; shape: ClipShape | null }
  | { kind: 'setClipAudio'; clipId: string; volume: number; duckOthers: number | null }
  | { kind: 'setClipLook'; clipId: string; look: ClipLook | null }
  | { kind: 'setClipBlend'; clipId: string; blend: 'screen' | 'multiply' | 'overlay' | 'lighten' | 'darken' | null }
  | { kind: 'setClipFades'; clipId: string; fades: { inMs: number; outMs: number } | null }
  | { kind: 'setTransition'; clipId: string; transition: { type: 'dissolve' | 'fade_black' | 'slide' | 'push' | 'wipe' | 'circle' | 'zoom'; durationMs: number; from?: 'right' | 'left' | 'bottom' | 'top' } | null }
  | { kind: 'setKeyframes'; clipId: string; keyframes: readonly ClipKeyframe[]; fromClipStart?: true }
  | { kind: 'setMarkers'; markers: readonly TimelineMarker[] }
  | { kind: 'removeMarker'; markerId: string }
  | { kind: 'removeMarkers'; markerIds: readonly string[] }
  | { kind: 'setCaptions'; trackId: string; cues: readonly CaptionCue[]; style: CaptionStyle }
  | { kind: 'setCaption'; trackId: string; cue: CaptionCue }
  | { kind: 'setCaptionStyle'; trackId: string; style: CaptionStyle }
  | { kind: 'setOverride'; clipId: string; elementId: string; property: string; value: SafeScalar };
type SafeScalar = string | number | boolean;
type Time = { ticks: string; rateNumerator: number; rateDenominator: number };
```

Define Time as `ticks × rateDenominator / rateNumerator` seconds, with positive rational rate, validated integer tick string and explicit conversion functions. Command schemas evolve only through validated contract changes. `join` is the bounded inverse of a split, not arbitrary deletion; `setStage` accepts even whole-pixel sides from 16 to 7680 without reframing footage. `setTrack` preserves omitted flags; agents cannot change locks. Mute/hide applies to preview and the merged FFmpeg export foundation; complete composition parity remains an acceptance requirement. Not every manual command is exposed in provider tool schemas. No arbitrary shell command, path or executable code is accepted through editing DTOs. Template props are schema-validated per template/version. In v1, `text` (required) and `subtitle` apply to the three fixed templates and `anchor` to the callout only. `free_text` takes `text` and its own style: `font`, `weight`, `size`, `x`, `y`, `align`, `color`, `letterSpacing`, `lineHeight` and `shadow` ([free-text titles](08-roadmap-decisions.md#free-text-titles-2026-12-26)). Unknown keys, characters the template font cannot draw, and text that does not fit the stage are refused ([ADR-G5-03](08-roadmap-decisions.md#adr-g5-03--three-templates-drawn-once-by-ffmpeg-shown-by-preview-and-export)).

`insertClip` resolves registered media IDs only, validates source bounds before and after timing serialization, checks track compatibility, and refuses existing clip IDs or locked targets. `removeClip` refuses any property/element lock and leaves gaps; neither command ripples other clips or modifies originals. See [ADR-G5-01](08-roadmap-decisions.md#adr-g5-01--insert-and-remove-through-the-shared-editing-contract).

Linked clips share a `linkId` (`data-kator-link`). A video with `embeddedAudio: false` (`data-kator-audio="off"`) leaves its sound to a clip of the same asset on an audio track. Preview and export play a linked pair whose timing still matches as one clip. `setSpeed` accepts 0.1 to 10 and saves the resulting timeline length with the clip. `shiftClips` moves several clips by one amount in one command; ripple delete and speed changes use it. Moves, trims, splits and removals of linked clips are expanded to all of them before validation, and a locked partner refuses the edit. See [linked clips, ripple and speed](08-roadmap-decisions.md#linked-clips-ripple-delete-and-clip-speed-2026-12-24).

Framing, covered areas, volume and ducking are optional attributes of a clip in `film.html`; a clip without them plays as before. Masks use fractions of the displayed source picture, so they stay on the same part of the footage when the clip is reframed. Volume is 0–200% of the recorded level. Caption cues are clips on one caption track, timed in whole milliseconds. `removeTrack` refuses a track that still holds media. See [ADR-P1-01](08-roadmap-decisions.md#adr-p1-01--short-drama-reel-editing-in-the-existing-composition-and-export-path).

Framing can also carry `crop` (`top`, `right`, `bottom` and `left` as fractions of the shown picture, leaving at least 5%) and `angle` (−180 to 180 degrees clockwise, one decimal). A crop hides edges and leaves the rest where it is; the angle turns the picture around the middle it has without the crop. Quarter turns and flips come first, then the crop, then the angle. Values that change nothing are not saved. `setFraming` replaces the whole setting. From an agent, a crop or angle that is left out stays as it is; `crop: null` and `angle: 0` remove them. See [Inspector layout, crop and angle](08-roadmap-decisions.md#inspector-layout-crop-and-angle-2026-12-24).

`setClipLook` turns a picture by quarter turns, flips it, and sets opacity (0–100%) and brightness, contrast and saturation (−100 to 100). The source is rotated, then flipped, then colored; framing and masks apply to the turned picture. `setClipFades` sets linear fades of up to 10 seconds for a picture, or for a sound clip. A clip's own sound fades with its picture. Both are stored on the clip (`data-kator-look`, `data-kator-fades`), and values that change nothing are removed. A split leaves the fade-in on the first piece and the fade-out on the second; `join` refuses pieces that fade where they meet. See [look, fades and dissolves](08-roadmap-decisions.md#look-fades-and-dissolves-2026-12-24).

`setClipBlend` sets how a video, photo, title, shape or whole group mixes with what lies below it, by the formulas of the W3C compositing standard; `null` draws it over that as usual. It is stored on the clip (`data-kator-blend`) apart from the look, so replacing the look leaves it alone. In a group, a piece blends only with the other pieces. The command changes nothing else; the editor sends it with the fades and masks that a transition at either end of the clip then needs (`planBlending` in Core). From an agent, Core adds them itself. An agent's edit that leaves a blended clip with nothing below it gets the warning `BLENDS_WITH_NOTHING`. See [blending](08-roadmap-decisions.md#blending-2026-12-27).

`setTransition` puts a transition between a video, photo or group (`clipId`) and the one that ends where it starts, replaces the one that is there, or with `null` removes it. Core works it out against the film as it is at that point of the batch and expands it into the commands above (`trim`, `shiftClips`, `addTrack`, `move`, `setClipFades`, `setShape`, `setKeyframes`, …), so the film stores no transition object. `from` is the side the second picture comes from, only for a slide, a push and a wipe. The editor plans with the same function and sends the expanded commands. A new track for the second picture goes right `above` the first one's, when it would otherwise cover something on a higher track. See [transitions](08-roadmap-decisions.md#transitions-2026-12-27).

`setShape` sets the one shape a video or picture is seen through, which people see as its **Mask**; `null` removes it. (`setMasks` is the older command for covered areas.) A shape is a `rectangle`, an `ellipse` or a `text`. `x` and `y` place its middle, from -2 to 3, and `width` and `height`, up to 10, are its size, all as fractions of the shown picture after quarter turns and flips and before the crop. Without a `height` a rectangle is square and an ellipse is a circle. A text has up to 100 characters in at most 5 lines, a `font` and a `weight`; its `width` is that of its longest line. `angle` turns the shape, `round` (0–100) rounds a rectangle's corners, `feather` (0–100) softens the edge, `invert` hides the inside, and `open` (0–100) shows that much of the hidden part after all, so that 100 shows the whole picture. It is stored on the clip (`data-kator-shape`). See [masks](08-roadmap-decisions.md#masks-2026-12-26).

`setKeyframes` replaces every keyframe of a clip; an empty list removes them. A keyframe has a time and at least one of `zoom`, `x`, `y`, `angle`, `opacity`, `volume` and, for the clip's shape, `shapeX`, `shapeY`, `shapeWidth`, `shapeHeight`, `shapeAngle` and `shapeOpen`, with the same meaning and limits as on the whole clip, except that `angle` may go to ±3600 for a picture that spins. Each setting moves between the keyframes that name it, and holds before the first and after the last; a setting no keyframe names keeps the clip's own value. `ease` says how it goes to the next one: `smooth` (the default, not saved), `linear`, `in`, `out` or `hold`. A clip holds up to 60. They are stored on the clip (`data-kator-keyframes`) in milliseconds of its source, like `sourceIn`, so trims, splits, moves and speed changes leave the movement on the same footage. With `fromClipStart`, which agents use, times count from the clip's start on the timeline and Core converts them. Stills and titles take no volume, and sound clips take only volume. See [keyframes](08-roadmap-decisions.md#keyframes-2026-12-26).

A title takes `setFraming`, `setShape`, `setKeyframes` and `setClipLook` too; a subtitle does not. For these it is a see-through picture as large as the stage. `zoom` and `angle` work around the middle of its words, and `x` and `y` move it from where its design puts it. `mode` has no meaning, `crop` is refused, and the look may change only the opacity. The shape is measured on the stage before the title is moved, and moves with it. A design's own slide is added to the movement. Keyframes of the opacity replace the design's fades, so a title can start and end hard. `applyTemplate` on an existing title keeps these settings. See [titles that move and take a mask](08-roadmap-decisions.md#titles-that-move-and-take-a-mask-2026-12-26).

A box, circle, line or arrow is placed with `applyTemplate` too, with `templateId: 'shape'` and no `text`. `shape` is `rectangle`, `ellipse`, `line` or `arrow`. All take `color`, `shadow`, `x`, `y` and `motion`; a box and a circle also take `width`, `height`, `filled`, `outline` and `outlineColor`, a box `round`, and a line and an arrow `toX`, `toY` and `thickness`. Places are in % of the stage's width and height, sizes in % of its short side. A prop of another kind of shape is refused, and so is a shape that is neither filled nor outlined. Everything said above about titles holds for shapes. Besides the slides, `motion` can be `draw` for a line, an arrow or an outline, `open` for a box or a circle, and `open_right`, `open_left`, `open_down` or `open_up` for a box. One that the shape cannot have is refused. The code calls them drawn shapes, because `setShape` already means a clip's mask. See [shapes](08-roadmap-decisions.md#shapes-2026-12-27).

`makeGroup` makes one clip of several, together with everything linked to them. The group is an ordinary clip on a title track (an `iframe` with `src="kator:group#t=…"`), and its pieces are in sections of `film.html` that name it (`data-kator-group`), timed from the start of its contents. `trackId` chooses a free title track for it; otherwise it takes the place of its topmost piece. `middle` is what it grows and turns around, as fractions of the stage; without it, Kator takes the middle of what the pieces cover, for which it needs the shot files of titles and shapes. A group takes `setFraming` without a crop, `setShape`, `setKeyframes` without volume, `setClipFades` and the opacity of `setClipLook`; these work on one see-through picture as large as the stage, as for a title, and its fades leave the sound alone. Every other command reaches a piece by its own ID, with times on the film's timeline, and `addTrack` with `groupId` adds a track inside. Clip and track IDs are unique over the film and all groups. No command moves a clip into or out of a group. A piece cannot start before its group does. A group that showed all of its contents keeps doing so when they get longer or shorter, up to the next clip on its track, and one that loses its last piece is removed. `ungroup` puts the pieces back, cut to what the group showed, and drops the group's own settings. Agents can send all three commands, but not `middle`, `trackId` or `addTrack.above`, which Kator chooses. See [groups](08-roadmap-decisions.md#groups-2026-12-27).

`setMarkers` adds markers or replaces those with the same ID; `removeMarker` removes one and `removeMarkers` several, so undoing a batch of added markers stays one command. A marker has a time and an optional one-line name of up to 120 characters, and a film holds up to 500. They are stored together on the `<body>` of `film.html` (`data-kator-markers`), which is absent when there are none. Markers never affect preview or export. See [playback keys, markers and freeze frames](08-roadmap-decisions.md#playback-keys-markers-and-freeze-frames-2026-12-24).

Both manual changes and semantic tools lower to these validated primitives. Server checks project permission, base revision, target IDs, locks, asset bounds and structural lint. Commands in a batch succeed together or leave the canonical composition unchanged. Drag/scrub interaction may preview continuously; commit one meaningful transaction on completion.

## Proposal lifecycle and persistence

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> Invalid: validation fails
  Draft --> Reviewable: validation passes
  Reviewable --> Rejected: user rejects
  Reviewable --> Stale: base changed
  Reviewable --> Applied: approve + revalidate + commit
  Stale --> Draft: explicit replan/rebase
  Invalid --> Draft: targeted repair
  Applied --> [*]
  Rejected --> [*]
```

An agent receives the current revision and edits a staged proposal, not the accepted project. Approval is bound to project, proposal content hash and base revision. The user can authorize clean turns, future or in progress, across all projects in the local app profile through [Auto edit or Full access](08-roadmap-decisions.md#app-wide-edit-mode-2026-12-24). Full access also permits informational diagnostics and warnings, never errors. The client resolves that consent to a specific fresh proposal before requesting approval. Revalidate immediately before apply; if the base changed, refuse and ask for replan or explicit rebase. No last-write-wins. Manual edits commit directly after validation, without an AI approval round-trip. Phase 0 may approve the whole proposal; per-change acceptance and dependency-aware merge are later.

Use a per-project mutation lock, atomic file replacement and recoverable journal/staging for multi-file writes. Git and SQLite cannot be one atomic transaction with the filesystem: define recovery ordering, reconcile interrupted operations on restart, and refuse new writes on unreconciled state. Checkpoints record author/source, parent revision, summary and command/proposal IDs. Restore creates a new accepted revision rather than deleting history. Tests must simulate crash and duplicate requests. Idempotency keys return prior outcomes or reject payload mismatches.

## Human overrides and agent code

Adopt OpenFilm's structured override idea with stable element identity (e.g. `data-frame-id` where supported), explicit property locks and conflict checks. Manual overrides and locks are not identical: a normal override can be edited by an authorized operation, a lock requires explicit user unlock/approval. When a procedural shot is rewritten, preserved IDs and compatible property types allow reapplication. Missing IDs, duplicate IDs, incompatible types or dropped locked elements produce conflicts. Do not guess a replacement selector or silently discard the override.

Agents should prefer validated editing tools. If an advanced agent writes raw HTML/JS for a custom shot, it writes only in an isolated staging area; validate and review its file diff before promotion. Never grant an agent unrestricted access to accepted project paths and then claim all edits are mediated by tools. Phase 0 may disable arbitrary agent file writes and use templates exclusively until isolation is proven.

## Review model

Show base and proposed revision, duration delta, added/removed/moved/trimmed clips, changed template parameters, lock conflicts, lint diagnostics and preview. Preview and export must share composition semantics and rational timing. Preview may use derived proxies and approximate scrub imagery; export uses the captured authoritative composition and verified originals. Unsupported export semantics must be refused rather than silently omitted. Before/after time mapping is explicit when duration changes. A review is not evidence that every frame is correct; distinguish sampled checks from whole-sequence verification.

## Dub speech quality

The session generate request accepts optional `speechQuality` with values `fast`, `balanced`, `standard` (default) or `studio`. Draft previews are excluded from dubbing. The session reports the installed speech models in `speechInventory`. The selector changes synthesis independently of translation. A full generation reuses matching cue audio by voice, text, timing, model and quality. Regenerating one cue preserves other completed takes. Locked cues keep their existing audio.

## Subtitle versions and generated audio

A caption's `text` is the active version for editing, preview, export and translation requests. A cue may retain one inactive version in `originalText` or `translatedText`, serialized as `data-kator-original` or `data-kator-translated` in film.html. Both use the same validation as active text. Switching swaps paired lines in a single revision-aware `setCaptions` edit. Unpaired lines stay visible. Timing, speaker and styling are shared. Applying a new translation replaces the previous translation for those lines.

A targeted dub binds the asset, timeline clip, revision and chosen text to one placement. Saved text uses placement-relative time. Fresh analysis uses source time. Staging a dub or a Speak take freezes the generated audio by hash. Approval registers the audio and inserts it in one validated change. Rejection leaves the project untouched.
