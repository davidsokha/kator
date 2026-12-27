export function inferTrackKind(trackId: string, firstTag?: string): 'video' | 'audio' | 'overlay' {
  const lower = trackId.toLowerCase();
  if (lower.startsWith('a') || lower.includes('audio') || firstTag === 'audio') {
    return 'audio';
  }
  if (
    lower.startsWith('t') ||
    lower.includes('title') ||
    lower.includes('overlay') ||
    firstTag === 'iframe'
  ) {
    return 'overlay';
  }
  return 'video';
}

export const SUPPORTED_MEDIA = {
  '.mp4': { kind: 'video' },
  '.webm': { kind: 'video' },
  '.mov': { kind: 'video' },
  '.mkv': { kind: 'video' },
  '.mp3': { kind: 'audio' },
  '.wav': { kind: 'audio' },
  '.m4a': { kind: 'audio' },
  '.jpg': { kind: 'image' },
  '.jpeg': { kind: 'image' },
  '.png': { kind: 'image' },
  '.webp': { kind: 'image' },
  // Drawn into a PNG when it is imported.
  '.svg': { kind: 'image' },
} as const;

export function inferMediaKind(codec: string, aliasPath: string): 'video' | 'audio' | 'image' {
  const extension = /\.[^.\/]+$/.exec(aliasPath.toLowerCase())?.[0];
  if (extension && Object.hasOwn(SUPPORTED_MEDIA, extension)) {
    return SUPPORTED_MEDIA[extension as keyof typeof SUPPORTED_MEDIA].kind;
  }

  // Older registered aliases may lack a known extension. Match the codec, never the filename.
  if (/^(?:aac|alac|mp3|flac|opus|vorbis|pcm_.+)$/i.test(codec)) return 'audio';
  if (/^(?:png|mjpeg|jpeg|webp)$/i.test(codec)) return 'image';
  return 'video';
}
