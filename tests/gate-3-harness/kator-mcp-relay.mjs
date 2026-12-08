import net from 'node:net';

// Stdio MCP server entry for Claude Code's documented `--mcp-config` route.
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
