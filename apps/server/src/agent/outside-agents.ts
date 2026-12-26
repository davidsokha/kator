import { randomUUID } from 'node:crypto';
import type { OutsideAgent } from '@kator/contracts';
import { ServerOperationError } from '../project/project-manager.js';
import { KATOR_NATIVE_TOOLS, type NativeToolOutcome } from './cli-runner.js';
import type { OutsideAgentCaller, SessionManager } from './session-manager.js';

/** Why a connection ended. An agent the user disconnected must not connect again by itself. */
export type OutsideAgentEnd = 'disconnected' | 'closed';

interface Connection extends OutsideAgentCaller {
  readonly connectedAt: string;
  readonly end: (reason: OutsideAgentEnd) => void;
  /** Ends what its tools wait for once it is gone. */
  readonly gone: AbortController;
}

const MAX_NAME_CHARS = 60;

/** The name an agent gives itself is shown in Kator, so it is kept short and on one line. */
export function agentDisplayName(value: unknown): string {
  const name =
    typeof value === 'string'
      ? [...value.replace(/[\p{C}\s]+/gu, ' ').trim()].slice(0, MAX_NAME_CHARS).join('').trim()
      : '';
  return name || 'Agent';
}

const READ_ONLY = /^(get_|list_|find_|detect_|sample_|ui_)/;

/** The agents connected to one open project through `kator mcp` (ADR-P1-MCP). */
export class OutsideAgents {
  readonly #connections = new Map<string, Connection>();
  readonly #disconnected = new Set<string>();
  #changes = 0;
  #closed = false;

  constructor(private readonly sessionManager: SessionManager) {}

  get changes(): number {
    return this.#changes;
  }

  list(): readonly OutsideAgent[] {
    return [...this.#connections.values()].map(({ agentId, name, connectedAt }) => ({
      agentId,
      name,
      connectedAt,
    }));
  }

  /** `end` is called once if Kator ends the connection, and never after `leave`. */
  connect(name: unknown, end: (reason: OutsideAgentEnd) => void): string {
    if (this.#closed) {
      throw new ServerOperationError('AGENT_DISCONNECTED', 'This project is closing', 409);
    }
    const agentId = `agent-${randomUUID()}`;
    this.#connections.set(agentId, {
      agentId,
      name: agentDisplayName(name),
      connectedAt: new Date().toISOString(),
      end,
      gone: new AbortController(),
    });
    return agentId;
  }

  /** The agent went away by itself. */
  leave(agentId: string): void {
    const connection = this.#connections.get(agentId);
    if (!connection) return;
    this.#connections.delete(agentId);
    connection.gone.abort();
    this.sessionManager.releaseOutsideAgent(agentId);
  }

  /** The user chose Disconnect. */
  disconnect(agentId: string): void {
    const connection = this.#connections.get(agentId);
    if (!connection) return;
    this.#disconnected.add(agentId);
    this.leave(agentId);
    connection.end('disconnected');
  }

  async call(
    agentId: string,
    toolName: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<NativeToolOutcome> {
    const connection = this.#connected(agentId);
    const outcome = await this.sessionManager.callOutsideTool(
      connection,
      toolName,
      args,
      connection.gone.signal,
    );
    if (
      !outcome.isError &&
      !READ_ONLY.test(toolName) &&
      KATOR_NATIVE_TOOLS.some((tool) => tool.name === toolName)
    ) {
      this.#changes += 1;
    }
    // Disconnected while the tool ran: the agent does not get the result.
    this.#connected(agentId);
    return outcome;
  }

  close(): void {
    this.#closed = true;
    for (const connection of [...this.#connections.values()]) {
      this.leave(connection.agentId);
      connection.end('closed');
    }
  }

  #connected(agentId: string): Connection {
    const connection = this.#connections.get(agentId);
    if (connection) return connection;
    throw this.#disconnected.has(agentId)
      ? new ServerOperationError('AGENT_DISCONNECTED', 'The user disconnected this agent', 403)
      : new ServerOperationError('PERMISSION_DENIED', 'This agent is not connected', 404);
  }
}
