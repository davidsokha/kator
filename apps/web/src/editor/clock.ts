/** Seconds as `m:ss.d` (or `m:ss.ddd`), the way times are typed in the editor's fields. */
export function formatClock(seconds: number, decimals = 1): string {
  const scale = 10 ** decimals;
  const total = Math.max(0, Math.round(seconds * scale));
  const minutes = Math.floor(total / (60 * scale));
  const rest = (total - minutes * 60 * scale) / scale;
  return `${String(minutes)}:${rest.toFixed(decimals).padStart(decimals + 3, '0')}`;
}

/** A length in whole seconds as `m:ss`, for cards and lists. */
export function formatLength(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  return `${String(Math.floor(total / 60))}:${String(total % 60).padStart(2, '0')}`;
}

/** Reads `83.5`, `1:23.5`, `1:02:03` or a comma decimal; null when it is not a time. */
export function parseClock(text: string): number | null {
  const match = /^(?:(?:(\d+):)?(\d+):)?(\d+(?:[.,]\d+)?)$/.exec(text.trim());
  if (!match) return null;
  const seconds = Number(match[3]!.replace(',', '.'));
  if (match[2] !== undefined && seconds >= 60) return null;
  return Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + seconds;
}
