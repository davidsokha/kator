// Connects to the installed `kator mcp` as an agent does, and calls one tool. Used by the Windows
// installer workflow. Kator is closed at the start, so the call also has to open the app.
import { spawn } from 'node:child_process';
import readline from 'node:readline';

const project = process.argv[2];
if (!project) throw new Error('Usage: node scripts/verify-mcp.mjs <project-folder>');

const agent = spawn('cmd.exe', ['/d', '/c', 'kator', 'mcp', project], {
  stdio: ['pipe', 'pipe', 'inherit'],
});
const waiting = new Map();
readline.createInterface({ input: agent.stdout }).on('line', (line) => {
  const reply = JSON.parse(line);
  waiting.get(reply.id)?.(reply.result);
});
agent.on('exit', (code) => {
  if (!agent.stdin.writableEnded) throw new Error(`kator mcp stopped with ${String(code)}`);
});
let id = 0;
const send = (method, params = {}) =>
  new Promise((resolve) => {
    id += 1;
    waiting.set(id, resolve);
    agent.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });

const hello = await send('initialize', { clientInfo: { name: 'Installer check' } });
const { tools } = await send('tools/list');
console.log(`Kator ${hello.serverInfo.version} offers ${String(tools.length)} tools`);

// A first start on a busy runner can take longer than one call waits.
let result;
for (let attempt = 0; attempt < 4; attempt += 1) {
  result = await send('tools/call', { name: 'get_revision', arguments: {} });
  console.log(result.content[0].text);
  if (!result.isError) break;
}
agent.stdin.end();
if (result.isError || !result.content[0].text.includes('rev-')) process.exitCode = 1;
