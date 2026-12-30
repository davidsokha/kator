import { SUPPORTED_MEDIA } from '@kator/core';

/** The browser file picker's filter, from the same list the server imports. */
export const UPLOAD_ACCEPT = Object.keys(SUPPORTED_MEDIA).join(',');

/** Whether a file's extension is one Kator can import. The server still probes the content. */
export function isImportableName(name: string): boolean {
  return Object.hasOwn(SUPPORTED_MEDIA, /\.[^./\\]+$/.exec(name.toLowerCase())?.[0] ?? '');
}

/** Optional editor panel to open once an initial start-screen import succeeds. */
export type StartTaskTarget = 'transcript' | 'voice';

/** Media chosen before the import dialog opened: a drop, or the start screen. */
export type InitialMedia = (
  | { readonly kind: 'files'; readonly files: readonly File[] }
  | { readonly kind: 'paths'; readonly paths: readonly string[] }
) & {
  /** Overrides the dialog's default of placing media only on an empty timeline. */
  readonly place?: boolean | undefined;
  /** Gives the project the shape of the first picture placed; for a project made from media. */
  readonly matchShape?: boolean | undefined;
  /** Panel to open once the initial import finishes without being cancelled. */
  readonly targetPanel?: StartTaskTarget | undefined;
  /** Attached to a Home prompt, which is sent once all of it is imported. */
  readonly forPrompt?: boolean | undefined;
};
