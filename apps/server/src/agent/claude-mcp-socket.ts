import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';

/**
 * Kator's side of Claude Code's documented `--mcp-config` stdio route. Claude
 * starts `kator-mcp-relay.mjs`, which only relays newline-delimited JSON-RPC
 * to this socket. Kator answers every MCP request and keeps tool authority;
 * the provider never receives project files or a writable project path.
 */
export interface KatorMcpTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export type KatorMcpCall = (
  name: string,
  args: Readonly<Record<string, unknown>>,
) => Promise<{
  readonly isError: boolean;
  readonly text: string;
  readonly image?: { readonly mimeType: string; readonly base64: string };
}>;

export const MAX_MCP_LINE_BYTES = 1024 * 1024;

/**
 * Source of the stdio relay Claude Code starts from `--mcp-config`. Kator writes it read-only
 * for each turn; `tests/gate-3-harness/kator-mcp-relay.mjs` must stay identical.
 */
export const KATOR_MCP_RELAY_SOURCE = `import net from 'node:net';

// Stdio MCP server entry for Claude Code's documented \`--mcp-config\` route.
// It relays newline-delimited JSON-RPC bytes to the Kator socket and holds no
// tool logic or project access: Kator answers every MCP request.
const socketPath = process.argv[2];
if (!socketPath) process.exit(2);
const socket = net.connect(socketPath);
socket.on('error', () => process.exit(1));
socket.on('close', () => process.exit(0));
process.stdin.on('end', () => socket.end());
process.stdin.pipe(socket);
socket.pipe(process.stdout);
`;

type JsonRpc = Record<string, unknown>;
const isRecord = (value: unknown): value is JsonRpc =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Returns the JSON-RPC reply, or null for notifications and client responses. */
export async function handleMcpMessage(
  message: unknown,
  tools: readonly KatorMcpTool[],
  call: KatorMcpCall,
  server: { readonly version: string; readonly instructions?: string } = { version: '0.1.0' },
): Promise<JsonRpc | null> {
  if (!isRecord(message) || message['jsonrpc'] !== '2.0') {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } };
  }
  const id = message['id'];
  const method = message['method'];
  if (typeof method !== 'string' || id === undefined) return null;
  if (typeof id !== 'string' && typeof id !== 'number') {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request id' } };
  }
  const params = isRecord(message['params']) ? message['params'] : {};
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion:
          typeof params['protocolVersion'] === 'string' ? params['protocolVersion'] : '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'kator', version: server.version },
        ...(server.instructions ? { instructions: server.instructions } : {}),
      },
    };
  }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        tools: tools.map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
        })),
      },
    };
  }
  if (method === 'tools/call') {
    const name = params['name'];
    const args = params['arguments'] ?? {};
    if (typeof name !== 'string' || !tools.some((tool) => tool.name === name) || !isRecord(args)) {
      return {
        jsonrpc: '2.0',
        id,
        result: { isError: true, content: [{ type: 'text', text: 'Tool unavailable' }] },
      };
    }
    let outcome: Awaited<ReturnType<KatorMcpCall>>;
    try {
      outcome = await call(name, args);
    } catch {
      // A failing tool must still answer its request id; details stay server-side.
      outcome = { isError: true, text: 'Tool failed' };
    }
    return {
      jsonrpc: '2.0',
      id,
      result: {
        isError: outcome.isError,
        content: [
          { type: 'text', text: outcome.text },
          // MCP image content: Claude receives the picture itself, not a path to it.
          ...(outcome.image
            ? [{ type: 'image', data: outcome.image.base64, mimeType: outcome.image.mimeType }]
            : []),
        ],
      },
    };
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
}

export const MCP_PARSE_ERROR = {
  jsonrpc: '2.0',
  id: null,
  error: { code: -32700, message: 'Parse error' },
} as const;

/** Splits a stream into messages. Each one is bounded, whether or not it ends in a newline. */
export function mcpLineReader(
  onLine: (line: string) => void,
  onTooLong: () => void,
): (chunk: string) => void {
  let buffered = '';
  let stopped = false;
  const tooLong = (text: string) => {
    if (Buffer.byteLength(text) <= MAX_MCP_LINE_BYTES) return false;
    stopped = true;
    onTooLong();
    return true;
  };
  return (chunk) => {
    if (stopped) return;
    buffered += chunk;
    let newline = buffered.indexOf('\n');
    while (newline >= 0) {
      const line = buffered.slice(0, newline).replace(/\r$/, '');
      buffered = buffered.slice(newline + 1);
      if (tooLong(line)) return;
      if (line.trim()) onLine(line);
      newline = buffered.indexOf('\n');
    }
    tooLong(buffered);
  };
}

/** Serves MCP over a Unix socket. The caller owns the socket directory. */
export async function startKatorMcpSocket(
  socketPath: string,
  tools: readonly KatorMcpTool[],
  call: KatorMcpCall,
  socketMode = 0o600,
): Promise<{ readonly connections: () => number; close(): Promise<void> }> {
  let connections = 0;
  const open = new Set<net.Socket>();
  const server = net.createServer((connection) => {
    connections++;
    open.add(connection);
    connection.on('close', () => open.delete(connection));
    connection.on('error', () => {});
    // Replies keep request order so a slow tool cannot reorder responses.
    let chain = Promise.resolve();
    const handleLine = (line: string) => {
      chain = chain
        .then(async () => {
          let parsed: unknown;
          try {
            parsed = JSON.parse(line);
          } catch {
            connection.write(JSON.stringify(MCP_PARSE_ERROR) + '\n');
            return;
          }
          const reply = await handleMcpMessage(parsed, tools, call);
          if (reply && !connection.destroyed) connection.write(JSON.stringify(reply) + '\n');
        })
        // An unexpected failure ends this connection instead of stalling later replies.
        .catch(() => {
          connection.destroy();
        });
    };
    connection.setEncoding('utf8');
    const read = mcpLineReader(handleLine, () => connection.destroy());
    connection.on('data', (chunk: string) => {
      if (!connection.destroyed) read(chunk);
    });
  });
  server.listen(socketPath);
  await once(server, 'listening');
  if (process.platform !== 'win32') fs.chmodSync(socketPath, socketMode);
  return {
    connections: () => connections,
    async close() {
      for (const connection of open) connection.destroy();
      server.close();
      await once(server, 'close').catch(() => {});
    },
  };
}
