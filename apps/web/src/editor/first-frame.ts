import { clampMediaOffset } from './preview-seek-scheduler.js';

/** How long the wanted frame may take to be reported once the video is in place. */
export const FIRST_FRAME_WAIT_MS = 250;
const UNKNOWN_FRAME_SECONDS = 0.1;

/**
 * Keeps a video that just got a new source unseen until it shows the frame at `wanted()`. A browser
 * can draw the first frame of a file before it has gone to another place in it, which would flash
 * up in the preview. Returns what ends the wait, for when the source changes again.
 */
export function hideUntilFrame(
  video: HTMLVideoElement,
  wanted: () => number,
  frameSeconds: () => number | undefined = () => undefined,
): () => void {
  if (typeof video.requestVideoFrameCallback !== 'function') return () => undefined;
  let callback = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stopTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const show = () => {
    stopTimer();
    video.cancelVideoFrameCallback(callback);
    for (const event of ['loadeddata', 'seeked']) video.removeEventListener(event, inPlace);
    video.removeEventListener('error', show);
    delete video.dataset.firstFrame;
  };
  // Not every file says exactly which frame is where, so do not wait for it forever.
  const inPlace = () => {
    stopTimer();
    timer = setTimeout(() => {
      timer = null;
      // Another jump has begun; its own `seeked` starts the wait again.
      if (!video.seeking) show();
    }, FIRST_FRAME_WAIT_MS);
  };
  const onFrame = (_now: number, { mediaTime }: { readonly mediaTime: number }) => {
    // A frame is seen from its own time until that of the next one.
    const frame = frameSeconds() ?? UNKNOWN_FRAME_SECONDS;
    const since = clampMediaOffset(video, wanted()) - mediaTime;
    if (since > -frame / 2 && since < frame * 0.98) show();
    else callback = video.requestVideoFrameCallback(onFrame);
  };
  video.dataset.firstFrame = 'pending';
  callback = video.requestVideoFrameCallback(onFrame);
  for (const event of ['loadeddata', 'seeked']) video.addEventListener(event, inPlace);
  video.addEventListener('error', show);
  return show;
}
