# 09 — UX/UI guidelines

**Status:** implementation guideline incorporating accepted owner decisions through 2026-12-09. Visual measurements below are starting defaults, not validated usability or performance results. Read alongside [brand guidelines](../BRAND.md), [product brief](01-product.md), [architecture](02-architecture.md) and [testing](07-testing-evaluation.md). Brand owns identity; this document owns application UX, styling and interaction policy. If upstream integration requires an exception, record it explicitly rather than creating a competing standard.

## 1. Product character

Kator is a precision creative instrument, not an AI dashboard. Favor content, direct manipulation, calm hierarchy and predictable behavior over visual ornament. Preserve the user's focus on preview and timeline. Agent assistance is optional and must never obscure manual editing or project ownership.

These rules carry forward lessons from prior desktop application development: persistent shell, shared tokens and primitives, one control per purpose, truthful background job status, compact navigation, keyboard access and explicitly reviewed visual baselines. They are adapted to an editor rather than copying a launcher layout or private upstream code.

## 2. Workspace and navigation

Use a viewport-bounded shell with a persistent project header and workspace. There is no separate status bar: save and connection state live in the header (owner decision, 2026-12-09). The shell composes independent regions; it is not the owner of the canonical composition or provider processes. An editing surface failure must not remove recovery controls or, after desktop packaging, window controls.

| Region | Purpose and proposed initial geometry |
| --- | --- |
| Project header | 44 px; sidebar trigger, Undo and Redo, and Kator branding on the left; project name, an always-visible save and connection state (dot plus words, never colour alone), essential file/edit actions, export; the project name opens a details popover with revision, schema, frame rate and contents; reserve reliable drag regions only in the desktop shell. On the home page it joins the page without a line and holds only the way back to the open project, branding, project search, settings and window controls |
| Left column | Full height, initially 280 px, resizable/collapsible. It shows the Asset library or the Agent panel, each whole and with its own header, never nested in another panel; the header's sidebar trigger opens or closes the column and restores the last view. Assets and Agent tabs inside the sidebar switch views. The `[` and `\` shortcuts still toggle their respective views. The library has a scrollable category strip (Media, Voices, Templates, Sounds, Music, Text, Stickers, Filters, Effects, Transitions) with a `»` overflow cue, and unified Import/Favorites/Library scopes. Media → Import shows linked project media and Favorites persists locally per project; Sounds → Library lists the built-in sound effects, with favorites shared by all projects; other categories and Media → Library show honest availability states until built-in packs exist. One compact toolbar holds search, import, filter, sort and grid/list. At ≥420 px the scope row becomes a left sub-rail. The sidebar trigger and Agent tab show a dot while a turn runs |
| Preview | Center, flexible; neutral surround, the project's stage shape without an added border, Fit plus true-scale zoom (100% = actual stage pixels). Playback is one row: time / duration, transport, view options. The ruler is the visible scrubber; a keyboard seek slider appears on focus. A selected clip has corner handles that zoom it about its centre, with its size shown only while dragging (Escape cancels). While a first preview is being made the monitor says so; it is never black without a reason |
| Timeline | Bottom, initially about 30–40% of workspace height; resizable, independent scroll/zoom, visible track headers and ruler. The top row is the top layer of the picture: subtitles, then pictures and titles from front to back, then sound (owner decision 2026-12-13). The stored track order stays bottom layer first. Track names are plain text; the clips carry the type colour |
| Inspector / subtitles / review | Right of the preview, initially 320 px; collapsible panel without tabs. It shows the Inspector; Subtitles, Transcript and Voice open in its place from the timeline toolbar, and review and checkpoints from the title bar's **Version history** button. Subtitles can open as a wide table (a local preference) with one row per line: play, times, speaker, text, reading speed. Speaker colours are the same in the table and on the timeline, and a flag always has an icon or words as well as colour. Settings sit in foldable sections (the open state is a local preference); numbers use one soft field with the name and unit inside; sliders are only for zoom, volume and size-like values; technical IDs are under Details, folded by default |

Treat dimensions as CSS-pixel defaults; clamp them at usable minimums and make panels collapsible rather than squeezing every region into an unusable strip. Initial test viewports: 1280×800 and 1920×1080; stress at 900×670 with side panels collapsible. These are feasibility fixtures, not a shipped minimum window promise. Test OS scaling and 200% zoom using appropriate reflow or panel collapse; do not hide essential actions. Do not force an entire editor into a mobile layout during Phase 0.

Retain panel sizes, active tab, timeline zoom and similar disposable preferences separately from creative history. Invalid preferences fall back safely; a failed project read is an error, not an empty project. Switching tabs or selecting a clip must not unmount the preview/timeline, restart jobs, reset user input or silently change the active revision. Restore focus and applicable scroll/selection when returning. Use one authoritative selection per editing context and derive inspector values from it; distinguish media bin selection from timeline selection. If a selected ID disappears, clear or reconcile selection explicitly.

Settings and render jobs may use secondary views or overlays without losing project context. Advanced controls are progressively disclosed; avoid nested navigation and multiple controls with the same purpose.

## 3. Visual system

Start with a dark editor. The approved brand colors are working values in the existing brand assets, not independently calibrated display colors. Use nearly neutral preview surroundings; the UI must not apply an implicit grade or tint to footage.

| Role | Initial value or policy |
| --- | --- |
| Brand carbon | #171916 |
| Brand graphite | #292D28 |
| Brand chalk | #F0F2E9 |
| Primary / selected accent | Neutral near-white #F0F0F0 with dark on-accent text: primary buttons, selection, sliders, playhead and focus (owner decision 2026-12-13, replacing lime) |
| Export | Lime #D3EF8D with dark text. Lime appears only on the Export action, the header's **Restart to update** button (owner decision 2026-12-25), the bounding box around a picture in the preview (owner decision 2026-12-24) and the brand mark |
| Preview surround | The panel surface colour (`--kator-surface-elevated`), with no added frame border; the UI never grades footage itself (owner decision 2026-12-09, replacing near-black #141414) |
| Workspace surfaces | Neutral grey dark layers without a tint, differentiated by luminance |
| Status | Separate success, warning, danger and info tokens; labels/icons in addition to color |
| Track colors | Separate semantic media-type palette; distinguish type by label/icon too |

Use semantic CSS variables for surface, text, muted text, input, hover, selection, focus, border, status, tracks and proposal changes. Reference the brand values rather than redefining them per feature. Feature styles must not hardcode repeated UI colors or spacing; user-selected media colors, computed timeline geometry and intentional procedural compositions are exceptions. Validate actual contrast (WCAG AA: 4.5:1 normal text, 3:1 large text and relevant non-text controls); do not assume the palette passes. Never use lime as the only indicator of success, selection or edit acceptance.

| Token | Proposed scale |
| --- | --- |
| Spacing | 4, 8, 12, 16, 20, 24, 32 px |
| Radius | 3, 4, 6, 8 px; 16 px only for dialogs and the chat composer (owner-supplied reference 2026-12-16, with a round Send / Stop). Size variants change height, padding and type only, never corner radius: single controls (buttons, inputs, selects, number fields, field boxes) use 8 px (`--kator-radius-lg`) at every size, `Segmented` and segmented `Tabs` keep 8 px outer / 6 px inner radii, and chips and status badges use 6 px |
| Type | One scale, as `--kator-size-*` tokens: 28 px for the home page headline only, 20 px page headings, 18 px dialogs and large empty states, 14 px playhead time and subtitle text, 13 px panel titles, project and clip names and chat, 12 px controls, labels and values, 11 px secondary details, 10 px only for the ruler, level meter and track codes |
| Weight | 400 reading and values, 500 controls and names, 600 titles, section labels and the main action; nothing heavier. Section labels are sentence case, not uppercase |
| Numeric type | 14 px timecode; the interface font with tabular numerals, never a monospace font (owner decision 2026-12-13) |
| Icons | 12 px tiny glyphs, 16 dense, 20 default, 24 emphasis, 32/48 empty states |
| Controls | 28 px compact (`sm`), 32 px default (`md`), 40 px prominent (`lg`); `22×22 px` compact track-row toggles (`F-11`, `gap: 2px` inside `40 px` min-height track rows with `:focus-visible` outline) |
| Motion | 120–160 ms for appropriate chrome transitions; respect reduced motion. Panels never animate their size or position: opening, closing or returning to the editor settles in one layout |

Follow BRAND.md for Inter/system fallback and Khmer support; verify font licensing before bundling. Use the selected Phosphor React icon family (`2.1.10`) in its bold line weight, except playback transport controls (play, pause, stop, step, skip), which use the fill weight (owner decision 2026-12-13); do not otherwise mix icon styles or add redundant icon dependencies. Agent provider brand marks in the chat model picker are the one exception (owner request 2026-12-16; provenance in THIRD_PARTY_NOTICES.md). Each icon-only control has an accessible name and a useful tooltip. Use spacing and tonal surfaces before borders. Panels are separated by a single 1 px low-contrast line (`--kator-border-subtle`), with a wider invisible grab area on resizable ones; do not add a second line inside a panel header or toolbar. Buttons have no visible border: fill shows the kind, hover and pressed state, and the focus outline stays (owner decision 2026-12-13). No colored state stripes (border-left/bottom, inset shadow bars or pseudo-element bars); use fill, text, icon or full outline. Timeline playheads, rulers, trim handles, waveforms and markers are functional geometry, not decorative state stripes. Focus rings must remain visible. On form fields the ring sits directly on the border with no gap (`--kator-field-focus-offset`), and it is red while the value is invalid (owner decision 2026-12-23). The chat composer has no focus highlight; its caret shows focus (owner decision 2026-12-26).

## 4. Components and ownership

Keep reusable primitives in apps/web/src/ui/ during Phase 0. Wrap UI SDK beta APIs in thin React adapters only where proven useful. Do not duplicate functioning upstream controls merely for stylistic purity: adapt them, document exceptions and preserve behavior. Build primitives on demand, not a speculative UI framework or separate package.

| Family | Shared responsibilities |
| --- | --- |
| Button / IconButton / ToggleButton | Primary, secondary, ghost, danger, export; `sm`/`md`/`lg` (`28`/`32`/`40 px`), disabled/loading, accessible labels, pressed state |
| Input / SearchField / Select / NumberInput / NumberField / RangeField / CheckField | Labels, parsing, bounds, units, Khmer-safe line-height (`1.5`), keyboard entry, validation, commit/cancel |
| Tabs / Segmented / DropdownMenu | `underline`/`segmented`/`bar` tabs, per-option disabled `Segmented`, keyboard-accessible menus |
| PanelHeader / SplitHandle / Section / `.kator-spacer` | Resize limits, collapse persistence, accessible resize alternative, divided collapsible sections |
| Modal / Popover / ContextMenuGroup | Focus trap for modal dialogs, Escape arbitration, focus restoration, viewport positioning |
| Chip / ChipButton | Static label, value and role chips (`bold`, `subtle`, `caption`) and toggle-backed filter chips; semantic tones from shared status/surface tokens, 6 px radius, no decorative rainbow palette |
| StatusBadge / InlineError / Notice / Progress / EmptyState | Real backend events, compact feedback, accessible live announcements; `StatusBadge` uses the compact bold `Chip` treatment |
| Timeline / Clip / TrackHeader / PreviewMonitor / Transport | Domain-specific controls; reuse existing editor first |
| AgentChatPanel / ProposalReviewPanel | Persistent session presentation, meaningful actions, proposals and conflicts; `Segmented` Before/After preview lives on the timeline toolbar |

Use semantic HTML and native controls when sufficient. Avoid nested interactive elements, arbitrary inline layout overrides and feature-local duplicates. Dynamic coordinate styles for timeline positions are allowed. Native shortcuts, browser accessibility and supported UI SDK behaviors are preferred to reimplementing generic interaction logic. A dev-only multi-page component gallery (`?gallery=1&page=<foundations|actions|forms|chips|navigation|overlays|icons|editor>`, gated behind `import.meta.env.DEV`) and automated CSS guardrails in `apps/web/src/ui/design-system.test.tsx` enforce token usage and prevent bare primitive selector duplication outside `primitives.css`. The gallery pages live-preview the shared primitives and icon wrappers; the editor inventory page catalogues every editor `.tsx` component with its source path because those depend on project or provider state.

## 5. Editing interaction contract

- Direct manipulation: select, move, trim, split and scrub with keyboard equivalents. Show drag target, snap target and pending value; Escape cancels a gesture. A continuous drag is transient feedback followed by one validated commit, not a revision per pointer event. Failed commit reconciles to accepted state and explains why.
- Selection: plain click selects, Ctrl/Cmd toggles and Shift range-selects where the ordered context supports it. Empty-space click and Escape have documented deselection behavior. Clicking a picture, title or subtitle in the preview selects its clip. Linked partners of a selected clip are outlined, not selected. Preserve stable IDs through revisions; do not silently retarget an inspector after deletion or conflict.
- Timeline: display actual timebase and frame-aware timecode. Delegate time math to the core. Keep playhead, zoom, scroll, selection and hover outside Git history. Use distinct labels/visual states for selection, locked track/property, muted/solo where supported, missing media and staged changes. Intentional overlaps are not automatically errors.
- Source preview: double-click or Enter on an asset opens it in the preview panel, where playback keys control it. Escape, or playing, seeking or selecting on the timeline, returns to the timeline. I and O mark the part to add and Shift+I adds it; the same marks are buttons beside the playback controls.
- Groups: dragging a selected clip moves the whole selection, and dragging an unselected one moves it alone. Every clip an edit will move, including clips behind a ripple trim, is drawn moving during the drag.
- Shortcuts: propose Space play/pause, Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z redo, Delete remove selection, Shift+Delete ripple delete, Q/W trim to the playhead and Shift+Q/Shift+W ripple trim, Ctrl/Cmd+C, X, V and D for clips, Ctrl/Cmd+Alt+V to paste settings, Up/Down for the previous or next cut, ? for the shortcut list in Settings, J/K/L play backwards, stop and play forwards, M add or name a marker, Shift+Up/Down for the previous or next marker, Shift+F freeze frame, Shift+L link/unlink, Ctrl/Cmd+G to group clips and Ctrl/Cmd+Shift+G to ungroup, arrows for navigation/nudge, Escape cancel/close. Document actual bindings and conflicts; suppress editing shortcuts in text inputs and modal contexts as appropriate. Undo/redo and delete follow authoritative commands; do not delete originals. Support key repeat safely and avoid overriding OS shortcuts.
- Inspector: show selected item and units; preserve committed values until a validated edit succeeds. Display mixed values for multi-selection; manual locks are visible and deliberate to unlock. Do not conflate changing a control with publishing a revision.
- Asynchronous work: playback and editing remain responsive while analysis, rendering or agent jobs execute. Use real job IDs/status/progress, one shared subscription/store per authority, cancellation and recovery. Unknown progress is indeterminate; hide repetitive raw logs behind details. A window closing must not imply job cancellation unless explicitly specified.
- Empty/loading/error: distinguish no project, no media, no search matches, unreadable media, disconnected server and failed jobs. Offer next actions and preserve recoverable input. Use inline errors for relevant controls; do not rely solely on transient toasts.

Phase 0 does not require full shortcut parity, a custom Canvas timeline, advanced grading or a full editor rewrite. If Canvas is justified later, expose accessible semantic clip/track information and keyboard controls.

### Home

Home leads with a prompt (`StartComposer`): what the video is about, attached media, its shape (16:9 by default, then 9:16, 4:5 and 1:1), the same model and edit mode controls as the chat, and **Create video**. Adding files, starting empty, the subtitle and voiceover tasks and recent projects stay below it. There is no separate AI task card.

- Enter creates, Shift+Enter adds a line, and Enter that ends an input method's composition does neither. One press makes at most one project.
- Files dropped anywhere on the page are attached while a prompt is written or files are already attached. Otherwise a drop makes a project from them, as before. More than four attachments fold behind a count that opens the rest, so every file can be removed.
- Without a usable provider, say so with a way to Settings and keep the prompt. Do not say it before the server has answered.
- **Create video** makes a project named after the first words of the prompt, imports the attachments without placing them or changing the shape, opens the Agent panel and sends the prompt once. The prompt is in the chat's composer from the start. If the import is cancelled, fails or leaves a file out, or no provider is left, it stays there with the imported media attached and is not sent.
- A refused project creation keeps the prompt, its attachments and its shape on Home.

## 6. Agent and revision UX

Render assistant Markdown as allowlisted elements. Keep raw HTML inert, skip remote media and allow only explicit HTTPS navigation without embedded credentials. Copy preserves the source response. Follow new activity only near the end of the thread. Preserve drafts and reading position across sidebar tabs. A project has several chats (D34): New chat keeps the old one, and deleting one asks first. While the agent works in a chat, show the others only to read, with the way back in place of the composer. Default to Propose edits. Offer app-wide Auto edit and Full access in both the composer's own Edit mode button and Settings → Agents → Edit mode. Indicate the active elevated mode in the composer. Show Accept and Reject in chat for clean staged edits, with Review for optional comparison. Require review for warnings, except in Full access, whose receipt lists them. Show no Accept or Reject while Kator applies an edit by itself. Check the exact proposal and revision before approval from either surface. Completed proposals collapse to receipts. An out-of-date edit offers Propose again.

When the agent asks to export an edit it staged in the same turn, say on that edit that the export starts after it is accepted. Accepting it, by hand or by the edit mode, starts one export of exactly the accepted revision. Rejecting the edit, a refused acceptance, stopping a turn, a newer edit, another chat or project, and a reload all drop the request; a saved chat never exports by itself. If another export is still running, say so instead of replacing it. An outside agent can start an export only in Full access.

Keep the preview and timeline central. Agent panel shows provider/model identity where available, current task, real execution/approval state, compact meaningful tool summaries and access to diagnostic details. While a turn runs, show its time, then the agent's words and actions in the order they happened, and one last line for what it is doing now: the running action, or Thinking with the brain icon. A soft light passes over that line's words; it is the only gradient motion in Kator and stops with reduced motion (D33). A finished turn folds its work behind "Worked for …". Name each action in plain words in both languages, and say when one failed. A stopped turn says so and shows its work; a failed one keeps the message and offers Try again. A message written while the agent works waits in the thread and is sent when the turn completes, or returns to the composer after a stop or failure. Do not display fabricated cost or progress. External-media consent, permissions and model escalation are explicit; show unavailable metrics as unavailable.

Flow: instruction → scoped execution → staged proposal → validation → before/after review → accept/reject → authoritative revision. Show the base revision, affected clips/tracks, duration difference, warnings/errors and lock conflicts. Preview proposed edits without replacing the accepted project; make the currently previewed revision unmistakable. Applying stale or invalid proposals is disabled/refused with a clear reason. Rejecting does not mutate the accepted project. Phase 0 can accept/reject a whole proposal; selective merging is deferred until dependency-safe semantics exist.

UI tools may seek/select/highlight/open panels for the correct client without altering creative history; they cannot bypass server editing permissions. Persistent edits require the same revision-aware command path as human edits. Never let an upstream mockup or UI optimism replace backend authority.

## 7. Accessibility and platform behavior

Keyboard navigation, visible focus, accessible names, no hover-only required actions, sufficient target size/spacing, meaningful status text and restrained announcements are mandatory. Modal focus is contained/restored; Escape cancels only the appropriate scope; critical actions show a clear confirmation or deliberate reversible path. Test reduced motion, long labels, mixed Khmer/Latin text and missing fonts. Screen readers need semantic labels for timeline items and alternatives to pointer-only gestures. Do not claim accessibility conformance without testing.

Native Tauri window chrome is deferred until packaging under [ADR-D01](adr-d01-native-desktop.md). When implemented, preserve system close/minimize/maximize, drag regions, resize and Snap behavior; keep native integration narrow. Error boundaries should preserve recovery and window controls.

## 8. Visual regression and PR review

Maintain two distinct baselines: application screenshots and rendered media/template frames. Use actual React components and production tokens with synthetic/rights-cleared fixtures; no real sessions, network content or private footage. Pin browser/renderer, platform, fonts/fingerprints, viewport, device scale, locale/timezone, theme and reduced motion. Wait for readiness and fonts; disable uncontrolled animation/network and capture deterministic state. Record source commit, case names, environment and dimensions. Baseline comparison fails on missing cases or incompatible environment, and reports changed pixels/regions under a documented tolerance. Never auto-approve new baselines; initial and changed baselines require explicit review. See [testing and evaluation](07-testing-evaluation.md) for media correctness.

Initial UI fixture cases (as features land): empty workspace, populated timeline, resized/collapsed panels at minimum stress and standard sizes, selected/locked/missing clip, agent running/error, proposal review with stale conflict, dialogs/focus and export progress/error. Capture both normal and compact geometry. Test behavior separately: screenshots are not evidence of correct editing, accessibility, performance or native desktop behavior.

For each UI PR:
- [ ] Reuses semantic tokens and shared controls; documents any upstream exception.
- [ ] Keeps layout, spacing, icon scale and status hierarchy consistent; no decorative state stripes or duplicate controls.
- [ ] Preserves actual editing/project behavior, focus and transient/durable ownership.
- [ ] Covers keyboard, accessible names, loading/empty/error and async recovery.
- [ ] Provides applicable deterministic screenshot results at compact and standard sizes, or explains why not yet available.
- [ ] Records exact commit, checks, limitations and intentionally changed baseline cases for review.

Phase 0 Gate 4 establishes a minimal shell and primitive wrappers plus initial visual fixtures; do not wait for an exhaustive design system. Gate 5 adds staged review states and Gate 6 evaluates responsiveness and accessibility. The implemented dimensions and icon family are not evidence of approved visual baselines, contrast/accessibility conformance, performance or native-window behavior.
