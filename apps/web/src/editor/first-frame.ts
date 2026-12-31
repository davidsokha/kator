import { clampMediaOffset } from './preview-seek-scheduler.js';

/** How long the wanted frame may take to be reported once the video is in place. */
export const FIRST_FRAME_WAIT_MS = 250;
const UNKNOWN_FRAME_SECONDS = 0.1;

/** A held frame is seen for a moment only, so it need not be larger than this. */
const HELD_FRAME_MAX_WIDTH = 1280;

/**
 * Copies the frame a video shows now, to cover the time its next source needs to load: a video
 * without a decoded frame is black. Returns false when there is no frame to copy, which leaves
 * a frame held before in place.
 */
export function holdFrame(video: HTMLVideoElement, canvas: HTMLCanvasElement): boolean {
  if (video.readyState < 2 || !video.videoWidth || video.dataset.firstFrame !== undefined) {
    return false;
  }
  const scale = Math.min(1, HELD_FRAME_MAX_WIDTH / video.videoWidth);
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  const context = canvas.getContext('2d');
  if (!context) return false;
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  return true;
}

/**
 * Keeps a video that just got a new source unseen until it shows the frame at `wanted()`. A browser
 * can draw the first frame of a file before it has gone to another place in it, which would flash
 * up in the preview. Returns what ends the wait, for when the source changes again. `onShown` runs
 * once the video can be seen.
 */
export function hideUntilFrame(
  video: HTMLVideoElement,
  wanted: () => number,
  frameSeconds: () => number | undefined = () => undefined,
  scrubbing: () => boolean = () => false,
  onShown: () => void = () => undefined,
): () => void {
  if (typeof video.requestVideoFrameCallback !== 'function') {
    onShown();
    return () => undefined;
  }
  let callback = 0;
  let hasSeeked = false;
  let done = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stopTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const show = () => {
    if (done) return;
    done = true;
    stopTimer();
    video.cancelVideoFrameCallback(callback);
    for (const event of ['loadeddata', 'seeked']) video.removeEventListener(event, inPlace);
    video.removeEventListener('error', show);
    delete video.dataset.firstFrame;
    onShown();
  };
  // Not every file says exactly which frame is where, so do not wait for it forever.
  const inPlace = (event: Event) => {
    if (done) return;
    if (event.type === 'seeked') hasSeeked = true;
    stopTimer();
    timer = setTimeout(() => {
      timer = null;
      // Another jump has begun; its own `seeked` starts the wait again.
      if (!done && !video.seeking) show();
    }, FIRST_FRAME_WAIT_MS);
  };
  const onFrame = (_now: number, { mediaTime }: { readonly mediaTime: number }) => {
    if (done) return;
    // A frame is seen from its own time until that of the next one.
    const frame = frameSeconds() ?? UNKNOWN_FRAME_SECONDS;
    const since = clampMediaOffset(video, wanted()) - mediaTime;
    if (since > -frame / 2 && since < frame * 0.98) show();
    // While scrubbing, `wanted()` keeps moving ahead of the decoder; once a seek has finished
    // and the presented frame matches that seek (not stale frame 0), reveal the video immediately.
    else if (
      hasSeeked &&
      scrubbing() &&
      mediaTime > 0 &&
      Math.abs(video.currentTime - mediaTime) < frame
    ) {
      show();
    } else callback = video.requestVideoFrameCallback(onFrame);
  };
  video.dataset.firstFrame = 'pending';
  callback = video.requestVideoFrameCallback(onFrame);
  for (const event of ['loadeddata', 'seeked']) video.addEventListener(event, inPlace);
  video.addEventListener('error', show);
  return show;
}
