/**
 * Dev-only mock agent planning: turns a chat prompt into a trim of the first clip that the
 * server will accept. It makes no model call. A request the clip cannot meet is explained in
 * words instead of being staged as a proposal that can never be applied.
 */
export type MockTrimPlan =
  | { readonly kind: 'trim'; readonly targetSeconds: number; readonly frames: number }
  | { readonly kind: 'explain'; readonly message: string };

const LENGTH_PATTERN = /(\d+(?:\.\d+)?)\s*-?\s*(?:s|sec|secs|second|seconds)\b/;

/** Reads a requested length in seconds from the prompt, if it names one. */
export function requestedSeconds(prompt: string): number | null {
  const lower = prompt.toLowerCase();
  const match = LENGTH_PATTERN.exec(lower);
  if (match?.[1]) return Number(match[1]);
  if (/\b(reel|quick)\b/.test(lower)) return 3;
  return null;
}

export function planMockTrim(
  prompt: string,
  clipLabel: string,
  sourceSeconds: number,
  fpsNumerator: number,
  fpsDenominator: number,
): MockTrimPlan {
  const framesPerSecond = fpsNumerator / fpsDenominator;
  const sourceFrames = Math.floor(sourceSeconds * framesPerSecond + 1e-9);
  const requested = requestedSeconds(prompt);
  const sourceText = formatSeconds(sourceSeconds);

  if (requested !== null && requested <= 0) {
    return {
      kind: 'explain',
      message: 'A clip needs some length, so I left the timeline as it is.',
    };
  }
  if (requested !== null && requested * framesPerSecond >= sourceFrames) {
    return {
      kind: 'explain',
      message:
        `"${clipLabel}" is only ${sourceText} long, so I can't make it ${formatSeconds(requested)}. ` +
        `The mock agent only trims this first clip. Try a length under ${sourceText}.`,
    };
  }

  // With no length named, keep about three quarters of the clip, in whole seconds when possible.
  const targetSeconds = requested ?? Math.max(1, Math.round(sourceSeconds * 0.75));
  const frames = Math.max(
    1,
    Math.min(sourceFrames - 1, Math.round(targetSeconds * framesPerSecond)),
  );
  return { kind: 'trim', targetSeconds: frames / framesPerSecond, frames };
}

export function formatSeconds(seconds: number): string {
  const rounded = Math.round(seconds * 10) / 10;
  return `${Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)}s`;
}

/** A UI tool call the dev mock agent makes instead of staging an edit. */
export interface MockUiCall {
  readonly tool: 'ui_seek' | 'ui_select_clip' | 'ui_open_tab';
  readonly args: Record<string, unknown>;
}

const SEEK_PATTERN =
  /\b(?:seek|go|jump|move)\s+to\s+(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds)?\b/;
const SELECT_CLIP_PATTERN = /\b(?:select|show)\s+(clip-[a-z0-9_-]+)/;

/**
 * Dev-only: "seek to 3s" or "select clip-02" makes the mock agent drive the editor view
 * through the UI tools rather than propose an edit. Returns an empty list otherwise.
 */
export function planMockUiCalls(prompt: string): readonly MockUiCall[] {
  const lower = prompt.toLowerCase();
  const calls: MockUiCall[] = [];
  const seek = SEEK_PATTERN.exec(lower);
  if (seek?.[1]) calls.push({ tool: 'ui_seek', args: { seconds: Number(seek[1]) } });
  const select = SELECT_CLIP_PATTERN.exec(lower);
  if (select?.[1]) {
    calls.push({ tool: 'ui_select_clip', args: { clipId: select[1] } });
    calls.push({ tool: 'ui_open_tab', args: { tab: 'inspector' } });
  }
  return calls;
}
