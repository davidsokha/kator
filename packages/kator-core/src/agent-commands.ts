import type { EditCommand } from '@kator/contracts';
import { CoreValidationError } from './timing.js';

/**
 * Who may send each edit command. The one list for every agent, built-in or connected through
 * `kator mcp`. A new command does not compile until it is listed here, and an `agent` command needs
 * a schema for the providers and must be visible in proposal review (both are tested).
 */
export const COMMAND_ACCESS = {
  insertClip: 'agent',
  removeClip: 'agent',
  trim: 'agent',
  split: 'agent',
  join: 'agent',
  move: 'agent',
  shiftClips: 'agent',
  applyTemplate: 'agent',
  setStage: 'agent',
  setTrack: 'agent',
  addTrack: 'agent',
  removeTrack: 'agent',
  setFraming: 'agent',
  setKeyframes: 'agent',
  setMasks: 'agent',
  setShape: 'agent',
  setClipAudio: 'agent',
  setCaptions: 'agent',
  setCaption: 'agent',
  setCaptionStyle: 'agent',
  setOverride: 'agent',
  setClipLook: 'agent',
  setClipFades: 'agent',
  setSpeed: 'agent',
  setTransition: 'agent',
  makeGroup: 'agent',
  ungroup: 'agent',
  nameGroup: 'agent',
  setClipBlend: 'manual_only',
  setLink: 'manual_only',
  setEmbeddedAudio: 'manual_only',
  setMarkers: 'manual_only',
  removeMarker: 'manual_only',
  removeMarkers: 'manual_only',
} as const satisfies Record<EditCommand['kind'], 'agent' | 'manual_only'>;

export type AgentCommandKind = {
  [K in EditCommand['kind']]: (typeof COMMAND_ACCESS)[K] extends 'agent' ? K : never;
}[EditCommand['kind']];

/** Fields of agent commands that only the editor sends. A track lock has its own refusal. */
const MANUAL_ONLY_FIELDS: Partial<Record<AgentCommandKind, readonly string[]>> = {
  insertClip: ['linkId', 'embeddedAudio'],
  addTrack: ['above'],
  // Kator finds the middle of the pieces and the track itself.
  makeGroup: ['middle', 'trackId'],
};

function refuse(what: string): never {
  throw new CoreValidationError('UNSUPPORTED_MUTATION', `${what} is not available to agents`);
}

/** Refuses what the editor can do and an agent cannot. The command itself is validated apart. */
export function assertAgentCommand(raw: unknown): void {
  if (!raw || typeof raw !== 'object') return;
  const command = raw as Readonly<Record<string, unknown>>;
  const kind = command['kind'];
  if (typeof kind !== 'string' || !Object.hasOwn(COMMAND_ACCESS, kind)) return;
  if (COMMAND_ACCESS[kind as EditCommand['kind']] !== 'agent') refuse(kind);
  for (const field of MANUAL_ONLY_FIELDS[kind as AgentCommandKind] ?? []) {
    if (command[field] !== undefined) refuse(`${kind}.${field}`);
  }
}
