import { useState } from 'react';
import { AudioWaveformIcon, FilmIcon, ImageIcon } from '../ui/icons.js';

/** Project media named in a message. */
export interface ChatMediaRef {
  readonly id: string;
  readonly name: string;
}

/** A project media item that can be attached to a message. */
export interface AttachableMedia extends ChatMediaRef {
  readonly kind?: 'video' | 'audio' | 'image' | undefined;
  readonly thumbnailUrl?: string | undefined;
}

const HEADING = 'Attached project media:';

/** Turns are text-only, so attached media travel as references the agent's tools can resolve. */
export function withAttachedMedia(text: string, media: readonly ChatMediaRef[]): string {
  if (media.length === 0) return text;
  const lines = media.map((item) => `- ${item.name} (${item.id})`);
  return `${text}\n\n${HEADING}\n${lines.join('\n')}`;
}

/** Undoes `withAttachedMedia`, for chats saved when the thread kept the references as text. */
export function splitAttachedMedia(text: string): {
  readonly text: string;
  readonly media: readonly ChatMediaRef[];
} {
  const at = text.lastIndexOf(`\n\n${HEADING}\n`);
  if (at < 0) return { text, media: [] };
  const media: ChatMediaRef[] = [];
  for (const line of text.slice(at + HEADING.length + 3).split('\n')) {
    const match = /^- (.+) \(([^()]+)\)$/.exec(line);
    if (!match) return { text, media: [] };
    media.push({ name: match[1]!, id: match[2]! });
  }
  return { text: text.slice(0, at), media };
}

/** The item's picture, or an icon for its kind when there is none or it cannot be loaded. */
export function ChatMediaThumb({ item }: { readonly item: AttachableMedia }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const url = item.thumbnailUrl;
  const Icon =
    item.kind === 'audio' ? AudioWaveformIcon : item.kind === 'image' ? ImageIcon : FilmIcon;
  return (
    <span className="kator-chat-thumb" aria-hidden="true">
      {url && url !== failedUrl ? (
        <img src={url} alt="" draggable={false} onError={() => setFailedUrl(url)} />
      ) : (
        <Icon size={12} />
      )}
    </span>
  );
}
