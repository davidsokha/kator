import {
  createAgent,
  type AgentAction,
  type AgentComponent,
  type AgentStep,
} from '@ui-sdk/react/agent';

export interface UiBridgeTarget {
  readonly clientId: string;
  readonly projectId: string;
}

export interface UiBridgeUnavailableError {
  readonly code: 'UNAVAILABLE';
  readonly message: string;
}

export interface UiBridgeNotFoundError {
  readonly code: 'NOT_FOUND';
  readonly message: string;
}

import type { UiPanelTab } from '@kator/contracts';

export type KatorUiToolCommand =
  | { readonly tool: 'seek'; readonly seconds: number }
  | { readonly tool: 'select_clip'; readonly clipId: string | null }
  | { readonly tool: 'select_media'; readonly mediaId: string | null }
  | { readonly tool: 'open_tab'; readonly tab: UiPanelTab };

export type UiBridgeToolHandlerResult =
  | { readonly ok: true; readonly state: Record<string, unknown> }
  | { readonly ok: false; readonly error: UiBridgeUnavailableError | UiBridgeNotFoundError };

export type UiBridgeToolResponse =
  | {
      readonly ok: true;
      readonly clientId: string;
      readonly tool: KatorUiToolCommand['tool'];
      readonly state: Record<string, unknown>;
    }
  | {
      readonly ok: false;
      readonly error: UiBridgeUnavailableError | UiBridgeNotFoundError;
    };

export interface KatorUiToolHandlers {
  readonly seek: (seconds: number) => UiBridgeToolHandlerResult;
  readonly select_clip: (clipId: string | null) => UiBridgeToolHandlerResult;
  readonly select_media: (mediaId: string | null) => UiBridgeToolHandlerResult;
  readonly open_tab: (tab: UiPanelTab) => UiBridgeToolHandlerResult;
}

export type UiBridgeInstance = ReturnType<typeof createAgent>;
export type UiBridgeActResult = Awaited<ReturnType<UiBridgeInstance['act']>>;
export type UiBridgeQueryResult = Awaited<ReturnType<UiBridgeInstance['query']>>;

export type UiBridgeSnapshotResponse =
  | { readonly ok: true; readonly clientId: string; readonly components: AgentComponent[] }
  | { readonly ok: false; readonly error: UiBridgeUnavailableError };

export type UiBridgeActResponse =
  | { readonly ok: true; readonly clientId: string; readonly result: UiBridgeActResult }
  | { readonly ok: false; readonly error: UiBridgeUnavailableError };

export type UiBridgeQueryResponse =
  | { readonly ok: true; readonly clientId: string; readonly result: UiBridgeQueryResult }
  | { readonly ok: false; readonly error: UiBridgeUnavailableError };

export interface KatorUiBridgeOptions {
  readonly clientId: string;
  readonly projectId: string | null;
  readonly connected?: boolean | undefined;
  readonly allow?:
    | ((step: AgentAction, context: { signal: AbortSignal }) => boolean | Promise<boolean>)
    | undefined;
  readonly agent?: UiBridgeInstance | undefined;
  readonly tools?: KatorUiToolHandlers | undefined;
}

export interface KatorUiBridge {
  readonly clientId: string;
  readonly agent: UiBridgeInstance;
  getContext: () => {
    readonly clientId: string;
    readonly projectId: string | null;
    readonly connected: boolean;
  };
  setContext: (next: {
    readonly projectId?: string | null | undefined;
    readonly connected?: boolean | undefined;
  }) => void;
  setTools: (tools: KatorUiToolHandlers | undefined) => void;
  snapshot: (target: UiBridgeTarget) => UiBridgeSnapshotResponse;
  act: (
    target: UiBridgeTarget,
    input: { steps: AgentStep[] },
    options?: { signal?: AbortSignal },
  ) => Promise<UiBridgeActResponse>;
  query: (
    target: UiBridgeTarget,
    input: Parameters<UiBridgeInstance['query']>[0],
  ) => Promise<UiBridgeQueryResponse>;
  invokeTool: (target: UiBridgeTarget, command: KatorUiToolCommand) => UiBridgeToolResponse;
}

function unavailable(message: string): UiBridgeUnavailableError {
  return { code: 'UNAVAILABLE', message };
}

export function createKatorUiBridge(options: KatorUiBridgeOptions): KatorUiBridge {
  let projectId: string | null = options.projectId;
  let connected = options.connected ?? true;
  let toolHandlers: KatorUiToolHandlers | undefined = options.tools;
  const agent = options.agent ?? createAgent(options.allow ? { allow: options.allow } : undefined);

  function checkTarget(target: UiBridgeTarget): UiBridgeUnavailableError | null {
    if (!connected) {
      return unavailable(`Client "${options.clientId}" is disconnected.`);
    }
    if (target.clientId !== options.clientId) {
      return unavailable(
        `Target client "${target.clientId}" does not match "${options.clientId}".`,
      );
    }
    if (!projectId || target.projectId !== projectId) {
      return unavailable(
        `Target project "${target.projectId}" does not match active project "${projectId ?? 'none'}".`,
      );
    }
    return null;
  }

  return {
    clientId: options.clientId,
    agent,
    getContext() {
      return { clientId: options.clientId, projectId, connected };
    },
    setContext(next) {
      if (next.projectId !== undefined) {
        projectId = next.projectId;
      }
      if (next.connected !== undefined) {
        connected = next.connected;
      }
    },
    setTools(nextTools) {
      toolHandlers = nextTools;
    },
    snapshot(target) {
      const error = checkTarget(target);
      if (error) return { ok: false, error };
      return { ok: true, clientId: options.clientId, components: agent.snapshot() };
    },
    async act(target, input, actOptions) {
      const error = checkTarget(target);
      if (error) return { ok: false, error };
      const result = await agent.act(input, actOptions);
      return { ok: true, clientId: options.clientId, result };
    },
    async query(target, input) {
      const error = checkTarget(target);
      if (error) return { ok: false, error };
      const result = await agent.query(input);
      return { ok: true, clientId: options.clientId, result };
    },
    invokeTool(target, command) {
      const error = checkTarget(target);
      if (error) return { ok: false, error };
      if (!toolHandlers) {
        return {
          ok: false,
          error: unavailable(`Client "${options.clientId}" has no active UI tool handlers.`),
        };
      }
      let result: UiBridgeToolHandlerResult;
      switch (command.tool) {
        case 'seek':
          result = toolHandlers.seek(command.seconds);
          break;
        case 'select_clip':
          result = toolHandlers.select_clip(command.clipId);
          break;
        case 'select_media':
          result = toolHandlers.select_media(command.mediaId);
          break;
        case 'open_tab':
          result = toolHandlers.open_tab(command.tab);
          break;
      }
      if (!result.ok) {
        return { ok: false, error: result.error };
      }
      return {
        ok: true,
        clientId: options.clientId,
        tool: command.tool,
        state: result.state,
      };
    },
  };
}

export class KatorUiBridgeRegistry {
  private readonly bridges = new Map<string, KatorUiBridge>();

  register(bridge: KatorUiBridge): () => void {
    this.bridges.set(bridge.clientId, bridge);
    return () => {
      if (this.bridges.get(bridge.clientId) === bridge) {
        this.bridges.delete(bridge.clientId);
      }
    };
  }

  unregister(clientId: string): void {
    this.bridges.delete(clientId);
  }

  get(clientId: string): KatorUiBridge | undefined {
    return this.bridges.get(clientId);
  }

  dispatchSnapshot(target: UiBridgeTarget): UiBridgeSnapshotResponse {
    const bridge = this.bridges.get(target.clientId);
    if (!bridge) {
      return {
        ok: false,
        error: unavailable(`Client "${target.clientId}" is unavailable.`),
      };
    }
    return bridge.snapshot(target);
  }

  async dispatchAct(
    target: UiBridgeTarget,
    input: { steps: AgentStep[] },
    options?: { signal?: AbortSignal },
  ): Promise<UiBridgeActResponse> {
    const bridge = this.bridges.get(target.clientId);
    if (!bridge) {
      return {
        ok: false,
        error: unavailable(`Client "${target.clientId}" is unavailable.`),
      };
    }
    return bridge.act(target, input, options);
  }

  async dispatchQuery(
    target: UiBridgeTarget,
    input: Parameters<UiBridgeInstance['query']>[0],
  ): Promise<UiBridgeQueryResponse> {
    const bridge = this.bridges.get(target.clientId);
    if (!bridge) {
      return {
        ok: false,
        error: unavailable(`Client "${target.clientId}" is unavailable.`),
      };
    }
    return bridge.query(target, input);
  }

  dispatchUiTool(target: UiBridgeTarget, command: KatorUiToolCommand): UiBridgeToolResponse {
    const bridge = this.bridges.get(target.clientId);
    if (!bridge) {
      return {
        ok: false,
        error: unavailable(`Client "${target.clientId}" is unavailable.`),
      };
    }
    return bridge.invokeTool(target, command);
  }
}
