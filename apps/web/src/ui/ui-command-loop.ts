import {
  UI_PANEL_TABS,
  type StartExportRequest,
  type UiCommand,
  type UiCommandResult,
  type UiPanelTab,
} from '@kator/contracts';
import type { KatorUiBridgeRegistry, KatorUiToolCommand } from './agent-bridge.js';

/**
 * The browser end of the agent UI transport (ADR-G4-02): registers this window,
 * long-polls the server for its commands, runs each through the window's UI bridge and posts
 * the answer back. Commands only move the playhead, change the selection or open a panel tab.
 * The server can also say that an outside agent staged an edit; what happens to it is decided by
 * `onProposalStaged`, never by the agent. An allowed export starts through `onStartExport`.
 */

/** The RPC calls the loop needs; {@link KatorAgentRpcClient} provides them. */
export interface UiCommandTransport {
  registerUiClient(projectId: string, clientId: string): Promise<unknown>;
  pollUiCommands(
    projectId: string,
    clientId: string,
    signal: AbortSignal,
  ): Promise<readonly unknown[]>;
  postUiCommandResult(
    projectId: string,
    clientId: string,
    commandId: string,
    result: UiCommandResult,
  ): Promise<unknown>;
  disconnectUiClient(projectId: string, clientId: string): Promise<unknown>;
}

export interface UiCommandLoopOptions {
  readonly transport: UiCommandTransport;
  readonly registry: KatorUiBridgeRegistry;
  readonly projectId: string;
  readonly clientId: string;
  /** Handles an edit an outside agent staged, by the user's edit mode (ADR-P1-MCP). */
  readonly onProposalStaged?: (proposalId: string) => Promise<void>;
  /** Starts an export an agent was allowed to start: this window's chat, or an outside agent. */
  readonly onStartExport?: (source: StartExportRequest['source']) => Promise<UiCommandResult>;
  /** Delay before retrying after a failed request; doubled up to `maxRetryMs`. */
  readonly retryMs?: number;
  readonly maxRetryMs?: number;
  readonly now?: () => number;
}

/** A fresh identity for this page load. Never stored, so two windows never share one. */
export function createWindowClientId(): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
  return `win-${random}`;
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function parseId(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === 'string' && ID_RE.test(value) ? value : undefined;
}

/** Re-checks a server command against the same typed allowlist before it reaches the UI. */
export function parseUiCommand(raw: unknown): UiCommand | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const keys = Object.keys(value).sort().join(',');
  switch (value['tool']) {
    case 'seek': {
      const seconds = value['seconds'];
      return keys === 'seconds,tool' &&
        typeof seconds === 'number' &&
        Number.isFinite(seconds) &&
        seconds >= 0
        ? { tool: 'seek', seconds }
        : null;
    }
    case 'select_clip': {
      const clipId = parseId(value['clipId']);
      return keys === 'clipId,tool' && clipId !== undefined
        ? { tool: 'select_clip', clipId }
        : null;
    }
    case 'select_media': {
      const mediaId = parseId(value['mediaId']);
      return keys === 'mediaId,tool' && mediaId !== undefined
        ? { tool: 'select_media', mediaId }
        : null;
    }
    case 'open_tab': {
      const tab = value['tab'];
      return keys === 'tab,tool' && UI_PANEL_TABS.includes(tab as UiPanelTab)
        ? { tool: 'open_tab', tab: tab as UiPanelTab }
        : null;
    }
    default:
      return null;
  }
}

/** The proposal of a well-formed notice; `null` for anything else. */
function parseProposalStaged(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (value['tool'] !== 'proposal_staged' || Object.keys(value).length !== 2) return null;
  return parseId(value['proposalId']) ?? null;
}

/** Who asks for the export in a well-formed request; `null` for anything else. */
function parseStartExport(raw: unknown): StartExportRequest['source'] | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (value['tool'] !== 'start_export' || Object.keys(value).length !== 2) return null;
  const source = value['source'];
  return source === 'chat' || source === 'outside' ? source : null;
}

function isUnknownClientError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { code?: unknown }).code === 'UI_CLIENT_UNAVAILABLE' &&
    (err as { status?: unknown }).status === 404
  );
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
  });
}

const SEEN_LIMIT = 128;

/**
 * Starts the loop and returns a stop function. Stopping aborts the open poll and tells the
 * server the window is gone, which turns its pending commands into UNAVAILABLE.
 */
export function startUiCommandLoop(options: UiCommandLoopOptions): () => void {
  const { transport, registry, projectId, clientId } = options;
  const retryMs = options.retryMs ?? 1_000;
  const maxRetryMs = options.maxRetryMs ?? 10_000;
  const now = options.now ?? Date.now;
  const aborter = new AbortController();
  const { signal } = aborter;
  // Commands already handled, so a repeated delivery is never run twice.
  const seen: string[] = [];

  async function handle(raw: unknown): Promise<void> {
    if (!raw || typeof raw !== 'object') return;
    const envelope = raw as Record<string, unknown>;
    const commandId = envelope['commandId'];
    if (typeof commandId !== 'string' || seen.includes(commandId)) return;
    seen.push(commandId);
    if (seen.length > SEEN_LIMIT) seen.shift();

    const expiresAt = Date.parse(String(envelope['expiresAt']));
    // The server has already answered UNAVAILABLE for an expired command; do not run it late.
    if (!Number.isFinite(expiresAt) || now() > expiresAt) return;

    let result: UiCommandResult;
    const command = parseUiCommand(envelope['command']);
    const proposalId = parseProposalStaged(envelope['command']);
    const exportSource = parseStartExport(envelope['command']);
    if (envelope['clientId'] !== clientId || envelope['projectId'] !== projectId) {
      result = {
        ok: false,
        error: { code: 'UNAVAILABLE', message: 'Command addressed to another window or project.' },
      };
    } else if (proposalId && options.onProposalStaged) {
      // One at a time, so the second of two edits meets the project the first one left.
      await options.onProposalStaged(proposalId).catch(() => {});
      result = { ok: true, state: {} };
    } else if (exportSource && options.onStartExport) {
      try {
        result = await options.onStartExport(exportSource);
      } catch {
        result = {
          ok: false,
          error: { code: 'UNAVAILABLE', message: 'Export could not start.' },
        };
      }
    } else if (!command) {
      result = {
        ok: false,
        error: { code: 'INVALID_COMMAND', message: 'Unsupported UI command.' },
      };
    } else {
      const response = registry.dispatchUiTool(
        { clientId, projectId },
        command as KatorUiToolCommand,
      );
      result = response.ok
        ? { ok: true, state: response.state }
        : { ok: false, error: response.error };
    }
    await transport.postUiCommandResult(projectId, clientId, commandId, result).catch(() => {
      // A refused answer (late or duplicate) is the server's call; nothing to retry.
    });
  }

  void (async () => {
    let delay = retryMs;
    let registered = false;
    while (!signal.aborted) {
      try {
        if (!registered) {
          await transport.registerUiClient(projectId, clientId);
          registered = true;
        }
        const commands = await transport.pollUiCommands(projectId, clientId, signal);
        delay = retryMs;
        for (const raw of commands) {
          if (signal.aborted) break;
          await handle(raw);
        }
      } catch (err) {
        if (signal.aborted) break;
        if (isUnknownClientError(err)) {
          // The server expired this window (or restarted): register again. Commands sent to the
          // old registration are gone, not replayed.
          registered = false;
          await sleep(Math.min(delay, 250), signal);
          continue;
        }
        await sleep(delay, signal);
        delay = Math.min(maxRetryMs, delay * 2);
      }
    }
  })();

  return () => {
    if (signal.aborted) return;
    aborter.abort();
    void transport.disconnectUiClient(projectId, clientId).catch(() => {});
  };
}
