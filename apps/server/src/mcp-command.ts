import http from 'node:http';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { KATOR_NATIVE_INSTRUCTIONS, KATOR_NATIVE_TOOLS } from './agent/cli-runner.js';
import type { NativeToolOutcome } from './agent/cli-runner.js';
import { MCP_PARSE_ERROR, handleMcpMessage, mcpLineReader } from './agent/claude-mcp-socket.js';
import { COMMAND_USAGE, CommandError, EXIT, ProjectClient } from './commands.js';
import { startInstalledKator } from './mcp-launch.js';
import { isExistingProject, resolveStateDir } from './project-launch.js';
import { latestOpenProject, readOpenProject, type OpenProjectRecord } from './project-lock.js';
import { appVersion } from './runtime-tools.js';

/**
 * `kator mcp` (ADR-P1-MCP, part A): connects an agent the user already runs to the open Kator. This
 * process only passes messages on. Kator runs every tool, in the project the user has open.
 */

const POLL_MS = 250;
/** Shorter than the minute that MCP clients commonly allow for one call. */
const START_WAIT_MS = 30_000;
const MAX_ATTEMPTS = 2;

export interface McpOptions {
  readonly input: Readable;
  readonly write: (text: string) => void;
  readonly stateDir: string;
  readonly projectDir?: string | undefined;
  /** Opens Kator. Returns false when it cannot. */
  readonly startKator?: (projectDir: string | undefined) => boolean;
  readonly startWaitMs?: number;
}

interface Connection {
  readonly agentId: string;
  readonly client: ProjectClient;
  /** Kator ended it: the project was closed or switched, or the user disconnected the agent. */
  readonly ended: () => boolean;
  readonly close: () => void;
}

const failed = (text: string): NativeToolOutcome => ({ isError: true, text });
const DISCONNECTED =
  'The user disconnected this agent in Kator. Do not try again; the user can restart this MCP server to reconnect.';

/** These mean that Kator never ran the tool, so asking again cannot run it twice. */
const NOT_CONNECTED = new Set([
  'KATOR_UNREACHABLE',
  'NOT_FOUND',
  'UNAUTHORIZED',
  'PERMISSION_DENIED',
]);

class KatorLink {
  /** What the agent calls itself, from its `initialize` message. */
  agentName: unknown;
  #connecting: Promise<Connection> | undefined;
  #disconnected = false;
  #closed = false;

  constructor(private readonly options: McpOptions) {}

  async call(name: string, args: Readonly<Record<string, unknown>>): Promise<NativeToolOutcome> {
    for (let attempt = 0; ; attempt += 1) {
      if (this.#disconnected) return failed(DISCONNECTED);
      const connecting = (this.#connecting ??= this.#connect());
      try {
        const { client, agentId, ended } = await connecting;
        if (ended() && attempt < MAX_ATTEMPTS) {
          if (this.#connecting === connecting) this.#connecting = undefined;
          continue;
        }
        return await client.call<NativeToolOutcome>(
          'POST',
          `/agents/${agentId}/tools/${name}`,
          args,
        );
      } catch (err) {
        if (this.#connecting === connecting) this.#connecting = undefined;
        if (!(err instanceof CommandError)) throw err;
        if (err.code === 'AGENT_DISCONNECTED') return failed(DISCONNECTED);
        if (attempt < MAX_ATTEMPTS && NOT_CONNECTED.has(err.code)) continue;
        return failed(err.message);
      }
    }
  }

  close(): void {
    this.#closed = true;
    this.#connecting?.then(
      (connection) => connection.close(),
      () => {},
    );
  }

  async #connect(): Promise<Connection> {
    const record = await this.#findProject();
    if (!record.mcpKey) {
      throw new CommandError('KATOR_TOO_OLD', 'The open Kator cannot connect agents. Update it.');
    }
    const { serverUrl, projectId, mcpKey } = record;
    return new Promise<Connection>((resolve, reject) => {
      let ended = false;
      const lost = () => {
        ended = true;
        reject(new CommandError('KATOR_CLOSED', 'Kator closed. Try again.'));
      };
      const req = http.request(
        `${serverUrl}/api/projects/${encodeURIComponent(projectId)}/agents`,
        {
          method: 'POST',
          agent: false,
          headers: { authorization: `Bearer ${mcpKey}`, 'content-type': 'application/json' },
        },
        (res) => {
          if (res.statusCode !== 200) {
            res.resume();
            lost();
            return;
          }
          res.setEncoding('utf8');
          // Open for as long as this agent is connected; its end is how both sides find out.
          const read = mcpLineReader((line) => {
            const message = JSON.parse(line) as { agentId?: string; ended?: string };
            if (message.ended) ended = true;
            if (message.ended === 'disconnected') this.#disconnected = true;
            if (message.agentId) {
              resolve({
                agentId: message.agentId,
                client: new ProjectClient(serverUrl, mcpKey, projectId),
                ended: () => ended,
                close: () => req.destroy(),
              });
            }
          }, lost);
          res.on('data', read);
          res.on('error', lost);
          res.on('close', lost);
        },
      );
      req.on('error', lost);
      req.end(JSON.stringify({ name: this.agentName }));
    });
  }

  /** The open project, or the one named on the command line. Starts Kator when it is not open. */
  async #findProject(): Promise<OpenProjectRecord> {
    const { stateDir, projectDir, startKator, startWaitMs = START_WAIT_MS } = this.options;
    const wanted = projectDir && path.basename(projectDir);
    const find = () => {
      const latest = latestOpenProject(stateDir);
      if (!projectDir || !latest) return latest;
      const record = readOpenProject(stateDir, projectDir);
      if (record) return record;
      // Never close what the user is working on to open something else.
      throw new CommandError(
        'OTHER_PROJECT_OPEN',
        `Kator has another project open. Ask the user to open "${wanted!}" in Kator, then try again.`,
      );
    };
    const found = find();
    if (found) return found;
    if (!startKator?.(projectDir)) {
      throw new CommandError(
        'KATOR_NOT_OPEN',
        `No project is open in Kator. Ask the user to open ${wanted ? `"${wanted}"` : 'one'}, then try again.`,
      );
    }
    const deadline = Date.now() + startWaitMs;
    while (Date.now() < deadline && !this.#closed) {
      await sleep(POLL_MS);
      const opened = find();
      if (opened) return opened;
    }
    throw new CommandError(
      'KATOR_NOT_OPEN',
      `Kator is starting, but no project is open yet. Ask the user to open ${wanted ? `"${wanted}"` : 'one'} there, then try again.`,
    );
  }
}

/** Answers MCP messages until the agent closes `input`. */
export async function serveMcp(options: McpOptions): Promise<void> {
  const link = new KatorLink(options);
  const server = { version: appVersion(), instructions: KATOR_NATIVE_INSTRUCTIONS };
  const send = (message: unknown) => options.write(`${JSON.stringify(message)}\n`);
  await new Promise<void>((resolve) => {
    // Answers can leave in another order than the questions came, so that a long transcription
    // does not hold up a ping or a second tool. JSON-RPC matches them by id.
    const read = mcpLineReader((line) => {
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        send(MCP_PARSE_ERROR);
        return;
      }
      const request = message as {
        method?: unknown;
        params?: { clientInfo?: { name?: unknown; title?: unknown } };
      } | null;
      if (request?.method === 'initialize') {
        const client = request.params?.clientInfo;
        link.agentName = client?.title ?? client?.name;
      }
      void handleMcpMessage(
        message,
        KATOR_NATIVE_TOOLS,
        (name, args) => link.call(name, args),
        server,
      ).then((reply) => {
        if (reply) send(reply);
      });
    }, resolve);
    options.input.setEncoding('utf8');
    options.input.on('data', read);
    options.input.on('end', resolve);
    options.input.on('error', () => resolve());
  });
  link.close();
}

export async function runMcpCommand(args: readonly string[]): Promise<number> {
  try {
    const { values, positionals } = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: { help: { type: 'boolean', short: 'h' } },
    });
    if (values.help) {
      process.stdout.write(COMMAND_USAGE.trimStart());
      return EXIT.ok;
    }
    if (positionals.length > 1) {
      throw new CommandError('USAGE', '"kator mcp" takes one project folder.', EXIT.usage);
    }
    const projectDir = positionals[0] ? path.resolve(positionals[0]) : undefined;
    if (projectDir && !isExistingProject(projectDir)) {
      throw new CommandError('MISSING_PROJECT', `There is no Kator project in ${projectDir}`);
    }
    // The agent went away without closing its end first.
    process.stdout.on('error', () => process.exit(EXIT.ok));
    await serveMcp({
      input: process.stdin,
      write: (text) => void process.stdout.write(text),
      stateDir: resolveStateDir(),
      projectDir,
      startKator: startInstalledKator,
    });
    return EXIT.ok;
  } catch (err) {
    process.stderr.write(`kator: ${err instanceof Error ? err.message : String(err)}\n`);
    if (err instanceof CommandError) return err.exitCode;
    return String((err as { code?: unknown }).code).startsWith('ERR_PARSE_ARGS')
      ? EXIT.usage
      : EXIT.failed;
  }
}
