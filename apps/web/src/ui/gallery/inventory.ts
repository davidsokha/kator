import type { ComponentType } from 'react';
import * as IconModules from '../icons.js';

export const GALLERY_PAGES = [
  {
    id: 'foundations',
    label: 'Foundations',
    title: 'Foundations & tokens',
    description:
      'Semantic colour, surface, radius, typography and Khmer text foundations used by every component.',
  },
  {
    id: 'actions',
    label: 'Actions & Buttons',
    title: 'Actions & Buttons',
    description:
      'Buttons, links, icon actions and toggle controls in compact, default and prominent sizes.',
  },
  {
    id: 'forms',
    label: 'Forms & Inputs',
    title: 'Forms & Inputs',
    description:
      'Text, search, numeric, range, select and checkbox fields with validation feedback and Khmer-safe entry.',
  },
  {
    id: 'chips',
    label: 'Chips & Badges',
    title: 'Chips & Badges',
    description:
      'Static label, value and tag chips, interactive filter chips, and semantic status badges on one shared radius and palette.',
  },
  {
    id: 'navigation',
    label: 'Navigation & Layout',
    title: 'Navigation & Layout',
    description:
      'Tabs, segmented choices, panel headers, collapsible sections, split panes and menus.',
  },
  {
    id: 'overlays',
    label: 'Overlays & Feedback',
    title: 'Overlays & Feedback',
    description:
      'Modals, popovers, context menus, empty states, notices and determinate or indeterminate progress.',
  },
  {
    id: 'icons',
    label: 'Icons',
    title: 'Icon inventory',
    description:
      'Every Phosphor wrapper from icons.tsx, plus the Kator brand mark and provider marks.',
  },
  {
    id: 'editor',
    label: 'Editor Inventory',
    title: 'Editor UI inventory',
    description:
      'Domain components grouped by workspace region. These need project or provider state, so they are catalogued rather than live-previewed here.',
  },
] as const;

export type GalleryPageId = (typeof GALLERY_PAGES)[number]['id'];
export type GalleryPage = (typeof GALLERY_PAGES)[number];

export function galleryPageFromSearch(search: string): GalleryPageId | null {
  const requested = new URLSearchParams(search).get('page');
  return GALLERY_PAGES.some((page) => page.id === requested) ? (requested as GalleryPageId) : null;
}

export interface PrimitiveInventoryEntry {
  readonly name: string;
  readonly page: Exclude<GalleryPageId, 'foundations' | 'icons' | 'editor'>;
  readonly summary: string;
}

/** Every visual export from ui/primitives.tsx, including the unused legacy SplitHandle. */
export const PRIMITIVE_INVENTORY: readonly PrimitiveInventoryEntry[] = [
  {
    name: 'Button',
    page: 'actions',
    summary: 'Primary, secondary, ghost, danger and export fills.',
  },
  {
    name: 'LinkButton',
    page: 'actions',
    summary: 'Anchor styled with the shared button variants.',
  },
  { name: 'IconButton', page: 'actions', summary: 'Named icon-only action in three sizes.' },
  { name: 'ToggleButton', page: 'actions', summary: 'Pressed-state action control.' },
  { name: 'Input', page: 'forms', summary: 'Khmer-safe text input in three heights.' },
  {
    name: 'SearchField',
    page: 'forms',
    summary: 'Search input with leading lens and optional clear.',
  },
  { name: 'Select', page: 'forms', summary: 'Menu-backed single choice trigger.' },
  { name: 'NumberInput', page: 'forms', summary: 'Stepped numeric input with unit and bounds.' },
  {
    name: 'NumberField',
    page: 'forms',
    summary: 'Inline-labelled number field with arrow stepping.',
  },
  {
    name: 'RangeField',
    page: 'forms',
    summary: 'Slider plus exact-value field with single commit.',
  },
  { name: 'CheckField', page: 'forms', summary: 'Labelled native checkbox.' },
  {
    name: 'SwitchField',
    page: 'forms',
    summary:
      'Labelled switch built on the shared toggle; with a description it fills a settings row.',
  },
  {
    name: 'InlineError',
    page: 'forms',
    summary: 'Form validation message linked by aria-describedby.',
  },
  {
    name: 'Chip',
    page: 'chips',
    summary: 'Static bold, subtle and caption chips across semantic tones.',
  },
  {
    name: 'ChipButton',
    page: 'chips',
    summary: 'Toggle-backed filter chip built on the same chip surface.',
  },
  {
    name: 'StatusBadge',
    page: 'chips',
    summary: 'Semantic status indicator composed on the compact Chip.',
  },
  { name: 'Tabs', page: 'navigation', summary: 'Underline, segmented and bar tab lists.' },
  {
    name: 'Segmented',
    page: 'navigation',
    summary: 'Single-choice group with content or stretched fit.',
  },
  {
    name: 'PanelHeader',
    page: 'navigation',
    summary: 'Shared workspace region header with title, badge and actions.',
  },
  {
    name: 'Section',
    page: 'navigation',
    summary: 'Collapsible section with accessible heading toggle.',
  },
  {
    name: 'ResizableGroup',
    page: 'navigation',
    summary: 'Resizable layout root wrapping panels and dividers.',
  },
  { name: 'ResizablePane', page: 'navigation', summary: 'Resizable pane with size constraints.' },
  {
    name: 'ResizableDivider',
    page: 'navigation',
    summary: 'Keyboard-accessible draggable resize separator.',
  },
  {
    name: 'SplitHandle',
    page: 'navigation',
    summary: 'Legacy standalone resize separator; retained but unused.',
  },
  {
    name: 'Modal',
    page: 'overlays',
    summary: 'Focus-trapped dialog with shared header, body and footer slots.',
  },
  {
    name: 'Popover',
    page: 'overlays',
    summary: 'Portaled anchored panel with scoped focus and Escape handling.',
  },
  {
    name: 'Tooltip',
    page: 'overlays',
    summary: 'Hover and focus tooltip with top-layer placement and disabled-reason support.',
  },
  {
    name: 'DropdownMenu',
    page: 'navigation',
    summary: 'Button-triggered menu with icons, shortcuts, danger and disabled states.',
  },
  {
    name: 'ContextMenuGroup',
    page: 'navigation',
    summary: 'Shared payload-driven context menu host.',
  },
  {
    name: 'ContextMenuTrigger',
    page: 'navigation',
    summary: 'Right-click and Shift+F10 target for a context menu.',
  },
  {
    name: 'Notice',
    page: 'overlays',
    summary: 'Inline tonal banner for warnings, errors, success and info.',
  },
  {
    name: 'Progress',
    page: 'overlays',
    summary: 'Determinate progress bar or indeterminate activity.',
  },
  {
    name: 'EmptyState',
    page: 'overlays',
    summary: 'Empty, disconnected or no-match state with optional action.',
  },
  {
    name: 'Field',
    page: 'forms',
    summary: 'Label and optional hint wrapper for form controls.',
  },
] as const;

export type IconComponent = ComponentType<{ readonly size?: number }>;

export interface IconInventoryEntry {
  readonly name: string;
  readonly Icon: IconComponent;
}

/** All generated Phosphor icon wrappers; KatorMark and ProviderIcon are shown separately. */
export const ICON_INVENTORY: readonly IconInventoryEntry[] = Object.entries(IconModules)
  .filter(
    ([name, value]) =>
      typeof value === 'function' && name.endsWith('Icon') && name !== 'ProviderIcon',
  )
  .map(([name, Icon]) => ({ name, Icon: Icon as IconComponent }))
  .sort((a, b) => a.name.localeCompare(b.name));

export type EditorGroupId =
  | 'shell'
  | 'media'
  | 'preview'
  | 'timeline'
  | 'panels'
  | 'captions'
  | 'agent'
  | 'dialogs'
  | 'local-ai';

export interface EditorGroup {
  readonly id: EditorGroupId;
  readonly title: string;
  readonly description: string;
}

export const EDITOR_GROUPS: readonly EditorGroup[] = [
  {
    id: 'shell',
    title: 'Workspace & shell',
    description: 'Root app, window chrome, project header and shell layout.',
  },
  { id: 'media', title: 'Media & files', description: 'Media bin, local browser and import flow.' },
  {
    id: 'preview',
    title: 'Preview & playback',
    description: 'Stage, playback layers, transforms, masks, captions and meters.',
  },
  {
    id: 'timeline',
    title: 'Timeline & inspector',
    description: 'Timeline, tracks, clip/stage controls, titles, checkpoints and transcript.',
  },
  {
    id: 'panels',
    title: 'Inspector panels',
    description: 'Right-panel tabs and shared inspector section wrapper.',
  },
  {
    id: 'captions',
    title: 'Subtitles & captions',
    description: 'Subtitle cue list, styling, text search and timing review.',
  },
  {
    id: 'agent',
    title: 'Agent & review',
    description: 'Agent chat surfaces, proposal card and before/after review.',
  },
  { id: 'dialogs', title: 'Dialogs & settings', description: 'Settings and export flows.' },
  {
    id: 'local-ai',
    title: 'Local AI prototype (dev)',
    description: 'Illustrative local-AI scenes; not part of the production editor.',
  },
] as const;

export interface EditorInventoryEntry {
  readonly name: string;
  readonly displayName: string;
  readonly source: string;
  readonly group: EditorGroupId;
  readonly summary: string;
}

/** Inventory of every visual .tsx file under apps/web/src/editor plus the root App. */
export const EDITOR_INVENTORY: readonly EditorInventoryEntry[] = [
  {
    name: 'App',
    displayName: 'App',
    source: 'apps/web/src/App.tsx',
    group: 'shell',
    summary:
      'Root application state connecting project, edits, agents, dialogs and the editor shell.',
  },
  {
    name: 'EditorShell',
    displayName: 'EditorShell',
    source: 'apps/web/src/editor/EditorShell.tsx',
    group: 'shell',
    summary: 'Workspace layout: header, sidebar, preview, timeline and right-panel tabs.',
  },
  {
    name: 'ProjectStart',
    displayName: 'ProjectStart',
    source: 'apps/web/src/editor/ProjectStart.tsx',
    group: 'shell',
    summary: 'Home page: start from media, a task or an empty shape, and open recent projects.',
  },
  {
    name: 'StartComposer',
    displayName: 'StartComposer',
    source: 'apps/web/src/editor/StartComposer.tsx',
    group: 'shell',
    summary: 'Home prompt: describe a video, attach media, choose its shape and the agent.',
  },
  {
    name: 'StartStarters',
    displayName: 'StartStarters',
    source: 'apps/web/src/editor/StartStarters.tsx',
    group: 'shell',
    summary: 'Categorized video starter cards on Home that pre-fill the composer prompt and shape.',
  },
  {
    name: 'ProjectsSidebar',
    displayName: 'ProjectsSidebar',
    source: 'apps/web/src/editor/ProjectsSidebar.tsx',
    group: 'shell',
    summary: 'Persistent projects sidebar with search, sort, hover preview card and context menu.',
  },
  {
    name: 'StartHeroVisual',
    displayName: 'StartHeroVisual',
    source: 'apps/web/src/editor/StartHeroVisual.tsx',
    group: 'shell',
    summary:
      'Decorative home page animation: loose pictures join into a film; parts for dropped files.',
  },
  {
    name: 'ProjectMenu',
    displayName: 'ProjectMenu',
    source: 'apps/web/src/editor/ProjectMenu.tsx',
    group: 'shell',
    summary: 'The ⋯ menu of a project on the home page, with its rename and remove dialogs.',
  },
  {
    name: 'DesktopWindowControls',
    displayName: 'DesktopWindowControls',
    source: 'apps/web/src/editor/DesktopWindowControls.tsx',
    group: 'shell',
    summary: 'Minimize, maximize and close controls for the packaged desktop window.',
  },
  {
    name: 'OutsideAgents',
    displayName: 'ConnectAgentSettings / ConnectedAgents',
    source: 'apps/web/src/editor/OutsideAgents.tsx',
    group: 'shell',
    summary: 'Agents connected through kator mcp: setup in Settings, and names above the chat.',
  },
  {
    name: 'LocalTasksIndicator',
    displayName: 'LocalTasksIndicator',
    source: 'apps/web/src/editor/LocalTasksIndicator.tsx',
    group: 'shell',
    summary: 'Header status and popover for server-backed local background tasks.',
  },

  {
    name: 'MediaPanel',
    displayName: 'MediaPanel',
    source: 'apps/web/src/editor/MediaPanel.tsx',
    group: 'media',
    summary:
      'Asset library shell with categories, scopes, favorites, compact search/filter/sort/view toolbar, and grid/list cards.',
  },
  {
    name: 'AssetBrowser',
    displayName: 'AssetBrowser',
    source: 'apps/web/src/editor/AssetBrowser.tsx',
    group: 'media',
    summary:
      'Derived visual browser over ASSET_REGISTRY with search, category and Khmer filtering, favorites, inline preview, and validated apply.',
  },
  {
    name: 'AssetThumbnail',
    displayName: 'AssetThumbnail',
    source: 'apps/web/src/editor/AssetThumbnail.tsx',
    group: 'media',
    summary:
      'Accurate visual thumbnails and preview specimens for captions, titles, drawn shapes, transitions, sounds, and Khmer voices.',
  },
  {
    name: 'FileBrowser',
    displayName: 'FileBrowser',
    source: 'apps/web/src/editor/FileBrowser.tsx',
    group: 'media',
    summary: 'Local folder browser reused by imports, exports and subtitle file choices.',
  },
  {
    name: 'ImportDialog',
    displayName: 'ImportDialog',
    source: 'apps/web/src/editor/ImportDialog.tsx',
    group: 'media',
    summary: 'Modal flow for browsing and linking media into the project.',
  },

  {
    name: 'PreviewMonitor',
    displayName: 'PreviewMonitor',
    source: 'apps/web/src/editor/PreviewMonitor.tsx',
    group: 'preview',
    summary: 'Preview stage, transport, zoom, safe zones, cues and transient overlays.',
  },
  {
    name: 'PanelButtons',
    displayName: 'PanelButtons',
    source: 'apps/web/src/editor/PanelButtons.tsx',
    group: 'preview',
    summary: 'Subtitles, Transcript and Voice buttons above the preview.',
  },
  {
    name: 'SourceMonitor',
    displayName: 'SourceMonitor',
    source: 'apps/web/src/editor/SourceMonitor.tsx',
    group: 'preview',
    summary:
      'Plays one asset in the preview panel and adds it, or one part of it, to the timeline.',
  },
  {
    name: 'PreviewTransform',
    displayName: 'PreviewTransform',
    source: 'apps/web/src/editor/PreviewTransform.tsx',
    group: 'preview',
    summary: 'Direct-manipulation handles for reframing and resizing a clip on stage.',
  },
  {
    name: 'PreviewLayers',
    displayName: 'OverlayVisualLayer / ExtraAudioLayer',
    source: 'apps/web/src/editor/PreviewLayers.tsx',
    group: 'preview',
    summary: 'Non-primary overlay visual loops and extra audio followers for playback.',
  },
  {
    name: 'PreviewHover',
    displayName: 'PreviewHover',
    source: 'apps/web/src/editor/PreviewHover.tsx',
    group: 'preview',
    summary: 'Outline of the clip under the pointer in the preview.',
  },
  {
    name: 'PictureMasks',
    displayName: 'PictureMasks',
    source: 'apps/web/src/editor/PictureMasks.tsx',
    group: 'preview',
    summary: 'Blur or black masks covering burned-in subtitles.',
  },
  {
    name: 'ShapeMasks',
    displayName: 'ShapeMasks',
    source: 'apps/web/src/editor/ShapeMasks.tsx',
    group: 'preview',
    summary: 'The box, circle or text that a clip is seen through in the preview.',
  },
  {
    name: 'OcrRegionOverlay',
    displayName: 'OcrRegionOverlay',
    source: 'apps/web/src/editor/OcrRegionOverlay.tsx',
    group: 'preview',
    summary: 'Draggable and keyboard-nudgeable subtitle area selection box on the preview.',
  },
  {
    name: 'CaptionOverlay',
    displayName: 'CaptionOverlay',
    source: 'apps/web/src/editor/caption-overlay.tsx',
    group: 'preview',
    summary: 'Resolves and displays the active subtitle layer on the preview.',
  },
  {
    name: 'TemplateOverlays',
    displayName: 'TemplateOverlays',
    source: 'apps/web/src/editor/template-overlay.tsx',
    group: 'preview',
    summary: 'Loads and displays server-rendered title, lower-third and callout images.',
  },
  {
    name: 'Filmstrip',
    displayName: 'Filmstrip',
    source: 'apps/web/src/editor/filmstrip.tsx',
    group: 'preview',
    summary: 'Filmstrip sprite tiles drawn across timeline clips.',
  },
  {
    name: 'LivePlayhead',
    displayName: 'LivePlayhead',
    source: 'apps/web/src/editor/playback-clock.tsx',
    group: 'preview',
    summary: 'Playhead clock binding used by preview and timeline while playing.',
  },
  {
    name: 'ProxyPreparationPanel',
    displayName: 'ProxyPreparationPanel',
    source: 'apps/web/src/editor/proxy-preparation.tsx',
    group: 'preview',
    summary: 'Shows proxy preparation progress with cancel and retry actions.',
  },
  {
    name: 'AudioLevelMeter',
    displayName: 'AudioLevelMeter',
    source: 'apps/web/src/editor/AudioLevelMeter.tsx',
    group: 'preview',
    summary: 'Stereo master audio level meter with peak and clip indicators.',
  },

  {
    name: 'TimelinePanel',
    displayName: 'TimelinePanel',
    source: 'apps/web/src/editor/TimelinePanel.tsx',
    group: 'timeline',
    summary: 'Timeline ruler, tracks, clips, playhead, zoom, snapping and add-title/track menus.',
  },
  {
    name: 'AudioTrackSection',
    displayName: 'AudioTrackSection',
    source: 'apps/web/src/editor/AudioTrackSection.tsx',
    group: 'timeline',
    summary: 'Audio lane controls and clip section inside the timeline.',
  },
  {
    name: 'InspectorSection',
    displayName: 'InspectorSection',
    source: 'apps/web/src/editor/InspectorSection.tsx',
    group: 'timeline',
    summary: 'Collapsible inspector section wrapper with optional divide and actions.',
  },
  {
    name: 'ShortcutsSettings',
    displayName: 'ShortcutsSettings',
    source: 'apps/web/src/editor/ShortcutsSettings.tsx',
    group: 'shell',
    summary: 'Every editor shortcut, by task.',
  },
  {
    name: 'PictureSections',
    displayName: 'PictureSections',
    source: 'apps/web/src/editor/PictureSections.tsx',
    group: 'timeline',
    summary: 'Position, size, angle, crop and fill of the selected picture.',
  },
  {
    name: 'TimingSection',
    displayName: 'TimingSection',
    source: 'apps/web/src/editor/TimingSection.tsx',
    group: 'timeline',
    summary: 'Start, source part, speed and length of the selected clip.',
  },
  {
    name: 'LookSections',
    displayName: 'LookSections',
    source: 'apps/web/src/editor/LookSections.tsx',
    group: 'timeline',
    summary: 'Turn buttons, opacity, colour and fades of the selected clip.',
  },
  {
    name: 'TransitionSection',
    displayName: 'TransitionSection',
    source: 'apps/web/src/editor/TransitionSection.tsx',
    group: 'timeline',
    summary: 'Kind, side and length of the transition from the clip before the selected one.',
  },
  {
    name: 'KeyframeControls',
    displayName: 'KeyframeControls',
    source: 'apps/web/src/editor/KeyframeControls.tsx',
    group: 'timeline',
    summary: 'Add, remove, step through and ease the keyframes of one group of settings.',
  },
  {
    name: 'ShapeSection',
    displayName: 'ShapeSection',
    source: 'apps/web/src/editor/ShapeSection.tsx',
    group: 'timeline',
    summary: 'Mask of the selected clip: kind, place, size, soft edge and keyframes.',
  },
  {
    name: 'TitleSections',
    displayName: 'TitleSections',
    source: 'apps/web/src/editor/TitleSections.tsx',
    group: 'timeline',
    summary: 'Place, movement, mask and opacity of the selected title.',
  },
  {
    name: 'SharedVolumeSection',
    displayName: 'SharedVolumeSection',
    source: 'apps/web/src/editor/SharedVolumeSection.tsx',
    group: 'timeline',
    summary: 'Turn buttons, opacity, colour and fades of the selected clip.',
  },
  {
    name: 'TimelineKeyframes',
    displayName: 'TimelineKeyframes',
    source: 'apps/web/src/editor/TimelineKeyframes.tsx',
    group: 'timeline',
    summary: 'Keyframes of the selected clips on the timeline ruler.',
  },
  {
    name: 'TimelineMarkers',
    displayName: 'TimelineMarkers',
    source: 'apps/web/src/editor/TimelineMarkers.tsx',
    group: 'timeline',
    summary: 'Named markers on the timeline ruler.',
  },
  {
    name: 'SoundLibrary',
    displayName: 'SoundLibrary',
    source: 'apps/web/src/editor/SoundLibrary.tsx',
    group: 'media',
    summary: 'Built-in sound effects to play, star and place at the playhead.',
  },
  {
    name: 'MusicLibrary',
    displayName: 'MusicLibrary',
    source: 'apps/web/src/editor/MusicLibrary.tsx',
    group: 'media',
    summary: 'Built-in CC0 music tracks to play, star and place at the playhead.',
  },
  {
    name: 'TransitionLibrary',
    displayName: 'TransitionLibrary',
    source: 'apps/web/src/editor/TransitionLibrary.tsx',
    group: 'media',
    summary: 'The transitions, to put at the cut of the selected clip.',
  },
  {
    name: 'ShapeLibrary',
    displayName: 'ShapeLibrary',
    source: 'apps/web/src/editor/ShapeLibrary.tsx',
    group: 'media',
    summary: 'Boxes, circles, lines and arrows, to put at the playhead.',
  },
  {
    name: 'DrawnShapeSection',
    displayName: 'DrawnShapeSection',
    source: 'apps/web/src/editor/DrawnShapeSection.tsx',
    group: 'timeline',
    summary: 'Kind, size, colors and entrance of a drawn shape.',
  },
  {
    name: 'GroupSection',
    displayName: 'GroupSection',
    source: 'apps/web/src/editor/GroupSection.tsx',
    group: 'timeline',
    summary: 'Name of a group, with buttons to open it and to ungroup it.',
  },
  {
    name: 'DrawnShape',
    displayName: 'DrawnShape',
    source: 'apps/web/src/editor/DrawnShape.tsx',
    group: 'preview',
    summary: 'A box, circle, line or arrow drawn over the stage as the export draws it.',
  },
  {
    name: 'BeatMarkersDialog',
    displayName: 'BeatMarkersDialog',
    source: 'apps/web/src/editor/BeatMarkersDialog.tsx',
    group: 'timeline',
    summary: 'Finds the beats of a clip and marks them on the timeline.',
  },
  {
    name: 'AlignControls',
    displayName: 'AlignControls',
    source: 'apps/web/src/editor/AlignControls.tsx',
    group: 'timeline',
    summary: 'Aligns the selected pictures to the edges or middle of the frame.',
  },
  {
    name: 'ClipInspector',
    displayName: 'ClipInspector',
    source: 'apps/web/src/editor/ClipInspector.tsx',
    group: 'timeline',
    summary: 'Selected clip fields for placement, framing, audio, masks and subtitles.',
  },
  {
    name: 'StageSettings',
    displayName: 'StageSettings',
    source: 'apps/web/src/editor/StageSettings.tsx',
    group: 'timeline',
    summary: 'Stage size presets plus exact width and height validation.',
  },
  {
    name: 'TemplateComposer',
    displayName: 'TemplateComposer',
    source: 'apps/web/src/editor/TemplateComposer.tsx',
    group: 'timeline',
    summary: 'Title template picker with text, placement and duration controls.',
  },
  {
    name: 'FreeTitleFields',
    displayName: 'FreeTitleFields',
    source: 'apps/web/src/editor/FreeTitleFields.tsx',
    group: 'timeline',
    summary: 'Font, size, position, colour and spacing of a free-text title.',
  },
  {
    name: 'FontFields',
    displayName: 'FontFields',
    source: 'apps/web/src/editor/FontFields.tsx',
    group: 'timeline',
    summary: 'Font and weight of a title or of a text mask.',
  },
  {
    name: 'ColorSwatches',
    displayName: 'ColorSwatches',
    source: 'apps/web/src/editor/ColorSwatches.tsx',
    group: 'timeline',
    summary: 'Ready text colours, with an optional picker for any other colour.',
  },
  {
    name: 'CheckpointList',
    displayName: 'CheckpointList',
    source: 'apps/web/src/editor/CheckpointList.tsx',
    group: 'timeline',
    summary: 'Checkpoint history rows with explicit restore confirmation.',
  },

  {
    name: 'RightPanel',
    displayName: 'RightPanel',
    source: 'apps/web/src/editor/RightPanel.tsx',
    group: 'panels',
    summary: 'Tabbed right panel hosting Inspector, Subtitles, Transcript and Review views.',
  },
  {
    name: 'TranscriptPanel',
    displayName: 'TranscriptPanel',
    source: 'apps/web/src/editor/TranscriptPanel.tsx',
    group: 'captions',
    summary: 'Transcript sources, tracks, OCR region, review and line integrity controls.',
  },
  {
    name: 'CaptionsPanel',
    displayName: 'CaptionsPanel',
    source: 'apps/web/src/editor/CaptionsPanel.tsx',
    group: 'captions',
    summary: 'Subtitle cue list, text editing, timing, styling, SRT import and find/replace.',
  },
  {
    name: 'AddVoiceDialog',
    displayName: 'AddVoiceDialog',
    source: 'apps/web/src/editor/AddVoiceDialog.tsx',
    group: 'captions',
    summary: 'Saves a recording the user may use as a voice on this computer.',
  },
  {
    name: 'MissingModel',
    displayName: 'MissingModel',
    source: 'apps/web/src/editor/MissingModel.tsx',
    group: 'captions',
    summary: 'Says a local model is missing where it is needed, and downloads it there.',
  },
  {
    name: 'VoicePanel',
    displayName: 'VoicePanel',
    source: 'apps/web/src/editor/VoicePanel.tsx',
    group: 'captions',
    summary: 'Local AI voiceover generation and line synthesis controls.',
  },
  {
    name: 'DubbingPanel',
    displayName: 'DubbingPanel',
    source: 'apps/web/src/editor/DubbingPanel.tsx',
    group: 'captions',
    summary:
      'Khmer dubbing controls, missing-model setup, per-line caption/dialogue review, and staging.',
  },
  {
    name: 'DubbingWorkspace',
    displayName: 'DubbingWorkspace',
    source: 'apps/web/src/editor/DubbingWorkspace.tsx',
    group: 'captions',
    summary:
      'Stateful client wrapper connecting DubbingPanel to server dubbing sessions and actionable error banners.',
  },

  {
    name: 'AgentPanel',
    displayName: 'AgentPanel',
    source: 'apps/web/src/editor/AgentPanel.tsx',
    group: 'agent',
    summary: 'Sidebar container for the agent workspace and its actions.',
  },
  {
    name: 'AgentChatPanel',
    displayName: 'AgentChatPanel',
    source: 'apps/web/src/editor/AgentChatPanel.tsx',
    group: 'agent',
    summary:
      'Agent chat thread, suggestions, composer, provider/model picker, live steps and attachment chips.',
  },
  {
    name: 'ToolIcon',
    displayName: 'ToolIcon',
    source: 'apps/web/src/editor/agent-tools.tsx',
    group: 'agent',
    summary: 'Icon and plain words for what each agent tool does, while it runs and afterwards.',
  },
  {
    name: 'ChatMarkdown',
    displayName: 'ChatMarkdown',
    source: 'apps/web/src/editor/ChatMarkdown.tsx',
    group: 'agent',
    summary: 'Renders formatted assistant replies while keeping HTML and remote media inert.',
  },
  {
    name: 'ChatList',
    displayName: 'ChatList',
    source: 'apps/web/src/editor/ChatList.tsx',
    group: 'agent',
    summary: "The project's chats, with search, rename and delete.",
  },
  {
    name: 'ChatMediaThumb',
    displayName: 'ChatMediaThumb',
    source: 'apps/web/src/editor/ChatMedia.tsx',
    group: 'agent',
    summary: 'Small picture or kind icon of media attached to a chat message.',
  },
  {
    name: 'AgentExportCard',
    displayName: 'AgentExportCard',
    source: 'apps/web/src/editor/AgentExportCard.tsx',
    group: 'agent',
    summary: 'Progress, Cancel and the finished file of an export the agent started.',
  },
  {
    name: 'EditModePicker',
    displayName: 'EditModePicker',
    source: 'apps/web/src/editor/EditModePicker.tsx',
    group: 'agent',
    summary: 'Selects the app-wide edit mode from the chat composer or Settings.',
  },
  {
    name: 'ProposalReviewPanel',
    displayName: 'ProposalReviewPanel',
    source: 'apps/web/src/editor/ProposalReviewPanel.tsx',
    group: 'agent',
    summary: 'Revision proposal status, before/after comparison, diff and approve/reject actions.',
  },

  {
    name: 'UploadsSettings',
    displayName: 'UploadsSettings',
    source: 'apps/web/src/editor/UploadsSettings.tsx',
    group: 'dialogs',
    summary: 'Settings section that lists uploaded media and removes copies no project uses.',
  },
  {
    name: 'DiagnosticsSettings',
    displayName: 'DiagnosticsSettings',
    source: 'apps/web/src/editor/DiagnosticsSettings.tsx',
    group: 'dialogs',
    summary: 'Settings section to toggle, inspect, save and clear local diagnostic logs.',
  },
  {
    name: 'RuntimeResourceMonitor',
    displayName: 'RuntimeResourceMonitor',
    source: 'apps/web/src/editor/RuntimeResourceMonitor.tsx',
    group: 'dialogs',
    summary:
      'Live Rust-backed resource monitor for Kator processes, memory, CPU, disk I/O and storage space.',
  },
  {
    name: 'WelcomeScreen',
    displayName: 'WelcomeScreen',
    source: 'apps/web/src/editor/WelcomeScreen.tsx',
    group: 'dialogs',
    summary:
      'First-time welcome and setup screen for language, AI agents, local AI models and diagnostics.',
  },
  {
    name: 'TelemetryNotice',
    displayName: 'TelemetryNotice',
    source: 'apps/web/src/editor/TelemetryNotice.tsx',
    group: 'dialogs',
    summary: 'First-run notice that basic usage stats are on, with a way to turn them off.',
  },
  {
    name: 'PreviewStorageSettings',
    displayName: 'PreviewStorageSettings',
    source: 'apps/web/src/editor/PreviewStorageSettings.tsx',
    group: 'dialogs',
    summary: 'Settings row that chooses how much space previews may use.',
  },
  {
    name: 'HardwareSettings',
    displayName: 'HardwareSettings',
    source: 'apps/web/src/editor/HardwareSettings.tsx',
    group: 'dialogs',
    summary: 'Settings page that shows the computer and what local AI runs on.',
  },
  {
    name: 'LocalModelsSettings',
    displayName: 'LocalModelsSettings',
    source: 'apps/web/src/editor/LocalModelsSettings.tsx',
    group: 'dialogs',
    summary: 'Settings page that explains, downloads, checks and removes local models.',
  },
  {
    name: 'ProviderList',
    displayName: 'ProviderList',
    source: 'apps/web/src/editor/ProviderList.tsx',
    group: 'dialogs',
    summary: 'Provider versions, accounts, sign-in and on/off switches in Settings.',
  },
  {
    name: 'ProviderCheck',
    displayName: 'ProviderCheck',
    source: 'apps/web/src/editor/ProviderList.tsx',
    group: 'dialogs',
    summary: 'Shows when providers were last checked, with a button to check them again.',
  },
  {
    name: 'ModelDownloadButton',
    displayName: 'ModelDownloadButton',
    source: 'apps/web/src/editor/ModelDownloadButton.tsx',
    group: 'shell',
    summary: 'Header button that shows model download progress and opens Local AI settings.',
  },
  {
    name: 'UpdateButton',
    displayName: 'UpdateButton',
    source: 'apps/web/src/editor/UpdateButton.tsx',
    group: 'shell',
    summary: 'Header button that downloads an update, shows its progress and restarts Kator.',
  },
  {
    name: 'UpdateSettings',
    displayName: 'UpdateSettings',
    source: 'apps/web/src/editor/UpdateSettings.tsx',
    group: 'dialogs',
    summary:
      'Settings section that installs desktop app updates and goes back to the previous version.',
  },
  {
    name: 'SettingsDialog',
    displayName: 'SettingsDialog',
    source: 'apps/web/src/editor/SettingsDialog.tsx',
    group: 'dialogs',
    summary:
      'Settings modal covering system, language, local AI, agents and provider configuration.',
  },
  {
    name: 'ExportDialog',
    displayName: 'ExportDialog',
    source: 'apps/web/src/editor/ExportDialog.tsx',
    group: 'dialogs',
    summary: 'Export range, destination, progress, cancellation and output location actions.',
  },

  {
    name: 'LocalAiPrototype',
    displayName: 'LocalAiPrototype',
    source: 'apps/web/src/editor/local-ai/LocalAiPrototype.tsx',
    group: 'local-ai',
    summary: 'Development-only local AI workspace prototype with five illustrative scenes.',
  },
  {
    name: 'DialogueView',
    displayName: 'DialogueView',
    source: 'apps/web/src/editor/local-ai/DialogueView.tsx',
    group: 'local-ai',
    summary: 'Prototype dialogue table with original/Khmer columns, review state and timing flags.',
  },
  {
    name: 'AudioInspector',
    displayName: 'AudioInspector',
    source: 'apps/web/src/editor/local-ai/AudioInspector.tsx',
    group: 'local-ai',
    summary: 'Prototype inspector for dialogue separation and stem mix.',
  },
  {
    name: 'PreviewStage',
    displayName: 'PreviewStage',
    source: 'apps/web/src/editor/local-ai/PreviewStage.tsx',
    group: 'local-ai',
    summary: 'Prototype preview stage with sample footage, subtitle overlay and OCR region.',
  },
  {
    name: 'TimelinePanelMock',
    displayName: 'TimelinePanelMock',
    source: 'apps/web/src/editor/local-ai/TimelinePanelMock.tsx',
    group: 'local-ai',
    summary: 'Prototype timeline mock for the local AI scenes.',
  },
  {
    name: 'TranscriptPanelMock',
    displayName: 'TranscriptPanelMock',
    source: 'apps/web/src/editor/local-ai/TranscriptPanelMock.tsx',
    group: 'local-ai',
    summary: 'Prototype transcript source, OCR area and sample flow.',
  },
  {
    name: 'LocalAiSettings',
    displayName: 'LocalAiSettings',
    source: 'apps/web/src/editor/local-ai/LocalAiSettings.tsx',
    group: 'local-ai',
    summary: 'Prototype local model management page.',
  },
  {
    name: 'InstallDialog',
    displayName: 'InstallDialog',
    source: 'apps/web/src/editor/local-ai/InstallDialog.tsx',
    group: 'local-ai',
    summary: 'Prototype local model installation dialog.',
  },
  {
    name: 'TranslationModal',
    displayName: 'TranslationModal',
    source: 'apps/web/src/editor/local-ai/TranslationModal.tsx',
    group: 'local-ai',
    summary: 'Prototype translation consent and subtitle import modal.',
  },
] as const;

export function editorComponentsForGroup(group: EditorGroupId): readonly EditorInventoryEntry[] {
  return EDITOR_INVENTORY.filter((entry) => entry.group === group);
}
