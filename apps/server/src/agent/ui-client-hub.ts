import { randomUUID } from 'node:crypto';
import {
  type ProposalStagedNotice,
  type StartExportRequest,
  UI_AGENT_TOOL_NAMES,
  UI_CLIENT_ID_RE,
  UI_PANEL_TABS,
  type UiAgentToolName,
  type UiClientRegistration,
  type UiCommand,
  type UiCommandEnvelope,
  type UiCommandErrorCode,
  type UiCommandResult,
  type UiPanelTab,
} from '@kator/contracts';
import { ServerOperationError } from '../project/project-manager.js';

/**
 * Routes transient UI commands (seek, select, open a panel tab) from an agent session to the one
 * editor window that started it (ADR-G4-02).
 *
 * Everything here lives in memory and dies with the process: no SQLite rows, no revisions, no
 * durable queue. A command is delivered at most once, to exactly one registered window, and
 * either answered by that window before its deadline or resolved as UNAVAILABLE. Nothing is
 * replayed after a disconnect and nothing is redirected to another window.
 */

export interface UiClientHubOptions {
  /** How long a command poll is held open with nothing to deliver. */
  readonly pollTimeoutMs?: number;
  /** How long a dispatched command waits for the window's result. */
  readonly commandTimeoutMs?: number;
  /** A window that has not polled for this long is treated as gone. */
  readonly staleAfterMs?: number;
  /** Undelivered plus unanswered commands allowed per window. */
  readonly maxPendingPerClient?: number;
  readonly maxClients?: number;
  readonly sweepIntervalMs?: number;
  readonly now?: () => number;
}

export interface UiCommandTarget {
  readonly projectId: string;
  readonly clientId: string;
}

interface HeldPoll {
  readonly resolve: (envelopes: readonly UiCommandEnvelope[]) => void;
}

interface Registration {
  readonly clientId: string;
  readonly projectId: string;
  lastSeenMs: number;
  /** Commands waiting for the window's next poll. */
  readonly queue: UiCommandEnvelope[];
  heldPoll: HeldPoll | null;
}

interface PendingCommand {
  readonly envelope: UiCommandEnvelope;
  readonly resolve: (result: UiCommandResult) => void;
  timer: ReturnType<typeof setTimeout>;
  delivered: boolean;
}

const MAX_RESULT_STATE_BYTES = 4096;
const MAX_ERROR_MESSAGE_CHARS = 300;

function unavailable(message: string): UiCommandResult {
  return { ok: false, error: { code: 'UNAVAILABLE', message } };
}

export class UiClientHub {
  readonly pollTimeoutMs: number;
  private readonly commandTimeoutMs: number;
  private readonly staleAfterMs: number;
  private readonly maxPendingPerClient: number;
  private readonly maxClients: number;
  private readonly now: () => number;
  private readonly clients = new Map<string, Registration>();
  private readonly pending = new Map<string, PendingCommand>();
  private readonly sweepTimer: ReturnType<typeof setInterval>;
  private closed = false;

  constructor(options: UiClientHubOptions = {}) {
    this.pollTimeoutMs = options.pollTimeoutMs ?? 25_000;
    this.commandTimeoutMs = options.commandTimeoutMs ?? 5_000;
    this.staleAfterMs = options.staleAfterMs ?? this.pollTimeoutMs + 10_000;
    this.maxPendingPerClient = options.maxPendingPerClient ?? 8;
    this.maxClients = options.maxClients ?? 32;
    this.now = options.now ?? Date.now;
    this.sweepTimer = setInterval(() => this.sweep(), options.sweepIntervalMs ?? 5_000);
    this.sweepTimer.unref?.();
  }

  /** Registers or refreshes a window. A window that switches project loses its pending commands. */
  register(target: UiCommandTarget): UiClientRegistration {
    this.assertOpen();
    if (!UI_CLIENT_ID_RE.test(target.clientId)) {
      throw new ServerOperationError('UNSUPPORTED_MUTATION', 'Invalid UI client id', 400);
    }
    const existing = this.clients.get(target.clientId);
    if (existing && existing.projectId !== target.projectId) {
      this.drop(existing, 'The window switched to another project.');
    } else if (existing) {
      existing.lastSeenMs = this.now();
      return this.describe(existing);
    }
    this.sweep();
    if (this.clients.size >= this.maxClients) {
      throw new ServerOperationError(
        'UI_CLIENT_UNAVAILABLE',
        'Too many editor windows are connected',
        429,
      );
    }
    const registration: Registration = {
      clientId: target.clientId,
      projectId: target.projectId,
      lastSeenMs: this.now(),
      queue: [],
      heldPoll: null,
    };
    this.clients.set(target.clientId, registration);
    return this.describe(registration);
  }

  /** Explicit window close. Pending commands for it resolve as UNAVAILABLE. */
  disconnect(target: UiCommandTarget): void {
    const registration = this.clients.get(target.clientId);
    if (registration && registration.projectId === target.projectId) {
      this.drop(registration, 'The editor window disconnected.');
    }
  }

  /**
   * Long-poll: answers at once with queued commands, otherwise holds until one arrives, the poll
   * times out, the request is aborted or the hub closes. A newer poll from the same window
   * replaces an older one.
   */
  poll(target: UiCommandTarget, signal?: AbortSignal): Promise<readonly UiCommandEnvelope[]> {
    this.assertOpen();
    const registration = this.liveRegistration(target);
    if (!registration) {
      throw new ServerOperationError(
        'UI_CLIENT_UNAVAILABLE',
        'This editor window is not registered; register it again',
        404,
      );
    }
    registration.lastSeenMs = this.now();
    this.releasePoll(registration);

    const ready = this.takeQueued(registration);
    if (ready.length > 0) return Promise.resolve(ready);

    return new Promise((resolve) => {
      let settled = false;
      const finish = (envelopes: readonly UiCommandEnvelope[]) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (registration.heldPoll === held) registration.heldPoll = null;
        registration.lastSeenMs = this.now();
        resolve(envelopes);
      };
      const held: HeldPoll = { resolve: finish };
      const timer = setTimeout(() => finish([]), this.pollTimeoutMs);
      const onAbort = () => {
        // The window went away mid-poll; anything already handed to this poll was never sent.
        finish([]);
      };
      if (signal?.aborted) {
        finish([]);
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      registration.heldPoll = held;
    });
  }

  /** Sends one command to one window and waits for its answer or the deadline. */
  dispatch(
    target: UiCommandTarget,
    command: UiCommand | ProposalStagedNotice | StartExportRequest,
    timeoutMs = this.commandTimeoutMs,
  ): Promise<UiCommandResult> {
    if (this.closed) return Promise.resolve(unavailable('Kator is shutting down.'));
    const registration = this.liveRegistration(target);
    if (!registration) {
      return Promise.resolve(unavailable('The editor window for this session is not connected.'));
    }
    let outstanding = registration.queue.length;
    for (const entry of this.pending.values()) {
      if (entry.envelope.clientId === registration.clientId && entry.delivered) outstanding += 1;
    }
    if (outstanding >= this.maxPendingPerClient) {
      return Promise.resolve(unavailable('The editor window has too many unanswered commands.'));
    }

    const envelope: UiCommandEnvelope = {
      commandId: `uic-${randomUUID()}`,
      clientId: registration.clientId,
      projectId: registration.projectId,
      command,
      expiresAt: new Date(this.now() + timeoutMs).toISOString(),
    };
    return new Promise((resolve) => {
      const expire = () => {
        this.settle(envelope.commandId, unavailable('The editor window did not answer in time.'));
      };
      // A window that never collects the command is gone; only one that did gets the longer wait.
      const collectMs = Math.min(timeoutMs, this.commandTimeoutMs);
      const entry: PendingCommand = {
        envelope,
        resolve,
        delivered: false,
        timer: setTimeout(() => {
          if (!entry.delivered || timeoutMs <= collectMs) expire();
          else entry.timer = setTimeout(expire, timeoutMs - collectMs);
        }, collectMs),
      };
      this.pending.set(envelope.commandId, entry);
      registration.queue.push(envelope);
      if (registration.heldPoll) {
        const held = registration.heldPoll;
        registration.heldPoll = null;
        held.resolve(this.takeQueued(registration));
      }
    });
  }

  /**
   * Accepts a window's answer to a command it was sent. Unknown, duplicate, late and
   * cross-window answers are refused.
   */
  submitResult(target: UiCommandTarget, commandId: string, raw: unknown): void {
    const entry = this.pending.get(commandId);
    if (
      !entry ||
      !entry.delivered ||
      entry.envelope.clientId !== target.clientId ||
      entry.envelope.projectId !== target.projectId
    ) {
      throw new ServerOperationError(
        'UI_COMMAND_REJECTED',
        'No pending UI command with that id for this window (late, duplicate or unknown)',
        409,
      );
    }
    const registration = this.clients.get(target.clientId);
    if (registration) registration.lastSeenMs = this.now();
    this.settle(commandId, normalizeResult(raw));
  }

  /** The window of a project that was active last, for agents that no window started. */
  latest(projectId: string): string | undefined {
    let latest: Registration | undefined;
    for (const registration of this.clients.values()) {
      if (registration.projectId !== projectId || !this.isFresh(registration)) continue;
      if (!latest || registration.lastSeenMs > latest.lastSeenMs) latest = registration;
    }
    return latest?.clientId;
  }

  /** True when a window is registered for the project and polled recently. */
  isConnected(target: UiCommandTarget): boolean {
    return this.liveRegistration(target) !== null;
  }

  /** Resolves every held poll and pending command; later calls are refused. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.sweepTimer);
    for (const registration of [...this.clients.values()]) {
      this.drop(registration, 'Kator is shutting down.');
    }
  }

  /** Expires windows that stopped polling. */
  sweep(): void {
    for (const registration of [...this.clients.values()]) {
      if (!this.isFresh(registration)) {
        this.drop(registration, 'The editor window stopped responding.');
      }
    }
  }

  private describe(registration: Registration): UiClientRegistration {
    return {
      clientId: registration.clientId,
      projectId: registration.projectId,
      pollTimeoutMs: this.pollTimeoutMs,
    };
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new ServerOperationError('UI_CLIENT_UNAVAILABLE', 'Kator is shutting down', 503);
    }
  }

  private isFresh(registration: Registration): boolean {
    return (
      registration.heldPoll !== null || this.now() - registration.lastSeenMs <= this.staleAfterMs
    );
  }

  private liveRegistration(target: UiCommandTarget): Registration | null {
    const registration = this.clients.get(target.clientId);
    if (!registration || registration.projectId !== target.projectId) return null;
    if (!this.isFresh(registration)) {
      this.drop(registration, 'The editor window stopped responding.');
      return null;
    }
    return registration;
  }

  private takeQueued(registration: Registration): UiCommandEnvelope[] {
    const out: UiCommandEnvelope[] = [];
    for (const envelope of registration.queue.splice(0)) {
      const entry = this.pending.get(envelope.commandId);
      if (!entry) continue; // Already timed out.
      entry.delivered = true;
      out.push(envelope);
    }
    return out;
  }

  private releasePoll(registration: Registration): void {
    const held = registration.heldPoll;
    registration.heldPoll = null;
    held?.resolve([]);
  }

  private settle(commandId: string, result: UiCommandResult): void {
    const entry = this.pending.get(commandId);
    if (!entry) return;
    this.pending.delete(commandId);
    clearTimeout(entry.timer);
    const registration = this.clients.get(entry.envelope.clientId);
    if (registration) {
      const index = registration.queue.findIndex((e) => e.commandId === commandId);
      if (index >= 0) registration.queue.splice(index, 1);
    }
    entry.resolve(result);
  }

  private drop(registration: Registration, reason: string): void {
    if (this.clients.get(registration.clientId) === registration) {
      this.clients.delete(registration.clientId);
    }
    registration.queue.length = 0;
    this.releasePoll(registration);
    for (const [commandId, entry] of [...this.pending]) {
      if (
        entry.envelope.clientId === registration.clientId &&
        entry.envelope.projectId === registration.projectId
      ) {
        this.settle(commandId, unavailable(reason));
      }
    }
  }
}

const RESULT_ERROR_CODES: readonly UiCommandErrorCode[] = [
  'UNAVAILABLE',
  'NOT_FOUND',
  'INVALID_COMMAND',
];

/** Keeps only the documented result shape, bounded in size. */
function normalizeResult(raw: unknown): UiCommandResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: { code: 'INVALID_COMMAND', message: 'Malformed UI result' } };
  }
  const value = raw as Record<string, unknown>;
  if (value['ok'] === true) {
    const state = value['state'];
    if (!state || typeof state !== 'object' || Array.isArray(state)) {
      return { ok: true, state: {} };
    }
    const text = JSON.stringify(state);
    if (Buffer.byteLength(text, 'utf8') > MAX_RESULT_STATE_BYTES) {
      return { ok: true, state: { truncated: true } };
    }
    return { ok: true, state: JSON.parse(text) as Record<string, unknown> };
  }
  const error = value['error'];
  const rawCode =
    error && typeof error === 'object' ? (error as Record<string, unknown>)['code'] : undefined;
  const rawMessage =
    error && typeof error === 'object' ? (error as Record<string, unknown>)['message'] : undefined;
  const code = RESULT_ERROR_CODES.includes(rawCode as UiCommandErrorCode)
    ? (rawCode as UiCommandErrorCode)
    : 'UNAVAILABLE';
  const message =
    typeof rawMessage === 'string'
      ? rawMessage.slice(0, MAX_ERROR_MESSAGE_CHARS)
      : 'The editor window refused the command';
  return { ok: false, error: { code, message } };
}

const UI_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_SEEK_SECONDS = 24 * 60 * 60;

export function isUiAgentToolName(name: string): name is UiAgentToolName {
  return Object.prototype.hasOwnProperty.call(UI_AGENT_TOOL_NAMES, name);
}

function invalid(message: string): ServerOperationError {
  return new ServerOperationError('UNSUPPORTED_MUTATION', message, 400);
}

function exactArgs(args: unknown, key: string): Record<string, unknown> {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw invalid('UI tool arguments must be an object');
  }
  const record = args as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 1 || keys[0] !== key) {
    throw invalid(`UI tool takes exactly one argument, "${key}"`);
  }
  return record;
}

function parseId(value: unknown, key: string): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !UI_ID_RE.test(value)) {
    throw invalid(`"${key}" must be an id string or null`);
  }
  return value;
}

/** Strictly parses an agent UI tool call. Anything outside the typed allowlist is refused. */
export function parseUiToolCall(name: UiAgentToolName, args: unknown): UiCommand {
  switch (name) {
    case 'ui_seek': {
      const seconds = exactArgs(args, 'seconds')['seconds'];
      if (typeof seconds !== 'number' || !Number.isFinite(seconds)) {
        throw invalid('"seconds" must be a finite number');
      }
      if (seconds < 0 || seconds > MAX_SEEK_SECONDS) {
        throw invalid('"seconds" is out of range');
      }
      return { tool: 'seek', seconds };
    }
    case 'ui_select_clip':
      return {
        tool: 'select_clip',
        clipId: parseId(exactArgs(args, 'clipId')['clipId'], 'clipId'),
      };
    case 'ui_select_media':
      return {
        tool: 'select_media',
        mediaId: parseId(exactArgs(args, 'mediaId')['mediaId'], 'mediaId'),
      };
    case 'ui_open_tab': {
      const tab = exactArgs(args, 'tab')['tab'];
      if (typeof tab !== 'string' || !UI_PANEL_TABS.includes(tab as UiPanelTab)) {
        throw invalid(`"tab" must be one of ${UI_PANEL_TABS.join(', ')}`);
      }
      return { tool: 'open_tab', tab: tab as UiPanelTab };
    }
  }
}
