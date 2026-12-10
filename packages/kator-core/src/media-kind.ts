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

export function inferMediaKind(codec: string, aliasPath: string): 'video' | 'audio' | 'image' {
  const lower = `${codec} ${aliasPath}`.toLowerCase();
  if (
    lower.includes('wav') ||
    lower.includes('aac') ||
    lower.includes('mp3') ||
    lower.includes('pcm') ||
    lower.includes('flac')
  ) {
    return 'audio';
  }
  if (
    lower.includes('png') ||
    lower.includes('jpg') ||
    lower.includes('jpeg') ||
    lower.includes('webp')
  ) {
    return 'image';
  }
  return 'video';
}
