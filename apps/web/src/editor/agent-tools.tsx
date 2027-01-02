import type { DiagnosticAllowedToolName } from '@kator/contracts';
import { translate, type SupportedLocale } from '../i18n/index.js';
import {
  AlertTriangleIcon,
  AudioWaveformIcon,
  CaptionsIcon,
  DownloadIcon,
  FilmIcon,
  HistoryIcon,
  MicrophoneIcon,
  MusicIcon,
  ScissorsIcon,
  TranslateIcon,
} from '../ui/icons.js';
import type { TurnToolCall } from './turn-activity.js';

const TOOL_ICONS: Record<DiagnosticAllowedToolName, typeof FilmIcon> = {
  get_project_summary: FilmIcon,
  get_revision: HistoryIcon,
  list_checkpoints: HistoryIcon,
  get_capabilities: FilmIcon,
  get_production_guide: FilmIcon,
  get_local_tasks: FilmIcon,
  list_audio_tracks: AudioWaveformIcon,
  select_audio_track: AudioWaveformIcon,
  list_subtitle_streams: CaptionsIcon,
  list_transcripts: CaptionsIcon,
  list_voices: MicrophoneIcon,
  get_captions: CaptionsIcon,
  get_transcript: CaptionsIcon,
  detect_silences: AudioWaveformIcon,
  find_beats: AudioWaveformIcon,
  list_assets: FilmIcon,
  list_sound_effects: AudioWaveformIcon,
  list_music_tracks: MusicIcon,
  make_clip: FilmIcon,
  make_motion_sequence: FilmIcon,
  install_local_model: FilmIcon,
  make_speech: MicrophoneIcon,
  dub_clip: MicrophoneIcon,
  get_clip_page: FilmIcon,
  sample_ocr: CaptionsIcon,
  extract_subtitles: CaptionsIcon,
  transcribe_asset: MicrophoneIcon,
  ocr_subtitles: CaptionsIcon,
  translate_captions: TranslateIcon,
  find_shots: FilmIcon,
  get_contact_sheet: FilmIcon,
  get_edit_frames: FilmIcon,
  listen_to_edit: AudioWaveformIcon,
  export_sequence: DownloadIcon,
  propose_revision: ScissorsIcon,
  assemble_rough_cut: ScissorsIcon,
  ui_seek: FilmIcon,
  ui_select_clip: FilmIcon,
  ui_select_media: FilmIcon,
  ui_open_tab: FilmIcon,
};

function isKnownTool(name: string): name is DiagnosticAllowedToolName {
  return Object.hasOwn(TOOL_ICONS, name);
}

/** "Looking through the shots" while it runs, "Looked through the shots" afterwards. */
export function toolLabel(name: string, tense: 'now' | 'past', locale: SupportedLocale): string {
  if (tense === 'now') {
    return isKnownTool(name)
      ? translate(locale, `agent.toolNow.${name}`)
      : translate(locale, 'agent.toolNow.other', { name });
  }
  return isKnownTool(name)
    ? translate(locale, `agent.tool.${name}`)
    : translate(locale, 'agent.tool.other', { name });
}

export function ToolIcon({ name }: { readonly name: string }) {
  const Icon = isKnownTool(name) ? TOOL_ICONS[name] : FilmIcon;
  return <Icon size={16} />;
}

/** One line for the actions that ended; null while none has. */
export function summarizeCalls(
  calls: readonly TurnToolCall[],
  locale: SupportedLocale,
): { readonly text: string; readonly icon: React.ReactNode } | null {
  const done = calls.filter(({ state }) => state === 'done');
  const failed = calls.filter(({ state }) => state === 'failed');
  if (done.length === 0) {
    const last = calls.findLast(({ state }) => state !== 'running');
    if (!last) return null;
    return {
      text: translate(locale, last.state === 'failed' ? 'agent.toolFailed' : 'agent.toolStopped', {
        action: toolLabel(last.name, 'now', locale),
      }),
      icon: <AlertTriangleIcon size={16} />,
    };
  }
  const counts = new Map<string, number>();
  for (const { name } of done) {
    const label = toolLabel(name, 'past', locale);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const labels = [...counts.entries()].map(([label, count], index) => {
    const text = index === 0 ? label : label.charAt(0).toLowerCase() + label.slice(1);
    return count > 1 ? `${text} ×${String(count)}` : text;
  });
  const text = labels.join(', ');
  return {
    text:
      failed.length > 0
        ? translate(locale, 'agent.toolsSomeFailed', { actions: text, count: failed.length })
        : text,
    icon: <ToolIcon name={done[0]!.name} />,
  };
}
